"""The orchestrator's decisions, as pure functions of (snapshot, ledger, config).

`decide_pr` and `decide_task` read no clock, network or environment: everything
they need is passed in, which is what makes the lifecycle testable state by
state and safe to re-run. They are level-triggered. Each call reconciles the
pull request's current facts against the ledger, so a lost, duplicated or
out-of-order event costs nothing: the next reconcile sees the same facts and
reaches the same decision, and every action carries a dedupe record in the
ledger so it is never taken twice.

Actions are returned, not performed. `execute.py` performs them, and only with
the credential each one needs.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta

from .classify import BLOCKING, RETRYABLE, Category, classify_job
from .config import HOLD_LABEL, LABEL, MERGE_LABEL, Config
from .model import (
    AgentRun,
    Ledger,
    LabelEvent,
    MAX_HISTORY,
    PRSnapshot,
    Review,
    Run,
    State,
    TaskSnapshot,
    run_key,
    short,
    trailers,
)

OK_CONCLUSIONS = {"success", "neutral", "skipped"}
BAD_CONCLUSIONS = {"failure", "cancelled", "timed_out", "action_required", "startup_failure", "stale"}
# Remediation outcomes that used up an attempt.
COUNTED = {"dispatched", "fixed", "validation_failed", "agent_error", "not_code_fixable",
           "guard_rejected", "no_change", "gave_up"}
# Outcomes after which another attempt on the same commit is pointless.
FINAL_FOR_SHA = {"not_code_fixable", "guard_rejected", "no_change", "gave_up"}
# Outcomes that may be followed by a fresh attempt on the same commit.
RETRY_FOR_SHA = {"validation_failed", "agent_error"}


@dataclass
class Action:
    kind: str  # rerun | dispatch_remediation | dispatch_develop | update_branch | merge
    params: dict
    privileged: bool = False

    def describe(self) -> str:
        p = self.params
        return {
            "rerun": lambda: f"rerun failed jobs of CI run {p['run_id']} (attempt {p['attempt']}) after {p['delay']}s",
            "dispatch_remediation": lambda: f"dispatch remediation attempt {p['attempt']} for {short(p['head_sha'])}",
            "dispatch_develop": lambda: f"dispatch the development agent for issue #{p['issue']} (attempt {p['attempt']})",
            "update_branch": lambda: f"update the branch with {p.get('base', 'main')} from {short(p['expected_head_sha'])}",
            "merge": lambda: f"{p['method']}-merge at {short(p['sha'])}",
        }[self.kind]()


@dataclass
class Decision:
    ledger: Ledger
    actions: list[Action] = field(default_factory=list)
    hops: list[tuple[str, str]] = field(default_factory=list)
    managed: bool = True

    @property
    def state(self) -> State:
        return self.ledger.current


def parse_time(value: str | None) -> datetime | None:
    if not value:
        return None
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def iso(value: datetime) -> str:
    return value.strftime("%Y-%m-%dT%H:%M:%SZ")


def _latest_trusted(events: list[LabelEvent], label: str, labels: set[str] | None = None) -> LabelEvent | None:
    """The label's current trusted application, or None if absent or untrusted.

    Only the latest event for the label matters: if it was removed, or last
    applied by someone without write access, the label does not count. When
    the item's current `labels` are given, the label must also be among them,
    so an event list cut short by paging cannot keep a removed label alive.
    """
    if labels is not None and label not in labels:
        return None
    mine = [e for e in events if e.label == label]
    if not mine:
        return None
    latest = max(mine, key=lambda e: e.at)
    return latest if latest.action == "labeled" and latest.trusted else None


def latest_reviews(reviews: list[Review]) -> dict[str, Review]:
    """Each trusted reviewer's standing verdict. A comment changes nothing; a dismissal clears it."""
    standing: dict[str, Review] = {}
    for review in sorted(reviews, key=lambda r: r.submitted_at):
        if not review.trusted:
            continue
        if review.state in ("APPROVED", "CHANGES_REQUESTED"):
            standing[review.user] = review
        elif review.state == "DISMISSED":
            standing.pop(review.user, None)
    return standing


def glob_match(path: str, pattern: str) -> bool:
    from .guard import glob_to_regex

    return glob_to_regex(pattern).fullmatch(path) is not None


