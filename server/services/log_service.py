"""The admin Logs tab: reads the Valkey list Vector ships journald and file logs to.

Vector's redis sink appends with `RPUSH` (stated in `deploy/vector/vector.yaml`),
so the newest entry is at the *tail* of `logs:list` and head indexes move only
when the trimmer below cuts the oldest entries. Everything here follows from
that: reads walk backwards from the tail, cursors carry an absolute head index
plus the entry's id so the anchor can be found again after a cut, and an id is
a hash of the entry's bytes rather than its position, which shifts.

Normalization (service, level, time, structlog fields, noise stripping) is done
here rather than in VRL (D5), so it applies to entries already in the buffer
and changing it needs no Vector redeploy.

The RESP client is hand-rolled on asyncio streams on purpose (D7, ADR-021): it
needs eight commands, and `redis-py` would be a new hash-pinned dependency.
"""

import asyncio
import hashlib
import json
import math
import re
import ssl
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, AsyncIterator, Dict, List, Optional, Sequence, Tuple
from urllib.parse import unquote, urlparse

import structlog

from server.config.settings import (
    LOGS_MAX_ENTRIES,
    LOGS_REDIS_TIMEOUT_SECONDS,
    LOGS_REDIS_URL,
    LOGS_TRIM_INTERVAL_SECONDS,
)
from server.schemas.admin_logs import AdminLogsResponse, LogItem, ServiceSummary

logger = structlog.get_logger(__name__)

LOG_KEY = "logs:list"
# Entries are fetched in chunks this size, newest first.
CHUNK_SIZE = 200
# A request examines at most this many entries, so a search over a quiet
# filter cannot walk the whole 50,000-entry buffer (about 5 MB on loopback).
SCAN_BUDGET = 5_000
SUMMARY_WINDOW = 1_000
# How far below its recorded index a `before` anchor is looked for: the head
# can have been trimmed between two page requests, which shifts every index.
ANCHOR_WINDOW = 2_000

# Fixed, so a failure can never echo the URL, the host or a credential (R4).
DETAIL_UNREACHABLE = "Log store unreachable."
DETAIL_TIMEOUT = "Log store timed out."
DETAIL_AUTH = "Log store rejected the credentials."
DETAIL_PROTOCOL = "Log store returned an error."
DETAIL_OFF = "Log store is switched off (LOGS_REDIS_URL=off)."

SERVICES = ("fastapi", "httpd", "alembic", "worker", "system")
LEVEL_RANK = {"DEBUG": 10, "INFO": 20, "WARNING": 30, "ERROR": 40, "CRITICAL": 50}

# --- redaction ---------------------------------------------------------------

# Sanitization regexes: scrubs credentials, bearer tokens, passwords, and secrets
# before log lines leave the server. Every one is linear: each alternative
# starts on a character the others cannot, and no quantifier nests another.
#
# A header's whole value is redacted, not its first word: a scheme and its
# credential are separated by a space (`Basic dXNlcjpwYXNz`), Digest carries
# quoted parameters, and a Cookie header holds several `name=value` pairs.
# Where the header name is itself quoted - a JSON key, or an access-log field
# like `"Cookie: a=b; c=d"` - the value ends at the closing quote (plain or
# JSON-escaped), so the rest of the line stays readable. Otherwise it runs to
# the end of the line, because only there is the value's end certain.
_HEADER_TEMPLATE = (
    r'(?i)(?P<quote>\\?")?(?P<head>{name}\\?"?\s*[:=]\s*\\?"?)'
    r'(?(quote)(?:[^"\r\n\\]|\\[^"])*|[^\r\n]*)'
)
_AUTH_HEADER_PATTERN = re.compile(_HEADER_TEMPLATE.format(name="(?:proxy-)?authorization"))
_COOKIE_HEADER_PATTERN = re.compile(_HEADER_TEMPLATE.format(name="(?:set-)?cookie"))
_BEARER_PATTERN = re.compile(r"(Bearer\s+)[A-Za-z0-9\-._~+/]+=*", re.IGNORECASE)
# A JWT outside any header or key: its header segment always starts `eyJ`.
_JWT_PATTERN = re.compile(r"\beyJ[\w-]+\.[\w-]+\.[\w-]+")
# `key=value`, `key: "two words"`, `"key": "value"` and the JSON-escaped
# `\"key\":\"value\"` a structlog line holds when it is itself a field. The
# key may end in a quote (its own closing one) before the separator. `code`
# and `state` are deliberately absent: `code=500` must stay readable, and the
# OAuth codes that would use them are PKCE-bound.
_SENSITIVE_KV_PATTERN = re.compile(
    r"(?i)((?:password|passphrase|secret|token|access_token|refresh_token|api[_-]?key|authorization)"
    r'\\?"?\s*[:=]\s*)'
    r'(\\"(?:[^"\\]|\\[^"])*\\"|"[^"]*"|[^",;&\s}\\]+)'
)
_AWS_KEY_PATTERN = re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b")
_REDACTED = "[redacted]"
_SENSITIVE_KEY_PARTS = ("password", "secret", "token", "auth", "cookie", "api_key", "apikey", "api-key")
# Deeper than any real log record. Past it a value is dropped, so neither the
# redaction below nor the response's serializer can recurse without bound.
_MAX_RAW_DEPTH = 16
_TRUNCATED = "[truncated]"


