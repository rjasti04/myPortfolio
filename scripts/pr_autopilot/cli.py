"""Entry points the three workflows call: `python -m pr_autopilot <command>`.

Every input arrives through the environment (`INPUT_*`, mapped by the workflow
from `inputs.*`), never interpolated into a shell line, and is validated here
before it is used. Each command is a function of a `Runtime`, so the tests run
the same code the workflows do with a fake GitHub and a local git remote.

    reconcile      decide for every pull request and issue the event names
    agent-prepare  check a dispatch against GitHub and the ledger; write the prompt
    agent-run      run Claude Code headless on the prepared prompt
    agent-finish   build the patch, guard it, prove it locally, write the report
    publish        re-check everything, then push the fix or open the pull request
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from . import config as config_mod
from .apptoken import writer_factory
from .classify import classify_job
from .config import LABEL, MERGE_LABEL, MODES, Config
from .execute import Reconciler, utcnow
from .github import GitHub, GitHubError, Trust, event_targets, failed_jobs, load_ledger, managed_targets
from .gitops import GitError, Superseded, commit_message, make_patch, publish_branch, publish_fix, run_validation
from .guard import GuardResult, Staged, check_with_config
from .model import TRAILER_RE, encode_json_block, parse_task_block, run_key

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_CONFIG = ROOT / ".github" / "pr-autopilot.json"
SHA_RE = re.compile(r"[0-9a-f]{40}")
SUCCESS = {"remediate": "fixed", "develop": "implemented"}
AGENT_OUTCOMES = {"fixed", "implemented", "not_code_fixable", "gave_up"}
SECRET_NAME = re.compile(r"TOKEN|SECRET|PASSWORD|PRIVATE_KEY|API_KEY|CREDENTIAL", re.IGNORECASE)
# "Fixes #12" in a merged pull request closes issue 12; agent text must not.
CLOSING_RE = re.compile(r"(?i)\b(close[sd]?|fix(?:e[sd])?|resolve[sd]?)"
                        r"(?=\s*:?\s+(?:(?:[\w.-]+/[\w.-]+)?#\d|https?://\S+/(?:issues|pull)/\d))")
TIMESTAMP_RE = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ")
FOOTER = "\n\n<sub>Posted by PR Autopilot.</sub>"


class Refused(Exception):
    """A dispatch the facts no longer support. Not an error: reported, never published."""

    def __init__(self, outcome: str, message: str):
        super().__init__(message)
        self.outcome = outcome


@dataclass
class Runtime:
    env: Mapping[str, str] = field(default_factory=lambda: dict(os.environ))
    transport: Any = None
    now: Callable[[], str] = utcnow
    sleep: Callable[[float], None] = time.sleep
    claude: Callable[[list[str], str, dict, str, int], tuple[int, str]] | None = None
    outputs: dict[str, str] = field(default_factory=dict)

    @property
    def repo(self) -> str:
        return self.env["GITHUB_REPOSITORY"]

    @property
    def api_url(self) -> str:
        return self.env.get("GITHUB_API_URL", "https://api.github.com")

    def github(self) -> GitHub:
        return GitHub(self.env.get("GITHUB_TOKEN", ""), self.repo, api_url=self.api_url, transport=self.transport,
                      sleep=self.sleep)

    def writer(self, permissions: dict[str, str]) -> GitHub | None:
        return writer_factory(self.repo, api_url=self.api_url, env=dict(self.env), transport=self.transport)(permissions)

    def output(self, key: str, value: str) -> None:
        self.outputs[key] = value
        path = self.env.get("GITHUB_OUTPUT")
        if path:
            with open(path, "a", encoding="utf-8") as handle:
                handle.write(f"{key}={value}\n")

    def summary(self, text: str) -> None:
        path = self.env.get("GITHUB_STEP_SUMMARY")
        if path:
            with open(path, "a", encoding="utf-8") as handle:
                handle.write(text + "\n")
        print(text)

    def run_url(self) -> str:
        run_id = self.env.get("GITHUB_RUN_ID")
        server = self.env.get("GITHUB_SERVER_URL", "https://github.com")
        return f"{server}/{self.repo}/actions/runs/{run_id}" if run_id else ""

    def state_dir(self) -> Path:
        base = self.env.get("AUTOPILOT_STATE") or str(Path(self.env.get("RUNNER_TEMP", "/tmp")) / "autopilot")
        path = Path(base)
        path.mkdir(parents=True, exist_ok=True)
        return path

    def remote(self) -> str:
        server = self.env.get("GITHUB_SERVER_URL", "https://github.com")
        return self.env.get("AUTOPILOT_GIT_REMOTE") or f"{server}/{self.repo}.git"


# ─── small helpers ──────────────────────────────────────────────────────────


def load_config(path: str | None) -> Config:
    return config_mod.load(path or DEFAULT_CONFIG)


def read_json(path: Path, limit: int = 2_000_000) -> dict | None:
    try:
        if not path.is_file() or path.stat().st_size > limit:
            return None
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def write_json(path: Path, data: dict) -> None:
    path.write_text(json.dumps(data, indent=2, sort_keys=True), encoding="utf-8")


def _number(value: str | None, name: str, *, required: bool = True) -> int | None:
    value = (value or "").strip()
    if not value:
        if required:
            raise ValueError(f"input {name} is required")
        return None
    if not re.fullmatch(r"\d{1,10}", value):
        raise ValueError(f"input {name} must be a number")
    return int(value)


def read_inputs(env: Mapping[str, str]) -> dict:
    mode = (env.get("INPUT_MODE") or "").strip()
    if mode not in SUCCESS:
        raise ValueError("input mode must be remediate or develop")
    inputs: dict[str, Any] = {"mode": mode, "attempt": _number(env.get("INPUT_ATTEMPT"), "attempt")}
    if not 1 <= inputs["attempt"] <= 99:
        raise ValueError("input attempt must be between 1 and 99")
    if mode == "remediate":
        inputs["pr"] = _number(env.get("INPUT_PR"), "pr")
        inputs["ci_run"] = _number(env.get("INPUT_CI_RUN"), "ci_run")
        sha = (env.get("INPUT_HEAD_SHA") or "").strip()
        if not SHA_RE.fullmatch(sha):
            raise ValueError("input head_sha must be a full 40-character commit sha")
        inputs["head_sha"] = sha
    else:
        inputs["issue"] = _number(env.get("INPUT_ISSUE"), "issue", required=False)
        inputs["task"] = (env.get("INPUT_TASK") or "").strip()[:20_000]
        if not inputs["issue"] and not inputs["task"]:
            raise ValueError("develop needs an issue or a task")
        inputs["automerge"] = (env.get("INPUT_AUTOMERGE") or "false").strip() == "true"
    return inputs


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", (text or "").lower()).strip("-")[:40].strip("-") or "task"


def develop_branch(task_id: str, title: str, attempt: int) -> str:
    return f"autopilot/{task_id}-{slug(title)}-a{attempt}"


def scrub_env(env: Mapping[str, str], keep: tuple[str, ...] = ()) -> dict:
    """The environment minus anything that looks like a credential, for code that runs the branch's code."""
    return {k: v for k, v in env.items() if k in keep or not SECRET_NAME.search(k)}


