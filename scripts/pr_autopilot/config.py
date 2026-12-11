"""Configuration: `.github/pr-autopilot.json` over the defaults below.

The file lives under `.github/` deliberately: every job reads it from the
default branch's checkout, and `.github/**` is a forbidden path for both agents,
so a pull request can neither loosen the policy that judges it nor have an agent
loosen it.
"""

from __future__ import annotations

import copy
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

# Labels are constants, not configuration: the workflows' `if:` expressions name
# them too, and two sources of truth for an opt-in label is how one drifts.
LABEL = "autopilot"
MERGE_LABEL = "autopilot:merge"
HOLD_LABEL = "autopilot:hold"

MODES = ("off", "observe", "on")
MERGE_METHODS = ("auto", "squash", "merge", "rebase")

DEFAULTS: dict[str, Any] = {
    "base_branch": "main",
    "ci_workflow": "ci.yml",
    "agent_workflow": "pr-autopilot-agent.yml",
    "orchestrator_workflow": "pr-autopilot.yml",
    "ledger_author": "github-actions[bot]",
    # Bots whose label events count as a write-access human's. The workflow
    # token's identity is always trusted; add your App's `<slug>[bot]` login.
    "trusted_bots": ["github-actions[bot]"],
    # Check runs on the head commit that must have succeeded. Any other failed
    # check also blocks the merge; the orchestrator's own jobs are ignored by
    # their name prefix.
    "required_checks": [],
    "ignored_check_prefix": "Autopilot:",
    # Per CI job: may the remediation agent fix it, and which commands prove the
    # fix locally before anything is pushed.
    "checks": {},
    # Exact CI step names whose category is known, so the classifier need not
    # infer it from the log.
    "step_categories": {},
    # Source prefixes that make a test failure an application code defect.
    "app_paths": ["server/", "frontend/"],
    "max_remediation_attempts": 3,
    "max_transient_retries": 3,
    "max_dispatch_retries": 2,
    "backoff": {"base_seconds": 60, "factor": 2, "max_seconds": 300, "max_inline_wait_seconds": 300},
    "ci_start_timeout_minutes": 20,
    "dispatch_timeout_minutes": 15,
    "merge": {
        "enabled": True,
        "method": "squash",
        "required_approvals": 0,
        "require_merge_label": True,
        "require_approval_on_head": False,
        "block_on_unresolved_threads": True,
        "require_up_to_date": True,
        "max_branch_updates": 5,
        "approval_required_paths": [],
    },
    "guard": {
        "max_patch_bytes": 200_000,
        "max_files": 40,
        "forbidden_paths": {"remediate": [], "develop": []},
    },
    "agent": {
        "allowed_tools": ["Read", "Grep", "Glob", "Edit", "Write"],
        "disallowed_tools": ["WebFetch", "WebSearch"],
        "max_budget_usd": {"remediate": 5, "develop": 15},
        # Empty: the model the repository's .claude/settings.json names.
        "model": "",
        "timeout_minutes": 45,
        "validation_timeout_minutes": 25,
        "develop_validation": [],
        "commit_author": {"name": "PR Autopilot", "email": "pr-autopilot@users.noreply.github.com"},
    },
}


class ConfigError(ValueError):
    pass


def _merge(base: dict, override: dict) -> dict:
    out = copy.deepcopy(base)
    for key, value in override.items():
        if key.startswith("$") or key == "_comment":
            continue
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = _merge(out[key], value)
        else:
            out[key] = copy.deepcopy(value)
    return out


@dataclass(frozen=True)
class Config:
    data: dict

    def __getattr__(self, name: str) -> Any:
        try:
            return self.data[name]
        except KeyError as exc:
            raise AttributeError(name) from exc

    @property
    def merge(self) -> dict:
        return self.data["merge"]

    @property
    def guard(self) -> dict:
        return self.data["guard"]

    @property
    def agent(self) -> dict:
        return self.data["agent"]

    def check_policy(self, job: str) -> dict:
        return self.data["checks"].get(job, {})

    def remediable(self, job: str) -> bool:
        return bool(self.check_policy(job).get("remediate", True))

    def validation_for(self, jobs: list[str]) -> list[str]:
        commands: list[str] = []
        for job in jobs:
            for command in self.check_policy(job).get("validate", []):
                if command not in commands:
                    commands.append(command)
        return commands

    def backoff_seconds(self, attempt: int) -> int:
        """Delay before rerun number `attempt` (1-based): base * factor^(attempt-1), capped."""
        b = self.data["backoff"]
        return int(min(b["max_seconds"], b["base_seconds"] * (b["factor"] ** max(0, attempt - 1))))


def load(path: str | Path | None = None, overrides: dict | None = None) -> Config:
    data = copy.deepcopy(DEFAULTS)
    if path is not None and Path(path).exists():
        data = _merge(data, json.loads(Path(path).read_text(encoding="utf-8")))
    if overrides:
        data = _merge(data, overrides)
    validate(data)
    return Config(data)


def validate(data: dict) -> None:
    def positive_int(name: str, value: Any, minimum: int = 0) -> None:
        if not isinstance(value, int) or isinstance(value, bool) or value < minimum:
            raise ConfigError(f"{name} must be an integer >= {minimum}, got {value!r}")

    positive_int("max_remediation_attempts", data["max_remediation_attempts"])
    positive_int("max_transient_retries", data["max_transient_retries"])
    positive_int("max_dispatch_retries", data["max_dispatch_retries"])
    positive_int("merge.required_approvals", data["merge"]["required_approvals"])
    positive_int("merge.max_branch_updates", data["merge"]["max_branch_updates"])
    positive_int("agent.timeout_minutes", data["agent"]["timeout_minutes"], 1)
    positive_int("agent.validation_timeout_minutes", data["agent"]["validation_timeout_minutes"], 1)
    for key in ("base_seconds", "max_seconds", "max_inline_wait_seconds"):
        positive_int(f"backoff.{key}", data["backoff"][key])
    positive_int("backoff.factor", data["backoff"]["factor"], 1)
    if data["backoff"]["max_seconds"] > data["backoff"]["max_inline_wait_seconds"]:
        # A longer delay would have to wait for the next sweep, hours away.
        raise ConfigError("backoff.max_seconds may not exceed backoff.max_inline_wait_seconds")
    if data["merge"]["method"] not in MERGE_METHODS:
        raise ConfigError(f"merge.method must be one of {MERGE_METHODS}")
    if not isinstance(data["required_checks"], list) or not all(isinstance(c, str) for c in data["required_checks"]):
        raise ConfigError("required_checks must be a list of check names")
    for mode in ("remediate", "develop"):
        if not isinstance(data["guard"]["forbidden_paths"].get(mode, []), list):
            raise ConfigError(f"guard.forbidden_paths.{mode} must be a list")
    for job, policy in data["checks"].items():
        if not isinstance(policy, dict) or not isinstance(policy.get("validate", []), list):
            raise ConfigError(f"checks[{job!r}] must be an object with a validate list")
    # Imported here to keep config free of a cycle at import time.
    from .classify import Category

    valid = {c.value for c in Category}
    for step, category in data["step_categories"].items():
        if category not in valid:
            raise ConfigError(f"step_categories[{step!r}] = {category!r} is not one of {sorted(valid)}")
    if any(t.startswith("Bash(git push") or t == "Bash" for t in data["agent"]["allowed_tools"]):
        raise ConfigError("agent.allowed_tools may not grant unrestricted Bash or git push")
