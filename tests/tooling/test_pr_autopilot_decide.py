"""The orchestrator's decisions (scripts/pr_autopilot/decide.py), state by state.

`decide_pr` and `decide_task` are pure functions of (facts, ledger, config,
time), so each lifecycle rule is pinned here without GitHub: which state a pull
request is in, which single action is due, and which actions must never be
taken twice. Spec: .claude/specs/2026-12-11-pr-autopilot.md (R1-R12).
"""

from __future__ import annotations

from datetime import datetime, timedelta

import pytest
from autopilot_support import (
    MAINTAINER,
    SHA_A,
    SHA_B,
    SHA_C,
    T0,
    agent_run,
    ci,
    failing,
    job,
    labelled,
    review,
    snapshot,
    task,
)
from pr_autopilot import config
from pr_autopilot.decide import decide_pr, decide_task, iso
from pr_autopilot.model import Check, LabelEvent, Ledger, State, allowed

CFG = config.load(None, {
    "required_checks": ["Backend Lint & Pytest (py3.11)"],
    "checks": {"Migrations & Schema Drift": {"remediate": False}},
    "merge": {"approval_required_paths": ["server/auth/**"]},
})
NETWORK_LOG = "npm error network request to https://registry.npmjs.org failed\nCould not resolve host: registry.npmjs.org"
FLAKY_LOG = "FAILED tests/backend/test_stream.py::test_tick - TimeoutError: timed out after 5s"


def at(minutes: float) -> str:
    return iso(datetime.fromisoformat(T0.replace("Z", "+00:00")) + timedelta(minutes=minutes))


def decide(snap, ledger=None, *, now=T0, mode="on", cfg=CFG):
    return decide_pr(snap, ledger, cfg, now, mode=mode)


def assert_history_allowed(ledger: Ledger) -> None:
    for entry in ledger.history:
        if entry["from"] is not None:
            assert allowed(State(entry["from"]), State(entry["to"])), entry


# ─── The state machine ──────────────────────────────────────────────────────


def test_states_are_the_requested_set():
    assert {s.value for s in State} == {
        "TASK_RECEIVED", "IMPLEMENTING", "LOCAL_VALIDATION", "PR_CREATED", "CI_RUNNING", "CI_FAILED", "DIAGNOSING",
        "REMEDIATING", "PUSHING_FIX", "CI_RETRYING", "CI_PASSED", "WAITING_FOR_REVIEW", "MERGING", "MERGED",
        "BLOCKED", "FAILED",
    }


def test_illegal_transition_is_refused():
    ledger = Ledger.new("pr", 7, T0)
    with pytest.raises(ValueError):
        ledger.transition(State.MERGING, "skipping the gate", T0)
    with pytest.raises(ValueError):
        ledger.transition(State.REMEDIATING, "skipping diagnosis", T0)


def test_every_scenario_transition_is_allowed():
    # Fail -> remediate -> the fix lands -> CI passes -> merge.
    first = decide(failing(snapshot(), ci(100, conclusion="failure"), job()))
    assert first.state == State.REMEDIATING
    fix = (f"fix(autopilot): repair mul\n\nAutopilot-Fixes-Sha: {SHA_A}\n")
    report = {"outcome": "fixed", "published": {"sha": SHA_B}, "root_cause": "mul added"}
    publishing = snapshot(agent_runs=[agent_run(900, status="in_progress", conclusion=None,
                                                current_job="Autopilot: Publish")])
    publishing = failing(publishing, ci(100, conclusion="failure"), job())
    second = decide(publishing, first.ledger, now=at(5))
    assert second.state == State.PUSHING_FIX
    moved = snapshot(head_sha=SHA_B, head_message=fix, ci_runs=[ci(101, sha=SHA_B, status="in_progress", conclusion=None)],
                     agent_runs=[agent_run(900, report=report)])
    third = decide(moved, second.ledger, now=at(8))
    assert third.state == State.CI_RUNNING
    assert third.ledger.remediations[0]["status"] == "fixed"
    green = snapshot(head_sha=SHA_B, head_message=fix, ci_runs=[ci(101, sha=SHA_B)], agent_runs=[agent_run(900, report=report)])
    fourth = decide(green, third.ledger, now=at(15))
    assert fourth.state == State.MERGING
    assert [a.kind for a in fourth.actions] == ["merge"]
    visited = [h["to"] for h in fourth.ledger.history]
    assert visited == ["PR_CREATED", "CI_FAILED", "DIAGNOSING", "REMEDIATING", "PUSHING_FIX", "CI_RUNNING",
                       "CI_PASSED", "MERGING"]
    assert_history_allowed(fourth.ledger)