class _Walk:
    """Records each hop so the audit trail shows the path a reconcile took."""

    def __init__(self, decision: Decision, now: str, observe: bool, hold: bool):
        self.d = decision
        self.now = now
        self.observe = observe
        self.hold = hold

    def go(self, state: State, note: str, human: list[str] | None = None) -> None:
        ledger = self.d.ledger
        if ledger.current != state:
            self.d.hops.append((ledger.state, state.value))
            ledger.transition(state, note, self.now)
        ledger.reason = note
        ledger.human = list(human or [])

    def act(self, action: Action, state: State, note: str) -> bool:
        """Take `action` (or plan it, in observe mode). False when on hold."""
        if self.hold:
            self.go(State.BLOCKED, f"On hold ({HOLD_LABEL}); the autopilot would {action.describe()}.",
                    [f"Remove the {HOLD_LABEL} label to let the autopilot continue."])
            return False
        if self.observe:
            self.d.ledger.plan(action.kind, action.describe(), self.now)
            self.go(state, f"observe mode: would {action.describe()}.")
            return False
        self.d.actions.append(action)
        self.go(state, note)
        return True


# ─── Pull requests ──────────────────────────────────────────────────────────


def _settle(decision: Decision, ledger: Ledger | None, now: str) -> Decision:
    """Drop a round trip that changed nothing, so a quiet reconcile adds no history.

    Every reconcile re-derives the state from the facts, so a pull request that is
    still waiting walks e.g. BLOCKED -> CI_PASSED -> BLOCKED. When the walk ends
    where it began and took no action, its transitions are noise; a changed reason
    is kept as one note.
    """
    if ledger is None or decision.actions or decision.ledger.state != ledger.state:
        return decision
    led = decision.ledger
    added = led.history[len(ledger.history):] if led.history[:len(ledger.history)] == ledger.history else []
    if not added:
        return decision
    notes = [h for h in added if h.get("from") == h.get("to")]
    led.history = ledger.history + notes
    if led.reason != ledger.reason:
        led.history.append({"at": now, "from": led.state, "to": led.state, "note": led.reason[:300]})
    led.history = led.history[-MAX_HISTORY:]
    decision.hops = []
    return decision


def decide_pr(snap: PRSnapshot, ledger: Ledger | None, cfg: Config, now: str, *, mode: str = "on") -> Decision:
    return _settle(_decide_pr(snap, ledger, cfg, now, mode=mode), ledger, now)