def sanitize(text: Any, limit: int = 4000) -> str:
    """Agent-written text bound for a commit or pull request: no hidden blocks, trailers or mentions."""
    text = str(text or "")[:limit]
    text = text.replace("<!--", "&lt;!--").replace("-->", "--&gt;")
    text = TRAILER_RE.sub(lambda m: "> " + m.group(0), text)
    text = CLOSING_RE.sub(lambda m: m.group(1)[0] + "\u200b" + m.group(1)[1:], text)
    return re.sub(r"@(?=[A-Za-z0-9])", "@\u200b", text)


def text_list(value: Any, limit: int = 30) -> list[str]:
    if isinstance(value, str):
        value = [value]
    if not isinstance(value, list):
        return []
    return [sanitize(v, 500) for v in value[:limit] if isinstance(v, (str, int, float))]


TEXT_FIELDS = {"summary": 4000, "root_cause": 2000, "title": 120, "commit_subject": 72, "classification": 60}
LIST_FIELDS = ("changes", "tests_added", "known_limitations", "risks", "expected_behavior")


def clean_report(report: dict) -> dict:
    """The agent job's report, re-sanitised by the job that publishes it.

    The agent job runs the branch's code, which can write its report artifact
    directly, so nothing it sanitised is taken on trust: every field bound for
    a commit, a pull request or the ledger is cleaned again here.
    """
    clean = dict(report)
    for key, limit in TEXT_FIELDS.items():
        clean[key] = sanitize(report.get(key), limit)
    for key in LIST_FIELDS:
        clean[key] = text_list(report.get(key))
    clean["validation"] = [
        {"command": sanitize(v.get("command"), 200), "passed": v.get("passed") is True,
         "exit_code": v.get("exit_code") if isinstance(v.get("exit_code"), int) else None}
        for v in (report.get("validation") if isinstance(report.get("validation"), list) else [])[:20]
        if isinstance(v, dict)
    ]
    stamps = report.get("timestamps") if isinstance(report.get("timestamps"), dict) else {}
    clean["timestamps"] = {k: v for k, v in stamps.items()
                           if k in ("received_at", "prepared_at", "implementing_at", "validation_at")
                           and isinstance(v, str) and TIMESTAMP_RE.fullmatch(v)}
    clean["files"], clean["guard"] = [], None  # set from this job's own guard run
    return clean


