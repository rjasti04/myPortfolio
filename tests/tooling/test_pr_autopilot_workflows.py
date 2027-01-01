"""The three PR Autopilot workflows, read as data.

These are the security properties the design rests on, checked statically so a
later edit cannot quietly drop one: no token permission unless a job declares
it, every action pinned, no expression spliced into a shell script, secrets
only behind the `pr-autopilot` environment, the Anthropic key in one step, no
pull request code where a write credential exists, and names that match what
the orchestrator parses. Spec R15-R17.
"""

from __future__ import annotations

import json
import re

import pytest
import yaml
from autopilot_support import ROOT
from pr_autopilot.config import LABEL, MERGE_LABEL
from pr_autopilot.github import AGENT_TITLE

WORKFLOWS = ROOT / ".github" / "workflows"
ORCHESTRATOR, WAKE, AGENT = "pr-autopilot.yml", "pr-autopilot-wake.yml", "pr-autopilot-agent.yml"
ALL = (ORCHESTRATOR, WAKE, AGENT)
PINNED = re.compile(r"^[\w.-]+/[\w.-]+(/[\w./-]+)?@[0-9a-f]{40}$")


def load(name: str) -> dict:
    data = yaml.safe_load((WORKFLOWS / name).read_text(encoding="utf-8"))
    data["on"] = data.pop(True, data.get("on"))  # YAML 1.1 reads a bare `on:` as True
    return data


def steps(workflow: dict):
    for job_id, job in workflow["jobs"].items():
        for step in job.get("steps", []):
            yield job_id, job, step


@pytest.mark.parametrize("name", ALL)
def test_token_permissions_start_empty(name):
    workflow = load(name)
    assert workflow["permissions"] == {}
    for job in workflow["jobs"].values():
        assert job.get("permissions", {}) != "write-all"


@pytest.mark.parametrize("name", ALL)
def test_actions_are_pinned_to_commit_shas(name):
    for _job_id, _job, step in steps(load(name)):
        if "uses" in step:
            assert PINNED.match(step["uses"]), step["uses"]


@pytest.mark.parametrize("name", ALL)
def test_no_expression_is_spliced_into_a_script(name):
    for _job_id, _job, step in steps(load(name)):
        assert "${{" not in step.get("run", ""), step.get("name")


@pytest.mark.parametrize("name", ALL)
def test_secrets_only_reach_environment_jobs(name):
    for job_id, job in load(name)["jobs"].items():
        text = json.dumps(job)
        if "secrets." in text:
            assert job.get("environment") in ("pr-autopilot", "pr-autopilot-agent"), job_id
        # The App key and the Anthropic key never share a job or an environment.
        if "AUTOPILOT_APP_PRIVATE_KEY" in text or "AUTOPILOT_TOKEN" in text:
            assert job["environment"] == "pr-autopilot" and "ANTHROPIC_API_KEY" not in text, job_id
        if "ANTHROPIC_API_KEY" in text:
            assert job["environment"] == "pr-autopilot-agent", job_id


def test_branch_code_cannot_seed_a_cache_a_release_restores():
    # The agent job runs a branch's code on main's cache scope: it saves no
    # cache, and the release build restores none.
    agent = load(AGENT)["jobs"]["agent"]
    for step in agent["steps"]:
        assert "cache" not in (step.get("with") or {}), step.get("name")
        assert not step.get("uses", "").startswith("actions/cache"), step.get("name")
    build = load("deploy.yml")["jobs"]["build"]
    for step in build["steps"]:
        assert "cache" not in (step.get("with") or {}), step.get("name")
        assert not step.get("uses", "").startswith("actions/cache"), step.get("name")


@pytest.mark.parametrize("name", ALL)
def test_checkouts_never_persist_credentials(name):
    for _job_id, _job, step in steps(load(name)):
        if step.get("uses", "").startswith("actions/checkout@"):
            assert step["with"]["persist-credentials"] is False