def _decide_pr(snap: PRSnapshot, ledger: Ledger | None, cfg: Config, now: str, *, mode: str) -> Decision:
    led = ledger.copy() if ledger else Ledger.new("pr", snap.number, now, branch=snap.head_ref,
                                                   task_id=(snap.task or {}).get("task_id") or f"pr-{snap.number}")
    if ledger is None and snap.task:
        _seed_task_history(led, snap.task)
    led.branch = snap.head_ref
    led.updated_at = now
    decision = Decision(led)
    hold = HOLD_LABEL in snap.labels or _latest_trusted(snap.label_events, HOLD_LABEL) is not None
    w = _Walk(decision, now, observe=(mode == "observe"), hold=hold)

    if led.current == State.MERGED:
        return decision
    if snap.merged:
        led.merge.update({"status": "merged", "sha": led.merge.get("sha") or snap.head_sha,
                          "merge_commit": snap.merge_commit_sha, "at": led.merge.get("at") or now})
        w.go(State.MERGED, f"Merged at {short(snap.merge_commit_sha) or '?'}.")
        return decision
    if snap.state != "open":
        w.go(State.FAILED, "Closed without merging.", [])
        return decision
    if led.current == State.FAILED:
        w.go(State.PR_CREATED, "Reopened.")

    opt_in = _latest_trusted(snap.label_events, LABEL, snap.labels)
    if opt_in is None:
        w.go(State.BLOCKED, f"The {LABEL} label was not applied by a user with write access, so the autopilot will not act.",
             [f"A maintainer must (re)apply the {LABEL} label."])
        decision.managed = False
        return decision
    if led.epoch is None or opt_in.at > led.epoch:
        if led.epoch is not None:
            led.history.append({"at": now, "from": led.state, "to": led.state,
                                "note": f"{LABEL} re-applied by {opt_in.actor}: remediation budget reset"})
        led.epoch = opt_in.at

    sha = snap.head_sha
    led.see_sha(sha, now)
    _sync_remediations(led, snap, cfg, now)

    if snap.head_repo != snap.repo:
        w.go(State.BLOCKED, "The head branch is in a fork; the autopilot only manages this repository's branches.")
        decision.managed = False
        return decision
    if snap.base_ref != cfg.base_branch:
        w.go(State.BLOCKED, f"The pull request targets {snap.base_ref}, not {cfg.base_branch}.",
             [f"Retarget it to {cfg.base_branch}, or remove the {LABEL} label."])
        return decision
    if snap.mergeable is False or snap.mergeable_state == "dirty":
        w.go(State.BLOCKED, f"Merge conflict with {cfg.base_branch} at {short(sha)}.",
             ["Resolve the conflict and push; the autopilot does not resolve conflicts."])
        return decision

    # A remediation in flight for this exact commit.
    current = [r for r in led.remediations if r["for_sha"] == sha and r.get("epoch") == led.epoch]
    if current and current[-1]["status"] == "dispatched":
        entry = current[-1]
        run = _agent_run(snap.agent_runs, "remediate", snap.number, entry)
        note = (f"Remediation attempt {entry['attempt']} is running for {short(sha)}"
                + (f" (agent run {run.id})." if run else " (waiting for the agent run to start)."))
        if led.current not in (State.REMEDIATING, State.PUSHING_FIX):
            # The ledger missed the dispatch's own write; walk the path it implies.
            if led.current not in (State.CI_FAILED, State.DIAGNOSING):
                w.go(State.CI_FAILED, f"CI run {entry['ci_run']} failed on {short(sha)}.")
            if led.current == State.CI_FAILED:
                w.go(State.DIAGNOSING, f"Diagnosed CI run {entry['ci_run']}.")
            w.go(State.REMEDIATING, note)
        if run and run.current_job.startswith("Autopilot: Publish"):
            w.go(State.PUSHING_FIX, f"Remediation attempt {entry['attempt']} is publishing its fix (agent run {run.id}).")
        elif led.current == State.REMEDIATING:
            w.go(State.REMEDIATING, note)
        return decision

    fix_for = trailers(snap.head_message).get("Autopilot-Fixes-Sha")
    if fix_for and led.current == State.REMEDIATING:
        w.go(State.PUSHING_FIX, f"Fix {short(sha)} pushed for {short(fix_for)}.")

    runs = sorted((r for r in snap.ci_runs if r.head_sha == sha and r.event == "pull_request"),
                  key=lambda r: (r.id, r.attempt))
    latest = runs[-1] if runs else None
    for run in runs:
        led.note_ci(sha, run, now)

    if latest is None:
        first_seen = parse_time(led.see_sha(sha, now)["first_seen"])
        waited = parse_time(now) - first_seen if first_seen else timedelta(0)
        if waited > timedelta(minutes=cfg.ci_start_timeout_minutes):
            w.go(State.BLOCKED, f"CI never started for {short(sha)} after {cfg.ci_start_timeout_minutes} minutes.",
                 ["Check that the CI workflow runs for this pull request (a push made with GITHUB_TOKEN starts no workflow)."])
        elif led.current != State.PUSHING_FIX:
            w.go(State.CI_RUNNING, f"Waiting for CI to start on {short(sha)}.")
        return decision

    if latest.status != "completed":
        retried = led.retry(run_key(latest.id, latest.attempt - 1)) if latest.attempt > 1 else None
        if retried and led.current in (State.CI_RETRYING, State.DIAGNOSING):
            w.go(State.CI_RETRYING, f"CI run {latest.id} rerunning (attempt {latest.attempt}) on {short(sha)}.")
        else:
            w.go(State.CI_RUNNING, f"CI run {latest.id} attempt {latest.attempt} is {latest.status} on {short(sha)}.")
        return decision

    if latest.conclusion in OK_CONCLUSIONS:
        return _gate(snap, led, cfg, now, w, latest)
    return _failure(snap, led, cfg, now, w, latest)