def trusted_author(gh: GitHub, cfg: Config, login: str | None) -> bool:
    """A human with write access, or a configured bot: whose text may become an agent's task."""
    return Trust(gh, cfg)(login)


def _ledger_entry(gh: GitHub, cfg: Config, number: int, match: Callable[[dict], bool], kind: str,
                  sleep: Callable[[float], None]) -> tuple[Any, dict | None]:
    """The ledger's record of this dispatch. Retried briefly: the reconciler writes it just before dispatching."""
    ledger, entry = None, None
    for attempt in range(3):
        ledger, _ = load_ledger(gh, cfg, number)
        items = (ledger.remediations if kind == "pr" else ledger.dispatches) if ledger else []
        entry = next((e for e in reversed(items) if match(e)), None)
        if entry is not None:
            break
        if attempt < 2:
            sleep(5)
    return ledger, entry


# ─── reconcile ──────────────────────────────────────────────────────────────


def cmd_reconcile(args: argparse.Namespace, rt: Runtime) -> int:
    mode = (rt.env.get("PR_AUTOPILOT_MODE") or "off").strip().lower()
    if mode not in MODES:
        rt.summary(f"PR_AUTOPILOT_MODE={mode!r} is not one of {MODES}; doing nothing.")
        return 1
    if mode == "off":
        rt.output("privileged", "")
        rt.summary("PR Autopilot is off (set the PR_AUTOPILOT_MODE variable to observe or on).")
        return 0
    cfg = load_config(args.config)
    gh = rt.github()
    if args.privileged:
        prs = {int(n) for n in re.findall(r"\d+", args.prs or "")}
        issues: set[int] = set()
    else:
        event_name = rt.env.get("GITHUB_EVENT_NAME", "")
        event = read_json(Path(rt.env["GITHUB_EVENT_PATH"])) if rt.env.get("GITHUB_EVENT_PATH") else None
        prs, issues = event_targets(gh, event_name, event or {}, args.pr or "")
        if event_name in ("schedule", "push") or (event_name == "workflow_dispatch" and not prs):
            more_prs, more_issues = managed_targets(gh, cfg)
            prs |= more_prs
            issues |= more_issues
    reconciler = Reconciler(gh, cfg, mode=mode, writer=rt.writer if args.privileged else None, now=rt.now,
                            sleep=rt.sleep, run_url=rt.run_url())
    out = reconciler.reconcile(prs, issues, privileged=args.privileged)
    rt.output("privileged", " ".join(str(n) for n in out.privileged))
    title = "PR Autopilot: merge and branch updates" if args.privileged else f"PR Autopilot ({mode})"
    rt.summary(f"### {title}\n" + ("\n".join(f"- {line}" for line in out.lines) or "- Nothing to reconcile."))
    for error in out.errors:
        rt.summary(f"::error::{error}")
    return 1 if out.errors else 0


# ─── agent-prepare ──────────────────────────────────────────────────────────


def _prepare_remediation(inputs: dict, cfg: Config, gh: GitHub, rt: Runtime, report_path: Path) -> dict:
    number, sha, ci_run, attempt = inputs["pr"], inputs["head_sha"], inputs["ci_run"], inputs["attempt"]
    pr = gh.get(f"{gh.r}/pulls/{number}")
    if pr.get("state") != "open":
        raise Refused("superseded", f"#{number} is no longer open")
    if (pr["head"].get("repo") or {}).get("full_name") != gh.repo or pr["head"]["ref"] == cfg.base_branch:
        raise Refused("guard_rejected", "the head branch is not a branch of this repository")
    if pr["base"]["ref"] != cfg.base_branch:
        raise Refused("superseded", f"#{number} no longer targets {cfg.base_branch}")
    if LABEL not in {label["name"] for label in pr.get("labels", [])}:
        raise Refused("superseded", f"the {LABEL} label was removed")
    if pr["head"]["sha"] != sha:
        raise Refused("superseded", f"the head moved from {sha[:7]} to {pr['head']['sha'][:7]}")
    ledger, entry = _ledger_entry(gh, cfg, number, lambda e: e["attempt"] == attempt and e["for_sha"] == sha
                                  and e["ci_run"] == ci_run, "pr", rt.sleep)
    if entry is None or entry["status"] != "dispatched":
        raise Refused("superseded", "the ledger holds no open dispatch for this attempt; only the orchestrator dispatches")
    run = gh.get(f"{gh.r}/actions/runs/{ci_run}")
    if run.get("head_sha") != sha or run.get("path") != f".github/workflows/{cfg.ci_workflow}":
        raise Refused("guard_rejected", f"CI run {ci_run} is not a {cfg.ci_workflow} run for {sha[:7]}")
    ci_attempt = int(run.get("run_attempt") or 1)
    known = {j["job"]: j for j in (ledger.diagnosis(run_key(ci_run, ci_attempt)) or {}).get("jobs", [])}
    diagnoses = []
    for job in failed_jobs(gh, ci_run, ci_attempt):
        found = known.get(job.name) or classify_job(job.name, job.step, job.conclusion, job.log,
                                                    step_categories=cfg.step_categories, app_paths=cfg.app_paths).to_dict()
        diagnoses.append({"job": job.name, "step": job.step or found.get("step", ""), "category": found["category"],
                          "evidence": found.get("evidence", ""), "excerpt": job.log})
    jobs = [d["job"] for d in diagnoses]
    validation = cfg.validation_for(jobs) or cfg.validation_for(list(cfg.checks))
    previous = [{"attempt": r["attempt"], "status": r["status"], "root_cause": r.get("root_cause", "")}
                for r in ledger.in_epoch(ledger.remediations) if r["attempt"] < attempt]
    return {
        "mode": "remediate", "repo": gh.repo, "pr": number, "title": pr.get("title", ""), "branch": pr["head"]["ref"],
        "head_sha": sha, "checkout_sha": sha, "ci_run": ci_run, "ci_attempt": ci_attempt,
        "ci_url": run.get("html_url", ""), "attempt": attempt, "max_attempts": cfg.max_remediation_attempts,
        "task_id": ledger.task_id or f"pr-{number}", "diagnoses": diagnoses, "previous": previous,
        "validation": validation, "forbidden": cfg.guard["forbidden_paths"].get("remediate", []),
        "report_path": str(report_path),
    }


