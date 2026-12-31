""".claude/hooks/workflow-gate.py holds AGENTS.md §2's verification loop to state.

From .claude/specs/2026-10-01-task-orchestration.md (R13-R15). The hook records
the session's base at SessionStart, the verifier's verdict at SubagentStop, and
at Stop sends back - once - a turn whose high-risk or non-trivial changes have no
PASS for the current tree. It does the same, for the security-sensitive code
alone, when no security-reviewer has read it (2026-11-12-agent-config-modernization
R26, R27, R30). Each case runs the real script against a throwaway
git repository, so what is pinned is the behaviour Claude Code would see: the
exit code and the stderr returned to the model.
"""

from __future__ import annotations

import ast
import importlib.util
import json
import os
import re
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
    (".agents/hooks.json", "agent guardrails"),
    ("server/db/session.py", "database access"),
    ("server/config/settings.py", "server settings"),
    ("server/quant_worker/main.py", "Quant worker"),
    ("scripts/pr_autopilot/decide.py", "PR Autopilot"),
    (".claude/specs/2026-10-01-x.md", "intent/spec written"),
])
def test_high_risk_change_is_sent_back(repo, rel, reason):
    fire(repo, "SessionStart")
    write(repo, rel)
    result = stop(repo)
    assert result.returncode == 2, result.stderr
    assert reason in result.stderr and "verify" in result.stderr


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


def test_quant_plus_backend_code_is_sent_back(repo):
    fire(repo, "SessionStart")
    write(repo, "apps/quant/src/pages/A.tsx", lines=2)
    write(repo, "server/services/a.py", lines=2)
    result = stop(repo)
    assert result.returncode == 2 and "Quant frontend + backend code" in result.stderr
    # apps/quant/ is under apps/, but it is one cross-layer change, not also an app's.
    assert "app + backend code" not in result.stderr


def test_typescript_counts_as_code(repo):
    fire(repo, "SessionStart")
    write(repo, "apps/quant/src/pages/A.tsx", lines=20)
    write(repo, "apps/quant/src/lib/a.ts", lines=20)
    result = stop(repo)
    assert result.returncode == 2
    assert "40 changed lines" in result.stderr and "No test file changed" in result.stderr


