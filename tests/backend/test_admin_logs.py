"""The admin Logs tab over the Valkey buffer (spec 2026-11-01, revision 2).

Most of these drive the real RESP client against `FakeValkey`, a small
in-process server on 127.0.0.1 that speaks enough RESP for the reader:
AUTH, SELECT, MULTI/EXEC, LLEN, LRANGE (negative indexes included), LTRIM and
PING. It records every command it receives, so a test can assert what was
sent as well as what came back.
"""

import asyncio
import hashlib
import inspect
import json
import os
import socket
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import httpx
import pytest
import yaml

from server.auth import dependencies as auth_dependencies
from server.services import log_service
from server.services.log_service import (
    DETAIL_AUTH,
    DETAIL_OFF,
    DETAIL_PROTOCOL,
    DETAIL_TIMEOUT,
    DETAIL_UNREACHABLE,
    LogStoreError,
    get_admin_logs,
    normalize_entry,
    sanitize_data,
    sanitize_text,
)
from tests.backend.helpers import register_verified_account

REPO_ROOT = Path(__file__).resolve().parents[2]
ADMIN_EMAIL = "admin-logs-test@example.com"
USER_EMAIL = "regular-user-logs@example.com"
PASSWORD = "Str0ngPassw0rd!"
FIXED_DETAILS = {DETAIL_UNREACHABLE, DETAIL_TIMEOUT, DETAIL_AUTH, DETAIL_PROTOCOL}


# --- fake Valkey -------------------------------------------------------------


def _bulk(data: bytes) -> bytes:
    return b"$%d\r\n%s\r\n" % (len(data), data)


def _span(length: int, start: int, end: int) -> tuple[int, int]:
    """Redis's LRANGE/LTRIM index rules, negative indexes included."""
    if start < 0:
        start = max(length + start, 0)
    if end < 0:
        end = length + end
    return start, min(end, length - 1)


class FakeValkey:
    """An in-process RESP server holding one list, `logs:list`.

    `silent` accepts connections and never answers; `delay` holds each LRANGE
    and EXEC reply back that long; `errors` maps a command name to the error
    reply it gets instead of a result.
    """

    def __init__(self, entries=(), *, password=None, username=None, silent=False, delay=0.0, errors=None):
        self.items: list[bytes] = [e if isinstance(e, bytes) else e.encode() for e in entries]
        self.password = password
        self.username = username
        self.silent = silent
        self.delay = delay
        self.errors = errors or {}
        self.commands: list[tuple[str, ...]] = []
        self.connections = 0
        self.selected = 0
        self._writers: set[asyncio.StreamWriter] = set()

    async def __aenter__(self):
        self._server = await asyncio.start_server(self._handle, "127.0.0.1", 0)
        self.port = self._server.sockets[0].getsockname()[1]
        return self

    async def __aexit__(self, *exc):
        self._server.close()
        for writer in list(self._writers):
            writer.close()
        await self._server.wait_closed()

    def url(self, credentials: str = "", path: str = "") -> str:
        return f"redis://{credentials}127.0.0.1:{self.port}{path}"

    def rpush(self, *entries: bytes) -> None:
        self.items.extend(entries)

    def trim_head(self, count: int) -> None:
        del self.items[:count]

    def names(self) -> list[str]:
        return [command[0] for command in self.commands]

    async def _handle(self, reader, writer):
        self.connections += 1
        self._writers.add(writer)
        authed = self.password is None
        queue = None
        try:
            while True:
                args = await self._read_command(reader)
                if args is None:
                    break
                name = args[0].decode().upper()
                self.commands.append((name, *(a.decode("utf-8", "replace") for a in args[1:])))
                if self.silent:
                    continue
                if name == "AUTH":
                    reply, authed = self._auth(args[1:])
                elif not authed:
                    reply = b"-NOAUTH Authentication required.\r\n"
                elif name == "MULTI":
                    queue, reply = [], b"+OK\r\n"
                elif queue is not None and name != "EXEC":
                    queue.append(args)
                    reply = b"+QUEUED\r\n"
                elif name == "EXEC":
                    replies = [self._execute(queued) for queued in queue or []]
                    queue = None
                    reply = b"*%d\r\n" % len(replies) + b"".join(replies)
                else:
                    reply = self._execute(args)
                if self.delay and name in ("LRANGE", "EXEC"):
                    await asyncio.sleep(self.delay)
                writer.write(reply)
                await writer.drain()
        except (ConnectionError, asyncio.IncompleteReadError, ValueError):
            pass
        finally:
            writer.close()

    @staticmethod
    async def _read_command(reader):
        line = await reader.readline()
        if not line:
            return None
        args = []
        for _ in range(int(line[1:-2])):
            header = await reader.readline()
            data = await reader.readexactly(int(header[1:-2]) + 2)
            args.append(data[:-2])
        return args

    def _auth(self, args):
        if self.password is None:
            return b"-ERR AUTH <password> called without any password configured for the default user.\r\n", True
        user, password = (args[0].decode(), args[1].decode()) if len(args) == 2 else ("default", args[0].decode())
        if password == self.password and (self.username or "default") == user:
            return b"+OK\r\n", True
        return b"-WRONGPASS invalid username-password pair or user is disabled.\r\n", False

    def _execute(self, args) -> bytes:
        name = args[0].decode().upper()
        if name in self.errors:
            return b"-%s\r\n" % self.errors[name].encode()
        if name == "PING":
            return b"+PONG\r\n"
        if name == "SELECT":
            self.selected = int(args[1])
            return b"+OK\r\n"
        if name == "LLEN":
            return b":%d\r\n" % len(self.items)
        if name == "LRANGE":
            start, end = _span(len(self.items), int(args[2]), int(args[3]))
            chosen = self.items[start : end + 1] if start <= end else []
            return b"*%d\r\n" % len(chosen) + b"".join(_bulk(item) for item in chosen)
        if name == "LTRIM":
            start, end = _span(len(self.items), int(args[2]), int(args[3]))
            self.items = self.items[start : end + 1] if start <= end else []
            return b"+OK\r\n"
        return b"-ERR unknown command\r\n"


def _entry(seq: int, **fields) -> bytes:
    record = {
        "message": f"line {seq}",
        "service": "fastapi",
        "level": "INFO",
        "timestamp": f"2026-11-02T20:{(seq // 60) % 60:02d}:{seq % 60:02d}Z",
        "seq": seq,
        **fields,
    }
    return json.dumps(record).encode()


