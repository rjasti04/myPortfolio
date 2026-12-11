"""Lifecycle states, the transition table, GitHub snapshots and the ledger.

The ledger is the orchestrator's persisted state. It lives in one comment on the
pull request (or on the issue, for a development task), written by the
workflow's `GITHUB_TOKEN` identity, and is trusted only from that author. The
comment carries a human-readable status and audit trail followed by the
machine-readable JSON, so a job that ends mid-lifecycle loses nothing: the next
run reads the comment back.
"""

from __future__ import annotations

import copy
import enum
import json
import re
from dataclasses import dataclass, field
from typing import Any


class State(str, enum.Enum):
    TASK_RECEIVED = "TASK_RECEIVED"
    IMPLEMENTING = "IMPLEMENTING"
    LOCAL_VALIDATION = "LOCAL_VALIDATION"
    PR_CREATED = "PR_CREATED"
    CI_RUNNING = "CI_RUNNING"
    CI_FAILED = "CI_FAILED"
    DIAGNOSING = "DIAGNOSING"
    REMEDIATING = "REMEDIATING"
    PUSHING_FIX = "PUSHING_FIX"
    CI_RETRYING = "CI_RETRYING"
    CI_PASSED = "CI_PASSED"
    WAITING_FOR_REVIEW = "WAITING_FOR_REVIEW"
    MERGING = "MERGING"
    MERGED = "MERGED"
    BLOCKED = "BLOCKED"
    FAILED = "FAILED"


S = State

# The states a reconcile may move to directly from any open pull request state,
# because they report a fact GitHub can change at any time: a new commit starts
# CI, a rerun or a human push finishes it, a human merges or closes the PR, or a
# human-only condition appears.
_OBSERVED = {S.CI_RUNNING, S.CI_FAILED, S.CI_PASSED, S.MERGED, S.FAILED, S.BLOCKED}

_PR_STATES = {
    S.PR_CREATED, S.CI_RUNNING, S.CI_FAILED, S.DIAGNOSING, S.REMEDIATING,
    S.PUSHING_FIX, S.CI_RETRYING, S.CI_PASSED, S.WAITING_FOR_REVIEW, S.MERGING,
    S.BLOCKED,
}

# Each state's successors. A pull request state can also move to any _OBSERVED
# state; the specific edges below are the ones only the orchestrator's own
# decisions produce, and they are what keep diagnosis before remediation and
# the merge gate before the merge.
TRANSITIONS: dict[State, set[State]] = {
    # Development task, tracked on the issue.
    S.TASK_RECEIVED: {S.IMPLEMENTING, S.FAILED, S.BLOCKED},
    S.IMPLEMENTING: {S.LOCAL_VALIDATION, S.FAILED, S.BLOCKED},
    S.LOCAL_VALIDATION: {S.PR_CREATED, S.FAILED, S.BLOCKED},
    # Pull request lifecycle.
    S.PR_CREATED: set(),
    S.CI_RUNNING: set(),
    S.CI_FAILED: {S.DIAGNOSING},
    S.DIAGNOSING: {S.CI_RETRYING, S.REMEDIATING, S.BLOCKED},
    S.CI_RETRYING: set(),
    S.REMEDIATING: {S.PUSHING_FIX, S.DIAGNOSING},
    S.PUSHING_FIX: set(),
    S.CI_PASSED: {S.WAITING_FOR_REVIEW, S.MERGING},
    S.WAITING_FOR_REVIEW: {S.MERGING, S.CI_PASSED},
    S.MERGING: {S.WAITING_FOR_REVIEW},
    S.BLOCKED: {S.WAITING_FOR_REVIEW, S.MERGING, S.TASK_RECEIVED},
    # Terminal. FAILED reopens only through a new opt-in (a reopened PR or a
    # re-applied label), which starts again from PR_CREATED or TASK_RECEIVED.
    S.MERGED: set(),
    S.FAILED: {S.PR_CREATED, S.TASK_RECEIVED},
}
for _state in _PR_STATES:
    TRANSITIONS[_state] = TRANSITIONS[_state] | _OBSERVED
TRANSITIONS[S.MERGING] |= {S.MERGED}

TERMINAL = {S.MERGED, S.FAILED}


def allowed(prev: State, nxt: State) -> bool:
    return prev == nxt or nxt in TRANSITIONS[prev]


# ─── Snapshots: the facts one reconcile reads from GitHub ───────────────────


@dataclass
class Run:
    """One workflow run of CI (or of the agent workflow)."""

    id: int
    attempt: int
    head_sha: str
    status: str
    conclusion: str | None
    event: str = "pull_request"
    created_at: str = ""
    updated_at: str = ""
    url: str = ""