def _redact_header(match: "re.Match[str]") -> str:
    return (match.group("quote") or "") + match.group("head") + _REDACTED


def _redact_kv(match: "re.Match[str]") -> str:
    value = match.group(2)
    if value.startswith('\\"'):
        return f'{match.group(1)}\\"{_REDACTED}\\"'
    if value.startswith('"'):
        return f'{match.group(1)}"{_REDACTED}"'
    return match.group(1) + _REDACTED


def sanitize_text(text: str) -> str:
    """Scrub tokens, passwords, and sensitive strings from a log message."""
    if not text:
        return ""
    text = _AUTH_HEADER_PATTERN.sub(_redact_header, text)
    text = _COOKIE_HEADER_PATTERN.sub(_redact_header, text)
    text = _BEARER_PATTERN.sub(r"\1" + _REDACTED, text)
    text = _JWT_PATTERN.sub(_REDACTED, text)
    text = _SENSITIVE_KV_PATTERN.sub(_redact_kv, text)
    text = _AWS_KEY_PATTERN.sub("[redacted-aws-key]", text)
    return text


def sanitize_data(data: Any, _depth: int = 0) -> Any:
    """Recursively scrub strings and dicts in raw structured metadata.

    Keys are matched by name, which catches what the text patterns cannot
    see; containers nested beyond `_MAX_RAW_DEPTH` become "[truncated]".
    """
    if isinstance(data, str):
        return sanitize_text(data)
    if isinstance(data, (dict, list, tuple)) and _depth >= _MAX_RAW_DEPTH:
        return _TRUNCATED
    if isinstance(data, dict):
        return {
            k: (_REDACTED if any(s in str(k).lower() for s in _SENSITIVE_KEY_PARTS) else sanitize_data(v, _depth + 1))
            for k, v in data.items()
        }
    if isinstance(data, (list, tuple)):
        return [sanitize_data(x, _depth + 1) for x in data]
    return data


# --- normalization -----------------------------------------------------------

_UNIT_SERVICES = {
    "fastapi.service": "fastapi",
    "httpd.service": "httpd",
    "hunter-worker.service": "worker",
}
# journald bookkeeping that says nothing about the event (§3 of the spec).
_JOURNALD_NOISE = frozenset({
    "__CURSOR",
    "__MONOTONIC_TIMESTAMP",
    "__REALTIME_TIMESTAMP",
    "_SOURCE_REALTIME_TIMESTAMP",
    "_BOOT_ID",
    "_MACHINE_ID",
    "_CAP_EFFECTIVE",
    "_STREAM_ID",
    "_SYSTEMD_CGROUP",
    "_SYSTEMD_SLICE",
    "_SYSTEMD_INVOCATION_ID",
    "_SELINUX_CONTEXT",
    "_TRANSPORT",
    "SYSLOG_FACILITY",
    "source_type",
})
_PROMOTED = frozenset({"message", "level", "service", "timestamp", "host", "request_id"})
_MESSAGE_KEYS = ("message", "event", "msg", "log")
_TIMESTAMP_KEYS = ("timestamp", "@timestamp", "time")
_JOURNALD_TIME_KEYS = ("_SOURCE_REALTIME_TIMESTAMP", "__REALTIME_TIMESTAMP")
_REQUEST_ID_PATTERN = re.compile(r"^[A-Za-z0-9-]{1,64}$")

_LEVEL_WORDS = {
    "trace": "DEBUG",
    "debug": "DEBUG",
    "info": "INFO",
    "warn": "WARNING",
    "warning": "WARNING",
    "err": "ERROR",
    "error": "ERROR",
    "critical": "CRITICAL",
    "fatal": "CRITICAL",
    "crit": "CRITICAL",
    "alert": "CRITICAL",
    "emerg": "CRITICAL",
    "emergency": "CRITICAL",
}
# Apache's error-log tags add these, plus trace1..trace8.
_HTTPD_TAG_WORDS = {**_LEVEL_WORDS, "notice": "INFO", "info": "INFO"}
_PRIORITY_LEVELS = ("CRITICAL", "CRITICAL", "CRITICAL", "ERROR", "WARNING", "INFO", "INFO", "DEBUG")