def _seqs(response) -> list[int]:
    return [item.raw["seq"] for item in response.logs]


def _sha(raw: bytes) -> str:
    return hashlib.sha1(raw).hexdigest()[:16]


def _closed_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@pytest.fixture
def point_at(monkeypatch):
    def _point(url: str) -> None:
        monkeypatch.setattr(log_service, "LOGS_REDIS_URL", url)

    return _point


@pytest.fixture
def admin_configured(monkeypatch):
    monkeypatch.setattr(auth_dependencies, "ADMIN_EMAIL", ADMIN_EMAIL)


_REGISTERED: set[str] = set()


async def _login(async_client, email):
    if email not in _REGISTERED:
        await register_verified_account(async_client, email, PASSWORD)
        _REGISTERED.add(email)
    response = await async_client.post("/api/auth/login", json={"email": email, "password": PASSWORD})
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


# --- R1, R2: the route -------------------------------------------------------


@pytest.mark.asyncio
async def test_admin_logs_auth_guards(async_client: httpx.AsyncClient, admin_configured, point_at):
    point_at("off")
    assert (await async_client.get("/api/admin/logs")).status_code == 401

    user_headers = await _login(async_client, USER_EMAIL)
    assert (await async_client.get("/api/admin/logs", headers=user_headers)).status_code == 403

    admin_headers = await _login(async_client, ADMIN_EMAIL)
    resp_admin = await async_client.get("/api/admin/logs", headers=admin_headers)
    assert resp_admin.status_code == 200
    assert resp_admin.json()["status"] == "unconfigured"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "params",
    [
        {"service": "nginx"},
        {"level": "VERBOSE"},
        {"level": "error"},
        {"request_id": "has space"},
        {"request_id": "a" * 65},
        {"request_id": "semi;colon"},
        {"limit": "0"},
        {"limit": "201"},
        {"query": "q" * 201},
        {"before": "12.0123456789abcdef", "after": "0123456789abcdef"},
        {"before": "not-a-cursor"},
        {"after": "zz"},
    ],
)
async def test_query_validation(async_client, admin_configured, point_at, params):
    point_at("off")
    headers = await _login(async_client, ADMIN_EMAIL)
    response = await async_client.get("/api/admin/logs", params=params, headers=headers)
    assert response.status_code == 422, (params, response.text)


@pytest.mark.asyncio
async def test_query_validation_accepts_the_contract(async_client, admin_configured, point_at):
    point_at("off")
    headers = await _login(async_client, ADMIN_EMAIL)
    for params in (
        {"service": "worker", "level": "CRITICAL", "limit": "200", "request_id": "a1b2-c3"},
        {"service": "all", "level": "ALL", "limit": "1", "query": "x" * 200},
        {"before": "4999.0123456789abcdef"},
        {"after": "0123456789abcdef-2"},
    ):
        response = await async_client.get("/api/admin/logs", params=params, headers=headers)
        assert response.status_code == 200, (params, response.text)


# --- R3: redaction -----------------------------------------------------------


def test_sanitize_text():
    raw = "Request failed with Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.xyz"
    scrubbed = sanitize_text(raw)
    assert "eyJhbGci" not in scrubbed
    assert scrubbed == "Request failed with Authorization: [redacted]"
    assert sanitize_text("retrying with Bearer abc.def") == "retrying with Bearer [redacted]"

    scrubbed_kv = sanitize_text('User attempted login with password="mySuperSecretPassword123!" and token=abc123secret')
    assert "mySuperSecretPassword123!" not in scrubbed_kv
    assert "abc123secret" not in scrubbed_kv

    scrubbed_aws = sanitize_text("Failed to upload to S3 using AKIAIOSFODNN7EXAMPLE key")
    assert "AKIAIOSFODNN7EXAMPLE" not in scrubbed_aws
    assert "[redacted-aws-key]" in scrubbed_aws


def test_sanitize_data_dict():
    cleaned = sanitize_data({
        "event": "login_attempt",
        "email": "user@example.com",
        "password": "plainPassword!",
        "auth_token": "secret-jwt-token",
        "nested": {"cookie": "session_id=12345", "status": 200, "deeper": [{"secret": "s"}]},
    })
    assert cleaned["email"] == "user@example.com"
    assert cleaned["password"] == "[redacted]"
    assert cleaned["auth_token"] == "[redacted]"
    assert cleaned["nested"]["cookie"] == "[redacted]"
    assert cleaned["nested"]["status"] == 200
    assert cleaned["nested"]["deeper"][0]["secret"] == "[redacted]"


def test_structlog_fields_redacted():
    inner = {
        "event": "upstream failed Authorization: Bearer abc.def.ghi",
        "level": "error",
        "timestamp": "2026-11-02T20:00:00.123456Z",
        "request_id": "5f0c-11",
        "logger": "server.services.x",
        "refresh_token": "rt-should-not-leak",
        "headers": {"Authorization": "Bearer zzz", "cookie": "sid=1"},
        "note": "key AKIAIOSFODNN7EXAMPLE password=hunter22",
    }
    item = normalize_entry(json.dumps({"_SYSTEMD_UNIT": "fastapi.service", "message": json.dumps(inner)}).encode())
    dumped = item.model_dump_json()
    for secret in ("abc.def.ghi", "rt-should-not-leak", "zzz", "sid=1", "AKIAIOSFODNN7EXAMPLE", "hunter22"):
        assert secret not in dumped, secret
    assert item.raw["refresh_token"] == "[redacted]"
    assert item.raw["headers"]["Authorization"] == "[redacted]"


@pytest.mark.parametrize(
    ("raw", "leaks", "kept"),
    [
        ("Authorization: Basic dXNlcjpwYXNz", ["dXNlcjpwYXNz", "Basic"], "Authorization: [redacted]"),
        ('Authorization: Digest username="u", response="6629fae4"', ["6629fae4", "username"], "Authorization: [redacted]"),
        ("authorization=Token tk_live_123 next", ["tk_live_123", "next"], "authorization=[redacted]"),
        ("Proxy-Authorization: Basic cHJveHk6cHc=", ["cHJveHk6cHc"], "Proxy-Authorization: [redacted]"),
        ('{"authorization": "Basic dXNlcjpwYXNz", "status": 401}', ["dXNlcjpwYXNz"], '"status": 401'),
        ('{\\"authorization\\":\\"Basic dXNlcjpwYXNz\\",\\"ok\\":1}', ["dXNlcjpwYXNz"], '\\"ok\\":1'),
    ],
)
def test_sanitize_auth_headers_whole_value(raw, leaks, kept):
    scrubbed = sanitize_text(raw)
    for leak in leaks:
        assert leak not in scrubbed, (leak, scrubbed)
    assert kept in scrubbed


