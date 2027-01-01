"""A small GitHub REST and GraphQL client, and the snapshot builders.

`urllib` only. Pages are requested by number (`page=N`) and never by following
Link headers. The token rides in an unredirected header, so the 302s that job
logs and artifact downloads answer with never carry it to blob storage.
Everything the decision functions see is read here, as facts with no
interpretation; `decide.py` does the interpreting.
"""

from __future__ import annotations

import io
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from collections.abc import Callable
from typing import Any

from .classify import log_excerpt
from .config import HOLD_LABEL, LABEL, MERGE_LABEL, Config
from .model import (
    AgentRun,
    Check,
    FailedJob,
    LabelEvent,
    Ledger,
    PRSnapshot,
    Review,
    Run,
    TaskSnapshot,
    parse_ledger,
    parse_task_block,
    render_ledger,
    run_key,
)

Transport = Callable[[str, str, dict, bytes | None], tuple[int, dict, bytes]]
TRUSTED_PERMISSIONS = {"admin", "maintain", "write"}
FAILED_JOB = {"failure", "cancelled", "timed_out", "startup_failure"}
AGENT_TITLE = re.compile(r"^autopilot (remediate|develop) pr-(\d*) issue-(\d*) attempt-(\d+) sha-([0-9a-f]*)\s*$")
MAX_LOG_BYTES = 4_000_000


class GitHubError(RuntimeError):
    def __init__(self, status: int, message: str, path: str = ""):
        super().__init__(f"GitHub {status} on {path}: {message}")
        self.status = status
        self.message = message
        self.path = path


def urllib_transport(method: str, url: str, headers: dict, body: bytes | None, timeout: int = 60) -> tuple[int, dict, bytes]:
    request = urllib.request.Request(url, data=body, method=method)
    for key, value in headers.items():
        if key.lower() == "authorization":
            request.add_unredirected_header(key, value)
        else:
            request.add_header(key, value)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, dict(response.headers), response.read(MAX_LOG_BYTES)
    except urllib.error.HTTPError as exc:
        return exc.code, dict(exc.headers or {}), exc.read()