def _seed_task_history(led: Ledger, task: dict) -> None:
    """A pull request the Development Agent opened starts with its task's phases."""
    led.task_id = task.get("task_id") or led.task_id
    seeded = []
    previous = None
    for state, key in ((State.TASK_RECEIVED, "received_at"), (State.IMPLEMENTING, "implementing_at"),
                       (State.LOCAL_VALIDATION, "validation_at")):
        if task.get(key):
            seeded.append({"at": task[key], "from": previous, "to": state.value,
                           "note": f"agent run {task.get('agent_run', '?')}"})
            previous = state.value
    if seeded:
        led.history = seeded + [{**led.history[0], "from": previous}]


def _agent_run(runs: list[AgentRun], mode: str, number: int | None, entry: dict, *, issue: bool = False) -> AgentRun | None:
    """The agent run a dispatch record produced, matched on mode, target, attempt and commit."""
    # The attempt number restarts when the budget is reset, so a run from an
    # earlier epoch can share mode, target, attempt and commit: only runs created
    # after the dispatch (less two minutes for clock skew) can be its run.
    earliest = parse_time(entry["dispatched_at"]) - timedelta(minutes=2)
    matches = [
        r for r in runs
        if r.mode == mode and (r.issue if issue else r.pr) == number and r.attempt == entry["attempt"]
        and (issue or r.sha == entry["for_sha"])
        and (parse_time(r.created_at) or earliest) >= earliest
    ]
    return max(matches, key=lambda r: r.id) if matches else None


def _sync_remediations(led: Ledger, snap: PRSnapshot, cfg: Config, now: str) -> None:
    for entry in led.remediations:
        if entry["status"] != "dispatched":
            continue
        run = _agent_run(snap.agent_runs, "remediate", snap.number, entry)
        if run is None:
            dispatched = parse_time(entry["dispatched_at"])
            if dispatched and parse_time(now) - dispatched > timedelta(minutes=cfg.dispatch_timeout_minutes):
                entry["status"] = "dispatch_lost"
            continue
        entry["run_id"] = run.id
        entry["run_url"] = run.url
        if run.status != "completed":
            continue
        report = run.report or {}
        outcome = report.get("outcome")
        published = (report.get("published") or {}).get("sha")
        if outcome == "fixed" and published:
            entry["status"] = "fixed"
            entry["fix_sha"] = published
        elif outcome in COUNTED or outcome == "superseded":
            entry["status"] = outcome
        else:
            entry["status"] = "agent_error"
        entry["root_cause"] = (report.get("root_cause") or report.get("summary") or
                               f"agent run concluded {run.conclusion} without a report")[:600]
        entry["classification"] = report.get("classification", "")
        entry["files"] = list(report.get("files", []))[:30]
        entry["completed_at"] = now