def test_sanitize_cookies_whole_value():
    for raw in (
        "Cookie: sid=a1; refresh=b2; theme=dark",
        "Set-Cookie: refresh=b2; Path=/; HttpOnly; Secure",
        'session_cookie="sid=a1; refresh=b2"',
        '{"cookie": "sid=a1; refresh=b2"}',
    ):
        scrubbed = sanitize_text(raw)
        assert "a1" not in scrubbed and "b2" not in scrubbed, scrubbed
        assert "[redacted]" in scrubbed


@pytest.mark.parametrize(
    ("raw", "secret", "kept"),
    [
        ('password = "two words here"', "two words", 'password = "[redacted]"'),
        ('{"password": "correct horse battery"}', "horse", '"password": "[redacted]"'),
        ('{\\"password\\":\\"s3 cr3t\\",\\"user\\":\\"u\\"}', "cr3t", '\\"user\\":\\"u\\"'),
        ("x-api-key: ak_live_999", "ak_live_999", "x-api-key: [redacted]"),
        ("api_key=ak_live_999&page=2", "ak_live_999", "&page=2"),
        ('"apikey": "ak_live_999"', "ak_live_999", '"apikey": "[redacted]"'),
        ("passphrase=hunter2 ok", "hunter2", " ok"),
    ],
)
def test_sanitize_quoted_and_json_kv(raw, secret, kept):
    scrubbed = sanitize_text(raw)
    assert secret not in scrubbed, scrubbed
    assert kept in scrubbed, scrubbed


def test_sanitize_access_line_keeps_status():
    line = (
        '1.2.3.4 - - [02/Nov/2026:20:00:00 +0000] "GET /cb?token=abc123&password=pw9&code=500 HTTP/1.1" 500 12 '
        '"Cookie: sid=a1; refresh=b2" "Authorization: Basic dXNlcjpwYXNz"'
    )
    scrubbed = sanitize_text(line)
    for leak in ("abc123", "pw9", "a1", "b2", "dXNlcjpwYXNz"):
        assert leak not in scrubbed, leak
    assert '" 500 12 "' in scrubbed
    assert "code=500" in scrubbed, "code is not a secret"
    item = normalize_entry(json.dumps({"file": "/var/log/httpd/access_log", "message": line}).encode())
    assert item.level == "ERROR"
    assert "abc123" not in item.message and '" 500 12 "' in item.message


def test_sanitize_bare_jwt_and_sts_keys():
    jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl"
    scrubbed = sanitize_text(f"refresh failed for {jwt} at step 2")
    assert jwt not in scrubbed and scrubbed == "refresh failed for [redacted] at step 2"
    assert sanitize_text("sts ASIAIOSFODNN7EXAMPLE used") == "sts [redacted-aws-key] used"
    assert sanitize_text("iam AKIAIOSFODNN7EXAMPLE used") == "iam [redacted-aws-key] used"
    # Bounded by word edges: a longer upper-case run is not a key id.
    assert sanitize_text("XAKIAIOSFODNN7EXAMPLEX") == "XAKIAIOSFODNN7EXAMPLEX"
    assert sanitize_text("oauth state=abc code=500") == "oauth state=abc code=500"


def test_fallback_paths_redact_by_key(monkeypatch):
    # A JSON message field that is an object: key-based redaction still runs.
    item = normalize_entry(json.dumps({"message": {"x-api-key": "ak1", "nested": {"password": "pw1"}}}).encode())
    assert "ak1" not in item.message and "pw1" not in item.message
    structlog_line = json.dumps({"event": {"authorization": "Basic dXNlcjpwYXNz"}, "level": "error"})
    item = normalize_entry(json.dumps({"message": structlog_line}).encode())
    assert "dXNlcjpwYXNz" not in item.message and item.level == "ERROR"

    # A top-level array is structured too.
    item = normalize_entry(json.dumps([{"apikey": "ak2"}, {"token": "tk2"}, "Cookie: sid=c2"]).encode())
    assert not {"ak2", "tk2", "c2"} & set(re_words(item.message))

    # The normalizer failing on a record falls back to the record, redacted by key.
    def _boom(*_args, **_kwargs):
        raise RuntimeError("normalizer bug")

    monkeypatch.setattr(log_service, "_from_record", _boom)
    record = {"message": "m", "authorization": "Basic dXNlcjpwYXNz", "x-api-key": "ak3", "inner": '{\"password\":\"pw3\"}'}
    item = normalize_entry(json.dumps(record).encode())
    for leak in ("dXNlcjpwYXNz", "ak3", "pw3"):
        assert leak not in item.message, (leak, item.message)
    assert item.service == "system" and item.level == "INFO"


def re_words(text: str) -> list[str]:
    import re

    return re.findall(r"[A-Za-z0-9]+", text)


def _nested(depth: int) -> dict:
    node: dict = {"leaf": "bottom", "password": "deep-secret"}
    for _ in range(depth):
        node = {"a": node}
    return node


def test_sanitize_data_caps_depth():
    cleaned = sanitize_data(_nested(300))
    depth, node = 0, cleaned
    while isinstance(node, dict):
        node, depth = node["a"], depth + 1
    assert node == "[truncated]" and depth == 16
    assert "deep-secret" not in json.dumps(cleaned)


@pytest.mark.asyncio
async def test_deep_raw_never_fails_page(async_client, admin_configured, point_at):
    entries = [
        _entry(1),
        json.dumps({"message": "deep raw", "nest": _nested(300)}).encode(),
        json.dumps({"message": json.dumps({"event": "deep structlog", "ctx": _nested(300)})}).encode(),
        json.dumps({"message": "lone surrogate \ud800 in text"}).encode(),
        _entry(2),
    ]
    async with FakeValkey(entries) as fake:
        point_at(fake.url())
        headers = await _login(async_client, ADMIN_EMAIL)
        response = await async_client.get("/api/admin/logs", headers=headers)
        searched = await async_client.get("/api/admin/logs", params={"query": "bottom"}, headers=headers)

    assert response.status_code == 200, response.text
    messages = [log["message"] for log in response.json()["logs"]]
    assert len(messages) == len(entries)
    assert {"line 1", "line 2", "deep raw", "deep structlog"} <= set(messages)
    assert "deep-secret" not in response.text
    assert searched.status_code == 200