# Common/combined format, anchored: `host ident user [time] "request" status`.
# Apache writes a quote inside the request line as `\"`, so the request is
# matched escape-aware; otherwise `"GET /x\" 200 HTTP/1.1" 404` reads as 200.
_HTTPD_ACCESS_STATUS = re.compile(r'^\S+ \S+ \S+ \[[^\]]*\] "(?:[^"\\]|\\.)*" (\d{3})\b')
# `[Mon Nov 02 20:00:00.123 2026] [proxy:error] [pid 1] ...`
_HTTPD_ERROR_TAG = re.compile(r"^\[[^\]]*\] \[[\w.-]*:(\w+)\]")
# Alembic's `%(levelname)-5.5s [%(name)s]` truncates WARNING to WARNI.
_ALEMBIC_PREFIX = re.compile(r"^\s*(INFO|WARNING|WARNI|ERROR|CRITICAL|CRITI|DEBUG)\b")
_ALEMBIC_LEVELS = {"WARNI": "WARNING", "CRITI": "CRITICAL"}

_ISO_TIMESTAMP = re.compile(
    r"^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:[.,](\d+))?\s*(Z|[+-]\d{2}:?\d{2})?$",
    re.IGNORECASE,
)
_EPOCH_TEXT = re.compile(r"^\d+(?:\.\d+)?$")


def entry_id(raw: bytes) -> str:
    """The first 16 hex digits of the entry's SHA-1: stable across reads and
    arrivals, unlike a list position."""
    return hashlib.sha1(raw, usedforsecurity=False).hexdigest()[:16]


def _from_epoch(value: float) -> Optional[datetime]:
    """Seconds, ms, µs or ns since the epoch, told apart by magnitude."""
    if not math.isfinite(value):
        return None
    if value > 1e17:
        value /= 1e9
    elif value > 1e14:
        value /= 1e6
    elif value > 1e11:
        value /= 1e3
    try:
        return datetime.fromtimestamp(value, tz=timezone.utc)
    except (OverflowError, OSError, ValueError):
        return None


def parse_timestamp(value: Any) -> Optional[datetime]:
    """A tz-aware UTC datetime, or None. Never "now": an entry without a time
    must not look like it just happened (R9)."""
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return _from_epoch(float(value))
    if not isinstance(value, str):
        return None
    text = value.strip()
    if _EPOCH_TEXT.match(text):
        return _from_epoch(float(text))
    match = _ISO_TIMESTAMP.match(text)
    if not match:
        return None
    date, clock, fraction, zone = match.groups()
    # Vector writes nanoseconds; datetime holds microseconds.
    fraction = (fraction or "")[:6].ljust(6, "0")
    if not zone or zone.upper() == "Z":
        zone = "+00:00"
    elif ":" not in zone:
        zone = f"{zone[:3]}:{zone[3:]}"
    try:
        return datetime.fromisoformat(f"{date}T{clock}.{fraction}{zone}").astimezone(timezone.utc)
    except ValueError:
        return None


def _word_level(value: Any) -> Optional[str]:
    return _LEVEL_WORDS.get(value.strip().lower()) if isinstance(value, str) else None


def _priority_level(value: Any) -> Optional[str]:
    text = str(value).strip() if isinstance(value, (str, int)) and not isinstance(value, bool) else ""
    if len(text) == 1 and text.isdigit() and int(text) < len(_PRIORITY_LEVELS):
        return _PRIORITY_LEVELS[int(text)]
    return None


def _text_level(service: str, message: str) -> Optional[str]:
    """Steps 3-5 of R8: what an httpd or Alembic line says about itself."""
    if service == "httpd":
        status = _HTTPD_ACCESS_STATUS.match(message)
        if status:
            code = int(status.group(1))
            return "ERROR" if code >= 500 else "WARNING" if code >= 400 else "INFO"
        tag = _HTTPD_ERROR_TAG.match(message)
        if tag:
            word = tag.group(1).lower()
            return "DEBUG" if word.startswith("trace") else _HTTPD_TAG_WORDS.get(word)
    elif service == "alembic":
        prefix = _ALEMBIC_PREFIX.match(message)
        if prefix:
            word = prefix.group(1)
            return _ALEMBIC_LEVELS.get(word, word)
    return None


def _service(record: Dict[str, Any]) -> str:
    unit = record.get("_SYSTEMD_UNIT")
    if isinstance(unit, str) and unit in _UNIT_SERVICES:
        return _UNIT_SERVICES[unit]
    named = record.get("service")
    if isinstance(named, str) and named.strip().lower() in SERVICES:
        return named.strip().lower()
    path = record.get("file")
    if isinstance(path, str):
        if "httpd" in path:
            return "httpd"
        if "alembic" in path:
            return "alembic"
    return "system"


