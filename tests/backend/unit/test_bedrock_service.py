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