# --- R4: honest status -------------------------------------------------------


@pytest.mark.asyncio
async def test_status_error_on_closed_port(point_at):
    point_at(f"redis://127.0.0.1:{_closed_port()}/0")
    response = await get_admin_logs()
    assert response.status == "error"
    assert response.detail == DETAIL_UNREACHABLE
    assert response.logs == []


@pytest.mark.asyncio
async def test_status_unconfigured_when_off(point_at, monkeypatch):
    async def _no_connection(*args, **kwargs):
        raise AssertionError("an `off` store must not be dialled")

    monkeypatch.setattr(log_service.asyncio, "open_connection", _no_connection)
    for value in ("off", "OFF", " Off "):
        point_at(value)
        response = await get_admin_logs()
        assert response.status == "unconfigured"
        assert response.detail == DETAIL_OFF


@pytest.mark.asyncio
async def test_status_empty(point_at):
    async with FakeValkey([]) as fake:
        point_at(fake.url())
        response = await get_admin_logs()
    assert response.status == "empty"
    assert response.total_buffered == 0
    assert response.logs == []
    assert response.detail is None


@pytest.mark.asyncio
async def test_detail_never_echoes_url(point_at, monkeypatch):
    monkeypatch.setattr(log_service, "LOGS_REDIS_TIMEOUT_SECONDS", 0.2)
    closed = _closed_port()
    leaks = ("s3cretpw", "127.0.0.1", "redis", "admin")
    cases = []

    point_at(f"redis://admin:s3cretpw@127.0.0.1:{closed}/2")
    cases.append(await get_admin_logs())
    async with FakeValkey([_entry(1)], password="other", username="admin") as fake:
        point_at(fake.url("admin:s3cretpw@"))
        cases.append(await get_admin_logs())
        leaks += (str(fake.port),)
    async with FakeValkey([_entry(1)], silent=True) as fake:
        point_at(fake.url(":s3cretpw@"))
        cases.append(await get_admin_logs())
    async with FakeValkey([_entry(1)], errors={"LLEN": "WRONGTYPE Operation against a key holding the wrong kind of value"}) as fake:
        point_at(fake.url())
        cases.append(await get_admin_logs())

    assert [case.detail for case in cases] == [DETAIL_UNREACHABLE, DETAIL_AUTH, DETAIL_TIMEOUT, DETAIL_PROTOCOL]
    for case in cases:
        assert case.status == "error"
        assert case.detail in FIXED_DETAILS
        body = case.model_dump_json()
        for leak in leaks + (str(closed),):
            assert leak not in body, (leak, body)


# --- R5: newest first --------------------------------------------------------


@pytest.mark.asyncio
async def test_newest_first_from_rpush_list(point_at):
    async with FakeValkey([_entry(i) for i in range(500)]) as fake:
        point_at(fake.url())
        response = await get_admin_logs(limit=50)

    assert response.status == "connected"
    assert response.total_buffered == 500
    assert _seqs(response) == list(range(499, 449, -1))
    # One connection; the length and the tail read atomically, first.
    assert fake.connections == 1
    assert fake.commands[:4] == [
        ("MULTI",),
        ("LLEN", "logs:list"),
        ("LRANGE", "logs:list", "-200", "-1"),
        ("EXEC",),
    ]
    # Every later read is a chunk of at most 200, walking towards the head.
    for _name, _key, start, end in (c for c in fake.commands[4:] if c[0] == "LRANGE"):
        assert 0 <= int(start) <= int(end) and int(end) - int(start) < 200


# --- R6: per-record fault isolation -----------------------------------------


@pytest.mark.asyncio
async def test_bad_records_never_fail_request(async_client, admin_configured, point_at):
    bad = [
        _entry(1),
        b"42",
        b"[1, 2, 3]",
        b"null",
        b"\xff\xfe\x00 not utf-8 \xc3",
        b"",
        b"   ",
        json.dumps({"message": "us epoch", "timestamp": 1730000000123456}).encode(),
        json.dumps({"message": "ns epoch", "timestamp": 1730000000123456789}).encode(),
        json.dumps({"message": "absurd epoch", "timestamp": 1e300}).encode(),
        b"[" * 100_000,
        json.dumps({"message": {"nested": True}}).encode(),
        json.dumps({"_SYSTEMD_UNIT": 7, "PRIORITY": [], "level": 5, "host": {"a": 1}, "message": "odd types"}).encode(),
        json.dumps({"message": '{"event": 1, "level": ["x"], "timestamp": {}}'}).encode(),
    ]
    async with FakeValkey(bad) as fake:
        point_at(fake.url())
        headers = await _login(async_client, ADMIN_EMAIL)
        response = await async_client.get("/api/admin/logs", params={"limit": "200"}, headers=headers)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["status"] == "connected"
    assert body["scanned"] == len(bad)
    # The two blank entries are skipped; everything else is a row.
    assert len(body["logs"]) == len(bad) - 2
    by_message = {log["message"]: log for log in body["logs"]}
    assert "42" in by_message and "[1, 2, 3]" in by_message and "null" in by_message
    assert by_message["us epoch"]["timestamp"].startswith("2024-10-27")
    assert by_message["ns epoch"]["timestamp"].startswith("2024-10-27")
    assert by_message["absurd epoch"]["timestamp"] is None
    assert any("not utf-8" in message for message in by_message)


# --- R7: ids -----------------------------------------------------------------


@pytest.mark.asyncio
async def test_ids_stable_across_reads_and_arrivals(point_at):
    entries = [_entry(i) for i in range(20)]
    async with FakeValkey(entries) as fake:
        point_at(fake.url())
        first = await get_admin_logs(limit=20)
        second = await get_admin_logs(limit=20)
        fake.rpush(_entry(100), _entry(101))
        third = await get_admin_logs(limit=22)

    ids = [item.id for item in first.logs]
    assert ids == [item.id for item in second.logs]
    assert [item.id for item in third.logs][2:] == ids
    assert ids[0] == _sha(entries[19])
    assert ids == [_sha(entry) for entry in reversed(entries)]