# ─── CI is judged per commit ────────────────────────────────────────────────


def test_old_green_run_is_not_proof_for_new_head():
    snap = snapshot(head_sha=SHA_B, ci_runs=[ci(100, sha=SHA_A)])
    decision = decide(snap)
    assert decision.state == State.CI_RUNNING
    assert decision.actions == []
    assert "bbbbbbb" in decision.ledger.reason


def test_ci_that_never_starts_blocks():
    first = decide(snapshot(ci_runs=[]))
    assert first.state == State.CI_RUNNING
    late = decide(snapshot(ci_runs=[]), first.ledger, now=at(25))
    assert late.state == State.BLOCKED
    assert "never started" in late.ledger.reason


def test_latest_attempt_of_the_head_run_decides():
    snap = snapshot(ci_runs=[ci(100, conclusion="failure", attempt=1), ci(100, conclusion="success", attempt=2)])
    assert decide(snap).state == State.MERGING


# ─── Transient and flaky failures ───────────────────────────────────────────


def test_transient_failure_reruns_with_backoff():
    network = job("Frontend Lint & Tests", "Install Dependencies", NETWORK_LOG)
    first = decide(failing(snapshot(), ci(100, conclusion="failure", updated_at=T0), network))
    assert first.state == State.CI_RETRYING
    [rerun] = first.actions
    assert rerun.kind == "rerun" and not rerun.privileged
    assert rerun.params["delay"] == 60 and rerun.params["not_before"] == at(1)
    assert first.ledger.diagnoses[0]["jobs"][0]["category"] == "infrastructure_transient"
    again = decide(failing(snapshot(), ci(100, conclusion="failure", attempt=2, updated_at=at(3)), network),
                   first.ledger, now=at(3))
    [second] = again.actions
    assert second.params["delay"] == 120 and second.params["attempt"] == 2
    assert [r["delay"] for r in again.ledger.retries] == [60, 120]


def test_transient_budget_exhausted_blocks():
    network = job("Frontend Lint & Tests", "Install Dependencies", NETWORK_LOG)
    decision = decide(failing(snapshot(), ci(100, conclusion="failure", attempt=4), network))
    assert decision.state == State.BLOCKED
    assert decision.actions == []
    assert "persisted after 3 rerun(s)" in decision.ledger.reason


def test_flaky_gets_one_rerun_then_remediation():
    flaky = job(log=FLAKY_LOG)
    first = decide(failing(snapshot(), ci(100, conclusion="failure"), flaky))
    assert first.ledger.diagnoses[0]["jobs"][0]["category"] == "flaky_test"
    assert [a.kind for a in first.actions] == ["rerun"]
    second = decide(failing(snapshot(), ci(100, conclusion="failure", attempt=2), flaky), first.ledger, now=at(4))
    assert [a.kind for a in second.actions] == ["dispatch_remediation"]
    assert second.state == State.REMEDIATING


def test_rerun_request_is_not_repeated_while_waiting():
    network = job("Frontend Lint & Tests", "Install Dependencies", NETWORK_LOG)
    snap = failing(snapshot(), ci(100, conclusion="failure"), network)
    first = decide(snap)
    first.ledger.retries[0]["requested_at"] = at(1)
    waiting = decide(snap, first.ledger, now=at(2))
    assert waiting.actions == [] and waiting.state == State.CI_RETRYING


# ─── Deterministic failures and the remediation budget ─────────────────────


def test_deterministic_failure_dispatches_remediation_once():
    snap = failing(snapshot(), ci(100, conclusion="failure"), job())
    first = decide(snap)
    [dispatch] = first.actions
    assert dispatch.kind == "dispatch_remediation"
    assert dispatch.params == {"pr": 7, "head_sha": SHA_A, "ci_run": 100, "attempt": 1}
    assert first.ledger.remediations[0]["status"] == "dispatched"
    second = decide(snap, first.ledger, now=at(2))
    assert second.actions == []
    assert second.state == State.REMEDIATING
    assert len(second.ledger.remediations) == 1


