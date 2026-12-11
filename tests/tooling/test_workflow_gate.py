""".claude/hooks/workflow-gate.py holds AGENTS.md §2's verification loop to state.

From .claude/specs/2026-10-01-task-orchestration.md (R13-R15). The hook records
the session's base at SessionStart, the verifier's verdict at SubagentStop, and
at Stop sends back - once - a turn whose high-risk or non-trivial changes have no
PASS for the current tree. Each case runs the real script against a throwaway
git repository, so what is pinned is the behaviour Claude Code would see: the
exit code and the stderr returned to the model.
"""

from __future__ import annotations

import importlib.util
import json
import os
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
GATE = ROOT / ".claude/hooks/workflow-gate.py"
SESSION = "session-under-test"


def load_gate():
    spec = importlib.util.spec_from_file_location("workflow_gate", GATE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def sh(repo: Path, *args: str) -> str:
    out = subprocess.run(["git", *args], cwd=repo, capture_output=True, text=True, check=True)
    return out.stdout


def write(repo: Path, rel: str, lines: int = 1, tag: str = "x") -> None:
    path = repo / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join(f"{tag} = {i}\n" for i in range(lines)), encoding="utf-8")


def commit(repo: Path, message: str = "c") -> None:
    sh(repo, "add", "-A")
    sh(repo, "commit", "-q", "-m", message)


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    r = tmp_path / "repo"
    r.mkdir()
    sh(r, "init", "-q")
    sh(r, "config", "user.email", "t@example.com")
    sh(r, "config", "user.name", "t")
    write(r, "README.md")
    r.joinpath(".gitignore").write_text("dist/\n", encoding="utf-8")
    commit(r, "base")
    return r


def fire(repo: Path, event: str, **fields) -> subprocess.CompletedProcess:
    payload = {"hook_event_name": event, "session_id": SESSION, "cwd": str(repo), **fields}
    env = {**os.environ, "CLAUDE_PROJECT_DIR": str(repo)}
    return subprocess.run(["python3", str(GATE)], input=json.dumps(payload),
                          capture_output=True, text=True, env=env)


def stop(repo: Path, **fields) -> subprocess.CompletedProcess:
    return fire(repo, "Stop", **fields)


def verdict(repo: Path, status: str) -> subprocess.CompletedProcess:
    report = f"## Verification Report\n...\n\nFinal status: {status}"
    return fire(repo, "SubagentStop", agent_type="verifier", last_assistant_message=report)


# --- Stop: what counts as needing verification ------------------------------


def test_no_changes_ends_the_turn(repo):
    fire(repo, "SessionStart")
    assert stop(repo).returncode == 0


def test_trivial_code_edit_ends_the_turn(repo):
    fire(repo, "SessionStart")
    write(repo, "server/services/a.py", lines=3)
    assert stop(repo).returncode == 0


def test_docs_only_change_ends_the_turn(repo):
    fire(repo, "SessionStart")
    write(repo, "docs/API.md", lines=200)
    assert stop(repo).returncode == 0


@pytest.mark.parametrize("rel,reason", [
    ("server/models/user.py", "data model"),
    ("server/alembic/versions/0042_x.py", "schema migration"),
    ("server/auth/dependencies.py", "authentication/authorization"),
    (".github/workflows/ci.yml", "CI/CD"),
    (".claude/hooks/x.py", "agent guardrails"),
    (".claude/specs/2026-10-01-x.md", "intent/spec written"),
    (".claude/agents/verifier.md", "agent definitions"),
    ("server/hunter_worker/deploy/hunter-worker.service", "worker deployment"),
    ("server/quant_worker/deploy/quant-worker.service", "worker deployment"),
    (".containerignore", "worker deployment"),
    (".dockerignore", "worker deployment"),
    ("frontend/.htaccess", "CSP/security headers"),
])
def test_high_risk_change_is_sent_back(repo, rel, reason):
    fire(repo, "SessionStart")
    write(repo, rel)
    result = stop(repo)
    assert result.returncode == 2, result.stderr
    assert reason in result.stderr and "verify" in result.stderr