@pytest.mark.asyncio
async def test_duplicate_ids_suffixed(point_at):
    dup = _entry(1)
    async with FakeValkey([_entry(0), dup, dup, _entry(2), dup]) as fake:
        point_at(fake.url())
        response = await get_admin_logs()
    base = _sha(dup)
    assert [item.id for item in response.logs] == [base, _sha(_entry(2)), f"{base}-2", f"{base}-3", _sha(_entry(0))]


# --- R8: normalization -------------------------------------------------------


def _structlog(**fields) -> str:
    return json.dumps({"event": "evt", "logger": "server.x", **fields})


@pytest.mark.parametrize(
    ("record", "service", "level"),
    [
        # Service: the unit wins, then `service`, then the file path.
        ({"_SYSTEMD_UNIT": "fastapi.service", "service": "system", "message": "m"}, "fastapi", "INFO"),
        ({"_SYSTEMD_UNIT": "httpd.service", "message": "m"}, "httpd", "INFO"),
        ({"_SYSTEMD_UNIT": "hunter-worker.service", "service": "system", "message": "m"}, "worker", "INFO"),
        ({"service": "alembic", "message": "m"}, "alembic", "INFO"),
        ({"service": "Worker", "message": "m"}, "worker", "INFO"),
        ({"file": "/var/log/httpd/error_log", "message": "m"}, "httpd", "INFO"),
        ({"file": "/var/log/alembic.log", "message": "m"}, "alembic", "INFO"),
        ({"_SYSTEMD_UNIT": "sshd.service", "message": "m"}, "system", "INFO"),
        ({"message": "m"}, "system", "INFO"),
        # 1. Explicit level or severity, with the word map.
        ({"level": "warn", "message": "m"}, "system", "WARNING"),
        ({"level": "err", "message": "m"}, "system", "ERROR"),
        ({"level": "error", "message": "m"}, "system", "ERROR"),
        ({"level": "critical", "message": "m"}, "system", "CRITICAL"),
        ({"level": "fatal", "message": "m"}, "system", "CRITICAL"),
        ({"severity": "crit", "message": "m"}, "system", "CRITICAL"),
        ({"severity": "alert", "message": "m"}, "system", "CRITICAL"),
        ({"severity": "emerg", "message": "m"}, "system", "CRITICAL"),
        ({"level": "trace", "message": "m"}, "system", "DEBUG"),
        ({"level": "DEBUG", "message": "m"}, "system", "DEBUG"),
        ({"level": "debug", "PRIORITY": "3", "message": "m"}, "system", "DEBUG"),
        # 2. journald PRIORITY.
        ({"PRIORITY": "0", "message": "m"}, "system", "CRITICAL"),
        ({"PRIORITY": "2", "message": "m"}, "system", "CRITICAL"),
        ({"PRIORITY": "3", "message": "m"}, "system", "ERROR"),
        ({"PRIORITY": "4", "message": "m"}, "system", "WARNING"),
        ({"PRIORITY": "5", "message": "m"}, "system", "INFO"),
        ({"PRIORITY": 6, "message": "m"}, "system", "INFO"),
        ({"PRIORITY": "7", "message": "m"}, "system", "DEBUG"),
        # structlog JSON in `message` beats the journald priority of stdout.
        ({"_SYSTEMD_UNIT": "fastapi.service", "PRIORITY": "6", "message": _structlog(level="error")}, "fastapi", "ERROR"),
        ({"_SYSTEMD_UNIT": "fastapi.service", "message": _structlog(level="warning")}, "fastapi", "WARNING"),
        ({"_SYSTEMD_UNIT": "fastapi.service", "message": _structlog(level="critical")}, "fastapi", "CRITICAL"),
        # 3. httpd access status.
        ({"file": "/var/log/httpd/access_log", "message": '1.2.3.4 - - [02/Nov/2026:20:00:00 +0000] "GET /api/x HTTP/1.1" 500 12 "-" "ua"'}, "httpd", "ERROR"),
        # Apache escapes a quote in the request line; the status is the real one.
        ({"file": "/var/log/httpd/access_log", "message": '1.2.3.4 - - [02/Nov/2026:20:00:00 +0000] "GET /x\\" 200 HTTP/1.1" 404 12 "-" "ua"'}, "httpd", "WARNING"),
        ({"file": "/var/log/httpd/access_log", "message": 'not an access line ] "GET /x" 500 12'}, "httpd", "INFO"),
        ({"file": "/var/log/httpd/access_log", "message": '1.2.3.4 - - [02/Nov/2026:20:00:00 +0000] "GET /nope HTTP/1.1" 404 12 "-" "ua"'}, "httpd", "WARNING"),
        ({"file": "/var/log/httpd/access_log", "message": '1.2.3.4 - - [02/Nov/2026:20:00:00 +0000] "GET / HTTP/1.1" 200 12 "-" "ua"'}, "httpd", "INFO"),
        # 4. httpd error-log tag.
        ({"file": "/var/log/httpd/error_log", "message": "[Mon Nov 02 20:00:00.1 2026] [proxy:error] [pid 1] AH01114: failed"}, "httpd", "ERROR"),
        ({"file": "/var/log/httpd/error_log", "message": "[Mon Nov 02 20:00:00.1 2026] [ssl:warn] [pid 1] AH01909"}, "httpd", "WARNING"),
        ({"file": "/var/log/httpd/error_log", "message": "[Mon Nov 02 20:00:00.1 2026] [mpm_event:notice] [pid 1] resuming"}, "httpd", "INFO"),
        ({"file": "/var/log/httpd/error_log", "message": "[Mon Nov 02 20:00:00.1 2026] [core:crit] [pid 1] boom"}, "httpd", "CRITICAL"),
        ({"file": "/var/log/httpd/error_log", "message": "[Mon Nov 02 20:00:00.1 2026] [rewrite:trace3] [pid 1] x"}, "httpd", "DEBUG"),
        # 5. Alembic's truncated level prefix.
        ({"file": "/var/log/alembic.log", "message": "INFO  [alembic.runtime.migration] Running upgrade"}, "alembic", "INFO"),
        ({"file": "/var/log/alembic.log", "message": "WARNI [alembic.env] no revision"}, "alembic", "WARNING"),
        ({"file": "/var/log/alembic.log", "message": "WARNING [alembic.env] no revision"}, "alembic", "WARNING"),
        ({"file": "/var/log/alembic.log", "message": "ERROR [alembic.util.messaging] Can't locate revision"}, "alembic", "ERROR"),
        # 6. Otherwise INFO.
        ({"level": "notice", "message": "m"}, "system", "INFO"),
    ],
)
def test_normalization_table(record, service, level):
    item = normalize_entry(json.dumps(record).encode())
    assert (item.service, item.level) == (service, level)