@dataclass
class Check:
    name: str
    status: str
    conclusion: str | None


@dataclass
class FailedJob:
    name: str
    step: str
    conclusion: str
    log: str = ""


@dataclass
class Review:
    user: str
    state: str
    commit_id: str
    submitted_at: str
    trusted: bool


@dataclass
class LabelEvent:
    label: str
    action: str  # labeled | unlabeled
    actor: str
    at: str
    trusted: bool


@dataclass
class AgentRun:
    id: int
    mode: str
    pr: int | None
    issue: int | None
    attempt: int
    sha: str
    status: str
    conclusion: str | None
    created_at: str
    url: str = ""
    report: dict | None = None
    current_job: str = ""
    current_step: str = ""


@dataclass
class PRSnapshot:
    repo: str
    number: int
    url: str
    title: str
    state: str
    merged: bool
    draft: bool
    head_ref: str
    head_sha: str
    head_repo: str
    base_ref: str
    labels: set[str] = field(default_factory=set)
    label_events: list[LabelEvent] = field(default_factory=list)
    mergeable: bool | None = True
    mergeable_state: str = "clean"
    behind_by: int | None = 0
    head_message: str = ""
    ci_runs: list[Run] = field(default_factory=list)
    checks: list[Check] = field(default_factory=list)
    failed_jobs: dict[str, list[FailedJob]] = field(default_factory=dict)
    reviews: list[Review] = field(default_factory=list)
    unresolved_threads: int = 0
    files: list[str] = field(default_factory=list)
    agent_runs: list[AgentRun] = field(default_factory=list)
    task: dict | None = None
    merge_commit_sha: str | None = None
    author: str = ""
    author_trusted: bool = False  # write access, or a configured bot: whose branch an agent may run


@dataclass
class TaskSnapshot:
    repo: str
    number: int
    url: str
    title: str
    body: str
    state: str
    author: str
    author_trusted: bool = False  # whose issue text may become an agent's task
    labels: set[str] = field(default_factory=set)
    label_events: list[LabelEvent] = field(default_factory=list)
    agent_runs: list[AgentRun] = field(default_factory=list)


def run_key(run_id: int, attempt: int) -> str:
    return f"{run_id}#{attempt}"


TRAILER_RE = re.compile(r"^(Autopilot-[A-Za-z-]+):\s*(.+?)\s*$", re.MULTILINE)


def trailers(message: str) -> dict[str, str]:
    return dict(TRAILER_RE.findall(message or ""))


# ─── The ledger ─────────────────────────────────────────────────────────────

LEDGER_MARKER = "<!-- pr-autopilot:ledger v1 -->"
STATE_RE = re.compile(r"<!-- pr-autopilot:state (\{.*?\}) -->", re.DOTALL)
SUMMARY_MARKER = "<!-- pr-autopilot:summary -->"
TASK_BLOCK_RE = re.compile(r"<!-- pr-autopilot:task (\{.*?\}) -->", re.DOTALL)
MAX_COMMENT_CHARS = 60_000  # GitHub's limit is 65,536
MAX_HISTORY = 60