def test_duplicate_event_is_idempotent():
    snap = failing(snapshot(), ci(100, conclusion="failure"), job())
    ledger = decide(snap).ledger
    for _ in range(3):
        again = decide(snap, ledger, now=at(1))
        assert again.actions == []
        assert again.ledger.history == ledger.history
        assert again.ledger.remediations == ledger.remediations


def test_quiet_reconcile_adds_no_history():
    waiting = snapshot(ci_runs=[ci(100)], labels={"autopilot"}, label_events=labelled("autopilot"))
    first = decide(waiting)
    assert first.state == State.WAITING_FOR_REVIEW
    second = decide(waiting, first.ledger, now=at(30))
    assert second.ledger.history == first.ledger.history


def _ledger_with_attempts(*statuses: str) -> Ledger:
    ledger = Ledger.new("pr", 7, T0)
    ledger.epoch = T0
    ledger.state = State.CI_RUNNING.value
    for i, status in enumerate(statuses, start=1):
        ledger.remediations.append({"attempt": i, "for_sha": f"{i:x}" * 40, "ci_run": i, "dispatched_at": T0,
                                    "status": status, "epoch": T0, "root_cause": f"cause {i}"})
    return ledger


def test_remediation_limit_blocks_with_report():
    ledger = _ledger_with_attempts("fixed", "validation_failed", "fixed")
    decision = decide(failing(snapshot(head_sha=SHA_C), ci(200, sha=SHA_C, conclusion="failure"), job()), ledger, now=at(1))
    assert decision.state == State.BLOCKED
    assert decision.actions == []
    assert "Remediation limit reached (3/3)" in decision.ledger.reason
    for i in (1, 2, 3):
        assert f"cause {i}" in decision.ledger.reason


def test_relabel_resets_budget():
    ledger = _ledger_with_attempts("fixed", "fixed", "fixed")
    events = [*labelled("autopilot:merge"), LabelEvent("autopilot", "labeled", MAINTAINER, at(10), True)]
    snap = failing(snapshot(head_sha=SHA_C, label_events=events), ci(200, sha=SHA_C, conclusion="failure"), job())
    decision = decide(snap, ledger, now=at(11))
    [dispatch] = decision.actions
    assert dispatch.params["attempt"] == 1
    assert decision.ledger.epoch == at(10)
    assert any("budget reset" in h["note"] for h in decision.ledger.history)


def test_final_outcome_for_a_commit_blocks():
    snap = failing(snapshot(), ci(100, conclusion="failure"), job())
    first = decide(snap)
    report = {"outcome": "not_code_fixable", "root_cause": "the lockfile is out of date"}
    done = failing(snapshot(agent_runs=[agent_run(900, report=report)]), ci(100, conclusion="failure"), job())
    second = decide(done, first.ledger, now=at(10))
    assert second.ledger.remediations[0]["status"] == "not_code_fixable"
    assert second.state == State.BLOCKED
    assert "lockfile" in second.ledger.reason
    assert second.actions == []


def test_lost_dispatch_is_redispatched_then_blocks():
    snap = failing(snapshot(), ci(100, conclusion="failure"), job())
    ledger = decide(snap).ledger
    now = 0
    for expected_attempt in (1, 1):
        now += 20
        retry = decide(snap, ledger, now=at(now))
        [dispatch] = retry.actions
        assert dispatch.params["attempt"] == expected_attempt
        ledger = retry.ledger
    final = decide(snap, ledger, now=at(now + 20))
    assert final.state == State.BLOCKED and "never started" in final.ledger.reason


# ─── Never auto-fixed ───────────────────────────────────────────────────────


def test_security_finding_blocks_without_remediation():
    leak = job("Secret Scan (gitleaks)", "Scan the Tree", "WRN leaks found: 1")
    decision = decide(failing(snapshot(), ci(100, conclusion="failure"), leak))
    assert decision.state == State.BLOCKED
    assert decision.actions == []
    assert decision.ledger.diagnoses[0]["jobs"][0]["category"] == "security_finding"
    assert "never suppressed" in decision.ledger.human[0]


def test_unremediable_check_blocks():
    drift = job("Migrations & Schema Drift", "Detect Model / Migration Drift", "New upgrade operations detected")
    decision = decide(failing(snapshot(), ci(100, conclusion="failure"), drift))
    assert decision.state == State.BLOCKED and decision.actions == []