def test_orchestrator_runs_main_code_only():
    workflow = load(ORCHESTRATOR)
    assert set(workflow["on"]) == {"workflow_run", "issues", "push", "schedule", "workflow_dispatch"}
    for _job_id, _job, step in steps(workflow):
        if step.get("uses", "").startswith("actions/checkout@"):
            assert step["with"]["ref"] == "main"
            assert set(step["with"]["sparse-checkout"].split()) == {"scripts/pr_autopilot", ".github/pr-autopilot.json"}


def test_no_workflow_uses_pull_request_target():
    """GitHub blocks it in a public repository: each of its runs ended in `startup_failure`
    and woke nothing. It is also the event that hands a token to a stranger's pull request."""
    paths = sorted(WORKFLOWS.glob("*.y*ml"))
    assert len(paths) >= 6
    assert [p.name for p in paths if "pull_request_target" in load(p.name)["on"]] == []


def test_orchestrator_wakes_on_the_right_workflows():
    names = load(ORCHESTRATOR)["on"]["workflow_run"]["workflows"]
    assert names == [yaml.safe_load((WORKFLOWS / "ci.yml").read_text())["name"], load(WAKE)["name"]]


def test_only_the_merge_job_holds_a_write_credential():
    jobs = load(ORCHESTRATOR)["jobs"]
    assert "AUTOPILOT_APP_PRIVATE_KEY" not in json.dumps(jobs["reconcile"])
    assert "AUTOPILOT_APP_PRIVATE_KEY" in json.dumps(jobs["merge"])
    assert jobs["merge"]["environment"] == "pr-autopilot"
    assert jobs["merge"]["if"] == "needs.reconcile.outputs.privileged != ''"
    assert jobs["reconcile"]["permissions"]["contents"] == "read"


def test_reconciles_queue_and_are_never_cancelled():
    assert load(ORCHESTRATOR)["concurrency"] == {"group": "pr-autopilot", "cancel-in-progress": False}


def test_reconcile_skips_forks_and_unlabelled_pull_requests():
    condition = load(ORCHESTRATOR)["jobs"]["reconcile"]["if"]
    assert "head_repository.full_name == github.repository" in condition
    assert f"'{LABEL}'" in condition and "vars.PR_AUTOPILOT_MODE" in condition
    relay = load(WAKE)["jobs"]["wake"]["if"]
    assert "head.repo.full_name == github.repository" in relay and "base.ref == 'main'" in relay
    assert f"'{LABEL}'" in relay and "vars.PR_AUTOPILOT_MODE" in relay


def test_orchestrator_follows_only_a_wake_that_ran():
    """A Wake run is skipped for every pull request without the label."""
    condition = " ".join(load(ORCHESTRATOR)["jobs"]["reconcile"]["if"].split())
    assert ("(github.event.workflow_run.name != 'PR Autopilot Wake' "
            "|| github.event.workflow_run.conclusion == 'success')") in condition
    relayed = set(load(WAKE)["on"])
    assert relayed == set(re.findall(r"workflow_run\.event == '(\w+)'", condition))


def test_wake_relay_has_no_power():
    workflow = load(WAKE)
    assert workflow["permissions"] == {}
    text = (WORKFLOWS / WAKE).read_text()
    assert "secrets." not in text and "actions/checkout" not in text and "github.token" not in text
    assert set(workflow["on"]) == {"pull_request", "pull_request_review", "pull_request_review_comment"}
    # An unquoted " #" in a plain YAML scalar starts a comment and silently
    # truncates the command; the whole message must survive parsing.
    (step,) = workflow["jobs"]["wake"]["steps"]
    assert step["run"].strip().endswith("when this run completes.\"")


def test_wake_relay_covers_pull_request_events():
    """`unlabeled` no longer carries the label in the pull request, only in the event."""
    workflow = load(WAKE)
    assert workflow["on"]["pull_request"] == {
        "branches": ["main"],
        "types": ["labeled", "unlabeled", "synchronize", "reopened", "ready_for_review", "closed"],
    }
    condition = workflow["jobs"]["wake"]["if"]
    assert f"labels.*.name, '{LABEL}')" in condition and f"github.event.label.name == '{LABEL}'" in condition