def _prepare_develop(inputs: dict, cfg: Config, gh: GitHub, rt: Runtime, report_path: Path) -> dict:
    attempt = inputs["attempt"]
    received_at = rt.now()
    if inputs["issue"]:
        number = inputs["issue"]
        issue = gh.get(f"{gh.r}/issues/{number}")
        if "pull_request" in issue:
            raise Refused("guard_rejected", f"#{number} is a pull request, not a task issue")
        if issue.get("state") != "open":
            raise Refused("superseded", f"issue #{number} is closed")
        if LABEL not in {label["name"] for label in issue.get("labels", [])}:
            raise Refused("superseded", f"the {LABEL} label was removed from issue #{number}")
        author = (issue.get("user") or {}).get("login")
        if not trusted_author(gh, cfg, author):
            raise Refused("guard_rejected", f"issue #{number} was opened by {author or 'an unknown user'}, who lacks "
                                            "write access; an agent only takes its task from a trusted author")
        _, entry = _ledger_entry(gh, cfg, number, lambda e: e["attempt"] == attempt, "task", rt.sleep)
        if entry is None or entry["status"] != "dispatched":
            raise Refused("superseded", "the ledger holds no open dispatch for this attempt; only the orchestrator dispatches")
        received_at = entry.get("dispatched_at") or received_at
        task_id, title = f"issue-{number}", issue.get("title", "")
        task = f"{title}\n\n{issue.get('body') or ''}"
        source = f"issue #{number} ({issue.get('html_url', '')})"
    else:
        number = None
        actor = rt.env.get("GITHUB_ACTOR")
        if not trusted_author(gh, cfg, actor):
            raise Refused("guard_rejected", f"{actor or 'an unknown user'} dispatched this task without write access")
        task_id = f"run-{rt.env.get('GITHUB_RUN_ID', '0')}"
        task = inputs["task"]
        title = task.splitlines()[0][:100] if task else "task"
        source = f"a workflow_dispatch by {rt.env.get('GITHUB_ACTOR', '?')}"
    base_sha = gh.get(f"{gh.r}/branches/{cfg.base_branch}")["commit"]["sha"]
    validation = cfg.agent["develop_validation"] or cfg.validation_for(list(cfg.checks))
    return {
        "mode": "develop", "repo": gh.repo, "issue": number, "task_id": task_id, "title": title, "source": source,
        "task": task, "base_branch": cfg.base_branch, "base_sha": base_sha, "checkout_sha": base_sha,
        "branch": develop_branch(task_id, title, attempt), "attempt": attempt, "automerge": inputs["automerge"],
        "validation": validation, "forbidden": cfg.guard["forbidden_paths"].get("develop", []),
        "sensitive": cfg.merge["approval_required_paths"], "received_at": received_at,
        "report_path": str(report_path),
    }


def base_report(inputs: dict, rt: Runtime, outcome: str, summary: str) -> dict:
    return {"version": 1, "mode": inputs.get("mode"), "outcome": outcome, "summary": summary[:1000],
            "root_cause": summary[:1000], "pr": inputs.get("pr"), "issue": inputs.get("issue"),
            "attempt": inputs.get("attempt"), "head_sha": inputs.get("head_sha"), "ci_run": inputs.get("ci_run"),
            "agent_run": rt.env.get("GITHUB_RUN_ID"), "published": None}