def test_structlog_line_is_merged():
    inner = {
        "event": "chat_stream_failed",
        "level": "error",
        "timestamp": "2026-11-02T20:01:02.345678Z",
        "request_id": "9b2e-4c1d",
        "logger": "server.services.bedrock_service",
        "model": "m1",
    }
    record = {
        "_SYSTEMD_UNIT": "fastapi.service",
        "PRIORITY": "6",
        "host": "ip-10-0-0-1",
        "timestamp": "2026-11-02T20:01:09Z",
        "message": json.dumps(inner),
        "MESSAGE": json.dumps(inner),
    }
    item = normalize_entry(json.dumps(record).encode())
    assert item.message == "chat_stream_failed"
    assert item.level == "ERROR"
    assert item.request_id == "9b2e-4c1d"
    assert item.timestamp == datetime(2026, 11, 2, 20, 1, 2, 345678, tzinfo=timezone.utc)
    assert item.host == "ip-10-0-0-1"
    assert item.raw == {"_SYSTEMD_UNIT": "fastapi.service", "PRIORITY": "6", "logger": inner["logger"], "model": "m1"}


def test_raw_drops_journald_noise_and_promoted_fields():
    noise = dict.fromkeys(
        (
            "__CURSOR", "__MONOTONIC_TIMESTAMP", "__REALTIME_TIMESTAMP", "_SOURCE_REALTIME_TIMESTAMP",
            "_BOOT_ID", "_MACHINE_ID", "_CAP_EFFECTIVE", "_STREAM_ID", "_SYSTEMD_CGROUP", "_SYSTEMD_SLICE",
            "_SYSTEMD_INVOCATION_ID", "_SELINUX_CONTEXT", "_TRANSPORT", "SYSLOG_FACILITY", "source_type",
        ),
        "x",
    )
    record = {
        **noise,
        "message": "hello",
        "MESSAGE": "hello",
        "level": "info",
        "service": "fastapi",
        "timestamp": "2026-11-02T20:00:00Z",
        "host": "h",
        "request_id": "abc",
        "_PID": "42",
    }
    item = normalize_entry(json.dumps(record).encode())
    assert item.raw == {"_PID": "42"}
    assert item.request_id == "abc"
    # MESSAGE stays when it says something `message` does not.
    kept = normalize_entry(json.dumps({"message": "a", "MESSAGE": "b"}).encode())
    assert kept.raw == {"MESSAGE": "b"}


# --- R9: timestamps ----------------------------------------------------------


@pytest.mark.parametrize(
    ("fields", "expected"),
    [
        ({"timestamp": "2026-11-02T20:00:00Z"}, datetime(2026, 11, 2, 20, 0, 0, tzinfo=timezone.utc)),
        ({"timestamp": "2026-11-02T20:00:00.123456789Z"}, datetime(2026, 11, 2, 20, 0, 0, 123456, tzinfo=timezone.utc)),
        ({"timestamp": "2026-11-02T22:00:00+02:00"}, datetime(2026, 11, 2, 20, 0, 0, tzinfo=timezone.utc)),
        ({"@timestamp": "2026-11-02T20:00:00Z"}, datetime(2026, 11, 2, 20, 0, 0, tzinfo=timezone.utc)),
        ({"time": "2026-11-02 20:00:00"}, datetime(2026, 11, 2, 20, 0, 0, tzinfo=timezone.utc)),
        ({"timestamp": 1730000000}, datetime(2024, 10, 27, 3, 33, 20, tzinfo=timezone.utc)),
        ({"timestamp": 1730000000123}, datetime(2024, 10, 27, 3, 33, 20, 123000, tzinfo=timezone.utc)),
        ({"__REALTIME_TIMESTAMP": "1730000000000000"}, datetime(2024, 10, 27, 3, 33, 20, tzinfo=timezone.utc)),
        (
            {"_SOURCE_REALTIME_TIMESTAMP": "1730000000000000", "__REALTIME_TIMESTAMP": "1730000099000000"},
            datetime(2024, 10, 27, 3, 33, 20, tzinfo=timezone.utc),
        ),
        (
            {"timestamp": "2026-11-02T20:00:00Z", "__REALTIME_TIMESTAMP": "1730000000000000"},
            datetime(2026, 11, 2, 20, 0, 0, tzinfo=timezone.utc),
        ),
        ({}, None),
        ({"timestamp": "yesterday"}, None),
        ({"timestamp": True}, None),
    ],
)
def test_timestamps_source_or_null(fields, expected):
    item = normalize_entry(json.dumps({"message": "m", **fields}).encode())
    assert item.timestamp == expected


# --- R10: bounded scans and paging -------------------------------------------


@pytest.mark.asyncio
async def test_scan_budget_and_cursor(point_at):
    # The budget: a filter nothing matches stops after 5,000, not 6,000.
    async with FakeValkey([_entry(i) for i in range(6000)]) as fake:
        point_at(fake.url())
        response = await get_admin_logs(query="needle-not-present")
    assert response.scanned == 5000
    assert response.logs == []
    assert response.has_more is True
    assert response.next_cursor.startswith("1000.")
    assert fake.connections == 1
    lranges = [c for c in fake.commands if c[0] == "LRANGE"]
    assert len(lranges) == 25, "5,000 entries in chunks of 200"

    entries = [_entry(i, level="ERROR" if i % 7 == 0 else "INFO") for i in range(300)]
    async with FakeValkey(entries) as fake:
        point_at(fake.url())
        # Stops on the entry that fills the page, so the cursor skips nothing.
        page = await get_admin_logs(limit=10)
        assert page.scanned == 10
        assert page.next_cursor == f"290.{_sha(entries[290])}"
        assert page.oldest_scanned_at == datetime(2026, 11, 2, 20, 4, 50, tzinfo=timezone.utc)
        older = await get_admin_logs(limit=10, before=page.next_cursor)
        assert _seqs(older) == list(range(289, 279, -1))
        assert older.summary is None and older.summary_scanned == 0

        # A filtered walk to the head returns every match once, in order.
        seen, cursor = [], None
        while True:
            chunk = await get_admin_logs(limit=6, level="ERROR", before=cursor)
            seen += _seqs(chunk)
            if not chunk.has_more:
                break
            cursor = chunk.next_cursor
        assert seen == [i for i in range(299, -1, -1) if i % 7 == 0]
        assert chunk.next_cursor is None