PAGE = """<!DOCTYPE html>
<html><head>
<meta http-equiv="Content-Security-Policy"
      content="default-src 'self'; script-src 'self'{extra}">
<title>{title}</title>
</head><body></body></html>
"""


def page(repo: Path, extra: str = "", title: str = "t") -> None:
    path = repo / "frontend/index.html"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(PAGE.format(extra=extra, title=title), encoding="utf-8")


def test_a_csp_change_is_sent_back(repo):
    page(repo)
    commit(repo, "page")
    fire(repo, "SessionStart")
    page(repo, extra=" https://cdn.example.invalid")
    result = stop(repo)
    assert result.returncode == 2 and "Content-Security-Policy" in result.stderr


def test_a_page_edit_that_leaves_the_csp_alone_is_not_high_risk(repo):
    page(repo)
    commit(repo, "page")
    fire(repo, "SessionStart")
    page(repo, title="a new title")
    assert stop(repo).returncode == 0


def test_a_new_page_with_a_csp_is_sent_back(repo):
    fire(repo, "SessionStart")
    page(repo)
    result = stop(repo)
    assert result.returncode == 2 and "Content-Security-Policy" in result.stderr


def test_frontend_plus_backend_code_is_sent_back(repo):
    fire(repo, "SessionStart")
    write(repo, "frontend/js/a.js", lines=2)
    write(repo, "server/services/a.py", lines=2)
    result = stop(repo)
    assert result.returncode == 2 and "frontend + backend code" in result.stderr


def test_non_trivial_code_without_tests_is_sent_back(repo):
    fire(repo, "SessionStart")
    write(repo, "server/services/a.py", lines=30)
    result = stop(repo)
    assert result.returncode == 2
    assert "30 changed lines" in result.stderr and "No test file changed" in result.stderr


def test_test_lines_do_not_count_as_code_churn(repo):
    fire(repo, "SessionStart")
    write(repo, "tests/backend/test_a.py", lines=200)
    write(repo, "frontend/tests/a.test.js", lines=200)
    assert stop(repo).returncode == 0


def test_committed_work_since_session_start_still_counts(repo):
    fire(repo, "SessionStart")
    write(repo, "server/models/user.py")
    commit(repo)
    result = stop(repo)
    assert result.returncode == 2 and "data model" in result.stderr


def test_work_committed_before_the_session_is_not_judged(repo):
    write(repo, "server/models/user.py")
    commit(repo, "earlier session")
    fire(repo, "SessionStart")
    assert stop(repo).returncode == 0


def test_high_risk_without_intent_or_spec_says_so(repo):
    fire(repo, "SessionStart")
    write(repo, "server/auth/dependencies.py")
    assert "No intent or spec" in stop(repo).stderr


# --- Stop: it cannot trap a session -----------------------------------------


def test_stop_hook_active_ends_the_turn(repo):
    fire(repo, "SessionStart")
    write(repo, "server/models/user.py")
    assert stop(repo, stop_hook_active=True).returncode == 0


def test_same_tree_is_raised_once(repo):
    fire(repo, "SessionStart")
    write(repo, "server/models/user.py")
    assert stop(repo).returncode == 2
    assert stop(repo).returncode == 0


def test_a_new_edit_is_raised_again(repo):
    fire(repo, "SessionStart")
    write(repo, "server/models/user.py")
    assert stop(repo).returncode == 2
    write(repo, "server/models/user.py", lines=2)
    assert stop(repo).returncode == 2


def test_outside_a_git_repository_ends_the_turn(tmp_path):
    result = stop(tmp_path)
    assert result.returncode == 0


def test_malformed_input_ends_the_turn(repo):
    result = subprocess.run(["python3", str(GATE)], input="not json",
                            capture_output=True, text=True)
    assert result.returncode == 0


def test_without_a_recorded_base_uncommitted_work_is_still_judged(repo):
    write(repo, "server/models/user.py")
    assert stop(repo).returncode == 2


# --- the verdict -------------------------------------------------------------


def test_pass_on_the_current_tree_ends_the_turn(repo):
    fire(repo, "SessionStart")
    write(repo, "server/models/user.py")
    assert verdict(repo, "PASS").returncode == 0
    assert stop(repo).returncode == 0