def _as_text(value: Any) -> str:
    if isinstance(value, str):
        return value
    # A structured message field: redacted by key first, since the text
    # patterns cannot see a secret whose key is a JSON object key.
    return json.dumps(sanitize_data(value), default=str, ensure_ascii=False)


def _from_record(base_id: str, record: Dict[str, Any]) -> LogItem:
    """One JSON object from Vector's `json` codec, normalized per R8/R9."""
    consumed = set(_PROMOTED)

    # The API logs through structlog's JSONRenderer, so its journald lines
    # arrive with the whole event as a JSON string in `message`. Lifting it out
    # is what gives those lines their real level, time and request id.
    inner: Dict[str, Any] = {}
    outer_message = record.get("message")
    if isinstance(outer_message, str) and outer_message.lstrip().startswith("{"):
        try:
            candidate = json.loads(outer_message)
        except (ValueError, RecursionError):
            candidate = None
        if isinstance(candidate, dict):
            inner = candidate

    message: Optional[str] = None
    inner_consumed = {"level", "timestamp", "request_id"}
    if inner:
        for key in ("event", "message", "msg"):
            if inner.get(key) not in (None, ""):
                message = _as_text(inner[key])
                inner_consumed.add(key)
                break
        if message is None:
            message = outer_message
    else:
        for key in _MESSAGE_KEYS:
            if record.get(key) not in (None, ""):
                message = _as_text(record[key])
                consumed.add(key)
                break

    service = _service(record)
    level = (
        _word_level(inner.get("level"))
        or _word_level(inner.get("severity"))
        or _word_level(record.get("level"))
        or _word_level(record.get("severity"))
        or _priority_level(record.get("PRIORITY"))
        or _text_level(service, message or "")
        or "INFO"
    )

    timestamp = parse_timestamp(inner.get("timestamp")) if inner else None
    for key in _TIMESTAMP_KEYS:
        if timestamp is None and key in record:
            timestamp = parse_timestamp(record[key])
            if timestamp is not None:
                consumed.add(key)
    for key in _JOURNALD_TIME_KEYS:
        if timestamp is None:
            timestamp = parse_timestamp(record.get(key))

    request_id = inner.get("request_id") or record.get("request_id")
    if not (isinstance(request_id, str) and _REQUEST_ID_PATTERN.match(request_id)):
        request_id = None

    host = record.get("host")
    if host in (None, "") and record.get("hostname") not in (None, ""):
        host = record["hostname"]
        consumed.add("hostname")
    host = sanitize_text(str(host)) if isinstance(host, (str, int)) and host != "" else None

    raw = {
        key: value
        for key, value in record.items()
        if key not in consumed and key not in _JOURNALD_NOISE
    }
    if "MESSAGE" in raw and raw["MESSAGE"] == outer_message:
        del raw["MESSAGE"]
    raw.update({key: value for key, value in inner.items() if key not in inner_consumed})
    cleaned = sanitize_data(raw) if raw else None

    if message is None:
        message = json.dumps(cleaned, default=str, ensure_ascii=False) if cleaned else ""

    return LogItem(
        id=base_id,
        timestamp=timestamp,
        service=service,
        level=level,
        message=sanitize_text(message.rstrip()),
        host=host,
        request_id=request_id,
        raw=cleaned or None,
    )


def normalize_entry(raw: bytes) -> Optional[LogItem]:
    """One list entry as a LogItem, or None for a blank one.

    Never raises (R6): an entry that is not a JSON object - a scalar, an array,
    non-UTF-8 junk, a record whose fields defeat the normalizer - becomes an
    INFO line whose message is its own text, instead of failing the request
    for every other entry in it.
    """
    if isinstance(raw, str):
        raw = raw.encode("utf-8")
    base_id = entry_id(raw)
    text = raw.decode("utf-8", errors="replace")
    if not text.strip():
        return None
    try:
        parsed = json.loads(text)
    except (ValueError, RecursionError):
        parsed = None
    if isinstance(parsed, dict):
        try:
            item = _from_record(base_id, parsed)
            # A value that validates but cannot be serialized would fail the
            # whole response later, so it is found here, per record.
            item.model_dump_json()
            return item
        except Exception:  # per-record isolation is the point (R6)
            pass
    if isinstance(parsed, (dict, list)):
        # Still structured, so still redacted by key, not by regex alone.
        # ASCII output, so a lone surrogate cannot break serialization either.
        try:
            message = json.dumps(sanitize_data(parsed), default=str)
        except (ValueError, TypeError, RecursionError):
            message = None
        if message is not None:
            return LogItem(id=base_id, service="system", level="INFO", message=sanitize_text(message))
    return LogItem(id=base_id, service="system", level="INFO", message=sanitize_text(text.strip()))