def _gate(snap: PRSnapshot, led: Ledger, cfg: Config, now: str, w: _Walk, run: Run) -> Decision:
    decision = w.d
    sha = snap.head_sha
    if led.current == State.PUSHING_FIX:
        w.go(State.CI_RUNNING, f"CI started on fix {short(sha)}.")
    if led.current not in (State.WAITING_FOR_REVIEW, State.MERGING):
        w.go(State.CI_PASSED, f"CI run {run.id} attempt {run.attempt} passed on {short(sha)}.")

    prefix = cfg.ignored_check_prefix
    checks = {}
    for check in snap.checks:
        if not check.name.startswith(prefix):
            checks[check.name] = check
    missing = [n for n in cfg.required_checks if n not in checks]
    if missing:
        w.go(State.BLOCKED, f"Required check(s) never reported on {short(sha)}: {', '.join(missing)}.",
             ["Fix required_checks in .github/pr-autopilot.json, or find why CI skipped the job."])
        return decision
    failed = [n for n, c in checks.items() if c.status == "completed" and c.conclusion in BAD_CONCLUSIONS]
    if failed:
        w.go(State.BLOCKED, f"Check(s) failed on {short(sha)} outside the remediable CI run: {', '.join(sorted(failed))}.",
             ["Investigate the failing check; the autopilot only remediates the CI workflow."])
        return decision
    pending = [n for n, c in checks.items() if c.status != "completed"]
    if pending:
        w.go(State.CI_PASSED, f"CI passed on {short(sha)}; waiting for check(s): {', '.join(sorted(pending))}.")
        return decision

    merge = cfg.merge
    if snap.draft:
        w.go(State.WAITING_FOR_REVIEW, "CI is green, but the pull request is a draft.", ["Mark it ready for review."])
        return decision
    if snap.mergeable is None:
        w.go(State.CI_PASSED, "CI is green; GitHub is still computing mergeability.")
        return decision
    if merge["require_up_to_date"] and (snap.behind_by or 0) > 0:
        failed_update = next((u for u in led.in_epoch(led.branch_updates)
                              if u.get("status") == "failed" and u["from_sha"] == sha), None)
        if failed_update:
            w.go(State.BLOCKED, f"Updating the branch from {short(sha)} failed: {failed_update.get('error', '?')}",
                 [f"Update the branch with {cfg.base_branch} by hand and push."])
            return decision
        updates = [u for u in led.in_epoch(led.branch_updates) if u.get("status") != "failed"]
        if any(u["from_sha"] == sha for u in updates):
            w.go(State.CI_PASSED, f"Branch update from {short(sha)} requested; waiting for the new head.")
            return decision
        if len(updates) >= merge["max_branch_updates"]:
            w.go(State.BLOCKED, f"{cfg.base_branch} moved {len(updates)} times while this waited to merge.",
                 [f"Merge by hand, or re-apply the {LABEL} label to reset the counter."])
            return decision
        action = Action("update_branch", {"expected_head_sha": sha, "base": cfg.base_branch}, privileged=True)
        if w.act(action, State.CI_PASSED, f"{snap.behind_by} commit(s) behind {cfg.base_branch}: updating the branch so CI tests what will merge."):
            led.branch_updates.append({"at": now, "from_sha": sha, "epoch": led.epoch})
        return decision

    standing = latest_reviews(snap.reviews)
    requested = sorted(u for u, r in standing.items() if r.state == "CHANGES_REQUESTED")
    if requested:
        w.go(State.WAITING_FOR_REVIEW, f"Changes requested by {', '.join(requested)}.",
             ["Address the review, then ask the reviewer to approve or dismiss it."])
        return decision
    if merge["block_on_unresolved_threads"] and snap.unresolved_threads:
        w.go(State.WAITING_FOR_REVIEW, f"{snap.unresolved_threads} unresolved review thread(s).",
             ["Resolve the review threads."])
        return decision
    sensitive = sorted({f for f in snap.files for p in merge["approval_required_paths"] if glob_match(f, p)})
    flagged = bool((snap.task or {}).get("requires_approval"))
    needed = max(merge["required_approvals"], 1 if sensitive or flagged else 0)
    approvals = sorted(u for u, r in standing.items() if r.state == "APPROVED"
                       and (not merge["require_approval_on_head"] or r.commit_id == sha))
    if len(approvals) < needed:
        why = (f" ({len(sensitive)} file(s) on approval-required paths, e.g. {sensitive[0]})" if sensitive
               else " (the development agent's guard flagged its change for review)" if flagged else "")
        w.go(State.WAITING_FOR_REVIEW, f"Needs {needed} approval(s), has {len(approvals)}{why}.",
             ["A maintainer other than the author must approve; the autopilot never approves."])
        return decision
    if merge["require_merge_label"] and _latest_trusted(snap.label_events, MERGE_LABEL, snap.labels) is None:
        w.go(State.WAITING_FOR_REVIEW, f"All checks pass. Add the {MERGE_LABEL} label to authorise the merge.",
             [f"A maintainer applies {MERGE_LABEL} to authorise an automatic merge."])
        return decision
    if not merge["enabled"]:
        w.go(State.WAITING_FOR_REVIEW, "All gates pass, but automatic merge is disabled in config.", ["Merge by hand."])
        return decision

    prior = led.merge if led.merge.get("sha") == sha and led.merge.get("epoch") == led.epoch else {}
    if prior.get("status") in ("no_credential", "refused"):
        relabel = _latest_trusted(snap.label_events, MERGE_LABEL, snap.labels)
        if not (relabel and prior.get("at") and relabel.at > prior["at"]):
            w.go(State.BLOCKED, f"The merge of {short(sha)} was not possible ({prior['status']}): "
                                f"{prior.get('error') or 'no write credential is configured'}"[:600],
                 [f"Fix the cause, then re-apply {MERGE_LABEL} (or push a commit) to try again."])
            return decision

    action = Action("merge", {"sha": sha, "method": merge["method"]}, privileged=True)
    if w.act(action, State.MERGING, f"All gates passed on {short(sha)}."):
        led.merge = {"status": "merging", "sha": sha, "method": merge["method"], "at": now, "epoch": led.epoch}
    return decision