def cmd_agent_prepare(args: argparse.Namespace, rt: Runtime) -> int:
    from .prompts import develop_prompt, remediation_prompt

    state = rt.state_dir()
    try:
        inputs = read_inputs(rt.env)
    except ValueError as exc:
        rt.output("proceed", "false")
        write_json(state / "report.json", base_report({}, rt, "agent_error", f"invalid dispatch inputs: {exc}"))
        rt.summary(f"Refused: invalid dispatch inputs: {exc}")
        return 1
    cfg = load_config(args.config)
    gh = rt.github()
    report_path = state / "agent-report.json"
    try:
        if inputs["mode"] == "remediate":
            ctx = _prepare_remediation(inputs, cfg, gh, rt, report_path)
        else:
            ctx = _prepare_develop(inputs, cfg, gh, rt, report_path)
    except Refused as exc:
        rt.output("proceed", "false")
        write_json(state / "report.json", base_report(inputs, rt, exc.outcome, str(exc)))
        rt.summary(f"Not proceeding ({exc.outcome}): {exc}")
        return 0
    ctx["prepared_at"] = rt.now()
    prompt = remediation_prompt(ctx) if ctx["mode"] == "remediate" else develop_prompt(ctx)
    write_json(state / "context.json", ctx)
    (state / "prompt.md").write_text(prompt, encoding="utf-8")
    rt.output("proceed", "true")
    rt.output("checkout_sha", ctx["checkout_sha"])
    rt.summary(f"Prepared {ctx['mode']} attempt {ctx['attempt']} at {ctx['checkout_sha'][:7]}.")
    return 0


# ─── agent-run ──────────────────────────────────────────────────────────────


def claude_command(ctx: dict, cfg: Config, state: Path, binary: str = "claude") -> list[str]:
    agent = cfg.agent
    command = [binary, "-p", "--output-format", "json", "--no-session-persistence",
               "--max-budget-usd", str(agent["max_budget_usd"][ctx["mode"]]), "--add-dir", str(state)]
    if agent.get("model"):
        command += ["--model", agent["model"]]
    command += ["--allowedTools", *agent["allowed_tools"], "--disallowedTools", *agent["disallowed_tools"]]
    return command


def _run_claude(command: list[str], prompt: str, env: dict, cwd: str, timeout: int) -> tuple[int, str]:
    try:
        proc = subprocess.run(command, input=prompt.encode("utf-8"), cwd=cwd, env=env, capture_output=True,
                              timeout=timeout)
    except subprocess.TimeoutExpired as exc:
        return 124, (exc.stdout or b"").decode("utf-8", "replace")
    sys.stderr.write(proc.stderr.decode("utf-8", "replace")[-4000:])
    return proc.returncode, proc.stdout.decode("utf-8", "replace")


def cmd_agent_run(args: argparse.Namespace, rt: Runtime) -> int:
    state = rt.state_dir()
    ctx = read_json(state / "context.json")
    if ctx is None:
        rt.summary("No context.json: agent-prepare did not run.")
        return 1
    cfg = load_config(args.config)
    ctx["implementing_at"] = rt.now()
    write_json(state / "context.json", ctx)
    env = scrub_env(rt.env, keep=("ANTHROPIC_API_KEY",))
    env.update({"CLAUDE_CODE_SUBPROCESS_ENV_SCRUB": "1", "DISABLE_AUTOUPDATER": "1",
                "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1", "AUTOPILOT_REPORT": ctx["report_path"], "CI": "true"})
    command = claude_command(ctx, cfg, state, args.claude)
    timeout = int(cfg.agent.get("timeout_minutes", 45)) * 60
    runner = rt.claude or _run_claude
    code, stdout = runner(command, (state / "prompt.md").read_text(encoding="utf-8"), env, args.workdir, timeout)
    result: dict = {}
    try:
        parsed = json.loads(stdout.strip().splitlines()[-1]) if stdout.strip() else {}
        result = parsed if isinstance(parsed, dict) else {}
    except ValueError:
        pass
    ctx["agent"] = {"exit_code": code, "is_error": bool(result.get("is_error", code != 0)),
                    "subtype": str(result.get("subtype", ""))[:40], "num_turns": result.get("num_turns"),
                    "cost_usd": result.get("total_cost_usd"), "duration_ms": result.get("duration_ms")}
    write_json(state / "context.json", ctx)
    rt.summary(f"Agent exited {code} after {result.get('num_turns', '?')} turns, ${result.get('total_cost_usd', '?')}.")
    return 0


# ─── agent-finish ───────────────────────────────────────────────────────────


