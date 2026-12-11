"""Carries out decisions, each with the narrowest credential that can.

A reconcile runs in two jobs. The unprivileged one holds only `GITHUB_TOKEN`
(ledger comments, CI reruns, agent dispatch) and decides for every managed pull
request. It never merges. It names the pull requests that need a branch update
or a merge, and the privileged job, which can mint an App token, decides again
from fresh facts and performs only those actions. If the facts changed in
between so that something else is now due, the privileged job does nothing and
leaves it to the next reconcile.
"""

from __future__ import annotations

import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timezone

from .config import LABEL, Config
from .decide import Action, Decision, decide_pr, decide_task, iso, parse_time
from .github import (
    GitHub,
    GitHubError,
    Trust,
    list_agent_runs,
    load_ledger,
    pr_snapshot,
    save_ledger,
    task_snapshot,
)
from .model import SUMMARY_MARKER, Ledger, PRSnapshot, State, cell, short


@dataclass
class Outcome:
    privileged: list[int] = field(default_factory=list)
    lines: list[str] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)


def utcnow() -> str:
    return iso(datetime.now(timezone.utc))


class Reconciler:
    def __init__(self, gh: GitHub, cfg: Config, *, mode: str, writer: Callable[[dict], GitHub | None] | None = None,
                 now: Callable[[], str] = utcnow, sleep: Callable[[float], None] = time.sleep, run_url: str = ""):
        if mode not in ("observe", "on"):
            raise ValueError(f"mode must be observe or on, not {mode!r}")
        self.gh = gh
        self.cfg = cfg
        self.mode = mode
        self.writer = writer or (lambda _perms: None)
        self.now = now
        self.sleep = sleep
        self.run_url = run_url
        self.trust = Trust(gh, cfg)
        self._agent_runs = None

    @property
    def agent_runs(self):
        if self._agent_runs is None:
            self._agent_runs = list_agent_runs(self.gh, self.cfg)
        return self._agent_runs

    def reconcile(self, prs: set[int], issues: set[int], *, privileged: bool = False) -> Outcome:
        out = Outcome()
        for number in sorted(prs):
            try:
                self.pr(number, out, privileged=privileged)
            except Exception as exc:  # one PR's failure must not stop the others
                out.errors.append(f"#{number}: {exc}")
        if not privileged:
            for number in sorted(issues):
                try:
                    self.task(number, out)
                except Exception as exc:
                    out.errors.append(f"issue #{number}: {exc}")
        return out

    # ── pull requests ──

    def _labelled(self, number: int) -> bool:
        return LABEL in {label["name"] for label in self.gh.paged(f"{self.gh.r}/issues/{number}/labels", max_pages=2)}

    def pr(self, number: int, out: Outcome, *, privileged: bool = False) -> Decision | None:
        # One cheap read first: an unlabelled pull request (most CI completions)
        # must not cost a full snapshot with job logs.
        if not self._labelled(number):
            out.lines.append(f"#{number}: no `{LABEL}` label; not managed.")
            return None
        ledger, comment_id = load_ledger(self.gh, self.cfg, number)
        snap = pr_snapshot(self.gh, self.cfg, number, ledger=ledger, trust=self.trust, agent_runs=self.agent_runs,
                           sleep=self.sleep)
        if LABEL not in snap.labels:
            out.lines.append(f"#{number}: no `{LABEL}` label; not managed.")
            return None
        previous = ledger.state if ledger else None
        decision = decide_pr(snap, ledger, self.cfg, self.now(), mode=self.mode)
        privileged_actions = [a for a in decision.actions if a.privileged]
        other_actions = [a for a in decision.actions if not a.privileged]
        if privileged:
            if other_actions or not privileged_actions:
                out.lines.append(f"#{number}: facts changed since the reconcile ({decision.state.value}); left for the next one.")
                return decision
            for action in privileged_actions:
                self._privileged(action, snap, decision)
        else:
            if any(a.kind.startswith("dispatch") for a in other_actions):
                # Write ahead: the agent job checks the ledger for its dispatch record.
                comment_id = save_ledger(self.gh, number, decision.ledger, comment_id)
            for action in other_actions:
                self._unprivileged(action, snap, decision)
            if privileged_actions:
                out.privileged.append(number)
        self._summarise(previous, decision, snap.head_sha, number)
        save_ledger(self.gh, number, decision.ledger, comment_id)
        out.lines.append(f"#{number}: {decision.state.value}: {decision.ledger.reason}")
        return decision

    def _unprivileged(self, action: Action, snap: PRSnapshot, decision: Decision) -> None:
        led = decision.ledger
        if action.kind == "rerun":
            record = led.retry(f"{action.params['run_id']}#{action.params['attempt']}")
            wait = (parse_time(action.params["not_before"]) - parse_time(self.now())).total_seconds()
            if wait > self.cfg.backoff["max_inline_wait_seconds"]:
                led.reason += f" Rerun deferred until {action.params['not_before']}."
                return
            if wait > 0:
                self.sleep(wait)
            try:
                self.gh.post(f"{self.gh.r}/actions/runs/{action.params['run_id']}/rerun-failed-jobs")
            except GitHubError as exc:
                record["errors"] = record.get("errors", 0) + 1
                record["requested_at"] = self.now()
                led.reason += f" Rerun request failed ({exc.status}: {exc.message[:120]})."
                if record["errors"] >= 3:
                    led.transition(State.BLOCKED, f"GitHub refused to rerun CI run {action.params['run_id']} three times.", self.now())
                    led.reason = f"GitHub refused to rerun CI run {action.params['run_id']}: {exc.message[:200]}"
                    led.human = ["Rerun the CI workflow by hand."]
                return
            record["requested_at"] = self.now()
        elif action.kind == "dispatch_remediation":
            entry = next(r for r in reversed(led.remediations) if r["for_sha"] == action.params["head_sha"]
                         and r["attempt"] == action.params["attempt"])
            inputs = {"mode": "remediate", "pr": str(action.params["pr"]), "head_sha": action.params["head_sha"],
                      "ci_run": str(action.params["ci_run"]), "attempt": str(action.params["attempt"])}
            if not self._dispatch(inputs):
                entry["status"] = "dispatch_failed"
                led.reason += " Dispatching the agent failed; the next reconcile retries."
        else:
            raise ValueError(f"{action.kind} is not an unprivileged action")

    def _dispatch(self, inputs: dict) -> bool:
        try:
            self.gh.post(f"{self.gh.r}/actions/workflows/{self.cfg.agent_workflow}/dispatches",
                         {"ref": self.cfg.base_branch, "inputs": inputs})
            return True
        except GitHubError:
            return False

    def _privileged(self, action: Action, snap: PRSnapshot, decision: Decision) -> None:
        led = decision.ledger
        now = self.now()
        writer = self.writer({"contents": "write", "pull_requests": "write"})
        if writer is None:
            if action.kind == "merge":
                led.merge = {"status": "no_credential", "sha": snap.head_sha, "at": now, "epoch": led.epoch}
            led.transition(State.BLOCKED, "No write credential is configured.", now)
            led.reason = (f"Ready to {action.describe()}, but no write credential is configured "
                          "(AUTOPILOT_APP_ID with AUTOPILOT_APP_PRIVATE_KEY, or AUTOPILOT_TOKEN).")
            led.human = ["Install the GitHub App and set the pr-autopilot environment's secrets (docs/AUTOPILOT.md)."]
            return
        if action.kind == "update_branch":
            try:
                writer.put(f"{writer.r}/pulls/{snap.number}/update-branch", {"expected_head_sha": action.params["expected_head_sha"]})
            except GitHubError as exc:
                record = next(u for u in reversed(led.branch_updates) if u["from_sha"] == action.params["expected_head_sha"])
                record["status"] = "failed"
                record["error"] = exc.message[:200]
                led.transition(State.BLOCKED, "Updating the branch failed.", now)
                led.reason = f"Updating the branch with {self.cfg.base_branch} failed ({exc.status}): {exc.message[:200]}"
                led.human = ["Update the branch by hand (merge or rebase main), then push."]
            return
        if action.kind == "merge":
            method = self._merge_method(action.params["method"])
            try:
                result = writer.put(f"{writer.r}/pulls/{snap.number}/merge",
                                    {"sha": action.params["sha"], "merge_method": method})
            except GitHubError as exc:
                if exc.status == 409:
                    led.merge = {"status": "head_moved", "sha": action.params["sha"], "at": now, "epoch": led.epoch}
                    led.transition(State.CI_RUNNING, "The head moved while merging; re-evaluating the new head.", now)
                    led.reason = f"Not merged: the head moved after {short(action.params['sha'])} passed the gate."
                    return
                led.merge = {"status": "refused", "sha": action.params["sha"], "at": now, "epoch": led.epoch,
                             "error": exc.message[:300]}
                led.transition(State.BLOCKED, "GitHub refused the merge.", now)
                led.reason = f"GitHub refused the merge ({exc.status}): {exc.message[:300]}"
                led.human = ["Resolve what GitHub reports, then re-apply the autopilot label or push a commit."]
                return
            led.merge = {"status": "merged", "sha": action.params["sha"], "method": method,
                         "merge_commit": (result or {}).get("sha"), "at": now, "epoch": led.epoch}
            led.transition(State.MERGED, f"{method}-merged {short(action.params['sha'])}.", now)
            led.reason = f"Merged {short(action.params['sha'])} into {self.cfg.base_branch} ({method})."
            led.human = []
            return
        raise ValueError(f"{action.kind} is not a privileged action")

    def _merge_method(self, configured: str) -> str:
        if configured != "auto":
            return configured
        repo = self.gh.get(self.gh.r)
        for method in ("squash", "merge", "rebase"):
            if repo.get(f"allow_{method}_merge" if method != "merge" else "allow_merge_commit", False):
                return method
        return "merge"

    # ── development tasks ──

    def task(self, number: int, out: Outcome) -> Decision | None:
        if not self._labelled(number):
            return None
        ledger, comment_id = load_ledger(self.gh, self.cfg, number)
        snap = task_snapshot(self.gh, self.cfg, number, ledger=ledger, trust=self.trust, agent_runs=self.agent_runs)
        previous = ledger.state if ledger else None
        decision = decide_task(snap, ledger, self.cfg, self.now(), mode=self.mode)
        if decision.actions:
            comment_id = save_ledger(self.gh, number, decision.ledger, comment_id)
        for action in decision.actions:
            if action.kind != "dispatch_develop":
                raise ValueError(f"unexpected task action {action.kind}")
            entry = decision.ledger.dispatches[-1]
            inputs = {"mode": "develop", "issue": str(number), "attempt": str(action.params["attempt"]),
                      "automerge": "true" if action.params["automerge"] else "false"}
            if not self._dispatch(inputs):
                entry["status"] = "dispatch_failed"
                decision.ledger.reason += " Dispatching the agent failed; the next reconcile retries."
        self._summarise(previous, decision, "", number)
        save_ledger(self.gh, number, decision.ledger, comment_id)
        out.lines.append(f"issue #{number}: {decision.state.value}: {decision.ledger.reason}")
        return decision

    # ── reporting ──

    def _summarise(self, previous: str | None, decision: Decision, sha: str, number: int) -> None:
        """One concise comment when a lifecycle ends or needs a human."""
        led = decision.ledger
        state = led.current
        if state not in (State.MERGED, State.BLOCKED, State.FAILED, State.PR_CREATED) or previous == led.state:
            return
        if state == State.PR_CREATED and led.kind != "task":
            return
        key = f"{state.value}:{sha or led.reason[:60]}"
        if key in led.summaries_posted or self.mode == "observe":
            return
        led.summaries_posted.append(key)
        led.summaries_posted = led.summaries_posted[-20:]
        self.gh.post(f"{self.gh.r}/issues/{number}/comments", {"body": summary_text(led, self.run_url)})