def test_hold_label_suppresses_actions():
    events = [*labelled("autopilot", "autopilot:merge"), LabelEvent("autopilot:hold", "labeled", MAINTAINER, T0, True)]
    failed = decide(failing(snapshot(label_events=events), ci(100, conclusion="failure"), job()))
    assert failed.actions == [] and failed.state == State.BLOCKED and "On hold" in failed.ledger.reason
    ready = decide(snapshot(ci_runs=[ci(100)], label_events=events))
    assert ready.actions == [] and ready.state == State.BLOCKED


# ─── Opt-in and the pull request's own state ───────────────────────────────


def test_untrusted_opt_in_is_not_managed():
    snap = snapshot(label_events=labelled("autopilot", "autopilot:merge", actor="outsider", trusted=False))
    decision = decide(failing(snap, ci(100, conclusion="failure"), job()))
    assert decision.managed is False
    assert decision.actions == []
    assert decision.state == State.BLOCKED


def test_removed_then_untrusted_reapplied_label_does_not_count():
    events = [*labelled("autopilot"), LabelEvent("autopilot", "unlabeled", MAINTAINER, at(1), True),
              LabelEvent("autopilot", "labeled", "outsider", at(2), False)]
    assert decide(snapshot(label_events=events), now=at(3)).managed is False


def test_conflict_blocks():
    decision = decide(snapshot(mergeable=False, mergeable_state="dirty"))
    assert decision.state == State.BLOCKED
    assert "conflict" in decision.ledger.reason.lower()


def test_closed_pr_is_terminal():
    closed = decide(snapshot(state="closed"))
    assert closed.state == State.FAILED
    merged = decide(snapshot(state="closed", merged=True, merge_commit_sha="e" * 40))
    assert merged.state == State.MERGED
    again = decide(snapshot(state="closed", merged=True), merged.ledger, now=at(5))
    assert again.state == State.MERGED and again.actions == []


def test_retargeted_base_blocks():
    decision = decide(snapshot(base_ref="release"))
    assert decision.state == State.BLOCKED
    assert "release" in decision.ledger.reason


def test_fork_head_is_not_managed():
    decision = decide(snapshot(head_repo="someone/fork"))
    assert decision.state == State.BLOCKED and decision.managed is False


# ─── The merge gate ─────────────────────────────────────────────────────────


def test_merges_with_head_sha_and_method():
    decision = decide(snapshot(ci_runs=[ci(100)]))
    [merge] = decision.actions
    assert merge.kind == "merge" and merge.privileged
    assert merge.params == {"sha": SHA_A, "method": "squash"}
    assert decision.state == State.MERGING


@pytest.mark.parametrize("change, state, reason", [
    ({"labels": {"autopilot"}, "label_events": labelled("autopilot")}, State.WAITING_FOR_REVIEW, "autopilot:merge"),
    ({"label_events": [*labelled("autopilot"), *labelled("autopilot:merge", actor="outsider", trusted=False)]},
     State.WAITING_FOR_REVIEW, "autopilot:merge"),
    ({"reviews": [review("rev", "CHANGES_REQUESTED")]}, State.WAITING_FOR_REVIEW, "Changes requested"),
    ({"unresolved_threads": 2}, State.WAITING_FOR_REVIEW, "unresolved review thread"),
    ({"draft": True}, State.WAITING_FOR_REVIEW, "draft"),
    ({"checks": []}, State.BLOCKED, "never reported"),
    ({"checks": [Check("Backend Lint & Pytest (py3.11)", "completed", "success"), Check("Preview", "completed", "failure")]},
     State.BLOCKED, "Preview"),
    ({"checks": [Check("Backend Lint & Pytest (py3.11)", "completed", "success"), Check("Preview", "in_progress", None)]},
     State.CI_PASSED, "waiting for check"),
    ({"files": ["server/auth/jwt.py"]}, State.WAITING_FOR_REVIEW, "Needs 1 approval"),
    ({"files": ["server/auth/jwt.py"], "reviews": [review("author", "APPROVED", trusted=False)]},
     State.WAITING_FOR_REVIEW, "Needs 1 approval"),
    ({"task": {"requires_approval": True}}, State.WAITING_FOR_REVIEW, "flagged"),
    ({"mergeable": None}, State.CI_PASSED, "mergeability"),
])
def test_merge_gate_holds(change, state, reason):
    snap = snapshot(ci_runs=[ci(100)])
    for key, value in change.items():
        setattr(snap, key, value)
    decision = decide(snap)
    assert decision.actions == []
    assert decision.state == state
    assert reason in decision.ledger.reason