def cmd_agent_finish(args: argparse.Namespace, rt: Runtime) -> int:
    state = rt.state_dir()
    ctx = read_json(state / "context.json")
    if ctx is None:
        rt.output("publish", "false")
        return 1
    cfg = load_config(args.config)
    mode = ctx["mode"]
    ctx["validation_at"] = rt.now()
    claimed_report = read_json(Path(ctx["report_path"]), limit=200_000) or {}
    claimed = claimed_report.get("outcome")
    success = SUCCESS[mode]

    # The patch is taken before validation runs, so nothing validation writes
    # (build output, caches) can end up in it.
    patch = make_patch(args.workdir)
    guard = check_with_config(patch, cfg, mode) if patch.strip() else None
    validation: list[dict] = []
    if claimed in ("not_code_fixable", "gave_up"):
        outcome = claimed
    elif claimed != success:
        outcome = "agent_error"
    elif not patch.strip():
        outcome = "no_change"
    elif guard is not None and not guard.ok:
        outcome = "guard_rejected"
    else:
        validation = run_validation(ctx["validation"], args.workdir, env=scrub_env(rt.env),
                                    timeout=int(cfg.agent["validation_timeout_minutes"]) * 60)
        outcome = success if all(v["passed"] for v in validation) else "validation_failed"

    root_cause = sanitize(claimed_report.get("root_cause"), 2000)
    if outcome == "agent_error" and not root_cause:
        agent = ctx.get("agent") or {}
        root_cause = (f"the agent wrote no valid report (exit {agent.get('exit_code', '?')}, "
                      f"{agent.get('subtype') or 'no result'})")
    if outcome == "validation_failed":
        failed = [v["command"] for v in validation if not v["passed"]]
        root_cause = (root_cause + " " if root_cause else "") + f"Local validation failed: {', '.join(failed)}."
    if outcome == "guard_rejected" and guard is not None:
        root_cause = "Guard rejected the patch: " + "; ".join(guard.violations)[:1500]
    report = {
        "version": 1, "mode": mode, "outcome": outcome, "task_id": ctx.get("task_id"), "pr": ctx.get("pr"),
        "issue": ctx.get("issue"), "attempt": ctx["attempt"], "head_sha": ctx.get("head_sha"),
        "base_sha": ctx.get("base_sha"), "ci_run": ctx.get("ci_run"), "branch": ctx.get("branch"),
        "agent_run": rt.env.get("GITHUB_RUN_ID"), "classification": sanitize(claimed_report.get("classification"), 60),
        "root_cause": root_cause, "summary": sanitize(claimed_report.get("summary"), 4000),
        "title": sanitize(claimed_report.get("title"), 120), "commit_subject": sanitize(claimed_report.get("commit_subject"), 72),
        "changes": text_list(claimed_report.get("changes")), "tests_added": text_list(claimed_report.get("tests_added")),
        "known_limitations": text_list(claimed_report.get("known_limitations")),
        "risks": text_list(claimed_report.get("risks")), "expected_behavior": text_list(claimed_report.get("expected_behavior")),
        "files": guard.files if guard else [], "guard": guard.to_dict() if guard else None, "validation": validation,
        "agent": ctx.get("agent"), "published": None,
        "timestamps": {k: ctx.get(k) for k in ("received_at", "prepared_at", "implementing_at", "validation_at")},
    }
    write_json(state / "report.json", report)
    publish = outcome == success
    if publish:
        (state / "fix.patch").write_text(patch, encoding="utf-8")
    rt.output("publish", "true" if publish else "false")
    rt.summary(f"Outcome: **{outcome}**. {root_cause[:300]}")
    return 0


# ─── publish ────────────────────────────────────────────────────────────────


def _bullets(items: list[str], empty: str) -> str:
    return "\n".join(f"- {i}" for i in items) or f"- {empty}"


def pr_body(report: dict, task_block: dict, validation: list[dict], issue: int | None, run_url: str) -> str:
    tests = [f"`{sanitize(v['command'], 200)}`: {'passed' if v['passed'] else 'failed'}" for v in validation]
    files = [f"`{sanitize(f, 200)}`" for f in report.get("files", [])]
    flags = (report.get("guard") or {}).get("flags") or []
    parts = [
        "## Implementation summary", report.get("summary") or "(the agent wrote no summary)", "",
        "## Files and components modified", _bullets(report.get("changes", []), "See the file list."), "", _bullets(files, "None"), "",
        "## Tests executed", _bullets(tests, "No validation commands are configured."), "",
        _bullets([f"Added: {t}" for t in report.get("tests_added", [])], "No tests were added."), "",
        "## Known limitations", _bullets(report.get("known_limitations", []), "None reported."), "",
        "## Potential risks", _bullets(report.get("risks", []), "None reported."), "",
        "## Expected behavior", _bullets(report.get("expected_behavior", []), "As described in the task."), "",
    ]
    if flags:
        parts += ["## Needs human review", "The guard flagged this change, so the autopilot will not merge it "
                  "without an approval:", _bullets([sanitize(f, 300) for f in flags], ""), ""]
    parts += [f"Closes #{issue}" if issue else "", "",
              f"<sub>Opened by PR Autopilot's Development Agent ([run]({run_url})).</sub>",
              f"<!-- pr-autopilot:task {encode_json_block(task_block)} -->"]
    return "\n".join(parts).strip() + "\n"