# --- RESP client -------------------------------------------------------------


class LogStoreError(Exception):
    """A store failure, carried as one of the fixed `detail` strings."""

    def __init__(self, detail: str):
        super().__init__(detail)
        self.detail = detail


class _ErrorReply(str):
    """A RESP `-ERR ...` reply, returned rather than raised so a pipelined
    read stays in step with the replies still on the wire."""


@dataclass(frozen=True)
class _Target:
    host: str
    port: int
    tls: bool
    username: Optional[str]
    password: Optional[str]
    db: int


def logs_configured() -> bool:
    return LOGS_REDIS_URL.strip().lower() != "off"


def _parse_target(url: str) -> _Target:
    try:
        parsed = urlparse(url)
        port = parsed.port or 6379
    except ValueError:
        raise LogStoreError(DETAIL_UNREACHABLE) from None
    if parsed.scheme not in ("redis", "rediss") or not parsed.hostname:
        raise LogStoreError(DETAIL_UNREACHABLE)
    path = parsed.path.strip("/")
    return _Target(
        host=parsed.hostname,
        port=port,
        tls=parsed.scheme == "rediss",
        username=unquote(parsed.username) if parsed.username else None,
        password=unquote(parsed.password) if parsed.password else None,
        db=int(path) if path.isdigit() else 0,
    )


_tls_context: Optional[ssl.SSLContext] = None


async def _get_tls_context() -> ssl.SSLContext:
    # Loading the CA bundle reads files, so it is done once and off the loop.
    # The default context verifies the chain and the hostname.
    global _tls_context
    if _tls_context is None:
        _tls_context = await asyncio.to_thread(ssl.create_default_context)
    return _tls_context


def _encode(args: Sequence[str]) -> bytes:
    parts = [b"*%d\r\n" % len(args)]
    for arg in args:
        data = arg.encode("utf-8")
        parts.append(b"$%d\r\n%s\r\n" % (len(data), data))
    return b"".join(parts)


def _raise_for_error(reply: Any) -> None:
    if isinstance(reply, _ErrorReply):
        if reply.startswith(("NOAUTH", "WRONGPASS")):
            raise LogStoreError(DETAIL_AUTH)
        raise LogStoreError(DETAIL_PROTOCOL)
    if isinstance(reply, list):
        for item in reply:
            if isinstance(item, (_ErrorReply, list)):
                _raise_for_error(item)


# Ceilings on what a reply may claim, so a corrupt length cannot make the
# reader allocate without bound.
_MAX_BULK_BYTES = 8 * 1024 * 1024
_MAX_ARRAY_ITEMS = ANCHOR_WINDOW + CHUNK_SIZE


