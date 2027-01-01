"""Shared fixtures for the PR Autopilot tests (scripts/pr_autopilot/).

`FakeGitHub` answers the REST and GraphQL calls the orchestrator makes, from
in-memory state the test sets up, and records every write with the identity
that made it. Git is never faked: the lifecycle tests publish to a real bare
repository over file://, so the push, the fast-forward check and the commit
trailers are the real ones.
"""

from __future__ import annotations

import io
import itertools
import json
import os
import subprocess
import sys
import zipfile
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT / "scripts") not in sys.path:
    sys.path.insert(0, str(ROOT / "scripts"))

from pr_autopilot.model import (  # noqa: E402
    AgentRun,
    Check,
    FailedJob,
    LabelEvent,
    PRSnapshot,
    Review,
    Run,
    TaskSnapshot,
    run_key,
)

REPO = "octo/site"
API = "https://api.github.com"
WORKFLOW_TOKEN = "ghs_workflow"
APP_TOKEN = "ghs_app"
BOT = "github-actions[bot]"
APP_BOT = "autopilot-app[bot]"
MAINTAINER = "maint"
AUTHOR = "author"
T0 = "2026-12-11T10:00:00Z"
SHA_A = "a" * 40
SHA_B = "b" * 40
SHA_C = "c" * 40


# ─── Pure snapshots for the decision tests ──────────────────────────────────


def labelled(*names: str, actor: str = MAINTAINER, at: str = T0, trusted: bool = True) -> list[LabelEvent]:
    return [LabelEvent(name, "labeled", actor, at, trusted) for name in names]


def ci(run_id: int = 100, *, sha: str = SHA_A, conclusion: str | None = "success", status: str = "completed",
       attempt: int = 1, updated_at: str = T0) -> Run:
    return Run(id=run_id, attempt=attempt, head_sha=sha, status=status, conclusion=conclusion, event="pull_request",
               created_at=T0, updated_at=updated_at, url=f"https://github.com/{REPO}/actions/runs/{run_id}")


def snapshot(**overrides) -> PRSnapshot:
    snap = PRSnapshot(repo=REPO, number=7, url=f"https://github.com/{REPO}/pull/7", title="Add a feature",
                      state="open", merged=False, draft=False, head_ref="feature", head_sha=SHA_A, head_repo=REPO,
                      base_ref="main", author=AUTHOR, author_trusted=True)
    snap.labels = {"autopilot", "autopilot:merge"}
    snap.label_events = labelled("autopilot", "autopilot:merge")
    snap.checks = [Check("Backend Lint & Pytest (py3.11)", "completed", "success")]
    for key, value in overrides.items():
        setattr(snap, key, value)
    return snap


def failing(snap: PRSnapshot, run: Run, *jobs: FailedJob) -> PRSnapshot:
    snap.ci_runs = [*snap.ci_runs, run]
    snap.failed_jobs[run_key(run.id, run.attempt)] = list(jobs)
    return snap


def job(name: str = "Backend Lint & Pytest (py3.11)", step: str = "Run Backend Pytest Suite",
        log: str = "FAILED tests/test_calc.py::test_mul - AssertionError: assert 5 == 6",
        conclusion: str = "failure") -> FailedJob:
    return FailedJob(name, step, conclusion, log)


def agent_run(run_id: int, *, attempt: int = 1, sha: str = SHA_A, pr: int | None = 7, issue: int | None = None,
              status: str = "completed", conclusion: str | None = "success", report: dict | None = None,
              created_at: str = T0, mode: str = "remediate", current_job: str = "") -> AgentRun:
    return AgentRun(id=run_id, mode=mode, pr=pr, issue=issue, attempt=attempt, sha=sha, status=status,
                    conclusion=conclusion, created_at=created_at, report=report, current_job=current_job,
                    url=f"https://github.com/{REPO}/actions/runs/{run_id}")


def task(**overrides) -> TaskSnapshot:
    snap = TaskSnapshot(repo=REPO, number=5, url=f"https://github.com/{REPO}/issues/5", title="Add dark mode",
                        body="Please add it.", state="open", author=AUTHOR, author_trusted=True, labels={"autopilot"},
                        label_events=labelled("autopilot"))
    for key, value in overrides.items():
        setattr(snap, key, value)
    return snap


def review(user: str, state: str, *, at: str = T0, sha: str = SHA_A, trusted: bool = True) -> Review:
    return Review(user=user, state=state, commit_id=sha, submitted_at=at, trusted=trusted)


