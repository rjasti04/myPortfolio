"""Unit tests for bedrock_service JSON extraction and truncated JSON repair."""

import pytest

from server.services.bedrock_service import extract_json


def test_extract_json_clean():
    data = extract_json('{"key": "value", "list": [1, 2, 3]}')
    assert data == {"key": "value", "list": [1, 2, 3]}


def test_extract_json_markdown_fences():
    text = """```json
{
  "summary": [{"text": "Hello world", "sources": ["s1"]}],
  "experience": []
}
```"""
    data = extract_json(text)
    assert data["summary"][0]["text"] == "Hello world"


def test_extract_json_truncated_unclosed_braces():
    # Model hit max_tokens and cut off before closing braces
    truncated = '{"summary": [{"text": "Hello", "sources": ["s1"]}], "experience": [{"ref": "e1", "bullets": [{"text": "Shipped pipeline"'
    data = extract_json(truncated)
    assert isinstance(data, dict)
    assert data["summary"][0]["text"] == "Hello"


def test_extract_json_truncated_with_trailing_comma():
    truncated = '{"name": "Alice", "skills": ["Python", "AWS"],'
    data = extract_json(truncated)
    assert data == {"name": "Alice", "skills": ["Python", "AWS"]}


def test_extract_json_mid_string_cutoff():
    truncated = '{"message": "Incomplete text that was cut off mid-str'
    data = extract_json(truncated)
    assert "Incomplete text" in data["message"]


def test_extract_json_non_json_raises():
    with pytest.raises(ValueError, match="the model's answer was not JSON"):
        extract_json("There is no json here at all.")


@pytest.mark.asyncio
async def test_stream_reader_threads_run_on_their_own_pool():
    """Each reader thread lives as long as the model's answer. On the loop's
    default executor (6 threads on a 2-vCPU host) a few streams starved every
    `asyncio.to_thread` call and the DNS lookups new DB and SMTP connections
    make. The pool is sized like the boto connection pool."""
    import threading

    from server.config.settings import CHAT_MAX_CONCURRENCY
    from server.services import bedrock_service as module

    names = []

    def _open():
        names.append(threading.current_thread().name)
        return iter(["a", "b"])

    items = [item async for item in module._iter_blocking_stream(_open)]

    assert items == ["a", "b"]
    assert names[0].startswith("bedrock-pump")
    assert module._PUMP_EXECUTOR._max_workers == max(10, CHAT_MAX_CONCURRENCY * 2)