class _Connection:
    """One connection under one deadline: connect, AUTH, SELECT and every read
    of a request share `LOGS_REDIS_TIMEOUT_SECONDS` (R12)."""

    def __init__(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter, deadline: float):
        self._reader = reader
        self._writer = writer
        self._deadline = deadline

    @classmethod
    async def open(cls, target: _Target, timeout: float) -> "_Connection":
        loop = asyncio.get_running_loop()
        tls = await _get_tls_context() if target.tls else None
        deadline = loop.time() + timeout
        reader, writer = await _bounded(
            asyncio.open_connection(
                target.host,
                target.port,
                ssl=tls,
                server_hostname=target.host if tls else None,
            ),
            deadline,
        )
        conn = cls(reader, writer, deadline)
        try:
            if target.password:
                auth = ("AUTH", target.username, target.password) if target.username else ("AUTH", target.password)
                try:
                    await conn.command(*auth)
                except LogStoreError as exc:
                    # Any refusal of AUTH is a credentials problem, whatever
                    # wording the server used.
                    raise LogStoreError(DETAIL_AUTH if exc.detail == DETAIL_PROTOCOL else exc.detail) from None
            if target.db:
                await conn.command("SELECT", str(target.db))
        except BaseException:
            await conn.close()
            raise
        return conn

    async def pipeline(self, commands: Sequence[Sequence[str]]) -> List[Any]:
        payload = b"".join(_encode(command) for command in commands)

        async def round_trip() -> List[Any]:
            self._writer.write(payload)
            await self._writer.drain()
            return [await self._read_reply() for _ in commands]

        replies = await _bounded(round_trip(), self._deadline)
        for reply in replies:
            _raise_for_error(reply)
        return replies

    async def command(self, *args: str) -> Any:
        return (await self.pipeline([args]))[0]

    async def transaction(self, *commands: Sequence[str]) -> List[Any]:
        """MULTI/EXEC, so e.g. LLEN and LRANGE see the same list."""
        replies = await self.pipeline([("MULTI",), *commands, ("EXEC",)])
        result = replies[-1]
        if not isinstance(result, list) or len(result) != len(commands):
            raise LogStoreError(DETAIL_PROTOCOL)
        return result

    async def _read_reply(self) -> Any:
        try:
            line = await self._reader.readuntil(b"\r\n")
        except asyncio.LimitOverrunError:
            raise LogStoreError(DETAIL_PROTOCOL) from None
        prefix, body = line[:1], line[1:-2]
        try:
            if prefix == b"+":
                return body.decode("utf-8", errors="replace")
            if prefix == b"-":
                return _ErrorReply(body.decode("utf-8", errors="replace"))
            if prefix == b":":
                return int(body)
            if prefix == b"$":
                length = int(body)
                if length < 0:
                    return None
                if length > _MAX_BULK_BYTES:
                    raise LogStoreError(DETAIL_PROTOCOL)
                # Bytes, not text: the id hashes the entry as stored, and a
                # non-UTF-8 entry is decoded leniently per record later.
                return (await self._reader.readexactly(length + 2))[:-2]
            if prefix == b"*":
                count = int(body)
                if count < 0:
                    return None
                if count > _MAX_ARRAY_ITEMS:
                    raise LogStoreError(DETAIL_PROTOCOL)
                return [await self._read_reply() for _ in range(count)]
        except ValueError:
            raise LogStoreError(DETAIL_PROTOCOL) from None
        raise LogStoreError(DETAIL_PROTOCOL)

    async def close(self) -> None:
        self._writer.close()
        try:
            await asyncio.wait_for(self._writer.wait_closed(), 0.5)
        except (OSError, asyncio.TimeoutError, ssl.SSLError):
            pass


async def _bounded(awaitable: Any, deadline: float) -> Any:
    """Await under the request's deadline, mapping failures to fixed details."""
    remaining = max(deadline - asyncio.get_running_loop().time(), 0)
    try:
        return await asyncio.wait_for(awaitable, remaining)
    except asyncio.TimeoutError:
        # Before OSError: TimeoutError is one of its subclasses.
        raise LogStoreError(DETAIL_TIMEOUT) from None
    except (OSError, EOFError, UnicodeError):
        # Refused, reset, DNS (an unencodable host name included), TLS
        # verification, or the server hanging up.
        raise LogStoreError(DETAIL_UNREACHABLE) from None


@asynccontextmanager
async def _connect() -> AsyncIterator[_Connection]:
    conn = await _Connection.open(_parse_target(LOGS_REDIS_URL), LOGS_REDIS_TIMEOUT_SECONDS)
    try:
        yield conn
    finally:
        await conn.close()


# --- reading -----------------------------------------------------------------


class _Tail:
    """`logs:list` by absolute head index, fetched downwards in chunks over
    one connection, each entry hashed and normalized at most once.

    Indexes stay valid for the request because Vector only appends; only the
    trimmer shifts them, at most once a minute.
    """

    def __init__(self, conn: _Connection, start: int, entries: Sequence[bytes]):
        self._conn = conn
        self._raw: Dict[int, bytes] = {start + offset: entry for offset, entry in enumerate(entries)}
        self._low = start
        self._decoded: Dict[int, Tuple[str, Optional[LogItem]]] = {}

    async def get(self, index: int) -> Optional[Tuple[str, Optional[LogItem]]]:
        """(base id, item) at `index`; item is None for a blank entry, and the
        pair is None when the entry is no longer there."""
        if index < 0:
            return None
        while index < self._low:
            start = max(0, self._low - CHUNK_SIZE)
            chunk = await self._conn.command("LRANGE", LOG_KEY, str(start), str(self._low - 1))
            if not isinstance(chunk, list) or len(chunk) != self._low - start:
                # The list shrank under us: report the end rather than guess.
                return None
            for offset, entry in enumerate(chunk):
                self._raw[start + offset] = _as_bytes(entry)
            self._low = start
        if index not in self._decoded:
            raw = self._raw.get(index)
            if raw is None:
                return None
            self._decoded[index] = (entry_id(raw), normalize_entry(raw))
        return self._decoded[index]


def _as_bytes(entry: Any) -> bytes:
    if isinstance(entry, bytes):
        return entry
    if entry is None:
        return b""
    return str(entry).encode("utf-8")