@pytest.mark.asyncio
async def test_before_after_head_trim(point_at):
    async with FakeValkey([_entry(i) for i in range(3000)]) as fake:
        point_at(fake.url())
        first = await get_admin_logs(limit=50)
        assert _seqs(first) == list(range(2999, 2949, -1))

        # The trimmer cut 700 off the head and new entries arrived.
        fake.trim_head(700)
        fake.rpush(*(_entry(i) for i in range(3000, 3010)))
        second = await get_admin_logs(limit=50, before=first.next_cursor)
        assert _seqs(second) == list(range(2949, 2899, -1))

        # The anchor itself trimmed away: report the end, do not guess.
        fake.trim_head(2260)
        gone = await get_admin_logs(limit=50, before=second.next_cursor)
        assert gone.logs == [] and gone.has_more is False and gone.next_cursor is None

    async with FakeValkey([_entry(i) for i in range(3000)]) as fake:
        point_at(fake.url())
        first = await get_admin_logs(limit=10)
        # Still in the list, but further than 2,000 below its recorded index.
        fake.trim_head(2100)
        beyond = await get_admin_logs(limit=10, before=first.next_cursor)
        assert beyond.logs == [] and beyond.has_more is False


@pytest.mark.asyncio
async def test_after_returns_only_newer(point_at):
    entries = [_entry(i, level="ERROR" if i % 2 else "INFO") for i in range(100)]
    async with FakeValkey(entries) as fake:
        point_at(fake.url())
        newest = await get_admin_logs(limit=10)
        fake.rpush(_entry(100), _entry(101, level="ERROR"), _entry(102))

        delta = await get_admin_logs(after=newest.logs[0].id)
        assert _seqs(delta) == [102, 101, 100]
        assert delta.gap is False and delta.has_more is False and delta.summary is None
        assert delta.scanned == 3

        errors_only = await get_admin_logs(after=newest.logs[0].id, level="ERROR")
        assert _seqs(errors_only) == [101]

        nothing = await get_admin_logs(after=delta.logs[0].id)
        assert nothing.logs == [] and nothing.gap is False


@pytest.mark.asyncio
async def test_after_gap(point_at):
    entries = [_entry(i) for i in range(6000)]
    async with FakeValkey(entries) as fake:
        point_at(fake.url())
        unknown = await get_admin_logs(after="0123456789abcdef")
        assert unknown.gap is True

        # A filter nothing matches, so only the budget stops the search.
        too_deep = await get_admin_logs(after=_sha(entries[0]), query="needle-not-present")
        assert too_deep.gap is True and too_deep.scanned == 5000

        # More arrived than one page holds: the client cannot prepend its way
        # across the hole, so it is told to reload.
        overflow = await get_admin_logs(after=_sha(entries[5700]), limit=50)
        assert overflow.gap is True
        assert len(overflow.logs) == 50

        within = await get_admin_logs(after=_sha(entries[5990]), limit=50)
        assert within.gap is False and _seqs(within) == list(range(5999, 5990, -1))


# --- R11: summary ------------------------------------------------------------


@pytest.mark.asyncio
async def test_summary_counts(point_at):
    old = [_entry(i, service="httpd", level="ERROR") for i in range(200)]
    recent = [_entry(1000 + i) for i in range(992)]
    recent += [
        _entry(5000, level="warning"),
        _entry(5001, level="WARNING"),
        _entry(5002, level="error"),
        _entry(5003, level="critical"),
        json.dumps({"file": "/var/log/httpd/access_log", "message": '1.1.1.1 - - [x] "GET / HTTP/1.1" 502 1', "seq": 5004}).encode(),
        json.dumps({"file": "/var/log/httpd/access_log", "message": '1.1.1.1 - - [x] "GET / HTTP/1.1" 404 1', "seq": 5005}).encode(),
        _entry(5006, service="alembic"),
        _entry(5007, _SYSTEMD_UNIT="hunter-worker.service", level="debug"),
    ]
    async with FakeValkey(old + recent) as fake:
        point_at(fake.url())
        response = await get_admin_logs(service="alembic", limit=5)
        newer = await get_admin_logs(after=response.logs[0].id)
        older = await get_admin_logs(before=(await get_admin_logs(limit=5)).next_cursor)

    assert response.summary_scanned == 1000
    assert [s.model_dump() for s in response.summary] == [
        {"service": "fastapi", "warnings": 2, "errors": 2},
        {"service": "httpd", "warnings": 1, "errors": 1},
    ]
    assert newer.summary is None and older.summary is None
    assert older.logs, "the before page is a real older page, not the newest one"


# --- R12: RESP client --------------------------------------------------------


@pytest.mark.asyncio
async def test_client_auth_select(point_at):
    async with FakeValkey([_entry(1)], password="p@ss", username="admin") as fake:
        point_at(fake.url("admin:p%40ss@", "/3"))
        ok = await get_admin_logs()
        assert ok.status == "connected"
        assert fake.commands[:2] == [("AUTH", "admin", "p@ss"), ("SELECT", "3")]
        assert fake.selected == 3

        point_at(fake.url("admin:wrong@"))
        assert (await get_admin_logs()).detail == DETAIL_AUTH

        point_at(fake.url())
        assert (await get_admin_logs()).detail == DETAIL_AUTH, "NOAUTH is a credentials problem too"

    async with FakeValkey([_entry(1)], password="pw") as fake:
        point_at(fake.url(":pw@", "/0"))
        assert (await get_admin_logs()).status == "connected"
        assert fake.commands[0] == ("AUTH", "pw")
        assert "SELECT" not in fake.names()

    async with FakeValkey([_entry(1)]) as fake:
        point_at(fake.url())
        assert (await get_admin_logs()).status == "connected"
        assert "AUTH" not in fake.names() and "SELECT" not in fake.names()


