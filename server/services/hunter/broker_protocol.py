"""The wire format between the browser worker and the secrets broker (R51).

Standard library only: the worker imports this module and nothing else of the
API's (R48). A frame is a 4-byte big-endian length followed by that many bytes
of UTF-8 JSON, at most `MAX_FRAME_BYTES`. A request is `{id, op, args}`; a
reply is `{id, ok: true, result}` or `{id, ok: false, error: {code}}`.

Oversize, truncated or malformed input raises `FrameError`, and the reader's
answer to it is to close the connection - a peer that cannot frame a message
gets no second chance to try. An op outside `OPS` is not a framing error: it
is answered with `unknown_op`.
"""

import asyncio
import json
import struct
from typing import Any, Optional, Union

MAX_FRAME_BYTES = 262_144
READ_TIMEOUT_SECONDS = 10.0
HEADER = struct.Struct(">I")
MAX_ID_LENGTH = 64

# The closed set of operations (R52). Order is documentation only.
OPS = (
    "ping",
    "profile_fields",
    "resolve_fields",
    "report_needs_input",
    "pre_click",
    "complete_submission",
    "portal_credentials",
    "portal_account_created",
    "portal_account_verified",
    "portal_login_result",
    "mail_code",
    "portal_status_rows",
)

# `portal_status_rows` (R99): at most this many rows of MyGreenhouse's "My
# applications" list per call, each text within its limit (`bad_args` otherwise).
MAX_STATUS_ROWS = 100
MAX_STATUS_TEXT = 300
MAX_STATUS_URL = 2048
STATUS_ROW_KEYS = frozenset({"company", "title", "status", "url"})

# Error codes a reply may carry. `LEASE_INVALID`, `PAUSED` and `NOT_STAFF` mean
# the worker must stop the job at once (R52).
UNKNOWN_OP = "unknown_op"
BAD_ARGS = "bad_args"
LEASE_INVALID = "lease_invalid"
PAUSED = "paused"
NOT_STAFF = "not_staff"
CODE_HOST_MISMATCH = "code_host_mismatch"
# Workday (R70-R72): the page's origin is not the tenant's, the account may not be
# driven by the bot, or a login attempt was already spent and not yet reported.
ORIGIN_MISMATCH = "origin_mismatch"
BOT_ACCESS_DISABLED = "bot_access_disabled"
LOGIN_BLOCKED = "login_blocked"
NOT_AVAILABLE = "not_available"
INTERNAL_ERROR = "internal_error"
ERROR_CODES = frozenset({
    UNKNOWN_OP, BAD_ARGS, LEASE_INVALID, PAUSED, NOT_STAFF, CODE_HOST_MISMATCH, ORIGIN_MISMATCH,
    BOT_ACCESS_DISABLED, LOGIN_BLOCKED, NOT_AVAILABLE, INTERNAL_ERROR,
})
STOP_CODES = frozenset({LEASE_INVALID, PAUSED, NOT_STAFF})

RequestId = Union[str, int]


class FrameError(ValueError):
    """The bytes are not a valid frame. The connection is closed, not answered."""


def _reject_constant(name: str):
    raise FrameError(f"non-finite number {name}")