@dataclass
class _Filters:
    service: Optional[str]
    min_rank: int
    needle: Optional[str]
    request_id: Optional[str]

    def match(self, item: LogItem) -> bool:
        if self.service and item.service != self.service:
            return False
        if self.min_rank and LEVEL_RANK[item.level] < self.min_rank:
            return False
        if self.request_id and item.request_id != self.request_id:
            return False
        if self.needle:
            haystack = [item.message, item.host or "", item.request_id or ""]
            if item.raw:
                try:
                    haystack.append(json.dumps(item.raw, default=str, ensure_ascii=False))
                except (ValueError, RecursionError):
                    pass
            return any(self.needle in part.lower() for part in haystack)
        return True


@dataclass
class _Scan:
    matched: List[Tuple[str, LogItem]]
    scanned: int = 0
    oldest_index: Optional[int] = None
    oldest_id: Optional[str] = None
    oldest_at: Optional[datetime] = None
    found_anchor: bool = False
    overflow: bool = False


async def _scan(
    tail: _Tail,
    start: int,
    filters: _Filters,
    limit: int,
    stop_at: Optional[str] = None,
) -> _Scan:
    """Examine entries from `start` downwards until `limit` match, the budget
    is spent, the list ends, or (live tail) the `stop_at` id is reached.

    Stops on the entry that fills `limit`, not at the end of its chunk, so the
    cursor never skips a match that did not fit in the page.
    """
    result = _Scan(matched=[])
    index = start
    while index >= 0 and result.scanned < SCAN_BUDGET:
        pair = await tail.get(index)
        if pair is None:
            break
        base_id, item = pair
        if stop_at is not None and base_id == stop_at:
            result.found_anchor = True
            break
        result.scanned += 1
        result.oldest_index, result.oldest_id = index, base_id
        if item is not None:
            if item.timestamp is not None:
                result.oldest_at = item.timestamp
            if filters.match(item):
                if len(result.matched) >= limit:
                    # Only reachable for live tail, which keeps looking for
                    # its anchor: more arrived than one page holds.
                    result.overflow = True
                    break
                result.matched.append((base_id, item))
                if stop_at is None and len(result.matched) >= limit:
                    break
        index -= 1
        if result.scanned % CHUNK_SIZE == 0:
            # Normalizing is CPU work; let other requests in between chunks.
            await asyncio.sleep(0)
    return result


def _with_unique_ids(matched: List[Tuple[str, LogItem]]) -> List[LogItem]:
    """Byte-identical entries share a hash; suffix the repeats, newest first."""
    seen: Dict[str, int] = {}
    items = []
    for base_id, item in matched:
        seen[base_id] = seen.get(base_id, 0) + 1
        count = seen[base_id]
        items.append(item if count == 1 else item.model_copy(update={"id": f"{base_id}-{count}"}))
    return items


async def _summary(tail: _Tail, length: int) -> Tuple[List[ServiceSummary], int]:
    """Warnings and errors per service over the newest entries, unfiltered."""
    counts: Dict[str, List[int]] = {}
    examined = 0
    for index in range(length - 1, max(length - SUMMARY_WINDOW, 0) - 1, -1):
        pair = await tail.get(index)
        if pair is None:
            break
        examined += 1
        item = pair[1]
        if item is None or LEVEL_RANK[item.level] < LEVEL_RANK["WARNING"]:
            continue
        bucket = counts.setdefault(item.service, [0, 0])
        bucket[0 if item.level == "WARNING" else 1] += 1
    summary = [
        ServiceSummary(service=service, warnings=counts[service][0], errors=counts[service][1])
        for service in SERVICES
        if service in counts
    ]
    return summary, examined


def _parse_cursor(cursor: str) -> Tuple[int, str]:
    index, _, anchor = cursor.partition(".")
    return int(index), anchor


def _store_status(length: int) -> str:
    return "connected" if length > 0 else "empty"


async def get_admin_logs(
    service: Optional[str] = None,
    level: Optional[str] = None,
    query: Optional[str] = None,
    request_id: Optional[str] = None,
    limit: int = 100,
    before: Optional[str] = None,
    after: Optional[str] = None,
) -> AdminLogsResponse:
    """One page of the buffer, newest first (R4-R11).

    No cursor: the newest `limit` matches plus the summary. `before`: the next
    older page after a `next_cursor`. `after`: only entries newer than an id,
    for live tail.
    """
    if not logs_configured():
        return AdminLogsResponse(status="unconfigured", detail=DETAIL_OFF)

    limit = max(1, min(limit, 200))
    filters = _Filters(
        service=service if service and service != "all" else None,
        min_rank=LEVEL_RANK.get((level or "ALL").upper(), 0),
        needle=query.strip().lower() if query and query.strip() else None,
        request_id=request_id or None,
    )

    try:
        async with _connect() as conn:
            if before:
                return await _older_page(conn, before, filters, limit)
            if after:
                return await _newer_than(conn, after, filters, limit)
            return await _newest_page(conn, filters, limit)
    except LogStoreError as exc:
        # The reason only: the URL and its credentials stay out of the logs too.
        logger.info("log_store_unavailable", reason=exc.detail)
        return AdminLogsResponse(status="error", detail=exc.detail)