def test_agent_job_is_read_only_and_holds_the_key_in_one_step():
    workflow = load(AGENT)
    agent = workflow["jobs"]["agent"]
    assert set(agent["permissions"].values()) == {"read"}
    assert "ANTHROPIC_API_KEY" not in json.dumps(workflow.get("env", {})) + json.dumps(agent.get("env", {}))
    holders = [s["name"] for s in agent["steps"] if "ANTHROPIC_API_KEY" in json.dumps(s.get("env", {}))]
    assert holders == ["Run the Agent"]
    token_holders = [s["name"] for s in agent["steps"] if "github.token" in json.dumps(s)]
    assert token_holders == ["Prepare the Dispatch"]
    assert "AUTOPILOT_APP_PRIVATE_KEY" not in json.dumps(agent) and "AUTOPILOT_TOKEN" not in json.dumps(agent)


def test_publish_job_runs_no_branch_code():
    publish = load(AGENT)["jobs"]["publish"]
    checkouts = [s for s in publish["steps"] if s.get("uses", "").startswith("actions/checkout@")]
    assert len(checkouts) == 1 and "ref" not in checkouts[0]["with"]  # the dispatch ref: main
    assert checkouts[0]["with"]["sparse-checkout"].split() == ["scripts/pr_autopilot", ".github/pr-autopilot.json"]
    assert not any("npm" in s.get("run", "") or "pip" in s.get("run", "") for s in publish["steps"])
    assert publish["environment"] == "pr-autopilot"


def test_agent_only_runs_dispatched_from_main_when_on():
    condition = load(AGENT)["jobs"]["agent"]["if"]
    assert "github.ref == 'refs/heads/main'" in condition and "vars.PR_AUTOPILOT_MODE == 'on'" in condition


def test_claude_code_install_is_pinned_and_verified():
    install = next(s for s in load(AGENT)["jobs"]["agent"]["steps"] if s["name"] == "Install Claude Code")
    assert re.fullmatch(r"\d+\.\d+\.\d+", install["env"]["CLAUDE_CODE_VERSION"])
    assert len(base64_chars := install["env"]["CLAUDE_CODE_SHA512"]) == 88 and base64_chars.endswith("==")
    assert "openssl dgst -sha512" in install["run"] and '!= "$CLAUDE_CODE_SHA512"' in install["run"]


@pytest.mark.parametrize("inputs, expected", [
    ({"mode": "remediate", "pr": "7", "issue": "", "attempt": "2", "head_sha": "a" * 40},
     ("remediate", "7", "", "2", "a" * 40)),
    ({"mode": "develop", "pr": "", "issue": "5", "attempt": "1", "head_sha": ""}, ("develop", "", "5", "1", "")),
])
def test_run_name_matches_the_orchestrator_parser(inputs, expected):
    template = load(AGENT)["run-name"]
    title = re.sub(r"\$\{\{\s*inputs\.(\w+)\s*\}\}", lambda m: inputs[m.group(1)], template)
    assert AGENT_TITLE.match(title).groups() == expected


def test_dispatch_inputs_cover_what_the_orchestrator_sends():
    declared = set(load(AGENT)["on"]["workflow_dispatch"]["inputs"])
    assert {"mode", "pr", "head_sha", "ci_run", "attempt", "issue", "task", "automerge"} == declared


def test_policy_names_match_ci():
    ci = yaml.safe_load((WORKFLOWS / "ci.yml").read_text())
    jobs = {job["name"].replace("${{ matrix.python-version }}", "3.11") for job in ci["jobs"].values()}
    ci_steps = {s["name"] for job in ci["jobs"].values() for s in job.get("steps", [])}
    policy = json.loads((ROOT / ".github" / "pr-autopilot.json").read_text())
    assert set(policy["required_checks"]) == jobs
    assert set(policy["checks"]) <= jobs
    assert set(policy["step_categories"]) <= ci_steps


def test_labels_named_in_workflows_match_the_config():
    text = (WORKFLOWS / ORCHESTRATOR).read_text() + (WORKFLOWS / WAKE).read_text()
    assert f"'{LABEL}'" in text
    assert MERGE_LABEL == "autopilot:merge"