@pytest.mark.parametrize("rel", [
    "tests/backend/test_a.py",
    "frontend/tests/a.test.js",
    "apps/quant/src/test/fixtures.ts",
    "apps/quant/src/pages/A.test.tsx",
    "apps/quant/src/lib/a.test.ts",
    "apps/quant/e2e/smoke.spec.ts",
    "apps/quant/e2e/helpers.ts",
])
def test_test_lines_do_not_count_as_code_churn_quant_included(repo, rel):
    fire(repo, "SessionStart")
    write(repo, rel, lines=200)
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
    for agent in ("frontend-reviewer", "security-reviewer"):
        result = fire(repo, "SubagentStop", agent_type=agent,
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


# --- a security review of the sensitive code (R27) ---------------------------


AUTH = "server/auth/dependencies.py"
UNREVIEWED = "No `security-reviewer` run has read"


def review(repo: Path, agent_id: str = "s1", during=None) -> subprocess.CompletedProcess:
    """A security-reviewer run, with `during` called while it is out."""
    fire(repo, "SubagentStart", agent_type="security-reviewer", agent_id=agent_id)
    if during:
        during()
    return fire(repo, "SubagentStop", agent_type="security-reviewer", agent_id=agent_id,
                last_assistant_message="No findings.")


def test_unreviewed_security_code_is_named(repo):
    fire(repo, "SessionStart")
    write(repo, AUTH)
    result = stop(repo)
    assert result.returncode == 2
    assert UNREVIEWED in result.stderr and AUTH in result.stderr


def test_a_pass_does_not_stand_in_for_a_security_review(repo):
    fire(repo, "SessionStart")
    write(repo, AUTH)
    verdict(repo, "PASS")
    result = stop(repo)
    assert result.returncode == 2 and UNREVIEWED in result.stderr
    assert "not independently verified" not in result.stderr
    assert stop(repo).returncode == 0  # said once for this state


def test_a_review_answers_the_reminder(repo):
    fire(repo, "SessionStart")
    write(repo, AUTH)
    assert review(repo).returncode == 0, "a review has no verdict line and needs none"
    verdict(repo, "PASS")
    assert stop(repo).returncode == 0


def test_a_review_does_not_stand_in_for_a_verdict(repo):
    fire(repo, "SessionStart")
    write(repo, AUTH)
    review(repo)
    result = stop(repo)
    assert result.returncode == 2
    assert UNREVIEWED not in result.stderr and "No verifier PASS" in result.stderr


def test_a_sensitive_edit_after_a_review_asks_again(repo):
    fire(repo, "SessionStart")
    write(repo, AUTH)
    review(repo)
    write(repo, AUTH, lines=2)
    assert UNREVIEWED in stop(repo).stderr


def test_an_unrelated_edit_after_a_review_does_not(repo):
    fire(repo, "SessionStart")
    write(repo, AUTH)
    review(repo)
    write(repo, "docs/API.md", lines=9)
    write(repo, "server/services/other.py", lines=9)
    verdict(repo, "PASS")
    assert stop(repo).returncode == 0


def test_committing_reviewed_code_keeps_its_review(repo):
    fire(repo, "SessionStart")
    write(repo, AUTH)
    review(repo)
    commit(repo)
    verdict(repo, "PASS")
    assert stop(repo).returncode == 0


def test_a_review_of_code_that_changed_under_it_is_not_recorded(repo):
    fire(repo, "SessionStart")
    write(repo, AUTH)
    result = review(repo, during=lambda: write(repo, AUTH, lines=2))
    assert result.returncode == 0 and "not recorded" in result.stderr
    assert UNREVIEWED in stop(repo).stderr


def test_a_review_survives_an_unrelated_edit_made_while_it_ran(repo):
    fire(repo, "SessionStart")
    write(repo, AUTH)
    assert "not recorded" not in review(repo, during=lambda: write(repo, "docs/API.md")).stderr
    verdict(repo, "PASS")
    assert stop(repo).returncode == 0


def test_ordinary_code_needs_no_security_review(repo):
    fire(repo, "SessionStart")
    write(repo, "server/services/a.py", lines=30)
    result = stop(repo)
    assert result.returncode == 2 and UNREVIEWED not in result.stderr


def test_a_long_list_of_sensitive_files_is_cut_short_in_the_review_reminder(repo):
    fire(repo, "SessionStart")
    for i in range(7):
        write(repo, f"server/auth/m{i}.py")
    assert "and 2 more" in stop(repo).stderr


def page(repo: Path, rel: str, policy: str | None, body: str) -> None:
    tag = "" if policy is None else (
        f'<meta\n  http-equiv="Content-Security-Policy"\n  content="{policy}"\n/>\n')
    path = repo / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"<head>\n{tag}</head>\n<body>{body}</body>\n", encoding="utf-8")


@pytest.mark.parametrize("rel", ["frontend/index.html", "apps/quant/index.html"])
def test_only_the_policy_text_of_a_page_asks_for_a_review(repo, rel):
    page(repo, rel, "default-src 'self'", "one")
    commit(repo)
    fire(repo, "SessionStart")
    page(repo, rel, "default-src 'self'", "two")
    assert stop(repo).returncode == 0
    page(repo, rel, "default-src *", "two")
    result = stop(repo)
    assert result.returncode == 2 and UNREVIEWED in result.stderr and rel in result.stderr
    review(repo)
    page(repo, rel, "default-src *", "three")
    assert stop(repo).returncode == 0


def test_removing_a_policy_asks_for_a_review(repo):
    page(repo, "frontend/privacy.html", "default-src 'self'", "one")
    commit(repo)
    fire(repo, "SessionStart")
    page(repo, "frontend/privacy.html", None, "one")
    assert UNREVIEWED in stop(repo).stderr


@pytest.mark.parametrize("label,off", [
    ("commented out", lambda text: text.replace("<meta", "<!-- <meta", 1).replace("/>", "/> -->", 1)),
    ("a script above it", lambda text: text.replace("<head>", '<head>\n<script src="x.js"></script>', 1)),
    ("moved into the body", lambda text: text.replace("<head>", "<head></head><body>", 1)),
])
def test_a_policy_switched_off_in_place_asks_for_a_review(repo, label, off):
    """Each leaves every character of the policy as it was, and the browser ignores it
    or runs something before it."""
    page(repo, "frontend/privacy.html", "default-src 'self'", "one")
    commit(repo)
    fire(repo, "SessionStart")
    target = repo / "frontend/privacy.html"
    before = target.read_text(encoding="utf-8")
    target.write_text(off(before), encoding="utf-8")
    assert "default-src 'self'" in off(before) != before
    assert UNREVIEWED in stop(repo).stderr, label