def _failure(snap: PRSnapshot, led: Ledger, cfg: Config, now: str, w: _Walk, run: Run) -> Decision:
    decision = w.d
    sha = snap.head_sha
    key = run_key(run.id, run.attempt)
    if led.current == State.PUSHING_FIX:
        w.go(State.CI_RUNNING, f"CI ran on fix {short(sha)}.")
    w.go(State.CI_FAILED, f"CI run {run.id} attempt {run.attempt} concluded {run.conclusion} on {short(sha)}.")
    w.go(State.DIAGNOSING, f"Diagnosing CI run {key}.")

    diag = led.diagnosis(key)
    if diag is None:
        jobs = snap.failed_jobs.get(key)
        if jobs:
            found = [classify_job(j.name, j.step, j.conclusion, j.log, step_categories=cfg.step_categories,
                                  app_paths=cfg.app_paths) for j in jobs]
        else:
            found = [classify_job("(unknown job)", "", run.conclusion or "failure", "")]
        diag = {"key": key, "run": run.id, "attempt": run.attempt, "sha": sha, "at": now,
                "url": run.url, "jobs": [d.to_dict() for d in found]}
        led.diagnoses.append(diag)
    categories = [Category(j["category"]) for j in diag["jobs"]]

    blocking = [j for j in diag["jobs"] if Category(j["category"]) in BLOCKING or not cfg.remediable(j["job"])]
    if blocking:
        what = "; ".join(f"{j['job']} / {j['step'] or '?'} ({j['category']})" for j in blocking)
        diag["decision"] = "blocked"
        security = any(Category(j["category"]) in BLOCKING for j in blocking)
        w.go(State.BLOCKED, f"{'Security finding' if security else 'Failure the autopilot may not fix'}: {what}.",
             ["A security finding is never suppressed or auto-fixed: resolve it by hand." if security
              else "This check is not remediable by policy (checks[...].remediate is false): fix it by hand."])
        return decision

    # A possibly-flaky test gets one rerun; failing again makes it deterministic.
    if all(c in RETRYABLE for c in categories):
        flaky_again = Category.FLAKY in categories and run.attempt >= 2
        if not flaky_again:
            used = run.attempt - 1
            limit = cfg.max_transient_retries if Category.INFRA in categories else min(1, cfg.max_transient_retries)
            if used >= limit:
                diag["decision"] = "blocked"
                w.go(State.BLOCKED, f"Transient failure persisted after {used} rerun(s) of CI run {run.id}.",
                     ["Check GitHub status and the registries, then rerun CI by hand."])
                return decision
            existing = led.retry(key)
            if existing and existing.get("errors", 0) >= 3:
                diag["decision"] = "blocked"
                w.go(State.BLOCKED, f"GitHub refused to rerun CI run {run.id} {existing['errors']} times.",
                     ["Rerun the CI workflow by hand."])
                return decision
            if existing and existing.get("requested_at"):
                requested = parse_time(existing["requested_at"])
                if requested and parse_time(now) - requested <= timedelta(minutes=cfg.dispatch_timeout_minutes):
                    w.go(State.CI_RETRYING, f"Rerun of CI run {run.id} requested at {existing['requested_at']}; waiting for it.")
                    return decision
                existing["requested_at"] = None  # GitHub never started it: ask again
            delay = cfg.backoff_seconds(run.attempt)
            completed = parse_time(run.updated_at) or parse_time(now)
            not_before = iso(completed + timedelta(seconds=delay))
            diag["decision"] = f"rerun after {delay}s"
            action = Action("rerun", {"run_id": run.id, "attempt": run.attempt, "delay": delay, "not_before": not_before})
            if w.act(action, State.CI_RETRYING, f"Transient failure ({', '.join(sorted({c.value for c in categories}))}): rerun {run.attempt} of {limit} after {delay}s backoff."):
                if existing is None:
                    led.retries.append({"key": key, "run": run.id, "attempt": run.attempt, "delay": delay,
                                        "not_before": not_before, "requested_at": None, "epoch": led.epoch})
            return decision
        diag["note"] = "flaky test failed again on rerun: treated as deterministic"

    # A deterministic failure: one remediation per commit, within the budget.
    if not snap.author_trusted:
        # The agent job runs the branch's code with the Anthropic key and in the
        # default branch's cache scope, so only an author with write access (or
        # a configured bot, such as the autopilot's own App) gets one.
        diag["decision"] = "blocked"
        w.go(State.BLOCKED, f"CI fails on {short(sha)}, and the autopilot only remediates pull requests opened by a "
                            f"user with write access or a configured bot, not by {snap.author or 'an unknown author'}.",
             ["Fix the failure by hand and push; the merge gate still applies once CI passes."])
        return decision
    counted = [r for r in led.in_epoch(led.remediations) if r["status"] in COUNTED]
    for_sha = [r for r in led.in_epoch(led.remediations) if r["for_sha"] == sha]
    attempt = len(counted) + 1
    if for_sha:
        last = for_sha[-1]
        if last["status"] in FINAL_FOR_SHA:
            diag["decision"] = "blocked"
            w.go(State.BLOCKED, f"Remediation attempt {last['attempt']} could not fix {short(sha)} ({last['status']}): "
                                f"{last.get('root_cause', '')}",
                 ["Fix the failure by hand and push, or re-apply the label to retry."])
            return decision
        if last["status"] in ("dispatch_lost", "dispatch_failed"):
            lost = [r for r in for_sha if r["status"] in ("dispatch_lost", "dispatch_failed")]
            if len(lost) > cfg.max_dispatch_retries:
                diag["decision"] = "blocked"
                w.go(State.BLOCKED, f"The remediation agent never started after {len(lost)} dispatches.",
                     ["Check the PR Autopilot Agent workflow and its environment secrets."])
                return decision
            attempt = last["attempt"]
        elif last["status"] == "fixed":
            # The fix commit replaced this head; seeing it again means the push did not land.
            attempt = len(counted) + 1
    if attempt > cfg.max_remediation_attempts:
        diag["decision"] = "blocked"
        report = "; ".join(f"#{r['attempt']} {r['status']}: {r.get('root_cause', '')[:120]}" for r in counted)
        w.go(State.BLOCKED, f"Remediation limit reached ({len(counted)}/{cfg.max_remediation_attempts}) and CI still fails on {short(sha)}. {report}",
             ["Fix it by hand and push, or re-apply the label to grant a new budget."])
        return decision

    diag["decision"] = f"remediate (attempt {attempt})"
    action = Action("dispatch_remediation", {"pr": snap.number, "head_sha": sha, "ci_run": run.id, "attempt": attempt})
    if w.act(action, State.REMEDIATING,
             f"Dispatched remediation attempt {attempt}/{cfg.max_remediation_attempts} for {', '.join(sorted({c.value for c in categories}))}."):
        led.remediations.append({"attempt": attempt, "for_sha": sha, "ci_run": run.id, "dispatched_at": now,
                                 "status": "dispatched", "epoch": led.epoch})
    return decision