def test_merge_gate_ignores_the_autopilots_own_checks():
    checks = [Check("Backend Lint & Pytest (py3.11)", "completed", "success"), Check("Autopilot: Wake", "completed", "failure")]
    assert [a.kind for a in decide(snapshot(ci_runs=[ci(100)], checks=checks)).actions] == ["merge"]


def test_merge_gate_dismissal_or_later_approval_clears_changes_requested():
    reviews = [review("rev", "CHANGES_REQUESTED", at=T0), review("rev", "APPROVED", at=at(5))]
    assert [a.kind for a in decide(snapshot(ci_runs=[ci(100)], reviews=reviews)).actions] == ["merge"]


def test_merge_gate_updates_a_branch_that_is_behind_once():
    snap = snapshot(ci_runs=[ci(100)], behind_by=3)
    first = decide(snap)
    [update] = first.actions
    assert update.kind == "update_branch" and update.privileged
    assert update.params["expected_head_sha"] == SHA_A
    assert decide(snap, first.ledger, now=at(1)).actions == []


def test_failed_branch_update_blocks():
    snap = snapshot(ci_runs=[ci(100)], behind_by=3)
    ledger = decide(snap).ledger
    ledger.branch_updates[-1].update({"status": "failed", "error": "merge conflict"})
    decision = decide(snap, ledger, now=at(1))
    assert decision.state == State.BLOCKED and decision.actions == []


def test_approval_arrival_resumes_merge():
    snap = snapshot(ci_runs=[ci(100)], files=["server/auth/jwt.py"])
    waiting = decide(snap)
    assert waiting.state == State.WAITING_FOR_REVIEW
    snap.reviews = [review("rev", "APPROVED", at=at(10))]
    resumed = decide(snap, waiting.ledger, now=at(10))
    assert [a.kind for a in resumed.actions] == ["merge"]
    assert resumed.state == State.MERGING
    assert_history_allowed(resumed.ledger)


def test_refused_merge_stays_blocked_until_merge_label_is_reapplied():
    snap = snapshot(ci_runs=[ci(100)])
    ledger = decide(snap).ledger
    ledger.merge.update({"status": "refused", "error": "Required status check is expected", "at": at(1)})
    ledger.transition(State.BLOCKED, "refused", at(1))
    blocked = decide(snap, ledger, now=at(2))
    assert blocked.actions == [] and blocked.state == State.BLOCKED
    snap.label_events = [*labelled("autopilot"), LabelEvent("autopilot:merge", "labeled", MAINTAINER, at(3), True)]
    assert [a.kind for a in decide(snap, blocked.ledger, now=at(4)).actions] == ["merge"]


def test_observe_mode_plans_without_acting():
    decision = decide(failing(snapshot(), ci(100, conclusion="failure"), job()), mode="observe")
    assert decision.actions == []
    assert decision.ledger.planned and decision.ledger.planned[0]["action"] == "dispatch_remediation"
    assert decision.ledger.remediations == []


# ─── Development tasks ──────────────────────────────────────────────────────


def test_issue_intake_dispatches_once():
    first = decide_task(task(), None, CFG, T0)
    [dispatch] = first.actions
    assert dispatch.kind == "dispatch_develop"
    assert dispatch.params == {"issue": 5, "attempt": 1, "automerge": False}
    assert first.state == State.TASK_RECEIVED
    second = decide_task(task(), first.ledger, CFG, at(2))
    assert second.actions == [] and len(second.ledger.dispatches) == 1


def test_issue_intake_carries_a_trusted_merge_label():
    snap = task(labels={"autopilot", "autopilot:merge"}, label_events=labelled("autopilot", "autopilot:merge"))
    assert decide_task(snap, None, CFG, T0).actions[0].params["automerge"] is True


def test_issue_intake_refuses_untrusted_labeller():
    decision = decide_task(task(label_events=labelled("autopilot", actor="outsider", trusted=False)), None, CFG, T0)
    assert decision.actions == []
    assert decision.state == State.BLOCKED
    assert decision.managed is False


