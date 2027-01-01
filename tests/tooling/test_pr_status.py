"""scripts/pr_status.py says whether a pull request's checks passed, and never guesses.

R15 of .claude/specs/2027-01-01-agent-config-trim.md. The real script runs in a throwaway
repository with a stand-in `gh` that answers from files and records what it was asked, so
nothing reaches GitHub. What matters is the exit code: an unfinished or unreadable answer
must not read as green.
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/pr_status.py"
SHA = "a" * 40
PULL = {"number": 7, "title": "feat: a thing", "state": "open", "draft": False, "merged": False,
        "mergeable_state": "clean", "head": {"ref": "claude/topic", "sha": SHA}, "base": {"ref": "main"}}

# Answers `gh api <path>` from answers.json and logs the whole command line.
GH = """#!{python}
import json, pathlib, sys
here = pathlib.Path(__file__).parent
with open(here / "gh.log", "a", encoding="utf-8") as log:
    log.write(" ".join(sys.argv[1:]) + "\\n")
answers = json.loads((here / "answers.json").read_text(encoding="utf-8"))
if sys.argv[2] not in answers:
    sys.exit("gh: Not Found (HTTP 404)")
print(json.dumps(answers[sys.argv[2]]))
"""


def run_of(name: str, conclusion: str | None = "success") -> dict:
    return {"name": name, "status": "completed" if conclusion else "in_progress", "conclusion": conclusion,
            "details_url": f"https://github.com/o/r/actions/runs/1/job/{name}"}


def flow_of(name: str, status: str = "completed", conclusion: str | None = "success", event: str = "pull_request") -> dict:
    return {"id": 1, "name": name, "workflow_id": name, "event": event, "status": status, "conclusion": conclusion,
            "html_url": "https://github.com/o/r/actions/runs/1"}


def checks_path(page: int = 1) -> str:
    return f"repos/o/r/commits/{SHA}/check-runs?per_page=100&page={page}"


FLOWS = f"repos/o/r/actions/runs?head_sha={SHA}&per_page=100&page=1"


@pytest.fixture
def ask(tmp_path):
    """Run the script for pull request 7 of o/r, or what `args` says, against `answers`."""
    repo, tools = tmp_path / "repo", tmp_path / "tools"
    repo.mkdir()
    tools.mkdir()
    for command in (["init", "-q", "-b", "claude/topic"], ["remote", "add", "origin", "https://github.com/o/r.git"]):
        subprocess.run(["git", *command], cwd=repo, check=True)
    (tools / "gh").write_text(GH.format(python=sys.executable), encoding="utf-8")
    (tools / "gh").chmod(0o755)

    def ask(answers: dict, *args: str) -> tuple[int, str, str, list[str]]:
        (tools / "answers.json").write_text(json.dumps(answers), encoding="utf-8")
        result = subprocess.run([sys.executable, str(SCRIPT), *(args or ("7",))], cwd=repo, text=True,
                                capture_output=True, env={"PATH": f"{tools}:/usr/bin:/bin", "HOME": str(tmp_path)})
        log = tools / "gh.log"
        return result.returncode, result.stdout, result.stderr, log.read_text().splitlines() if log.exists() else []

    return ask


def answers(*runs: dict, **pull: object) -> dict:
    return {"repos/o/r/pulls/7": PULL | pull, checks_path(): {"check_runs": list(runs)}, FLOWS: {"workflow_runs": [flow_of("CI")]}}


@pytest.mark.parametrize("runs,code,shown", [
    ([run_of("lint"), run_of("e2e", "skipped")], 0, "1 success, 1 skipped"),
    ([run_of("lint"), run_of("pytest", "failure")], 1, "failure: pytest  https://github.com/o/r/actions/runs/1/job/pytest"),
    ([run_of("lint"), run_of("pytest", "cancelled")], 1, "cancelled: pytest"),
    ([run_of("lint"), run_of("pytest", "timed_out")], 1, "timed_out: pytest"),
    ([run_of("lint"), run_of("pytest", None)], 3, "in_progress: pytest"),
    ([run_of("lint", "failure"), run_of("pytest", None)], 1, "1 not finished"),
    ([], 3, "none yet"),
], ids=["green", "failed", "cancelled", "timed out", "running", "failed while running", "no checks"])
def test_the_exit_code_follows_the_checks(ask, runs, code, shown):
    returned, out, _, _ = ask(answers(*runs))
    assert returned == code and shown in out
    assert out.startswith("#7 feat: a thing\nopen | claude/topic -> main | aaaaaaa | mergeable: clean\n")


@pytest.mark.parametrize("flows,code,shown", [
    ([flow_of("CI")], 0, "1 success"),
    ([flow_of("CI", "in_progress", None)], 3, "in_progress: CI"),
    ([flow_of("CI", "waiting", None)], 3, "waiting: CI"),
    ([flow_of("CI", conclusion="startup_failure")], 1, "startup_failure: workflow CI  https://github.com/o/r/actions/runs/1"),
    ([flow_of("CI", conclusion="action_required")], 1, "action_required: workflow CI"),
    ([flow_of("CI", conclusion="cancelled")], 1, "cancelled: workflow CI"),
    ([flow_of("CI"), flow_of("CI", conclusion="startup_failure")], 0, "1 success"),
    ([flow_of("Bot", conclusion="startup_failure", event="pull_request_target")], 0, "not a check of this code, startup_failure: workflow Bot"),
], ids=["finished", "a job still to come", "waiting", "did not start", "needs approval", "cancelled before any job", "replaced", "automation"])
def test_a_workflow_the_checks_do_not_show_is_not_green(ask, flows, code, shown):
    """Every check run so far passed: only the workflow run says that more is coming."""
    returned, out, _, _ = ask(answers(run_of("lint")) | {FLOWS: {"workflow_runs": flows}})
    assert returned == code and shown in out


def test_a_failure_on_the_second_page_is_found(ask):
    first = [run_of(f"job-{n}") for n in range(100)]
    pages = answers(*first) | {checks_path(2): {"check_runs": [run_of("last", "failure")]}}
    returned, out, _, _ = ask(pages)
    assert returned == 1 and "100 success, 1 failure" in out


def test_the_current_branch_names_the_pull_request(ask):
    found = answers(run_of("lint")) | {"repos/o/r/pulls?state=open&head=o:claude/topic": [{"number": 7}]}
    from_a_branch = ask(found | {}, "--")
    assert from_a_branch[0] == 0 and from_a_branch[1].startswith("#7 ")


@pytest.mark.parametrize("given,args,said", [
    ({}, ("7",), "Not Found"),
    ({"repos/o/r/pulls?state=open&head=o:claude/topic": []}, ("--",), "no open pull request for claude/topic"),
    ({"repos/o/r/pulls/7": PULL}, ("7",), "Not Found"),
    ({"repos/o/r/pulls/7": PULL, checks_path(): {"check_runs": [run_of("lint")]}}, ("7",), "Not Found"),
    ({"repos/o/r/pulls/7": PULL, checks_path(): {"check_runs": [run_of("lint")]}, FLOWS: {"workflow_runs": []}}, ("7",),
     "incomplete"),
    ({"repos/o/r/pulls/7": {"message": "moved"}}, ("7",), "not in the expected form"),
], ids=["no such pull request", "none for the branch", "checks unreadable", "workflows unreadable", "workflows incomplete", "another shape"])
def test_what_cannot_be_read_is_not_reported_as_green(ask, given, args, said):
    returned, out, err, _ = ask(given, *args)
    assert returned == 2 and out == "" and said in err


def test_it_only_reads(ask):
    """Every call is a plain `gh api <path>`: no method, field or input option."""
    _, _, _, calls = ask(answers(run_of("lint")))
    assert calls == ["api repos/o/r/pulls/7", f"api {checks_path()}", f"api {FLOWS}"]


def test_control_characters_in_a_title_do_not_reach_the_terminal(ask):
    _, out, _, _ = ask(answers(run_of("lint\x1b[2J"), title="fix\x1b]0;owned\x07\u202e\u2028", mergeable_state="\x9b2J"))
    assert out and not set(out) & set("\x1b\x07\u202e\u2028\x9b")


def test_control_characters_in_a_branch_do_not_reach_the_terminal(ask, tmp_path):
    """git allows them in a branch's name, and `gh pr checkout` takes a fork's."""
    subprocess.run(["git", "checkout", "-q", "-b", "fix\u202e\x9b2J"], cwd=tmp_path / "repo", check=True)
    path = "repos/o/r/pulls?state=open&head=o:fix%E2%80%AE%C2%9B2J"
    returned, _, err, _ = ask({path: []}, "--")
    assert returned == 2 and "no open pull request for fix" in err and not set(err) & set("\u202e\x9b")