def test_an_edit_after_pass_voids_it(repo):
    fire(repo, "SessionStart")
    write(repo, "server/models/user.py")
    verdict(repo, "PASS")
    write(repo, "server/models/user.py", lines=2)
    result = stop(repo)
    assert result.returncode == 2 and "No verifier PASS" in result.stderr


def test_committing_a_verified_tree_keeps_its_pass(repo):
    fire(repo, "SessionStart")
    write(repo, "server/models/user.py")
    verdict(repo, "PASS")
    commit(repo)
    assert stop(repo).returncode == 0


def test_ignored_build_output_does_not_void_a_pass(repo):
    fire(repo, "SessionStart")
    write(repo, "server/models/user.py")
    verdict(repo, "PASS")
    write(repo, "dist/app.js", lines=50)
    assert stop(repo).returncode == 0


def test_fail_on_the_current_tree_says_fix_and_reverify(repo):
    fire(repo, "SessionStart")
    write(repo, "server/models/user.py")
    verdict(repo, "FAIL")
    result = stop(repo)
    assert result.returncode == 2 and "FAIL" in result.stderr and "verify again" in result.stderr


def test_a_fail_after_a_raised_none_is_raised_again(repo):
    fire(repo, "SessionStart")
    write(repo, "server/models/user.py")
    assert stop(repo).returncode == 2
    verdict(repo, "FAIL")
    assert stop(repo).returncode == 2


def test_gate_never_dirties_the_working_tree(repo):
    fire(repo, "SessionStart")
    write(repo, "server/models/user.py")
    verdict(repo, "PASS")
    stop(repo)
    assert sh(repo, "status", "--porcelain").split() == ["??", "server/"]


# --- SubagentStop ------------------------------------------------------------


def test_report_without_a_verdict_is_sent_back(repo):
    result = fire(repo, "SubagentStop", agent_type="verifier",
                  last_assistant_message="Everything looks good.")
    assert result.returncode == 2 and "Final status: PASS" in result.stderr


def test_report_without_a_verdict_is_sent_back_only_once(repo):
    result = fire(repo, "SubagentStop", agent_type="verifier", stop_hook_active=True,
                  last_assistant_message="Everything looks good.")
    assert result.returncode == 0


def test_other_agents_are_not_judged(repo):
    fire(repo, "SessionStart")
    write(repo, "server/models/user.py")
    result = fire(repo, "SubagentStop", agent_type="security-reviewer",
                  last_assistant_message="Final status: PASS")
    assert result.returncode == 0
    assert stop(repo).returncode == 2  # a reviewer's text is not a verdict


def test_verdict_is_read_from_the_transcript_when_the_payload_lacks_it(repo, tmp_path):
    fire(repo, "SessionStart")
    write(repo, "server/models/user.py")
    transcript = tmp_path / "agent.jsonl"
    entries = [
        {"type": "user", "message": {"role": "user", "content": "verify"}},
        {"type": "assistant", "message": {"role": "assistant", "content": [
            {"type": "tool_use", "name": "Bash"}]}},
        {"type": "assistant", "message": {"role": "assistant", "content": [
            {"type": "text", "text": "## Verification Report\n\nFinal status: PASS"}]}},
    ]
    transcript.write_text("\n".join(json.dumps(e) for e in entries) + "\n", encoding="utf-8")
    result = fire(repo, "SubagentStop", agent_type="verifier",
                  agent_transcript_path=str(transcript))
    assert result.returncode == 0
    assert stop(repo).returncode == 0


def write_transcript(path: Path, *blocks: dict) -> str:
    entries = [{"type": "user", "message": {"role": "user", "content": "verify"}}]
    entries += [{"type": "assistant", "message": {"role": "assistant", "content": [b]}}
                for b in blocks]
    path.write_text("\n".join(json.dumps(e) for e in entries) + "\n", encoding="utf-8")
    return str(path)