def _verifier(report: dict, cfg: Config, mode: str) -> Callable[[str, list[Staged]], None]:
    """The authoritative guard, run on git's own record of the staged change before anything is committed."""
    def verify(text: str, staged: list[Staged]) -> None:
        result: GuardResult = check_with_config(text, cfg, mode, staged)  # this job's config is the default branch's
        report["guard"], report["files"] = result.to_dict(), result.files
        if not result.ok:
            raise Refused("guard_rejected", "Guard rejected the staged change: " + "; ".join(result.violations)[:1500])
    return verify


def _publish_remediation(report: dict, patch: str, inputs: dict, cfg: Config, gh: GitHub, rt: Runtime) -> dict:
    number, sha = inputs["pr"], inputs["head_sha"]
    pr = gh.get(f"{gh.r}/pulls/{number}")
    if pr.get("state") != "open" or LABEL not in {label["name"] for label in pr.get("labels", [])}:
        raise Refused("superseded", f"#{number} is closed or no longer labelled")
    if (pr["head"].get("repo") or {}).get("full_name") != gh.repo or pr["base"]["ref"] != cfg.base_branch:
        raise Refused("guard_rejected", "the pull request's head or base changed")
    branch = pr["head"]["ref"]
    if branch == cfg.base_branch:
        raise Refused("guard_rejected", f"refusing to push to {cfg.base_branch}")
    if pr["head"]["sha"] != sha:
        raise Refused("superseded", f"the head moved from {sha[:7]} to {pr['head']['sha'][:7]}")
    writer = rt.writer({"contents": "write"})
    if writer is None:
        raise Refused("agent_error", "no write credential is configured for the publish job")
    task = parse_task_block(pr.get("body") or "") or {}
    subject = report.get("commit_subject") or report.get("summary", "").split("\n")[0] or "fix the failing CI check"
    message = commit_message(
        subject=f"fix(autopilot): {subject}",
        body=report.get("root_cause") or report.get("summary", ""),
        trailers={"Autopilot-Task": task.get("task_id") or f"pr-{number}", "Autopilot-Attempt": str(inputs["attempt"]),
                  "Autopilot-Fixes-Run": str(inputs["ci_run"]), "Autopilot-Fixes-Sha": sha,
                  "Autopilot-Agent-Run": rt.env.get("GITHUB_RUN_ID", "")},
    )
    new_sha = publish_fix(remote=rt.remote(), branch=branch, expected_sha=sha, patch=patch, message=message,
                          author=cfg.agent["commit_author"], token=writer.token, workdir=rt.state_dir() / "publish",
                          base_branch=cfg.base_branch, verify=_verifier(report, cfg, "remediate"))
    return {"sha": new_sha, "branch": branch, "pr": number}


def _publish_develop(report: dict, patch: str, inputs: dict, cfg: Config, gh: GitHub, rt: Runtime) -> dict:
    issue_number = inputs["issue"]
    if issue_number:
        issue = gh.get(f"{gh.r}/issues/{issue_number}")
        if issue.get("state") != "open" or LABEL not in {label["name"] for label in issue.get("labels", [])}:
            raise Refused("superseded", f"issue #{issue_number} is closed or no longer labelled")
        if not trusted_author(gh, cfg, (issue.get("user") or {}).get("login")):
            raise Refused("guard_rejected", f"issue #{issue_number}'s author lacks write access")
        task_id, title = f"issue-{issue_number}", issue.get("title", "")
    else:
        if not trusted_author(gh, cfg, rt.env.get("GITHUB_ACTOR")):
            raise Refused("guard_rejected", "the dispatching user lacks write access")
        task_id = f"run-{rt.env.get('GITHUB_RUN_ID', '0')}"
        title = inputs["task"].splitlines()[0][:100] if inputs["task"] else "task"
    branch = develop_branch(task_id, title, inputs["attempt"])
    base_sha = str(report.get("base_sha") or "")
    if not SHA_RE.fullmatch(base_sha):
        raise Refused("guard_rejected", "the report carries no valid base commit")
    writer = rt.writer({"contents": "write", "pull_requests": "write"})
    if writer is None:
        raise Refused("agent_error", "no write credential is configured for the publish job")
    pr_title = report.get("title") or title or "Autopilot change"
    message = commit_message(subject=pr_title, body=report.get("summary", ""),
                             trailers={"Autopilot-Task": task_id, "Autopilot-Attempt": str(inputs["attempt"]),
                                       "Autopilot-Agent-Run": rt.env.get("GITHUB_RUN_ID", "")})
    new_sha = publish_branch(remote=rt.remote(), base_branch=cfg.base_branch, base_sha=base_sha, branch=branch,
                             patch=patch, message=message, author=cfg.agent["commit_author"], token=writer.token,
                             workdir=rt.state_dir() / "publish", verify=_verifier(report, cfg, "develop"))
    flags = (report.get("guard") or {}).get("flags") or []
    stamps = report.get("timestamps") or {}
    task_block = {"task_id": task_id, "issue": issue_number, "received_at": stamps.get("received_at"),
                  "implementing_at": stamps.get("implementing_at"), "validation_at": stamps.get("validation_at"),
                  "agent_run": rt.env.get("GITHUB_RUN_ID"), "requires_approval": bool(flags)}
    body = pr_body(report, task_block, report.get("validation") or [], issue_number, rt.run_url())
    created = writer.post(f"{writer.r}/pulls", {"title": pr_title[:120], "head": branch, "base": cfg.base_branch,
                                                "body": body, "maintainer_can_modify": True})
    number = created["number"]
    # Labelled with the workflow token, whose identity the orchestrator trusts.
    labels = [LABEL] + ([MERGE_LABEL] if inputs.get("automerge") else [])
    gh.post(f"{gh.r}/issues/{number}/labels", {"labels": labels})
    if issue_number:
        gh.post(f"{gh.r}/issues/{issue_number}/comments",
                {"body": f"PR Autopilot opened #{number} for this task. It is tracked there from now on.{FOOTER}"})
    return {"sha": new_sha, "branch": branch, "pr": number, "url": created.get("html_url", "")}