def test_a_page_with_no_policy_needs_no_review(repo):
    fire(repo, "SessionStart")
    page(repo, "frontend/plain.html", None, "a new page")
    assert stop(repo).returncode == 0


# --- the shared lists (R26) --------------------------------------------------


def load_risk_paths():
    spec = importlib.util.spec_from_file_location("_risk_paths", ROOT / ".claude/hooks/_risk_paths.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


RISK = load_risk_paths()


@pytest.mark.parametrize("entry", sorted({p for p, _label in RISK.HIGH_RISK} | set(RISK.SECURITY_SENSITIVE)))
def test_every_listed_path_exists(entry):
    """A renamed file would drop out of every gate without a word."""
    target = ROOT / entry
    assert target.is_dir() if entry.endswith("/") else target.is_file(), entry


def test_every_server_module_that_handles_keys_or_tokens_is_listed():
    """A list goes stale by omission. These libraries sign, encrypt, hash a password or
    make a token, so a module that imports one is security code whoever wrote it.

    Not `hashlib`: most modules that import it name content by its hash (a document, a
    posting, a dataset). The ones that hash a password or a token with it are listed by
    hand, and nothing finds a new one."""
    found = subprocess.run(
        ["git", "grep", "-lE", r"^\s*(import|from) (jwt|jose|bcrypt|argon2|passlib|pyotp|cryptography|hmac|secrets)\b",
         "--", "server"], cwd=ROOT, capture_output=True, text=True, check=True).stdout.splitlines()
    assert "server/auth/security.py" in found, "the search found nothing"
    assert [p for p in found if not RISK.is_security_sensitive(p)] == []


# The project's own functions over those libraries: what makes or checks a token, checks
# a password, a session or a step-up, or opens a stored credential.
CREDENTIAL_FUNCTIONS = {
    "active_target", "assert_session_access", "create_access_token", "create_email_verification_token",
    "create_magic_link_token", "create_password_reset_token", "create_pre_auth_token",
    "create_refresh_token", "current_secret", "fill_credential", "get_password_hash", "grant_step_up",
    "open_password", "portal_credentials", "require_session_access", "require_step_up", "run_bcrypt",
    "sealer_for", "sign_session", "spend_step_up", "token_matches", "verify_password", "verify_token",
    "with_step_up",
}


def names_in_code(tree: ast.AST) -> set[str]:
    """Names, attributes, parameters and imports, and a string that is nothing but a name:
    the worker asks its broker for credentials that way. Not comments or docstrings."""
    fields = (("id", ast.Name), ("attr", ast.Attribute), ("arg", ast.arg), ("name", ast.alias),
              ("value", ast.Constant))
    return {value for node in ast.walk(tree) for field, kind in fields
            if isinstance(node, kind) and isinstance(value := getattr(node, field), str)}


def test_every_server_module_that_uses_a_credential_is_listed():
    """The search above cannot see a module that reaches a secret through the project's own
    functions: three did, and none asked for a review."""
    modules = subprocess.run(["git", "ls-files", "--", "server/*.py"], cwd=ROOT, capture_output=True,
                             text=True, check=True).stdout.splitlines()
    trees = {rel: ast.parse((ROOT / rel).read_text(encoding="utf-8")) for rel in modules}
    defined = {node.name for tree in trees.values() for node in ast.walk(tree)
               if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))}
    assert CREDENTIAL_FUNCTIONS - defined == set(), "renamed or removed: nothing would look for it"
    assert [rel for rel, tree in trees.items()
            if not RISK.is_security_sensitive(rel) and names_in_code(tree) & CREDENTIAL_FUNCTIONS] == []


# What the SPA puts between outside text and the page, and the module each one lives in.
SANITISERS = {
    "DOMPurify": None, "marked": None,  # vendored: frontend/vendor/
    "escapeHTML": "frontend/js/utils.js", "highlightCode": "frontend/js/syntax-highlighter.js",
}
# `el()` builds App activity's admin panels, and writes every string through textContent. Its
# callers only pass text to it, so its own module is the one that has to be listed.
TEXT_HELPER = "frontend/js/admin-ui.js"


