"""Round 2 R16: `documents.extract_pdf_text` inflates each Flate stream to at
most `MAX_STREAM_BYTES` and drops one that would inflate further."""

import random
import zlib

from server.services.hunter import documents, render


def _pdf(*streams: bytes) -> bytes:
    body = b"".join(
        b"%d 0 obj\n<< /Length %d /Filter /FlateDecode >>\nstream\n%s\nendstream\nendobj\n" % (i + 1, len(s), s)
        for i, s in enumerate(streams)
    )
    return b"%PDF-1.4\n" + body + b"%%EOF\n"


def test_the_cap_matches_the_renderers():
    assert documents.MAX_STREAM_BYTES == render.MAX_STREAM_BYTES == 8 * 1024 * 1024


def test_a_stream_that_inflates_past_the_cap_is_dropped():
    # The bomb's own content would read as text if it were inflated in full.
    bomb = zlib.compress(b" " * (documents.MAX_STREAM_BYTES + 1024) + b"(Hidden) Tj", 9)
    text = zlib.compress(b"BT (Jane Doe) Tj ET")
    assert documents.extract_pdf_text(_pdf(text, bomb)) == "Jane Doe"


def test_a_bomb_spends_the_allowance_so_later_streams_are_not_inflated():
    # Inflating and discarding is charged too, so many bombs cannot add up.
    bomb = zlib.compress(b" " * (documents.MAX_STREAM_BYTES + 1024), 9)
    later = zlib.compress(b"BT (After) Tj ET")
    assert documents.extract_pdf_text(_pdf(bomb, bomb, later)) == ""


def test_a_stream_under_the_cap_still_reads():
    stream = zlib.compress(b"BT [(Senior) (Engineer)] TJ ET")
    assert documents.extract_pdf_text(_pdf(stream)) == "Senior Engineer"


def test_raw_deflate_and_uncompressed_streams_still_read():
    raw = zlib.compressobj(wbits=-zlib.MAX_WBITS)
    deflated = raw.compress(b"BT (Raw) Tj ET") + raw.flush()
    assert documents.extract_pdf_text(_pdf(deflated, b"BT (Plain) Tj ET")) == "Raw Plain"


def test_many_streams_share_one_inflation_allowance():
    # Each stream is under the per-stream cap; together they pass the file's allowance.
    third = documents.MAX_TOTAL_INFLATED_BYTES // 3 + 1024
    streams = [zlib.compress(b"BT (%s) Tj ET " % name + b" " * third, 9) for name in (b"First", b"Second", b"Third")]
    assert documents.extract_pdf_text(_pdf(*streams)) == "First Second"


def test_the_text_kept_is_capped():
    line = b"(" + b"x" * 1000 + b") Tj\n"
    stream = zlib.compress(b"BT\n" + line * (documents.MAX_TEXT_CHARS // 1000 + 50) + b"ET", 9)
    text = documents.extract_pdf_text(_pdf(stream))
    assert text.startswith("x" * 1000)
    assert documents.MAX_TEXT_CHARS - 1001 < len(text) <= documents.MAX_TEXT_CHARS


def _corrupt(size: int) -> bytes:
    # Inflates `size` bytes in full, then fails its checksum: the attempt raises late.
    good = zlib.compress(b" " * size, 9)
    return good[:-4] + bytes(b ^ 0xFF for b in good[-4:])


def test_an_attempt_that_fails_late_still_spends_the_allowance():
    # Each corrupt stream is tried in two zlib forms that each inflate about a
    # quarter of the allowance before failing; uncharged (the old code), the
    # text stream after three of them would still be read.
    quarter = documents.MAX_TOTAL_INFLATED_BYTES // 4
    later = zlib.compress(b"BT (After) Tj ET")
    corrupt = _corrupt(quarter)
    assert documents.extract_pdf_text(_pdf(corrupt, corrupt, corrupt, later)) == ""


def test_no_inflation_call_is_ever_unbounded(monkeypatch):
    real = zlib.decompressobj
    limits: list[int] = []

    class Spy:
        def __init__(self, wbits):
            self._inner = real(wbits)

        def decompress(self, data, max_length=0):
            limits.append(max_length)
            return self._inner.decompress(data, max_length)

        def __getattr__(self, name):
            return getattr(self._inner, name)

    monkeypatch.setattr(documents.zlib, "decompressobj", Spy)
    bomb = zlib.compress(b" " * (documents.MAX_STREAM_BYTES + 1024), 9)
    truncated = zlib.compress(b"BT (Cut) Tj ET " + b" " * 70_000, 9)[:-20]
    text = zlib.compress(b"BT (Jane Doe) Tj ET")
    documents.extract_pdf_text(_pdf(text, truncated, _corrupt(1 << 20), bomb, text))
    assert limits and min(limits) > 0
    assert max(limits) <= documents.INFLATE_CHUNK_BYTES


def test_a_stream_exactly_at_the_limit_is_kept():
    # zlib reads the trailer in the call that fills the last chunk, at every
    # compression level, so a stream of exactly `limit` bytes ends before the
    # cap check and is kept; one byte more is a stream past the cap.
    size = 3 * documents.INFLATE_CHUNK_BYTES
    for payload in (b"a" * size, random.Random(0).randbytes(size)):
        for level in (0, 1, 6, 9):
            for wbits in (zlib.MAX_WBITS, 32 + zlib.MAX_WBITS):
                inflated, spent, over = documents._inflate(zlib.compress(payload, level), wbits, size)
                assert (inflated, spent, over) == (payload, size, False), (level, wbits)
            raw = zlib.compressobj(level, wbits=-zlib.MAX_WBITS)
            deflated = raw.compress(payload) + raw.flush()
            assert documents._inflate(deflated, -zlib.MAX_WBITS, size) == (payload, size, False), (level, "raw")
    payload = b"a" * size
    inflated, spent, over = documents._inflate(zlib.compress(payload + b"a", 9), zlib.MAX_WBITS, size)
    assert inflated is None and over is True