class GitHub:
    def __init__(self, token: str, repo: str, *, api_url: str = "https://api.github.com",
                 transport: Transport | None = None, retries: int = 3, sleep: Callable[[float], None] = time.sleep):
        if not re.fullmatch(r"[\w.-]+/[\w.-]+", repo or ""):
            raise ValueError(f"invalid repository {repo!r}")
        self.token = token
        self.repo = repo
        self.api_url = api_url.rstrip("/")
        self.transport = transport or urllib_transport
        self.retries = retries
        self.sleep = sleep

    def request(self, method: str, path: str, body: Any = None, *, ok: tuple[int, ...] = (200, 201, 202, 204),
                raw: bool = False, accept: str = "application/vnd.github+json") -> Any:
        url = path if path.startswith("https://") else f"{self.api_url}{path}"
        headers = {"Accept": accept, "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "pr-autopilot"}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        data = None
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        status, payload, last_error = 0, b"", None
        for attempt in range(self.retries):
            try:
                status, _headers, payload = self.transport(method, url, headers, data)
            except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as exc:
                last_error = exc
                self.sleep(2 ** attempt)
                continue
            if status >= 500 or status == 429:
                self.sleep(2 ** attempt)
                continue
            break
        else:
            if last_error is not None and status == 0:
                raise GitHubError(0, f"network error: {last_error}", path)
        if status not in ok:
            message = payload.decode("utf-8", "replace")[:500]
            try:
                message = json.loads(message).get("message", message)
            except (ValueError, AttributeError):
                pass
            raise GitHubError(status, message, path.split("?")[0])
        if raw:
            return payload
        return json.loads(payload) if payload else None

    def get(self, path: str, **kw: Any) -> Any:
        return self.request("GET", path, **kw)

    def post(self, path: str, body: Any = None, **kw: Any) -> Any:
        return self.request("POST", path, body if body is not None else {}, **kw)

    def patch(self, path: str, body: Any) -> Any:
        return self.request("PATCH", path, body)

    def put(self, path: str, body: Any) -> Any:
        return self.request("PUT", path, body)

    def paged(self, path: str, key: str | None = None, *, max_pages: int = 10) -> list:
        items: list = []
        sep = "&" if "?" in path else "?"
        for page in range(1, max_pages + 1):
            data = self.get(f"{path}{sep}per_page=100&page={page}")
            chunk = (data or {}).get(key, []) if key else (data or [])
            items.extend(chunk)
            if len(chunk) < 100:
                break
        return items

    def graphql(self, query: str, variables: dict) -> dict:
        data = self.post("/graphql", {"query": query, "variables": variables})
        if data.get("errors"):
            raise GitHubError(200, json.dumps(data["errors"])[:500], "/graphql")
        return data["data"]

    @property
    def r(self) -> str:
        return f"/repos/{self.repo}"


# ─── Trust ──────────────────────────────────────────────────────────────────


class Trust:
    """Whether a login may steer the autopilot: write access, or a configured bot."""

    def __init__(self, gh: GitHub, cfg: Config):
        self.gh = gh
        self.cfg = cfg
        self.cache: dict[str, bool] = {}

    def __call__(self, login: str | None) -> bool:
        if not login:
            return False
        if login in self.cfg.trusted_bots:
            return True
        if login.endswith("[bot]"):
            return False
        if login not in self.cache:
            try:
                data = self.gh.get(f"{self.gh.r}/collaborators/{urllib.parse.quote(login)}/permission")
                self.cache[login] = data.get("permission") in TRUSTED_PERMISSIONS
            except GitHubError as exc:
                if exc.status not in (403, 404):
                    raise
                self.cache[login] = False
        return self.cache[login]


def _human_reviewer(trust: Trust, login: str, author: str) -> bool:
    """A review counts only from a person with write access who is not the author. No bot's review counts,
    trusted or not: with "Allow GitHub Actions to approve pull requests" on, any branch's workflow could
    approve as github-actions[bot]."""
    return bool(login) and not login.endswith("[bot]") and login != author and trust(login)


def label_events(gh: GitHub, number: int, trust: Trust) -> list[LabelEvent]:
    events = []
    for event in gh.paged(f"{gh.r}/issues/{number}/events", max_pages=10):
        if event.get("event") not in ("labeled", "unlabeled"):
            continue
        name = (event.get("label") or {}).get("name")
        if name not in (LABEL, MERGE_LABEL, HOLD_LABEL):
            continue
        actor = (event.get("actor") or {}).get("login", "")
        events.append(LabelEvent(name, event["event"], actor, event.get("created_at", ""), trust(actor)))
    return events


# ─── Agent runs ─────────────────────────────────────────────────────────────


def list_agent_runs(gh: GitHub, cfg: Config) -> list[AgentRun]:
    try:
        data = gh.get(f"{gh.r}/actions/workflows/{cfg.agent_workflow}/runs?event=workflow_dispatch&per_page=100")
    except GitHubError as exc:
        if exc.status == 404:
            return []
        raise
    runs = []
    for run in data.get("workflow_runs", []):
        # Only the default branch's copy of the workflow: anyone with Actions
        # write could dispatch a branch's copy with a look-alike run name.
        if run.get("head_branch") != cfg.base_branch or run.get("path") != f".github/workflows/{cfg.agent_workflow}":
            continue
        match = AGENT_TITLE.match(run.get("display_title") or "")
        if not match:
            continue
        mode, pr, issue, attempt, sha = match.groups()
        runs.append(AgentRun(id=run["id"], mode=mode, pr=int(pr) if pr else None, issue=int(issue) if issue else None,
                             attempt=int(attempt), sha=sha, status=run.get("status", ""), conclusion=run.get("conclusion"),
                             created_at=run.get("created_at", ""), url=run.get("html_url", "")))
    return runs


def enrich_agent_run(gh: GitHub, run: AgentRun, *, need_report: bool) -> None:
    if run.status != "completed":
        jobs = gh.get(f"{gh.r}/actions/runs/{run.id}/jobs?per_page=50").get("jobs", [])
        for job in jobs:
            if job.get("status") == "in_progress":
                run.current_job = job.get("name", "")
                step = next((s for s in job.get("steps", []) if s.get("status") == "in_progress"), None)
                run.current_step = (step or {}).get("name", "")
                break
    elif need_report:
        run.report = download_report(gh, run.id)


def download_report(gh: GitHub, run_id: int, name: str = "autopilot-report") -> dict | None:
    artifacts = gh.get(f"{gh.r}/actions/runs/{run_id}/artifacts?name={name}").get("artifacts", [])
    if not artifacts:
        return None
    blob = gh.get(artifacts[0]["archive_download_url"], raw=True)
    with zipfile.ZipFile(io.BytesIO(blob)) as archive:
        if "report.json" not in archive.namelist():
            return None
        with archive.open("report.json") as handle:
            data = json.loads(handle.read(1_000_000))
    return data if isinstance(data, dict) else None


# ─── CI diagnosis input ─────────────────────────────────────────────────────


def failed_jobs(gh: GitHub, run_id: int, attempt: int, *, limit: int = 6) -> list[FailedJob]:
    jobs = gh.paged(f"{gh.r}/actions/runs/{run_id}/attempts/{attempt}/jobs", "jobs", max_pages=3)
    found = []
    for job in jobs:
        if job.get("conclusion") not in FAILED_JOB:
            continue
        step = next((s.get("name", "") for s in job.get("steps", []) if s.get("conclusion") in FAILED_JOB), "")
        try:
            raw = gh.get(f"{gh.r}/actions/jobs/{job['id']}/logs", raw=True, accept="application/vnd.github+json")
            log = log_excerpt(raw.decode("utf-8", "replace"), max_lines=400, max_chars=40_000)
        except GitHubError as exc:
            log = f"(log unavailable: {exc.status})"
        found.append(FailedJob(job.get("name", ""), step, job.get("conclusion", "failure"), log))
        if len(found) >= limit:
            break
    return found


def ci_runs(gh: GitHub, cfg: Config, sha: str) -> list[Run]:
    data = gh.get(f"{gh.r}/actions/workflows/{cfg.ci_workflow}/runs?head_sha={sha}&event=pull_request&per_page=30")
    return [Run(id=r["id"], attempt=r.get("run_attempt", 1), head_sha=r["head_sha"], status=r["status"],
                conclusion=r.get("conclusion"), event=r.get("event", ""), created_at=r.get("created_at", ""),
                updated_at=r.get("updated_at", ""), url=r.get("html_url", ""))
            for r in data.get("workflow_runs", [])]


UNRESOLVED_QUERY = """
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { reviewThreads(first: 100) { nodes { isResolved } pageInfo { hasNextPage } } }
  }
}"""


# ─── Snapshots ──────────────────────────────────────────────────────────────


def pr_snapshot(gh: GitHub, cfg: Config, number: int, *, ledger: Ledger | None, trust: Trust,
                agent_runs: list[AgentRun], sleep: Callable[[float], None] = time.sleep) -> PRSnapshot:
    pr = gh.get(f"{gh.r}/pulls/{number}")
    for _ in range(3):
        if pr.get("state") != "open" or pr.get("mergeable") is not None:
            break
        sleep(2)  # GitHub computes mergeability lazily, after the first read
        pr = gh.get(f"{gh.r}/pulls/{number}")
    head_sha = pr["head"]["sha"]
    snap = PRSnapshot(
        repo=gh.repo, number=number, url=pr.get("html_url", ""), title=pr.get("title", ""), state=pr["state"],
        merged=bool(pr.get("merged")), draft=bool(pr.get("draft")), head_ref=pr["head"]["ref"], head_sha=head_sha,
        head_repo=((pr["head"].get("repo") or {}).get("full_name") or ""), base_ref=pr["base"]["ref"],
        labels={label["name"] for label in pr.get("labels", [])}, mergeable=pr.get("mergeable"),
        mergeable_state=pr.get("mergeable_state") or "unknown", merge_commit_sha=pr.get("merge_commit_sha"),
        task=parse_task_block(pr.get("body") or ""),
    )
    snap.label_events = label_events(gh, number, trust)
    if snap.state != "open" or snap.head_repo != gh.repo:
        return snap
    author = (pr.get("user") or {}).get("login", "")
    snap.author, snap.author_trusted = author, trust(author)

    snap.ci_runs = ci_runs(gh, cfg, head_sha)
    finished = [r for r in snap.ci_runs if r.status == "completed" and r.conclusion not in ("success", "neutral", "skipped")]
    if finished:
        latest = max(snap.ci_runs, key=lambda r: (r.id, r.attempt))
        key = run_key(latest.id, latest.attempt)
        if latest in finished and not (ledger and ledger.diagnosis(key)):
            snap.failed_jobs[key] = failed_jobs(gh, latest.id, latest.attempt)

    checks = sorted(gh.paged(f"{gh.r}/commits/{head_sha}/check-runs", "check_runs", max_pages=3), key=lambda c: c["id"])
    snap.checks = [Check(c["name"], c["status"], c.get("conclusion")) for c in checks]
    snap.reviews = [
        Review(user=login, state=rv.get("state", ""), commit_id=rv.get("commit_id", ""),
               submitted_at=rv.get("submitted_at") or "", trusted=_human_reviewer(trust, login, author))
        for rv in gh.paged(f"{gh.r}/pulls/{number}/reviews", max_pages=5)
        for login in [(rv.get("user") or {}).get("login", "")]
    ]
    owner, name = gh.repo.split("/")
    threads = gh.graphql(UNRESOLVED_QUERY, {"owner": owner, "name": name, "number": number})
    found = threads["repository"]["pullRequest"]["reviewThreads"]
    snap.unresolved_threads = sum(1 for n in found["nodes"] if not n.get("isResolved"))
    if (found.get("pageInfo") or {}).get("hasNextPage"):
        snap.unresolved_threads += 1  # more than one page of threads: unread ones count as unresolved
    snap.files = [f["filename"] for f in gh.paged(f"{gh.r}/pulls/{number}/files", max_pages=30)]
    compare = gh.get(f"{gh.r}/compare/{urllib.parse.quote(cfg.base_branch)}...{head_sha}")
    snap.behind_by = compare.get("behind_by", 0)
    snap.head_message = gh.get(f"{gh.r}/commits/{head_sha}")["commit"]["message"]

    pending = {(r["attempt"], r["for_sha"]) for r in (ledger.remediations if ledger else []) if r["status"] == "dispatched"}
    for run in agent_runs:
        if run.mode == "remediate" and run.pr == number:
            snap.agent_runs.append(run)
            enrich_agent_run(gh, run, need_report=(run.attempt, run.sha) in pending and run.report is None)
    return snap


def task_snapshot(gh: GitHub, cfg: Config, number: int, *, ledger: Ledger | None, trust: Trust,
                  agent_runs: list[AgentRun]) -> TaskSnapshot:
    issue = gh.get(f"{gh.r}/issues/{number}")
    snap = TaskSnapshot(repo=gh.repo, number=number, url=issue.get("html_url", ""), title=issue.get("title", ""),
                        body=issue.get("body") or "", state=issue.get("state", ""),
                        author=(issue.get("user") or {}).get("login", ""),
                        labels={label["name"] for label in issue.get("labels", [])})
    snap.author_trusted = trust(snap.author)
    snap.label_events = label_events(gh, number, trust)
    pending = bool(ledger and any(d["status"] == "dispatched" for d in ledger.dispatches))
    for run in agent_runs:
        if run.mode == "develop" and run.issue == number:
            snap.agent_runs.append(run)
            enrich_agent_run(gh, run, need_report=pending and run.report is None)
    return snap


# ─── Ledger storage ─────────────────────────────────────────────────────────


def load_ledger(gh: GitHub, cfg: Config, number: int) -> tuple[Ledger | None, int | None]:
    comments = gh.paged(f"{gh.r}/issues/{number}/comments", max_pages=30)
    return parse_ledger(comments, cfg.ledger_author)


def save_ledger(gh: GitHub, number: int, ledger: Ledger, comment_id: int | None) -> int:
    body = render_ledger(ledger, repo=gh.repo)
    if comment_id:
        gh.patch(f"{gh.r}/issues/comments/{comment_id}", {"body": body})
        return comment_id
    return gh.post(f"{gh.r}/issues/{number}/comments", {"body": body})["id"]


# ─── Which pull requests and issues a run reconciles ────────────────────────


def managed_targets(gh: GitHub, cfg: Config) -> tuple[set[int], set[int]]:
    prs = {
        p["number"] for p in gh.paged(f"{gh.r}/pulls?state=open&base={urllib.parse.quote(cfg.base_branch)}", max_pages=5)
        if LABEL in {label["name"] for label in p.get("labels", [])}
        and ((p.get("head") or {}).get("repo") or {}).get("full_name") == gh.repo
    }
    issues = {i["number"] for i in gh.paged(f"{gh.r}/issues?state=open&labels={urllib.parse.quote(LABEL)}", max_pages=5)
              if "pull_request" not in i}
    return prs, issues


WAKE_WORKFLOW = ".github/workflows/pr-autopilot-wake.yml"


def _closed_targets(gh: GitHub, branch: str, sha: str) -> set[int]:
    """Closed or merged pull requests whose last commit is `sha`. GitHub's list for a commit
    leaves out one that was closed without a merge, so they are looked up by branch."""
    head = urllib.parse.quote(f"{gh.repo.split('/')[0]}:{branch}", safe=":")
    found = gh.get(f"{gh.r}/pulls?state=closed&head={head}&sort=updated&direction=desc&per_page=10") or []
    return {int(pr["number"]) for pr in found if (pr.get("head") or {}).get("sha") == sha}


def event_targets(gh: GitHub, event_name: str, event: dict, inputs_pr: str = "") -> tuple[set[int], set[int]]:
    """Pull request and issue numbers the triggering event names. A hint: every one is re-read."""
    prs: set[int] = set()
    issues: set[int] = set()
    if event_name == "workflow_run" and event.get("workflow_run"):
        run = event["workflow_run"]
        if (run.get("head_repository") or {}).get("full_name") == gh.repo:
            prs |= {int(p["number"]) for p in run.get("pull_requests") or []}
            known_sha = re.fullmatch(r"[0-9a-f]{40}", run.get("head_sha") or "") is not None
            if not prs and known_sha:
                for pr in gh.get(f"{gh.r}/commits/{run['head_sha']}/pulls") or []:
                    if pr.get("state") == "open":
                        prs.add(int(pr["number"]))
            # Only the relay announces that a pull request was closed. Another one may be open
            # on the same commit, so this does not wait for the lookups above to find nothing.
            if known_sha and run.get("path") == WAKE_WORKFLOW and run.get("event") == "pull_request" and run.get("head_branch"):
                prs |= _closed_targets(gh, run["head_branch"], run["head_sha"])
    elif event_name == "issues" and event.get("issue") and "pull_request" not in event["issue"]:
        issues.add(int(event["issue"]["number"]))
    if inputs_pr and inputs_pr.strip().isdigit():
        prs.add(int(inputs_pr.strip()))
    return prs, issues