def sanitisers_named(source: str) -> set[str]:
    """The sanitisers a module's code calls, passes or imports. Not a line that is only a
    comment, nor a sentence on the page: "rows are marked as no reply"."""
    code = "\n".join(line for line in source.splitlines() if not line.lstrip().startswith(("//", "*", "/*")))
    # `{ escapeHTML as esc }`, whichever way it goes.
    renamed = set(re.findall(r"(\w+)\s+as\s", " ".join(re.findall(r"\b(?:im|ex)port\s*\{([^}]*)\}", code))))
    return {name for name in SANITISERS
            if name in renamed or re.search(rf"\b{name}\b\s*(?:\?\.|[.(,)}};\[\]])", code)}


def test_every_spa_module_that_sanitises_outside_text_is_listed():
    """`chat.js` puts a model's HTML on the page through DOMPurify, and a change to it asked
    for no review. A module that names a sanitiser holds outside text, so dropping the call
    is a hole. One that sets `innerHTML` and names none is not found here: most of those
    write fixed markup, and no list of paths can tell the rest apart."""
    modules = subprocess.run(["git", "ls-files", "--cached", "--others", "--exclude-standard", "--",
                              "frontend/js/*.js"], cwd=ROOT, capture_output=True, text=True,
                             check=True).stdout.splitlines()
    modules = [rel for rel in modules if (ROOT / rel).is_file()]
    named = {rel: sanitisers_named((ROOT / rel).read_text(encoding="utf-8")) for rel in modules}
    assert set().union(*named.values()) == set(SANITISERS), "renamed or removed: nothing would look for it"
    for name, home in SANITISERS.items():
        if home:
            assert f"export function {name}(" in (ROOT / home).read_text(encoding="utf-8"), name
    assert [rel for rel, names in named.items() if names and not RISK.is_security_sensitive(rel)] == []
    helper = (ROOT / TEXT_HELPER).read_text(encoding="utf-8")
    assert "export function el(" in helper and "node.textContent = text" in helper
    assert RISK.is_security_sensitive(TEXT_HELPER)


@pytest.mark.parametrize("source,expected", [
    ('import { escapeHTML } from "./utils.js";', {"escapeHTML"}),
    ("import {\n  highlightCode,\n} from './x.js';", {"highlightCode"}),
    ("rows.map(escapeHTML)", {"escapeHTML"}),
    ("import { el, escapeHTML as esc } from './utils.js';", {"escapeHTML"}),
    ("export { highlightCode as link };", {"highlightCode"}),
    ("DOMPurify?.sanitize(x) || [escapeHTML]", {"DOMPurify", "escapeHTML"}),
    ("DOMPurify['sanitize'](x)", {"DOMPurify"}),
    ("root.innerHTML = DOMPurify.sanitize(marked.parse(text));", {"DOMPurify", "marked"}),
    (" * no need for DOMPurify. or escapeHTML(x)", set()),
    ("// escapeHTML(x)", set()),
    ("unescapeHTML(x); el.dataset.marked_at", set()),
    ("hint: `An application is marked as no reply.`", set()),
])
def test_sanitisers_named_reads_code_and_not_comments(source, expected):
    assert sanitisers_named(source) == expected


def test_the_policy_reader_finds_every_page_that_has_one():
    """The regex against the real pages: a tag it missed would never ask for a review."""
    tracked = subprocess.run(["git", "ls-files", "--", "*.html"], cwd=ROOT, capture_output=True,
                             text=True, check=True).stdout.splitlines()
    for rel in (p for p in tracked if RISK.may_carry_policy(p)):
        text = (ROOT / rel).read_text(encoding="utf-8")
        assert bool(RISK.csp_policy(text)) == ("Content-Security-Policy" in text), rel
    index = RISK.csp_policy((ROOT / "frontend/index.html").read_text(encoding="utf-8"))
    assert "script-src" in index and "sha256-" in index


def test_every_kind_of_note_is_pruned(repo):
    fire(repo, "SessionStart")
    write(repo, AUTH)
    review(repo)
    verdict(repo, "PASS")
    fire(repo, "SubagentStart", agent_type="verifier", agent_id="left-behind")
    write(repo, AUTH, lines=2)
    stop(repo)
    state = repo / ".git/claude-workflow"
    (state / "planned-old").write_text("x\n", encoding="utf-8")
    (state / "antigravity-old").write_text("x\n", encoding="utf-8")
    notes = [p for p in state.rglob("*") if p.is_file()]
    assert len(notes) >= 7
    for note in notes:
        os.utime(note, (0, 0))
    fire(repo, "SessionStart", session_id="another")
    assert [p.name for p in state.rglob("*") if p.is_file()] == ["base-another"]