@pytest.mark.asyncio
async def test_client_tls_verifies_certificates(point_at, monkeypatch):
    seen = []

    async def _capture(host, port, **kwargs):
        seen.append((host, port, kwargs))
        raise ConnectionRefusedError

    monkeypatch.setattr(log_service.asyncio, "open_connection", _capture)
    point_at("rediss://:pw@cache.example.internal:6380/0")
    response = await get_admin_logs()
    assert response.detail == DETAIL_UNREACHABLE
    host, port, kwargs = seen[0]
    assert (host, port) == ("cache.example.internal", 6380)
    context = kwargs["ssl"]
    assert context.verify_mode.name == "CERT_REQUIRED" and context.check_hostname is True
    assert kwargs["server_hostname"] == "cache.example.internal"

    point_at("redis://127.0.0.1:6379/0")
    await get_admin_logs()
    assert seen[1][2]["ssl"] is None


@pytest.mark.asyncio
async def test_client_deadline_on_silent_server(point_at, monkeypatch):
    monkeypatch.setattr(log_service, "LOGS_REDIS_TIMEOUT_SECONDS", 0.3)
    async with FakeValkey([_entry(1)], silent=True) as fake:
        for url in (fake.url(), fake.url(":pw@")):
            point_at(url)
            started = time.monotonic()
            response = await get_admin_logs()
            assert response.status == "error" and response.detail == DETAIL_TIMEOUT
            assert time.monotonic() - started < 1.5

    # One deadline for the request, not one per read: each reply here takes
    # 0.1 s, well inside 0.3, but a scan needing five of them cannot finish.
    async with FakeValkey([_entry(i) for i in range(1000)], delay=0.1) as fake:
        point_at(fake.url())
        started = time.monotonic()
        response = await get_admin_logs(query="needle-not-present")
        assert response.detail == DETAIL_TIMEOUT
        assert time.monotonic() - started < 1.5


# --- R13: bounded buffer -----------------------------------------------------


async def _until(predicate, timeout: float = 2.0) -> None:
    deadline = time.monotonic() + timeout
    while not predicate():
        assert time.monotonic() < deadline, "condition never became true"
        await asyncio.sleep(0.01)


@pytest.mark.asyncio
async def test_trimmer_sends_ltrim(point_at, monkeypatch):
    monkeypatch.setattr(log_service, "LOGS_MAX_ENTRIES", 1000)
    monkeypatch.setattr(log_service, "LOGS_TRIM_INTERVAL_SECONDS", 0.01)
    async with FakeValkey([_entry(i) for i in range(1500)]) as fake:
        point_at(fake.url())
        task = asyncio.create_task(log_service.run_log_trimmer())
        try:
            await _until(lambda: fake.names().count("LTRIM") >= 2)
        finally:
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
    assert ("LTRIM", "logs:list", "-1000", "-1") in fake.commands
    # Under RPUSH the negative range keeps the newest.
    assert [json.loads(item)["seq"] for item in fake.items] == list(range(500, 1500))


@pytest.mark.asyncio
async def test_trimmer_warns_once_per_outage(monkeypatch, point_at):
    point_at("redis://127.0.0.1:6379/0")
    monkeypatch.setattr(log_service, "LOGS_TRIM_INTERVAL_SECONDS", 0.001)
    outcomes = iter([False] * 5 + [True] * 2 + [False] * 3)
    calls = []

    async def _trim_once():
        calls.append(1)
        if not next(outcomes, True):
            raise LogStoreError(DETAIL_UNREACHABLE)

    class _Recorder:
        def __init__(self):
            self.events = []

        def warning(self, event, **_):
            self.events.append(("warning", event))

        def info(self, event, **_):
            self.events.append(("info", event))

    recorder = _Recorder()
    monkeypatch.setattr(log_service, "trim_once", _trim_once)
    monkeypatch.setattr(log_service, "logger", recorder)
    task = asyncio.create_task(log_service.run_log_trimmer())
    try:
        await _until(lambda: len(calls) >= 12)
    finally:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    assert recorder.events == [
        ("warning", "log_trimmer_failed"),
        ("info", "log_trimmer_recovered"),
        ("warning", "log_trimmer_failed"),
        ("info", "log_trimmer_recovered"),
    ]


@pytest.mark.asyncio
async def test_trimmer_is_inert_when_off(point_at):
    point_at("off")
    await asyncio.wait_for(log_service.run_log_trimmer(), 1)


def test_lifespan_starts_log_trimmer():
    from server import main

    source = inspect.getsource(main.lifespan)
    assert 'log_service.run_log_trimmer(), name="log-trimmer"' in source
    assert "log_service.logs_configured()" in source
    # Inside the block that TESTING skips.
    assert source.index('os.getenv("TESTING"') < source.index('name="log-trimmer"')


def test_trim_settings_have_floors():
    env = {**os.environ, "LOGS_MAX_ENTRIES": "5", "LOGS_TRIM_INTERVAL_SECONDS": "1", "PYTHONPATH": str(REPO_ROOT)}
    env.pop("LOGS_REDIS_TIMEOUT_SECONDS", None)
    script = (
        "from server.config import settings as s;"
        "print('FLOORS', s.LOGS_MAX_ENTRIES, s.LOGS_TRIM_INTERVAL_SECONDS, s.LOGS_REDIS_TIMEOUT_SECONDS)"
    )
    out = subprocess.run([sys.executable, "-c", script], env=env, cwd=REPO_ROOT, capture_output=True, text=True, check=True)
    # Importing settings may log configuration warnings to stdout first.
    line = next(line for line in out.stdout.splitlines() if line.startswith("FLOORS "))
    assert line.split()[1:] == ["1000", "10", "2.0"]


# --- R15: Vector -------------------------------------------------------------


def test_vector_config():
    config = yaml.safe_load((REPO_ROOT / "deploy/vector/vector.yaml").read_text())
    sink = config["sinks"]["valkey"]
    assert sink["data_type"] == "list"
    assert sink["key"] == "logs:list"
    assert sink["list_option"]["method"] == "rpush"
    assert config["sources"]["journal"]["include_units"] == [
        "fastapi.service",
        "httpd.service",
        "hunter-worker.service",
    ]
    vrl = config["transforms"]["format_logs"]["source"]
    assert '._SYSTEMD_UNIT == "hunter-worker.service"' in vrl
    assert '.service = "worker"' in vrl
    guarded = "if !exists(.timestamp) { .timestamp = now() }"
    assert guarded in vrl
    assert ".timestamp = now()" not in vrl.replace(guarded, ""), "the source time must not be overwritten"
    assert not (REPO_ROOT / "deploy/fluent-bit").exists()