def summary_text(led: Ledger, run_url: str = "") -> str:
    headline = {"MERGED": "merged", "BLOCKED": "blocked: needs a human", "FAILED": "stopped",
                "PR_CREATED": "pull request opened"}.get(led.state, led.state)
    counted = [r for r in led.in_epoch(led.remediations) if r.get("status") not in ("dispatch_lost", "dispatch_failed", "superseded")]
    head = led.shas[-1] if led.shas else None
    ci = head["ci"][-1] if head and head["ci"] else None
    lines = [
        SUMMARY_MARKER,
        f"**PR Autopilot: {headline}**",
        "",
        f"- **Why:** {cell(led.reason, 600)}",
        f"- **Task:** {cell(led.task_id) or '—'} · **Branch:** `{cell(led.branch) or '—'}`"
        + (f" · **Head:** `{short(head['sha'])}`" if head else ""),
    ]
    if ci:
        lines.append(f"- **Final CI:** run {ci['run']} attempt {ci['attempt']}: {cell(ci['result'])}")
    if led.kind == "pr":
        outcomes = ", ".join(f"#{r['attempt']} {r['status']}" for r in counted) or "none"
        lines.append(f"- **Remediation attempts:** {len(counted)} ({outcomes})")
        merge = led.merge.get("status", "not merged") if led.merge else "not merged"
        lines.append(f"- **Merge:** {cell(merge)}" + (f" as `{short(led.merge.get('merge_commit'))}`" if led.merge.get("merge_commit") else ""))
    if led.human:
        lines.append("- **Needs a human:** " + " ".join(cell(h, 300) for h in led.human))
    lines += ["", "The full audit trail is in the PR Autopilot ledger comment." + (f" Run: {run_url}" if run_url else "")]
    return "\n".join(lines)