async def _open_tail(conn: _Connection, start: str, end: str) -> Tuple[int, List[bytes]]:
    length, entries = await conn.transaction(("LLEN", LOG_KEY), ("LRANGE", LOG_KEY, start, end))
    if not isinstance(length, int) or not isinstance(entries, list):
        raise LogStoreError(DETAIL_PROTOCOL)
    return length, [_as_bytes(entry) for entry in entries]


def _page(length: int, scan: _Scan, **extra: Any) -> AdminLogsResponse:
    has_more = scan.oldest_index is not None and scan.oldest_index > 0
    return AdminLogsResponse(
        status=_store_status(length),
        total_buffered=length,
        scanned=scan.scanned,
        oldest_scanned_at=scan.oldest_at,
        has_more=has_more,
        next_cursor=f"{scan.oldest_index}.{scan.oldest_id}" if has_more else None,
        logs=_with_unique_ids(scan.matched),
        **extra,
    )


async def _newest_page(conn: _Connection, filters: _Filters, limit: int) -> AdminLogsResponse:
    length, entries = await _open_tail(conn, str(-CHUNK_SIZE), "-1")
    if length == 0:
        return AdminLogsResponse(status="empty", summary=[])
    tail = _Tail(conn, length - len(entries), entries)
    scan = await _scan(tail, length - 1, filters, limit)
    summary, summary_scanned = await _summary(tail, length)
    return _page(length, scan, summary=summary, summary_scanned=summary_scanned)


async def _older_page(conn: _Connection, cursor: str, filters: _Filters, limit: int) -> AdminLogsResponse:
    index, anchor = _parse_cursor(cursor)
    low = max(0, index - ANCHOR_WINDOW)
    length, window = await _open_tail(conn, str(low), str(index))
    # The anchor sits at `index` minus however many entries were trimmed off
    # the head since. Taking the lowest match in the window means a
    # byte-identical duplicate can only make the page skip, never repeat.
    position = next((low + offset for offset, raw in enumerate(window) if entry_id(raw) == anchor), None)
    if position is None:
        return AdminLogsResponse(status=_store_status(length), total_buffered=length)
    tail = _Tail(conn, low, window[: position - low])
    return _page(length, await _scan(tail, position - 1, filters, limit))


async def _newer_than(conn: _Connection, after: str, filters: _Filters, limit: int) -> AdminLogsResponse:
    anchor = after.split("-", 1)[0]
    length, entries = await _open_tail(conn, str(-CHUNK_SIZE), "-1")
    if length == 0:
        return AdminLogsResponse(status="empty", gap=True)
    tail = _Tail(conn, length - len(entries), entries)
    scan = await _scan(tail, length - 1, filters, limit, stop_at=anchor)
    # Not found, or more arrived than one page holds: either way the caller's
    # view has a hole it cannot fill by prepending, so it reloads.
    gap = not scan.found_anchor or scan.overflow
    return AdminLogsResponse(
        status="connected",
        total_buffered=length,
        scanned=scan.scanned,
        oldest_scanned_at=scan.oldest_at,
        gap=gap,
        logs=_with_unique_ids(scan.matched),
    )


# --- retention ---------------------------------------------------------------


async def trim_once() -> None:
    """Keep the newest LOGS_MAX_ENTRIES: under RPUSH those are the tail."""
    async with _connect() as conn:
        await conn.command("LTRIM", LOG_KEY, str(-LOGS_MAX_ENTRIES), "-1")


async def run_log_trimmer() -> None:
    """Bounds the buffer, since Vector's sink cannot (D6). Started from the
    lifespan; assumes one API instance, like the rate limiter (ADR-012).

    Warns once when the store goes away and once when it is back: the API's
    own warnings ship into the same buffer, and one per minute through an
    outage would bury what the owner is looking for.
    """
    if not logs_configured():
        return
    failing = False
    while True:
        try:
            await trim_once()
        except asyncio.CancelledError:
            raise
        except LogStoreError as exc:
            if not failing:
                logger.warning("log_trimmer_failed", reason=exc.detail)
                failing = True
        except Exception as exc:  # the loop must outlive any one failure
            if not failing:
                logger.warning("log_trimmer_failed", reason=type(exc).__name__)
                failing = True
        else:
            if failing:
                logger.info("log_trimmer_recovered")
                failing = False
        await asyncio.sleep(LOGS_TRIM_INTERVAL_SECONDS)