def encode_frame(message: dict[str, Any]) -> bytes:
    """The length header plus the JSON body. Refuses what would not decode."""
    if not isinstance(message, dict):
        raise FrameError("a frame carries a JSON object")
    try:
        body = json.dumps(message, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8")
    except (TypeError, ValueError) as exc:
        raise FrameError("message is not JSON-serialisable") from exc
    if not body or len(body) > MAX_FRAME_BYTES:
        raise FrameError("frame too large")
    return HEADER.pack(len(body)) + body


def frame_length(header: bytes) -> int:
    """The body length a 4-byte header announces, refused when out of range."""
    if len(header) != HEADER.size:
        raise FrameError("short header")
    (length,) = HEADER.unpack(header)
    if length == 0 or length > MAX_FRAME_BYTES:
        raise FrameError("frame length out of range")
    return length


def decode_body(body: bytes) -> dict[str, Any]:
    try:
        message = json.loads(body.decode("utf-8"), parse_constant=_reject_constant)
    except (UnicodeDecodeError, ValueError) as exc:
        raise FrameError("body is not UTF-8 JSON") from exc
    if not isinstance(message, dict):
        raise FrameError("a frame carries a JSON object")
    return message


class FrameDecoder:
    """Incremental decoding for a peer that delivers bytes in arbitrary pieces."""

    def __init__(self) -> None:
        self._buffer = bytearray()

    def feed(self, data: bytes) -> list[dict[str, Any]]:
        """Every complete message `data` finishes; a partial one is kept."""
        self._buffer += data
        messages = []
        while len(self._buffer) >= HEADER.size:
            length = frame_length(bytes(self._buffer[: HEADER.size]))
            end = HEADER.size + length
            if len(self._buffer) < end:
                break
            messages.append(decode_body(bytes(self._buffer[HEADER.size:end])))
            del self._buffer[:end]
        return messages

    @property
    def pending(self) -> int:
        return len(self._buffer)


async def read_frame(
    reader: asyncio.StreamReader, timeout: float = READ_TIMEOUT_SECONDS
) -> Optional[dict[str, Any]]:
    """One message, or None on a clean end of stream before a header.

    The timeout bounds the whole frame, header and body together, so a peer
    that trickles a byte at a time cannot hold the connection open.
    """

    async def _read() -> Optional[dict[str, Any]]:
        try:
            header = await reader.readexactly(HEADER.size)
        except asyncio.IncompleteReadError as exc:
            if not exc.partial:
                return None
            raise FrameError("truncated header") from exc
        length = frame_length(header)
        try:
            body = await reader.readexactly(length)
        except asyncio.IncompleteReadError as exc:
            raise FrameError("truncated body") from exc
        return decode_body(body)

    try:
        return await asyncio.wait_for(_read(), timeout)
    except asyncio.TimeoutError as exc:
        raise FrameError("read timed out") from exc


async def write_frame(writer: asyncio.StreamWriter, message: dict[str, Any]) -> None:
    writer.write(encode_frame(message))
    await writer.drain()


def _check_id(value: Any) -> RequestId:
    if isinstance(value, bool) or not isinstance(value, (str, int)):
        raise FrameError("id must be a string or an integer")
    if isinstance(value, str) and not (0 < len(value) <= MAX_ID_LENGTH):
        raise FrameError("id length out of range")
    return value


def request(request_id: RequestId, op: str, args: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    return {"id": _check_id(request_id), "op": op, "args": args or {}}


def reply_ok(request_id: RequestId, result: Any = None) -> dict[str, Any]:
    return {"id": request_id, "ok": True, "result": result}


def reply_error(request_id: Optional[RequestId], code: str) -> dict[str, Any]:
    return {"id": request_id, "ok": False, "error": {"code": code}}


def parse_request(message: dict[str, Any]) -> tuple[RequestId, str, dict[str, Any]]:
    """`(id, op, args)`. A malformed request is a `FrameError`; an op outside
    `OPS` is returned as-is, for the broker to answer `unknown_op`."""
    if set(message) - {"id", "op", "args"}:
        raise FrameError("unexpected request keys")
    request_id = _check_id(message.get("id"))
    op = message.get("op")
    if not isinstance(op, str) or not op or len(op) > 64:
        raise FrameError("op must be a non-empty string")
    args = message.get("args", {})
    if not isinstance(args, dict):
        raise FrameError("args must be an object")
    return request_id, op, args


def parse_reply(message: dict[str, Any]) -> tuple[RequestId, bool, Any]:
    """`(id, ok, result)` or `(id, False, code)`."""
    request_id = _check_id(message.get("id"))
    ok = message.get("ok")
    if ok is True:
        return request_id, True, message.get("result")
    if ok is False:
        error = message.get("error")
        code = error.get("code") if isinstance(error, dict) else None
        if not isinstance(code, str) or not code:
            raise FrameError("error reply without a code")
        return request_id, False, code
    raise FrameError("reply without ok")