def encode_json_block(data: dict) -> str:
    """JSON that cannot terminate the HTML comment it is embedded in.

    `--` only occurs inside JSON strings (numbers carry one sign), and a JSON
    string may spell any character as a \\u escape, so the encoded text never
    contains `-->` or a second `<!--`.
    """
    text = json.dumps(data, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return text.replace("--", "-\\u002d").replace("<", "\\u003c").replace(">", "\\u003e")


@dataclass
class Ledger:
    kind: str = "pr"  # pr | task
    number: int = 0
    task_id: str = ""
    branch: str = ""
    state: str = State.PR_CREATED.value
    reason: str = ""
    human: list[str] = field(default_factory=list)
    epoch: str | None = None
    created_at: str = ""
    updated_at: str = ""
    shas: list[dict] = field(default_factory=list)
    diagnoses: list[dict] = field(default_factory=list)
    remediations: list[dict] = field(default_factory=list)
    retries: list[dict] = field(default_factory=list)
    branch_updates: list[dict] = field(default_factory=list)
    dispatches: list[dict] = field(default_factory=list)
    merge: dict = field(default_factory=dict)
    planned: list[dict] = field(default_factory=list)
    history: list[dict] = field(default_factory=list)
    summaries_posted: list[str] = field(default_factory=list)
    version: int = 1

    # ── construction and copies ──

    @classmethod
    def new(cls, kind: str, number: int, now: str, *, task_id: str = "", branch: str = "",
            state: State | None = None) -> Ledger:
        start = state or (State.PR_CREATED if kind == "pr" else State.TASK_RECEIVED)
        return cls(kind=kind, number=number, task_id=task_id, branch=branch, state=start.value,
                   created_at=now, updated_at=now,
                   history=[{"at": now, "from": None, "to": start.value, "note": "managed by PR Autopilot"}])

    def copy(self) -> Ledger:
        return copy.deepcopy(self)

    def to_dict(self) -> dict:
        return {k: copy.deepcopy(getattr(self, k)) for k in self.__dataclass_fields__}

    @classmethod
    def from_dict(cls, data: dict) -> Ledger:
        known = {k: data[k] for k in cls.__dataclass_fields__ if k in data}
        ledger = cls(**known)
        State(ledger.state)  # raises on an unknown state
        return ledger

    # ── helpers the decision functions use ──

    @property
    def current(self) -> State:
        return State(self.state)

    def see_sha(self, sha: str, now: str) -> dict:
        for entry in self.shas:
            if entry["sha"] == sha:
                return entry
        entry = {"sha": sha, "first_seen": now, "ci": []}
        self.shas.append(entry)
        return entry

    def note_ci(self, sha: str, run: Run, now: str) -> None:
        entry = self.see_sha(sha, now)
        for ci in entry["ci"]:
            if ci["run"] == run.id and ci["attempt"] == run.attempt:
                ci["result"] = run.conclusion or run.status
                return
        entry["ci"].append({"run": run.id, "attempt": run.attempt, "result": run.conclusion or run.status,
                            "url": run.url})

    def diagnosis(self, key: str) -> dict | None:
        return next((d for d in self.diagnoses if d["key"] == key), None)

    def retry(self, key: str) -> dict | None:
        return next((r for r in self.retries if r["key"] == key), None)

    def in_epoch(self, items: list[dict]) -> list[dict]:
        return [i for i in items if i.get("epoch") == self.epoch]

    def plan(self, action: str, detail: str, now: str) -> None:
        if not any(p["action"] == action and p["detail"] == detail for p in self.planned):
            self.planned.append({"at": now, "action": action, "detail": detail})
            self.planned = self.planned[-20:]

    def transition(self, nxt: State, note: str, now: str) -> None:
        prev = self.current
        if prev == nxt:
            return
        if not allowed(prev, nxt):
            raise ValueError(f"illegal transition {prev.value} -> {nxt.value}")
        self.history.append({"at": now, "from": prev.value, "to": nxt.value, "note": note[:300]})
        self.history = self.history[-MAX_HISTORY:]
        self.state = nxt.value


def parse_ledger(comments: list[dict], author: str) -> tuple[Ledger | None, int | None]:
    """The ledger and its comment id, from the oldest trusted comment.

    Only a comment by `author` that carries the marker counts. Anyone can post a
    comment containing a forged state block; it is never read.
    """
    for comment in comments:
        login = (comment.get("user") or {}).get("login")
        body = comment.get("body") or ""
        if login != author or LEDGER_MARKER not in body:
            continue
        match = STATE_RE.search(body)
        if not match:
            continue
        try:
            return Ledger.from_dict(json.loads(match.group(1))), comment.get("id")
        except (ValueError, TypeError):
            return None, comment.get("id")
    return None, None


def parse_task_block(body: str) -> dict | None:
    """The block the publish job appends last; any earlier look-alike in the body is ignored."""
    matches = TASK_BLOCK_RE.findall(body or "")
    if not matches:
        return None
    try:
        data = json.loads(matches[-1])
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


# ─── Rendering ──────────────────────────────────────────────────────────────


def cell(value: Any, limit: int = 160) -> str:
    """Text that is safe inside a markdown table cell and an HTML comment."""
    text = " ".join(str(value if value is not None else "").split())
    text = text.replace("|", "\\|").replace("<", "&lt;").replace(">", "&gt;")
    if len(text) > limit:
        text = text[: limit - 1] + "…"
    return text


def short(sha: str | None) -> str:
    return (sha or "")[:7]


def render_ledger(ledger: Ledger, *, repo: str = "", max_chars: int = MAX_COMMENT_CHARS) -> str:
    """The ledger comment, trimmed oldest-first until it fits."""
    work = ledger.copy()
    while True:
        text = _render(work, repo)
        if len(text) <= max_chars:
            return text
        trimmed = False
        for name in ("history", "diagnoses", "planned", "retries", "branch_updates", "dispatches", "shas"):
            items = getattr(work, name)
            if len(items) > 3:
                del items[0]
                trimmed = True
                break
        if not trimmed:
            work.reason = cell(work.reason, 500)
            for rem in work.remediations:
                rem["root_cause"] = cell(rem.get("root_cause", ""), 120)
            if len(_render(work, repo)) > max_chars:
                raise ValueError("ledger cannot be rendered within the comment limit")
            return _render(work, repo)


def _render(ledger: Ledger, repo: str) -> str:
    noun = "pull request" if ledger.kind == "pr" else "task"
    lines = [
        LEDGER_MARKER,
        f"### PR Autopilot: `{ledger.state}`",
        "",
        f"**Status:** {cell(ledger.reason, 600) or '—'}",
        "",
    ]
    if ledger.human:
        lines.append("**Needs a human:**")
        lines += [f"- {cell(h, 400)}" for h in ledger.human]
        lines.append("")
    counted = [r for r in ledger.in_epoch(ledger.remediations) if r.get("status") not in ("dispatch_lost", "superseded", "dispatch_failed")]
    head = ledger.shas[-1]["sha"] if ledger.shas else ""
    final_ci = ""
    if ledger.shas and ledger.shas[-1]["ci"]:
        last = ledger.shas[-1]["ci"][-1]
        final_ci = f"{last['result']} (run {last['run']}, attempt {last['attempt']})"
    merge = ledger.merge.get("status", "not merged") if ledger.merge else "not merged"
    if ledger.merge.get("merge_commit"):
        merge += f" as `{short(ledger.merge['merge_commit'])}`"
    lines += [
        "| | |",
        "| :--- | :--- |",
        f"| Task | {cell(ledger.task_id) or '—'} |",
        f"| {noun.capitalize()} | #{ledger.number} |",
        f"| Branch | `{cell(ledger.branch) or '—'}` |",
        f"| Head | `{short(head) or '—'}` |",
        f"| Remediation attempts | {len(counted)} |",
        f"| Latest CI on head | {cell(final_ci) or '—'} |",
        f"| Merge | {cell(merge)} |",
        "",
        "<details><summary>Audit trail</summary>",
        "",
    ]
    if ledger.shas:
        lines += ["**Commits and CI runs**", "", "| SHA | First seen | CI runs (run#attempt: result) |", "| :--- | :--- | :--- |"]
        for entry in ledger.shas:
            runs = ", ".join(f"{c['run']}#{c['attempt']}: {c['result']}" for c in entry["ci"]) or "—"
            lines.append(f"| `{short(entry['sha'])}` | {cell(entry['first_seen'])} | {cell(runs, 400)} |")
        lines.append("")
    if ledger.diagnoses:
        lines += ["**Diagnoses**", "", "| CI run | Job / step | Category | Decision | Evidence |", "| :--- | :--- | :--- | :--- | :--- |"]
        for diag in ledger.diagnoses:
            for job in diag["jobs"]:
                lines.append(
                    f"| {cell(diag['key'])} on `{short(diag['sha'])}` | {cell(job['job'])} / {cell(job['step'])} | "
                    f"{cell(job['category'])} | {cell(diag.get('decision', ''))} | {cell(job.get('evidence', ''), 200)} |"
                )
        lines.append("")
    if ledger.remediations:
        lines += ["**Remediations**", "", "| # | For | Agent run | Outcome | Fix | Root cause | Files |", "| ---: | :--- | :--- | :--- | :--- | :--- | :--- |"]
        for rem in ledger.remediations:
            lines.append(
                f"| {rem.get('attempt')} | `{short(rem.get('for_sha'))}` | {cell(rem.get('run_id') or '—')} | "
                f"{cell(rem.get('status'))} | `{short(rem.get('fix_sha')) or '—'}` | {cell(rem.get('root_cause', ''), 300)} | "
                f"{cell(', '.join(rem.get('files', [])), 200)} |"
            )
        lines.append("")
    if ledger.retries:
        lines += ["**Transient reruns**", "", "| CI run | Backoff (s) | Requested |", "| :--- | ---: | :--- |"]
        for retry in ledger.retries:
            lines.append(f"| {cell(retry['key'])} | {retry.get('delay', 0)} | {cell(retry.get('requested_at') or 'pending')} |")
        lines.append("")
    if ledger.planned:
        lines += ["**Planned (observe mode)**", ""]
        lines += [f"- {cell(p['at'])}: {cell(p['action'])} {cell(p['detail'], 200)}" for p in ledger.planned]
        lines.append("")
    lines += ["**Transitions**", "", "| When (UTC) | From | To | Note |", "| :--- | :--- | :--- | :--- |"]
    for hop in ledger.history:
        lines.append(f"| {cell(hop['at'])} | {cell(hop['from'] or '—')} | {cell(hop['to'])} | {cell(hop['note'], 300)} |")
    lines += ["", "</details>", "", f"<!-- pr-autopilot:state {encode_json_block(ledger.to_dict())} -->"]
    return "\n".join(lines)