# ─── Development tasks (issues labelled autopilot) ──────────────────────────


def decide_task(snap: TaskSnapshot, ledger: Ledger | None, cfg: Config, now: str, *, mode: str = "on") -> Decision:
    return _settle(_decide_task(snap, ledger, cfg, now, mode=mode), ledger, now)


def _decide_task(snap: TaskSnapshot, ledger: Ledger | None, cfg: Config, now: str, *, mode: str) -> Decision:
    led = ledger.copy() if ledger else Ledger.new("task", snap.number, now, task_id=f"issue-{snap.number}")
    led.updated_at = now
    decision = Decision(led)
    hold = HOLD_LABEL in snap.labels or _latest_trusted(snap.label_events, HOLD_LABEL) is not None
    w = _Walk(decision, now, observe=(mode == "observe"), hold=hold)

    opt_in = _latest_trusted(snap.label_events, LABEL, snap.labels)
    if opt_in is None:
        w.go(State.BLOCKED, f"The {LABEL} label was not applied by a user with write access; no task was started.",
             [f"A maintainer must apply the {LABEL} label."])
        decision.managed = False
        return decision
    if not snap.author_trusted:
        w.go(State.BLOCKED, f"Issue #{snap.number} was opened by {snap.author or 'an unknown user'}, who lacks write "
                            "access; the development agent only takes a task written by a trusted author.",
             ["A maintainer opens a new issue with the task, and labels that one."])
        return decision
    if led.epoch is None or opt_in.at > led.epoch:
        if led.epoch is not None and led.current in (State.FAILED, State.BLOCKED):
            w.go(State.TASK_RECEIVED, f"{LABEL} re-applied by {opt_in.actor}: starting a new attempt.")
        led.epoch = opt_in.at
    if led.current == State.PR_CREATED:
        return decision
    if snap.state != "open":
        w.go(State.FAILED, "Issue closed before a pull request was opened.")
        return decision

    dispatches = led.in_epoch(led.dispatches)
    entry = dispatches[-1] if dispatches else None
    if entry and entry["status"] == "dispatched":
        run = _agent_run(snap.agent_runs, "develop", snap.number, entry, issue=True)
        if run is None:
            dispatched = parse_time(entry["dispatched_at"])
            if dispatched and parse_time(now) - dispatched > timedelta(minutes=cfg.dispatch_timeout_minutes):
                entry["status"] = "dispatch_lost"
            else:
                w.go(State.TASK_RECEIVED, "Development agent dispatched; waiting for its run to start.")
                return decision
        else:
            entry["run_id"] = run.id
            if run.status != "completed":
                validating = "Validat" in run.current_step or run.current_job.startswith("Autopilot: Publish")
                if led.current == State.TASK_RECEIVED:
                    w.go(State.IMPLEMENTING, f"Agent run {run.id} started.")
                if validating:
                    w.go(State.LOCAL_VALIDATION, f"Agent run {run.id}: {run.current_step or run.current_job}.")
                return decision
            report = run.report or {}
            pr = (report.get("published") or {}).get("pr")
            if report.get("outcome") == "implemented" and pr:
                for state in (State.IMPLEMENTING, State.LOCAL_VALIDATION):
                    if led.current in (State.TASK_RECEIVED, State.IMPLEMENTING) and led.current != state:
                        w.go(state, f"Agent run {run.id} (inferred from its completion).")
                entry["status"] = "opened"
                entry["pr"] = pr
                w.go(State.PR_CREATED, f"Opened pull request #{pr}; it is tracked there from now on.")
            else:
                entry["status"] = report.get("outcome") or "agent_error"
                reason = report.get("root_cause") or report.get("summary") or f"agent run {run.id} concluded {run.conclusion}"
                w.go(State.FAILED, f"The development agent did not open a pull request ({entry['status']}): {reason}"[:600],
                     [f"Refine the issue and re-apply the {LABEL} label to try again."])
            return decision

    lost = [d for d in dispatches if d["status"] in ("dispatch_lost", "dispatch_failed")]
    if lost and len(lost) > cfg.max_dispatch_retries:
        w.go(State.BLOCKED, f"The development agent never started after {len(lost)} dispatches.",
             ["Check the PR Autopilot Agent workflow and its environment secrets."])
        return decision
    if entry and entry["status"] not in ("dispatch_lost", "dispatch_failed"):
        return decision  # already finished for this epoch
    attempt = len([d for d in dispatches if d["status"] not in ("dispatch_lost", "dispatch_failed")]) + 1
    automerge = _latest_trusted(snap.label_events, MERGE_LABEL, snap.labels) is not None
    action = Action("dispatch_develop", {"issue": snap.number, "attempt": attempt, "automerge": automerge})
    if led.current not in (State.TASK_RECEIVED,):
        w.go(State.TASK_RECEIVED, f"Task issue-{snap.number} received from {opt_in.actor}.")
    if w.act(action, State.TASK_RECEIVED, f"Dispatched the development agent (attempt {attempt})."):
        led.dispatches.append({"attempt": attempt, "dispatched_at": now, "status": "dispatched", "epoch": led.epoch,
                               "for_sha": ""})
    return decision