# ─── A fake GitHub ──────────────────────────────────────────────────────────


class FakeGitHub:
    """Enough of GitHub's API for the orchestrator, keyed by the caller's token."""

    def __init__(self, repo: str = REPO):
        self.repo = repo
        self.clock = T0
        self.ids = itertools.count(5000)
        self.users = {WORKFLOW_TOKEN: BOT, APP_TOKEN: APP_BOT}
        self.permissions = {MAINTAINER: "write", AUTHOR: "write", "outsider": "read"}
        self.pulls: dict[int, dict] = {}
        self.issues: dict[int, dict] = {}
        self.comments: dict[int, list[dict]] = {}
        self.events: dict[int, list[dict]] = {}
        self.ci: dict[int, dict] = {}
        self.agent: dict[int, dict] = {}
        self.check_runs: dict[str, list[dict]] = {}
        self.reviews: dict[int, list[dict]] = {}
        self.threads: dict[int, list[bool]] = {}
        self.behind: dict[str, int] = {}
        self.messages: dict[str, str] = {}
        self.main_sha = "0" * 40
        self.calls: list[tuple[str, str, str, object]] = []
        self.dispatches: list[dict] = []
        self.reruns: list[int] = []
        self.merges: list[dict] = []
        self.updates: list[dict] = []
        self.merge_status: int | None = None

    # ── setup helpers ──

    def add_pr(self, number: int, sha: str, *, ref: str = "feature", labels: tuple[str, ...] = ("autopilot", "autopilot:merge"),
               labeller: str = MAINTAINER, files: list[str] | None = None, body: str = "", author: str = AUTHOR) -> dict:
        self.pulls[number] = {"number": number, "state": "open", "merged": False, "draft": False, "title": "Add a feature",
                              "body": body, "user": {"login": author}, "head": {"ref": ref, "sha": sha, "repo": {"full_name": self.repo}},
                              "base": {"ref": "main"}, "labels": [], "mergeable": True, "mergeable_state": "clean",
                              "merge_commit_sha": None, "files": files or ["app/calc.py"],
                              "html_url": f"https://github.com/{self.repo}/pull/{number}"}
        for name in labels:
            self.label(number, name, labeller)
        return self.pulls[number]

    def add_issue(self, number: int, *, title: str = "Add dark mode", body: str = "Please add it.",
                  labels: tuple[str, ...] = ("autopilot",), labeller: str = MAINTAINER, author: str = AUTHOR) -> dict:
        self.issues[number] = {"number": number, "state": "open", "title": title, "body": body, "labels": [],
                               "user": {"login": author}, "html_url": f"https://github.com/{self.repo}/issues/{number}"}
        for name in labels:
            self.label(number, name, labeller)
        return self.issues[number]

    def _item(self, number: int) -> dict:
        return self.pulls.get(number) or self.issues[number]

    def label(self, number: int, name: str, actor: str, action: str = "labeled") -> None:
        item = self._item(number)
        names = [label["name"] for label in item["labels"]]
        if action == "labeled" and name not in names:
            item["labels"].append({"name": name})
        if action == "unlabeled":
            item["labels"] = [label for label in item["labels"] if label["name"] != name]
        self.events.setdefault(number, []).append({"event": action, "label": {"name": name}, "actor": {"login": actor},
                                                   "created_at": self.clock})

    def add_ci(self, run_id: int, sha: str, conclusion: str | None, *, status: str = "completed",
               jobs: list[dict] | None = None, attempt: int = 1) -> None:
        run = self.ci.setdefault(run_id, {"id": run_id, "head_sha": sha, "event": "pull_request", "attempts": {},
                                          "created_at": self.clock, "path": ".github/workflows/ci.yml",
                                          "html_url": f"https://github.com/{self.repo}/actions/runs/{run_id}"})
        run.update({"run_attempt": attempt, "status": status, "conclusion": conclusion, "updated_at": self.clock})
        run["attempts"][attempt] = [dict(j, id=next(self.ids)) for j in (jobs or [])]

    def set_check(self, sha: str, name: str, conclusion: str | None, status: str = "completed") -> None:
        runs = [c for c in self.check_runs.get(sha, []) if c["name"] != name]
        runs.append({"id": next(self.ids), "name": name, "status": status, "conclusion": conclusion})
        self.check_runs[sha] = runs

    def add_agent_run(self, run_id: int, inputs: dict, *, status: str = "in_progress", conclusion: str | None = None,
                      job: str = "Autopilot: Agent", step: str = "Run the Agent") -> dict:
        title = (f"autopilot {inputs['mode']} pr-{inputs.get('pr', '')} issue-{inputs.get('issue', '')} "
                 f"attempt-{inputs['attempt']} sha-{inputs.get('head_sha', '')}")
        self.agent[run_id] = {"id": run_id, "display_title": title, "status": status, "conclusion": conclusion,
                              "created_at": self.clock, "html_url": f"https://github.com/{self.repo}/actions/runs/{run_id}",
                              "head_sha": self.main_sha, "head_branch": "main", "path": ".github/workflows/pr-autopilot-agent.yml",
                              "artifacts": {}, "job": job, "step": step}
        return self.agent[run_id]

    def finish_agent_run(self, run_id: int, report: dict, conclusion: str = "success") -> None:
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as archive:
            archive.writestr("report.json", json.dumps(report))
        self.agent[run_id].update({"status": "completed", "conclusion": conclusion})
        self.agent[run_id]["artifacts"]["autopilot-report"] = buffer.getvalue()

    def push(self, number: int, sha: str, message: str) -> None:
        self.pulls[number]["head"]["sha"] = sha
        self.messages[sha] = message

    def ledger_comments(self, number: int) -> list[dict]:
        return [c for c in self.comments.get(number, []) if "pr-autopilot:ledger" in c["body"]]

    def ledger(self, number: int):
        from pr_autopilot.model import parse_ledger

        return parse_ledger(self.comments.get(number, []), BOT)[0]

    def writes(self) -> list[tuple[str, str, str, object]]:
        return [c for c in self.calls if c[0] != "GET" and c[1] != "/graphql"]

    # ── the transport ──

    def __call__(self, method: str, url: str, headers: dict, body: bytes | None, timeout: int = 60):
        token = headers.get("Authorization", "").removeprefix("Bearer ").strip()
        login = self.users.get(token, token or "anonymous")
        parts = urlsplit(url)
        path = unquote(parts.path)
        query = {k: v[0] for k, v in parse_qs(parts.query).items()}
        data = json.loads(body) if body else None
        self.calls.append((method, path, login, data))
        try:
            status, payload = self.route(method, path, query, data, login)
        except KeyError as exc:
            status, payload = 404, {"message": f"Not Found: {exc}"}
        if isinstance(payload, bytes):
            return status, {}, payload
        return status, {}, json.dumps(payload).encode() if payload is not None else b""

    def _page(self, items: list, query: dict) -> list:
        page = int(query.get("page", 1))
        size = int(query.get("per_page", 30))
        return items[(page - 1) * size: page * size]

    def _pull_json(self, pr: dict) -> dict:
        return {k: v for k, v in pr.items() if k != "files"}

    def route(self, method: str, path: str, query: dict, data, login: str):
        r = f"/repos/{self.repo}"
        seg = path[len(r):].strip("/").split("/") if path.startswith(r) else None
        if path == "/graphql":
            number = data["variables"]["number"]
            nodes = [{"isResolved": resolved} for resolved in self.threads.get(number, [])]
            return 200, {"data": {"repository": {"pullRequest": {"reviewThreads": {"nodes": nodes}}}}}
        if path.startswith("/fake-artifact/"):
            _, _, run_id, name = path.split("/")
            return 200, self.agent[int(run_id)]["artifacts"][name]
        if seg is None:
            return 404, {"message": "Not Found"}
        if seg == [""]:
            return 200, {"allow_squash_merge": True, "allow_merge_commit": True, "allow_rebase_merge": True}
        head, rest = seg[0], seg[1:]

        if head == "collaborators":
            perm = self.permissions.get(rest[0])
            return (200, {"permission": perm}) if perm else (404, {"message": "Not a collaborator"})
        if head == "branches":
            return 200, {"commit": {"sha": self.main_sha}}
        if head == "compare":
            sha = rest[0].split("...")[1]
            return 200, {"behind_by": self.behind.get(sha, 0)}
        if head == "commits":
            sha = rest[0]
            if rest[1:] == ["check-runs"]:
                return 200, {"check_runs": self._page(self.check_runs.get(sha, []), query)}
            if rest[1:] == ["pulls"]:
                return 200, [self._pull_json(p) for p in self.pulls.values() if p["head"]["sha"] == sha]
            return 200, {"sha": sha, "commit": {"message": self.messages.get(sha, "a commit")}}

        if head == "pulls" and not rest:
            if method == "POST":
                number = max([*self.pulls, *self.issues, 0]) + 1
                self.pulls[number] = {"number": number, "state": "open", "merged": False, "draft": False,
                                      "title": data["title"], "body": data["body"], "user": {"login": login},
                                      "head": {"ref": data["head"], "sha": "f" * 40, "repo": {"full_name": self.repo}},
                                      "base": {"ref": data["base"]}, "labels": [], "mergeable": True,
                                      "mergeable_state": "clean", "merge_commit_sha": None, "files": [],
                                      "html_url": f"https://github.com/{self.repo}/pull/{number}"}
                return 201, self._pull_json(self.pulls[number])
            owner = self.repo.split("/")[0]
            listed = [self._pull_json(p) for p in self.pulls.values() if p["state"] == query.get("state", "open")
                      and p["base"]["ref"] == query.get("base", p["base"]["ref"])
                      and query.get("head", f"{owner}:{p['head']['ref']}") == f"{owner}:{p['head']['ref']}"]
            return 200, self._page(listed, query)
        if head == "pulls":
            number = int(rest[0])
            pr = self.pulls[number]
            sub = rest[1:]
            if not sub:
                return 200, self._pull_json(pr)
            if sub == ["files"]:
                return 200, self._page([{"filename": f} for f in pr["files"]], query)
            if sub == ["reviews"]:
                if method == "POST":
                    return 422, {"message": "the fake refuses reviews: the autopilot must never review"}
                return 200, self._page(self.reviews.get(number, []), query)
            if sub == ["update-branch"] and method == "PUT":
                if data.get("expected_head_sha") != pr["head"]["sha"]:
                    return 422, {"message": "expected head sha didn't match current head ref"}
                self.updates.append({"number": number, "by": login, **data})
                return 202, {"message": "Updating pull request branch."}
            if sub == ["merge"] and method == "PUT":
                if self.merge_status:
                    return self.merge_status, {"message": "Base branch was modified" if self.merge_status == 409 else "Not mergeable"}
                if data.get("sha") != pr["head"]["sha"]:
                    return 409, {"message": "Head branch was modified. Review and try the merge again."}
                pr.update({"state": "closed", "merged": True, "merge_commit_sha": "e" * 40})
                self.merges.append({"number": number, "by": login, **data})
                return 200, {"sha": "e" * 40, "merged": True, "message": "Pull Request successfully merged"}

        if head == "issues" and not rest:
            label = query.get("labels")
            items = [dict(i) for i in self.issues.values() if i["state"] == "open"
                     and label in {x["name"] for x in i["labels"]}]
            items += [dict(self._pull_json(p), pull_request={}) for p in self.pulls.values() if p["state"] == "open"
                      and label in {x["name"] for x in p["labels"]}]
            return 200, self._page(items, query)
        if head == "issues" and rest[0] == "comments":
            comment = next(c for cs in self.comments.values() for c in cs if c["id"] == int(rest[1]))
            if comment["user"]["login"] != login:
                return 403, {"message": "only the author may edit a comment"}
            comment["body"] = data["body"]
            return 200, comment
        if head == "issues":
            number = int(rest[0])
            sub = rest[1:]
            if not sub:
                if number in self.pulls:
                    return 200, dict(self._pull_json(self.pulls[number]), pull_request={})
                return 200, self.issues[number]
            if sub == ["events"]:
                return 200, self._page(self.events.get(number, []), query)
            if sub == ["labels"]:
                if method == "POST":
                    for name in data["labels"]:
                        self.label(number, name, login)
                return 200, self._page(self._item(number)["labels"], query)
            if sub == ["comments"]:
                if method == "POST":
                    comment = {"id": next(self.ids), "user": {"login": login}, "body": data["body"],
                               "created_at": self.clock}
                    self.comments.setdefault(number, []).append(comment)
                    return 201, comment
                return 200, self._page(self.comments.get(number, []), query)

        if head == "actions":
            return self._actions(method, rest, query, data, login)
        return 404, {"message": f"no fake for {method} {path}"}

    def _actions(self, method: str, rest: list[str], query: dict, data, login: str):
        if rest[0] == "workflows":
            workflow = rest[1]
            if rest[2] == "dispatches":
                self.dispatches.append({"workflow": workflow, "ref": data["ref"], "inputs": data["inputs"], "by": login})
                return 204, None
            if workflow == "ci.yml":
                runs = [self._ci_json(r) for r in self.ci.values() if r["head_sha"] == query.get("head_sha")]
                return 200, {"workflow_runs": runs}
            runs = sorted(self.agent.values(), key=lambda r: -r["id"])
            return 200, {"workflow_runs": [{k: v for k, v in r.items() if k not in ("artifacts", "job", "step")} for r in runs]}
        if rest[0] == "jobs":
            for run in self.ci.values():
                for jobs in run["attempts"].values():
                    for j in jobs:
                        if j["id"] == int(rest[1]):
                            return 200, j.get("log", "").encode()
            raise KeyError(rest[1])
        if rest[0] == "runs":
            run_id = int(rest[1])
            sub = rest[2:]
            if not sub:
                return 200, self._ci_json(self.ci[run_id]) if run_id in self.ci else self.agent[run_id]
            if sub == ["rerun-failed-jobs"]:
                self.reruns.append(run_id)
                return 201, None
            if sub[0] == "attempts":
                jobs = self.ci[run_id]["attempts"][int(sub[1])]
                return 200, {"jobs": self._page([{k: v for k, v in j.items() if k != "log"} for j in jobs], query)}
            if sub == ["jobs"]:
                run = self.agent[run_id]
                return 200, {"jobs": [{"name": run["job"], "status": run["status"],
                                       "steps": [{"name": run["step"], "status": run["status"]}]}]}
            if sub == ["artifacts"]:
                names = [n for n in self.agent[run_id]["artifacts"] if n == query.get("name")]
                return 200, {"artifacts": [{"name": n, "archive_download_url": f"{API}/fake-artifact/{run_id}/{n}"}
                                           for n in names]}
        raise KeyError("/".join(rest))

    def _ci_json(self, run: dict) -> dict:
        return {k: v for k, v in run.items() if k != "attempts"}


