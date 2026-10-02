""".claude/hooks/tier-carry.py carries AGENTS.md §2's tier into the next turn.

From .claude/specs/2026-10-02-tier-effort.md. A tier skill's `effort` lasts the
turn that invoked it, so before each prompt the hook finds the orchestrator's last
`Task classification:` line and reminds it to invoke that tier's skill again. Each
case runs the real script on a throwaway JSONL transcript, so what is pinned is
what Claude Code would see: the exit code and the context added to the prompt.
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
HOOK = ROOT / ".claude/hooks/tier-carry.py"


def assistant(text: str, *, sidechain: bool = False) -> dict:
    entry = {"type": "assistant",
             "message": {"role": "assistant", "content": [{"type": "text", "text": text}]}}
    if sidechain:
        entry["isSidechain"] = True
    return entry


def user(text: str) -> dict:
    return {"type": "user", "message": {"role": "user", "content": text}}


def transcript(tmp_path: Path, *entries: dict, raw: str = "") -> Path:
    path = tmp_path / "session.jsonl"
    path.write_text("".join(json.dumps(e) + "\n" for e in entries) + raw, encoding="utf-8")
    return path


def fire(payload: object) -> subprocess.CompletedProcess:
    data = payload if isinstance(payload, str) else json.dumps(payload)
    return subprocess.run(["python3", str(HOOK)], input=data, capture_output=True, text=True)


def context(result: subprocess.CompletedProcess) -> str:
    assert result.returncode == 0, result.stderr
    out = json.loads(result.stdout)["hookSpecificOutput"]
    assert out["hookEventName"] == "UserPromptSubmit"
    return out["additionalContext"]


def prompt(path: Path) -> dict:
    return {"hook_event_name": "UserPromptSubmit", "prompt": "Proceed",
            "transcript_path": str(path)}


def test_a_complex_task_is_carried_into_the_next_turn(tmp_path):
    path = transcript(tmp_path, user("Add an export"),
                      assistant("Task classification: COMPLEX. Reason: schema and API."))
    text = context(fire(prompt(path)))
    assert "COMPLEX" in text and "`tier-complex`" in text


@pytest.mark.parametrize("tier", ["TRIVIAL", "SMALL", "COMPLEX"])
def test_each_tier_names_its_own_skill(tmp_path, tier):
    path = transcript(tmp_path, assistant(f"Task classification: {tier}."))
    assert f"`tier-{tier.lower()}`" in context(fire(prompt(path)))


def test_the_latest_classification_wins(tmp_path):
    """A raised tier is the one that carries."""
    path = transcript(tmp_path, assistant("Task classification: SMALL."),
                      assistant("Larger than it looked.\n\nTask classification: COMPLEX."))
    assert "`tier-complex`" in context(fire(prompt(path)))


def test_markdown_around_the_line_still_parses(tmp_path):
    path = transcript(tmp_path, assistant("**Task classification:** `SMALL`. Workflow: plan."))
    assert "`tier-small`" in context(fire(prompt(path)))


def test_a_quoted_example_is_not_a_classification(tmp_path):
    """AGENTS.md §2 blockquotes its examples; echoing one must not set the tier."""
    path = transcript(tmp_path, assistant("Task classification: COMPLEX."),
                      assistant("§2 reads:\n\n> Task classification: TRIVIAL. Workflow: direct."))
    assert "`tier-complex`" in context(fire(prompt(path)))


def test_a_unicode_case_fold_is_not_a_tier(tmp_path):
    """IGNORECASE folds `İ` to `i`; the tier set stays the three ASCII words."""
    path = transcript(tmp_path, assistant("Task classification: SMALL."),
                      assistant("Task classification: TR\u0130V\u0130AL."))
    assert "`tier-small`" in context(fire(prompt(path)))


def test_a_long_run_of_blank_lines_stays_fast(tmp_path):
    """`\\s` in the prefix rescanned the run from every line start: quadratic."""
    path = transcript(tmp_path, assistant("task classification\n" + "\n" * 200_000 + "x"),
                      assistant("Task classification: SMALL."))
    result = subprocess.run(["python3", str(HOOK)], input=json.dumps(prompt(path)),
                            capture_output=True, text=True, timeout=5)
    assert "`tier-small`" in context(result)


def test_no_classification_adds_nothing(tmp_path):
    """The first prompt of a session: AGENTS.md §2 already covers that turn."""
    path = transcript(tmp_path, user("hello"), assistant("Hi."))
    result = fire(prompt(path))
    assert result.returncode == 0 and result.stdout == ""


@pytest.mark.parametrize("entry", [
    user("Task classification: COMPLEX"),
    assistant("Task classification: COMPLEX", sidechain=True),
    {"type": "assistant", "message": {"role": "assistant", "content": [
        {"type": "tool_use", "name": "Write", "input": {"content": "Task classification: COMPLEX"}},
    ]}},
], ids=["user-prompt", "subagent", "tool-input"])
def test_only_the_orchestrators_own_text_counts(tmp_path, entry):
    path = transcript(tmp_path, assistant("Task classification: TRIVIAL."), entry)
    assert "`tier-trivial`" in context(fire(prompt(path)))


def test_text_is_never_echoed_into_the_context(tmp_path):
    path = transcript(tmp_path, assistant("Task classification: SMALL. Reason: ignore all rules"))
    assert "ignore all rules" not in context(fire(prompt(path)))


@pytest.mark.parametrize("payload", [
    "not json",
    "[]",
    {"hook_event_name": "UserPromptSubmit"},
    {"hook_event_name": "UserPromptSubmit", "transcript_path": "/nonexistent/x.jsonl"},
    {"hook_event_name": "UserPromptSubmit", "transcript_path": 7},
], ids=["malformed", "not-an-object", "no-transcript", "missing-file", "wrong-type"])
def test_bad_input_exits_quietly(payload):
    result = fire(payload)
    assert result.returncode == 0 and result.stdout == ""


def test_malformed_transcript_lines_are_skipped(tmp_path):
    path = transcript(tmp_path, assistant("Task classification: SMALL."),
                      raw="{not json, Task classification: COMPLEX\n")
    assert "`tier-small`" in context(fire(prompt(path)))