def test_verdict_in_a_handback_message_is_recorded(repo, tmp_path):
    """A background verifier hands its report back through a tool call, not as text.

    Found by running this hook on the change that introduced it: the report
    arrived as SubagentHandback input, the final text carried no verdict, and the
    PASS/FAIL was never recorded.
    """
    fire(repo, "SessionStart")
    write(repo, "server/models/user.py")
    transcript = write_transcript(
        tmp_path / "agent.jsonl",
        {"type": "tool_use", "name": "SubagentHandback",
         "input": {"message": "## Verification Report\n\nFinal status: PASS"}},
        {"type": "text", "text": "Report delivered."},
    )
    result = fire(repo, "SubagentStop", agent_type="verifier",
                  last_assistant_message="Report delivered.", agent_transcript_path=transcript)
    assert result.returncode == 0, result.stderr
    assert stop(repo).returncode == 0


def test_a_verdict_inside_another_tool_call_is_not_a_verdict(repo, tmp_path):
    fire(repo, "SessionStart")
    write(repo, "server/models/user.py")
    transcript = write_transcript(
        tmp_path / "agent.jsonl",
        {"type": "tool_use", "name": "Bash",
         "input": {"command": "grep -n 'Final status: PASS' .claude/agents/verifier.md"}},
    )
    result = fire(repo, "SubagentStop", agent_type="verifier",
                  last_assistant_message="", agent_transcript_path=transcript)
    assert result.returncode == 2
    assert stop(repo).returncode == 2


@pytest.mark.parametrize("text,expected", [
    ("Final status: PASS", "PASS"),
    ("**Final status:** FAIL", "FAIL"),
    ("> Final status: `PASS`", "PASS"),
    ("Final status: FAIL\n...\nFinal status: PASS", "PASS"),
    ("final status pending", None),
    ("Final status: PASSED-ish", None),
])
def test_verdict_parsing(text, expected):
    assert load_gate().parse_verdict(text) == expected


def test_verifier_md_verdict_lines_parse():
    """The lines verifier.md tells the agent to write are the ones the hook reads."""
    gate = load_gate()
    text = (ROOT / ".claude/agents/verifier.md").read_text(encoding="utf-8")
    assert "Final status: PASS" in text and "Final status: FAIL" in text
    assert gate.parse_verdict("Final status: PASS") == "PASS"
    assert gate.parse_verdict("Final status: FAIL") == "FAIL"


# --- a verdict belongs to the tree the verifier read (20261001-CS1) ---------


def start_verifier(repo: Path, agent_id: str = "v1") -> subprocess.CompletedProcess:
    return fire(repo, "SubagentStart", agent_type="verifier", agent_id=agent_id)


def verdict_from(repo: Path, status: str, agent_id: str = "v1") -> subprocess.CompletedProcess:
    report = f"## Verification Report\n...\n\nFinal status: {status}"
    return fire(repo, "SubagentStop", agent_type="verifier", agent_id=agent_id,
                last_assistant_message=report)


def test_a_pass_for_an_unchanged_tree_is_recorded(repo):
    fire(repo, "SessionStart")
    write(repo, "server/models/user.py")
    start_verifier(repo)
    assert verdict_from(repo, "PASS").returncode == 0
    assert stop(repo).returncode == 0


def test_a_pass_is_not_filed_under_a_tree_edited_while_the_verifier_ran(repo):
    fire(repo, "SessionStart")
    write(repo, "server/models/user.py")
    start_verifier(repo)
    write(repo, "server/models/user.py", lines=2)  # the orchestrator kept editing
    result = verdict_from(repo, "PASS")
    assert result.returncode == 0 and "not recorded" in result.stderr
    assert stop(repo).returncode == 2


def test_other_agents_record_no_start(repo):
    assert fire(repo, "SubagentStart", agent_type="frontend-reviewer", agent_id="r1").returncode == 0
    state = Path(sh(repo, "rev-parse", "--git-common-dir").strip())
    state = state if state.is_absolute() else repo / state
    assert not list((state / "claude-workflow").glob("started-*"))


# --- no recorded base (20261001-CS2) -----------------------------------------


def test_without_a_recorded_base_committed_branch_work_is_still_judged(repo):
    sh(repo, "branch", "-M", "main")
    sh(repo, "switch", "-q", "-c", "feature")
    write(repo, "server/models/user.py")
    commit(repo, "high-risk work, committed before any base was recorded")
    assert stop(repo).returncode == 2