def ci_job(name: str, step: str, log: str, conclusion: str = "failure") -> dict:
    return {"name": name, "conclusion": conclusion, "status": "completed", "log": log,
            "steps": [{"name": "Checkout Code", "conclusion": "success"}, {"name": step, "conclusion": conclusion}]}


# ─── Real git ───────────────────────────────────────────────────────────────

GIT_ENV = {"GIT_AUTHOR_NAME": "Test", "GIT_AUTHOR_EMAIL": "test@example.invalid", "GIT_COMMITTER_NAME": "Test",
           "GIT_COMMITTER_EMAIL": "test@example.invalid", "GIT_CONFIG_NOSYSTEM": "1", "GIT_TERMINAL_PROMPT": "0"}


def git(cwd: Path, *args: str) -> str:
    env = {**{k: v for k, v in os.environ.items() if not k.startswith("GIT_")}, **GIT_ENV,
           "GIT_CONFIG_COUNT": "2", "GIT_CONFIG_KEY_0": "init.defaultBranch", "GIT_CONFIG_VALUE_0": "main",
           "GIT_CONFIG_KEY_1": "core.hooksPath", "GIT_CONFIG_VALUE_1": "/dev/null"}
    proc = subprocess.run(["git", *args], cwd=cwd, env=env, capture_output=True, text=True)
    if proc.returncode != 0:
        raise AssertionError(f"git {' '.join(args)} failed: {proc.stderr}")
    return proc.stdout.strip()


