#!/usr/bin/env python3
"""
.agents/hooks/pre_invocation.py

Antigravity PreInvocation lifecycle hook.
Injects current git context (active branch, uncommitted files) and core
architectural ADR non-negotiables into model reasoning before each turn.
"""

from __future__ import annotations

import json
import os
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


def main():
    try:
        payload = json.load(sys.stdin)
    except Exception:
        payload = {}

    workspace_paths = payload.get("workspacePaths") or []
    root = Path(workspace_paths[0]).resolve() if workspace_paths else Path.cwd().resolve()

    branch, dirty_files = get_git_info(root)

    dirty_summary = f"{len(dirty_files)} uncommitted file(s)" if dirty_files else "clean"
    if 0 < len(dirty_files) <= 5:
        dirty_summary += f" ({', '.join([f.split()[-1] for f in dirty_files])})"

    context_message = (
        f"[Antigravity Pair-Programming Context]\n"
        f"• Git Branch: {branch} | Working Tree: {dirty_summary}\n"
        f"• Non-Negotiable ADR Invariants:\n"
        f"  1. ADR-001: Vanilla ES modules & CSS tokens only. No frontend frameworks or Tailwind.\n"
        f"  2. ADR-016: Zero third-party asset origins in SPA. Only formsubmit.co fallback egress is permitted.\n"
        f"  3. SECURITY: POST /chat & POST /sessions are deliberately unauthenticated; do not add auth.\n"
        f"  4. ADR-014: Alembic under server/alembic/ is the only schema migration path.\n"
        f"  5. BACKEND: FastAPI asyncpg, Pydantic v2 schemas, SQLAlchemy async session hygiene."
    )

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