def test_task_states_follow_the_agent_run():
    ledger = decide_task(task(), None, CFG, T0).ledger
    running = {"mode": "develop", "pr": None, "issue": 5, "sha": "", "status": "in_progress", "conclusion": None,
               "created_at": at(1)}
    implementing = decide_task(task(agent_runs=[agent_run(950, **running)]), ledger, CFG, at(2))
    assert implementing.state == State.IMPLEMENTING
    validating_run = agent_run(950, **running)
    validating_run.current_step = "Validate the Change Locally"
    validating = decide_task(task(agent_runs=[validating_run]), implementing.ledger, CFG, at(20))
    assert validating.state == State.LOCAL_VALIDATION
    report = {"outcome": "implemented", "published": {"pr": 12, "sha": SHA_B}}
    done = agent_run(950, mode="develop", pr=None, issue=5, sha="", created_at=at(1), report=report)
    opened = decide_task(task(agent_runs=[done]), validating.ledger, CFG, at(30))
    assert opened.state == State.PR_CREATED
    assert [h["to"] for h in opened.ledger.history] == ["TASK_RECEIVED", "IMPLEMENTING", "LOCAL_VALIDATION", "PR_CREATED"]
    assert_history_allowed(opened.ledger)


def test_task_without_a_pull_request_fails_and_relabel_retries():
    ledger = decide_task(task(), None, CFG, T0).ledger
    report = {"outcome": "gave_up", "root_cause": "the task is ambiguous"}
    done = agent_run(950, mode="develop", pr=None, issue=5, sha="", created_at=at(1), report=report)
    failed = decide_task(task(agent_runs=[done]), ledger, CFG, at(30))
    assert failed.state == State.FAILED and "ambiguous" in failed.ledger.reason
    relabelled = task(agent_runs=[done], label_events=[LabelEvent("autopilot", "labeled", MAINTAINER, at(40), True)])
    retry = decide_task(relabelled, failed.ledger, CFG, at(41))
    assert [a.kind for a in retry.actions] == ["dispatch_develop"]
    assert retry.actions[0].params["attempt"] == 1
    assert_history_allowed(retry.ledger)


# ─── Who may steer it (security review: H3, M3, L4) ────────────────────────


def test_an_untrusted_authors_pull_request_is_never_remediated():
    snap = snapshot(author="dependabot[bot]", author_trusted=False)
    decision = decide(failing(snap, ci(100, conclusion="failure"), job()))
    assert decision.actions == [] and decision.state == State.BLOCKED
    assert "write access" in decision.ledger.reason and not decision.ledger.remediations


def test_an_untrusted_authors_green_pull_request_still_merges_through_the_gate():
    decision = decide(snapshot(author="dependabot[bot]", author_trusted=False, ci_runs=[ci(100)]))
    assert [a.kind for a in decision.actions] == ["merge"]


def test_a_task_from_an_untrusted_author_is_not_started():
    decision = decide_task(task(author="outsider", author_trusted=False), None, CFG, T0)
    assert decision.actions == [] and decision.state == State.BLOCKED
    assert "write access" in decision.ledger.reason


def test_a_label_the_item_no_longer_carries_does_not_count():
    # The events say autopilot:merge was applied, but it is not on the pull request now.
    decision = decide(snapshot(labels={"autopilot"}, ci_runs=[ci(100)]))
    assert decision.actions == [] and decision.state == State.WAITING_FOR_REVIEW


def test_a_hold_label_on_the_item_holds_whoever_applied_it():
    decision = decide(snapshot(labels={"autopilot", "autopilot:merge", "autopilot:hold"}, ci_runs=[ci(100)]))
    assert decision.actions == [] and decision.state == State.BLOCKED


def test_an_approval_of_an_older_commit_does_not_count_by_default():
    assert config.load(None).merge["require_approval_on_head"] is True
    cfg = config.load(None, {"required_checks": ["Backend Lint & Pytest (py3.11)"],
                             "merge": {"approval_required_paths": ["server/auth/**"]}})
    snap = snapshot(ci_runs=[ci(100)], files=["server/auth/jwt.py"], reviews=[review("rev", "APPROVED", sha=SHA_B)])
    decision = decide(snap, cfg=cfg)
    assert decision.actions == [] and "Needs 1 approval(s), has 0" in decision.ledger.reason
    again = decide(snapshot(ci_runs=[ci(100)], files=["server/auth/jwt.py"],
                            reviews=[review("rev", "APPROVED", sha=SHA_A)]), cfg=cfg)
    assert [a.kind for a in again.actions] == ["merge"]