def write_tree(root: Path, files: dict[str, str]) -> None:
    for name, text in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")


def make_remote(tmp: Path, main_files: dict[str, str]) -> tuple[Path, Path]:
    """A bare repository with a `main` branch, and the working clone that seeded it."""
    bare = tmp / "remote.git"
    seed = tmp / "seed"
    git(tmp, "init", "-q", "--bare", str(bare))
    seed.mkdir()
    git(seed, "init", "-q")
    write_tree(seed, main_files)
    git(seed, "add", "-A")
    git(seed, "commit", "-q", "-m", "initial")
    git(seed, "remote", "add", "origin", bare.as_uri())
    git(seed, "push", "-q", "origin", "HEAD:refs/heads/main")
    return bare, seed


def commit_branch(seed: Path, branch: str, files: dict[str, str], message: str) -> str:
    git(seed, "checkout", "-q", "-B", branch)
    write_tree(seed, files)
    git(seed, "add", "-A")
    git(seed, "commit", "-q", "-m", message)
    git(seed, "push", "-q", "origin", f"HEAD:refs/heads/{branch}")
    return git(seed, "rev-parse", "HEAD")


def checkout(bare: Path, sha: str, dest: Path) -> Path:
    git(bare.parent, "clone", "-q", bare.as_uri(), str(dest))
    git(dest, "checkout", "-q", "--detach", sha)
    return dest
