#!/usr/bin/env python3
"""
.agents/hooks/pre_invocation.py

Antigravity SessionStart lifecycle hook.
Injects current git context (active branch, uncommitted files) once at session
startup without repeating ADR rules already loaded via AGENTS.md.
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path


def get_git_info(root: Path) -> tuple[str, list[str]]:
    branch = "unknown"
    dirty_files = []
    try:
        res = subprocess.run(
            ["git", "rev-parse", "--abbrev-ref", "HEAD"],
            cwd=root,
            capture_output=True,
            text=True,
            timeout=3,
        )
        if res.returncode == 0:
            branch = res.stdout.strip()

        res_status = subprocess.run(
            ["git", "status", "--short"],
            cwd=root,
            capture_output=True,
            text=True,
            timeout=3,
        )
        if res_status.returncode == 0:
            dirty_files = [line.strip() for line in res_status.stdout.splitlines() if line.strip()]
    except Exception:
        pass

    return branch, dirty_files


def main() -> None:
    try:
        payload = json.load(sys.stdin)
    except Exception:
        payload = {}

    workspace_paths = payload.get("workspacePaths") or []
    default_root = Path(__file__).resolve().parents[2]
    root = Path(workspace_paths[0]).resolve() if workspace_paths else default_root

    branch, dirty_files = get_git_info(root)

    dirty_summary = f"{len(dirty_files)} uncommitted file(s)" if dirty_files else "clean"
    if 0 < len(dirty_files) <= 5:
        dirty_summary += f" ({', '.join([f.split()[-1] for f in dirty_files])})"

    context_message = f"[Antigravity Session Context] Git Branch: {branch} | Working Tree: {dirty_summary}"

    output = {
        "injectSteps": [
            {
                "ephemeralMessage": context_message
            }
        ]
    }

    print(json.dumps(output))


if __name__ == "__main__":
    main()