def cmd_publish(args: argparse.Namespace, rt: Runtime) -> int:
    state = rt.state_dir()
    artifact = Path(args.artifact)
    report = read_json(artifact / "report.json") or {}
    try:
        inputs = read_inputs(rt.env)
    except ValueError as exc:
        write_json(state / "report.json", {**report, "outcome": "agent_error", "root_cause": f"invalid inputs: {exc}"})
        return 1
    cfg = load_config(args.config)
    gh = rt.github()
    mode = inputs["mode"]
    patch_file = artifact / "fix.patch"
    patch = patch_file.read_text(encoding="utf-8") if patch_file.is_file() else ""
    try:
        if report.get("outcome") != SUCCESS[mode] or report.get("attempt") != inputs["attempt"]:
            raise Refused("agent_error", "the agent job's report does not match this dispatch")
        report = clean_report(report)
        guard = check_with_config(patch, cfg, mode)  # early refusal; the staged check below is authoritative
        if not guard.ok:
            raise Refused("guard_rejected", "Guard rejected the patch: " + "; ".join(guard.violations)[:1500])
        publish = _publish_remediation if mode == "remediate" else _publish_develop
        report["published"] = publish(report, patch, inputs, cfg, gh, rt)
        rt.summary(f"Published {report['published']['sha'][:7]} to `{report['published']['branch']}`"
                   + (f" as #{report['published']['pr']}." if mode == "develop" else "."))
        code = 0
    except Superseded as exc:
        report.update({"outcome": "superseded", "root_cause": str(exc)})
        rt.summary(f"Superseded: {exc}")
        code = 0
    except Refused as exc:
        report.update({"outcome": exc.outcome, "root_cause": str(exc)})
        rt.summary(f"Not published ({exc.outcome}): {exc}")
        code = 0
    except (GitError, GitHubError) as exc:
        report.update({"outcome": "agent_error", "root_cause": f"publishing failed: {exc}"[:1000]})
        rt.summary(f"Publishing failed: {exc}")
        code = 1
    write_json(state / "report.json", report)
    return code


# ─── main ───────────────────────────────────────────────────────────────────


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="pr_autopilot", description=__doc__.split("\n")[0])
    parser.add_argument("--config", default=None, help="policy file (default: .github/pr-autopilot.json beside this package)")
    sub = parser.add_subparsers(dest="command", required=True)
    rec = sub.add_parser("reconcile")
    rec.add_argument("--pr", default="", help="a pull request to reconcile besides those the event names")
    rec.add_argument("--privileged", action="store_true", help="perform only merges and branch updates")
    rec.add_argument("--prs", default="", help="with --privileged: the pull requests the reconcile named")
    sub.add_parser("agent-prepare")
    run = sub.add_parser("agent-run")
    run.add_argument("--workdir", default="work")
    run.add_argument("--claude", default="claude")
    fin = sub.add_parser("agent-finish")
    fin.add_argument("--workdir", default="work")
    pub = sub.add_parser("publish")
    pub.add_argument("--artifact", required=True)
    return parser


COMMANDS = {"reconcile": cmd_reconcile, "agent-prepare": cmd_agent_prepare, "agent-run": cmd_agent_run,
            "agent-finish": cmd_agent_finish, "publish": cmd_publish}


def main(argv: list[str] | None = None, runtime: Runtime | None = None) -> int:
    args = build_parser().parse_args(argv)
    return COMMANDS[args.command](args, runtime or Runtime())
