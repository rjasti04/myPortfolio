""".claude/hooks/pre-compact.py names the plan this branch is working to.

It used to print the newest intent and spec on disk as "Active Intent" and
"Active Spec" in every compaction summary. Most intents are finished work, and
their `Status:` lines are free text, so the summary could steer a resumed session
towards an unrelated plan. It now names only the intents and specs this branch
changed (2026-12-11-claude-setup-audit-fixes R24).
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HOOK = ROOT / ".claude/hooks/pre-compact.py"


def git(repo: Path, *args: str) -> None:
    subprocess.run(["git", *args], cwd=repo, capture_output=True, text=True, check=True)


def write(repo: Path, rel: str, text: str = "x\n") -> None:
    path = repo / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def make_repo(tmp_path: Path) -> Path:
    """`main` holds two finished plans; the work happens on a branch."""
    repo = tmp_path / "repo"
    repo.mkdir()
    git(repo, "init", "-q", "-b", "main")
    git(repo, "config", "user.email", "t@example.com")
    git(repo, "config", "user.name", "t")
    write(repo, ".claude/intents/2026-01-01-old.md", "**Status**: Approved - in implementation\n")
    write(repo, ".claude/specs/2026-01-01-old.md", "**Status**: Approved\n")
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "base")
    git(repo, "switch", "-q", "-c", "work")
    return repo


def run(repo: Path) -> str:
    env = {**os.environ, "CLAUDE_PROJECT_DIR": str(repo)}
    result = subprocess.run([sys.executable, str(HOOK)], input=json.dumps({}),
                            capture_output=True, text=True, env=env, check=False)
    assert result.returncode == 0, result.stderr
    return result.stdout


def test_a_plan_committed_on_the_branch_is_named(tmp_path: Path) -> None:
    repo = make_repo(tmp_path)
    write(repo, ".claude/intents/2026-02-01-new.md")
    write(repo, ".claude/specs/2026-02-01-new.md")
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "plan")
    out = run(repo)
    assert ("Intent/spec changed on this branch: .claude/intents/2026-02-01-new.md, "
            ".claude/specs/2026-02-01-new.md") in out


def test_an_uncommitted_plan_is_named(tmp_path: Path) -> None:
    repo = make_repo(tmp_path)
    write(repo, ".claude/specs/2026-02-01-new.md")
    assert ".claude/specs/2026-02-01-new.md" in run(repo)


def test_no_plan_on_the_branch_names_none_and_claims_nothing_active(tmp_path: Path) -> None:
    repo = make_repo(tmp_path)
    write(repo, "README.md")
    out = run(repo)
    assert "Intent/spec changed on this branch: none" in out
    assert "not necessarily in progress" in out
    assert "Active Intent" not in out and "Active Spec" not in out


def test_the_weekly_audit_output_is_skipped(tmp_path: Path) -> None:
    repo = make_repo(tmp_path)
    write(repo, ".claude/specs/routine/20260201/phase-1-critical-fixes.md")
    out = run(repo)
    assert "routine/" not in out.split("Working tree status")[0]
    assert "Intent/spec changed on this branch: none" in out
