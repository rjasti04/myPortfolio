""".claude/hooks/plan-before-edit.py asks once whether a high-risk edit needs a plan.

From .claude/specs/2026-11-12-agent-config-modernization.md (R29). AGENTS.md §2
wants the intent and spec before the first edit of COMPLEX work, and the only hook
that checked ran after the last one. Every case runs the real script against a
throwaway repository. All of them exit 0: a reminder that could refuse an edit
would be switched off the first time it was wrong about one.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
HOOK = ROOT / ".claude/hooks/plan-before-edit.py"
GATE = ROOT / ".claude/hooks/workflow-gate.py"
HIGH_RISK = "server/auth/dependencies.py"


def sh(repo: Path, *args: str) -> None:
    subprocess.run(["git", *args], cwd=repo, capture_output=True, check=True)


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    r = tmp_path / "repo"
    r.mkdir()
    sh(r, "init", "-q")
    sh(r, "config", "user.email", "t@example.com")
    sh(r, "config", "user.name", "t")
    (r / "README.md").write_text("x\n", encoding="utf-8")
    sh(r, "add", "-A")
    sh(r, "commit", "-q", "-m", "base")
    run(r, GATE, {"hook_event_name": "SessionStart"})
    return r


def run(repo: Path, script: Path, payload: dict | str) -> subprocess.CompletedProcess:
    text = payload if isinstance(payload, str) else json.dumps(
        {"session_id": "s1", "cwd": str(repo), **payload})
    return subprocess.run([sys.executable, str(script)], input=text, capture_output=True, text=True,
                          env={**os.environ, "CLAUDE_PROJECT_DIR": str(repo)})


def edit(repo: Path, rel: str = HIGH_RISK, **fields) -> str:
    """The context the hook adds for an edit to `rel`; "" when it adds none."""
    result = run(repo, HOOK, {"hook_event_name": "PreToolUse", "tool_name": "Edit",
                              "tool_input": {"file_path": str(repo / rel)}, **fields})
    assert result.returncode == 0 and not result.stderr, "it may never cost an edit"
    if not result.stdout:
        return ""
    output = json.loads(result.stdout)["hookSpecificOutput"]
    assert output.keys() == {"hookEventName", "additionalContext"}, "no permission decision"
    assert output["hookEventName"] == "PreToolUse"
    return output["additionalContext"]


def test_the_first_high_risk_edit_is_reminded_once(repo):
    said = edit(repo)
    assert HIGH_RISK in said and "authentication/authorization" in said and "intent-planner" in said
    assert edit(repo) == ""
    assert edit(repo, "server/models/user.py") == "", "once a session, not once a file"


def test_another_session_is_reminded_again(repo):
    assert edit(repo)
    assert edit(repo, session_id="s2")


@pytest.mark.parametrize("rel", [
    "docs/API.md", "server/services/a.py", "frontend/js/chat.js", "tests/backend/test_a.py"])
def test_an_ordinary_path_says_nothing_and_spends_nothing(repo, rel):
    assert edit(repo, rel) == ""
    assert edit(repo), "the one reminder was used up by a path that needed none"


@pytest.mark.parametrize("plan", [".claude/intents/2026-01-01-x.md", ".claude/specs/2026-01-01-x.md"])
@pytest.mark.parametrize("committed", [False, True])
def test_a_plan_written_this_session_keeps_it_silent(repo, plan, committed):
    target = repo / plan
    target.parent.mkdir(parents=True)
    target.write_text("# plan\n", encoding="utf-8")
    if committed:
        sh(repo, "add", "-A")
        sh(repo, "commit", "-q", "-m", "plan")
    assert edit(repo) == ""


def test_a_subagent_is_not_reminded_and_does_not_spend_it(repo):
    """An implementer works to a brief; the reminder belongs to the session that wrote it."""
    assert edit(repo, agent_id="a1", agent_type="backend-implementer") == ""
    assert edit(repo)


def test_a_file_outside_the_repository_says_nothing(repo, tmp_path):
    assert edit(repo, "../elsewhere/server/auth/x.py") == ""


@pytest.mark.parametrize("payload", ["not json", "[]", "{}", '{"tool_input": null}', '{"tool_input": {"file_path": 3}}'])
def test_input_it_cannot_read_is_passed(repo, payload):
    result = run(repo, HOOK, payload)
    assert (result.returncode, result.stdout) == (0, "")


def test_outside_a_git_repository_it_is_silent(tmp_path):
    assert edit(tmp_path) == ""
