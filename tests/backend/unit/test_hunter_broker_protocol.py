"""R51: the broker's frame codec - 4-byte big-endian length plus UTF-8 JSON.

Shared by the API's broker and the worker, so a frame one side writes is a
frame the other reads, and anything oversize or malformed is a `FrameError`
(the connection is closed) rather than a reply.
"""

import asyncio
import struct

import pytest

from server.services.hunter import broker_protocol as bp
from server.services.hunter.broker_protocol import FrameDecoder, FrameError


def test_the_op_set_is_closed_and_r52():
    assert bp.OPS == (
        "ping", "profile_fields", "resolve_fields", "report_needs_input", "pre_click",
        "complete_submission", "portal_credentials", "portal_account_created", "portal_account_verified",
        "portal_login_result", "mail_code", "portal_status_rows",
    )
    assert bp.MAX_FRAME_BYTES == 262144
    assert bp.STOP_CODES == {"lease_invalid", "paused", "not_staff"} <= bp.ERROR_CODES
    assert bp.UNKNOWN_OP == "unknown_op"


def test_round_trip():
    message = bp.request("r1", "resolve_fields", {"fields": [{"ref": "f1", "label": "Café ☕"}]})
    frame = bp.encode_frame(message)
    assert struct.unpack(">I", frame[:4])[0] == len(frame) - 4
    assert FrameDecoder().feed(frame) == [message]
    assert bp.parse_request(message) == ("r1", "resolve_fields", {"fields": [{"ref": "f1", "label": "Café ☕"}]})
    assert bp.parse_reply(bp.reply_ok("r1", {"value": 1})) == ("r1", True, {"value": 1})
    assert bp.parse_reply(bp.reply_error(7, bp.LEASE_INVALID)) == (7, False, "lease_invalid")


def test_partial_reads_and_several_frames_in_one_chunk():
    frames = b"".join(bp.encode_frame(bp.request(i, "ping")) for i in range(3))
    decoder = FrameDecoder()
    out = []
    for byte in frames:
        out += decoder.feed(bytes([byte]))
    assert [m["id"] for m in out] == [0, 1, 2]
    assert decoder.pending == 0
    assert [m["id"] for m in FrameDecoder().feed(frames)] == [0, 1, 2]
    half = FrameDecoder()
    assert half.feed(frames[:6]) == [] and half.pending == 6


def test_oversize_is_refused_both_ways():
    with pytest.raises(FrameError):
        bp.encode_frame({"id": 1, "op": "ping", "args": {"x": "a" * bp.MAX_FRAME_BYTES}})
    with pytest.raises(FrameError):
        FrameDecoder().feed(struct.pack(">I", bp.MAX_FRAME_BYTES + 1))
    with pytest.raises(FrameError):
        FrameDecoder().feed(struct.pack(">I", 0))


@pytest.mark.parametrize("body", [
    b"\xff\xfe not utf-8",
    b"{not json",
    b"[1, 2]",
    b'"a string"',
    b'{"x": NaN}',
])
def test_malformed_bodies_are_refused(body):
    with pytest.raises(FrameError):
        FrameDecoder().feed(struct.pack(">I", len(body)) + body)


@pytest.mark.parametrize("message", [
    {"op": "ping", "args": {}},
    {"id": True, "op": "ping", "args": {}},
    {"id": "", "op": "ping", "args": {}},
    {"id": "x" * 65, "op": "ping", "args": {}},
    {"id": 1, "args": {}},
    {"id": 1, "op": "", "args": {}},
    {"id": 1, "op": "ping", "args": []},
    {"id": 1, "op": "ping", "args": {}, "extra": 1},
])
def test_malformed_requests_are_refused(message):
    with pytest.raises(FrameError):
        bp.parse_request(message)


def test_an_unknown_op_is_not_a_framing_error():
    request_id, op, _ = bp.parse_request({"id": 1, "op": "drop_tables", "args": {}})
    assert op not in bp.OPS
    assert bp.reply_error(request_id, bp.UNKNOWN_OP) == {"id": 1, "ok": False, "error": {"code": "unknown_op"}}


@pytest.mark.parametrize("reply", [{"id": 1}, {"id": 1, "ok": False}, {"id": 1, "ok": False, "error": {"code": ""}}])
def test_malformed_replies_are_refused(reply):
    with pytest.raises(FrameError):
        bp.parse_reply(reply)


def _reader(data: bytes, eof: bool = True) -> asyncio.StreamReader:
    reader = asyncio.StreamReader()
    reader.feed_data(data)
    if eof:
        reader.feed_eof()
    return reader


@pytest.mark.asyncio
async def test_read_frame_over_a_stream():
    frame = bp.encode_frame(bp.request("a", "ping"))
    reader = _reader(frame + frame)
    assert (await bp.read_frame(reader))["id"] == "a"
    assert (await bp.read_frame(reader))["id"] == "a"
    assert await bp.read_frame(reader) is None  # clean end of stream


@pytest.mark.asyncio
async def test_read_frame_refuses_truncation_and_a_slow_peer():
    frame = bp.encode_frame(bp.request("a", "ping"))
    with pytest.raises(FrameError):
        await bp.read_frame(_reader(frame[:2]))
    with pytest.raises(FrameError):
        await bp.read_frame(_reader(frame[:-1]))
    with pytest.raises(FrameError):
        await bp.read_frame(_reader(frame[:-1], eof=False), timeout=0.05)
