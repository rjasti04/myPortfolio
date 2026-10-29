#!/usr/bin/env python3
"""
.agents/hooks/post_tool_lint.py

Antigravity PostToolUse hook running targeted linter checks on modified files:
- Ruff on server/, tests/, scripts/ Python files
- ESLint on frontend/, scripts/ JavaScript files
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path


def main() -> None:
    try:
        payload = json.load(sys.stdin)
    except Exception:
        print(json.dumps({}))
        return

    tool_call = payload.get("toolCall") or {}
    args = tool_call.get("args") or {}
    raw_path = (
        args.get("Path")
        or args.get("TargetFile")
        or args.get("file_path")
        or args.get("path")
        or ""
    )

    if not raw_path:
        print(json.dumps({}))
        return

    workspace_paths = payload.get("workspacePaths") or []
    default_root = Path(__file__).resolve().parents[2]
    root = Path(workspace_paths[0]).resolve() if workspace_paths else default_root

    target = Path(raw_path)
    if not target.is_absolute():
        target = (root / target).resolve()

    try:
        rel = target.relative_to(root).as_posix()
    except ValueError:
        print(json.dumps({}))
        return

    if not target.exists():
        print(json.dumps({}))
        return

    # 1. Python Linting (ruff)
    if rel.endswith(".py") and (rel.startswith("server/") or rel.startswith("tests/") or rel.startswith("scripts/")):
        ruff_bin = shutil.which("ruff") or str(root / "server/.venv/bin/ruff")
        if ruff_bin and (shutil.which(ruff_bin) or Path(ruff_bin).exists()):
            try:
                res = subprocess.run([ruff_bin, "check", rel], cwd=root, capture_output=True, text=True)
                if res.returncode != 0:
                    sys.stderr.write(f"\n[AUTO-LINT RUFF FAILED on {rel}]\n{res.stdout}\n{res.stderr}\n")
            except Exception:
                pass

    # 2. JavaScript Linting (eslint)
    elif (rel.endswith(".js") or rel.endswith(".mjs")) and (rel.startswith("frontend/") or rel.startswith("scripts/")):
        npx_bin = shutil.which("npx")
        if npx_bin:
            try:
                res = subprocess.run([npx_bin, "eslint", rel], cwd=root, capture_output=True, text=True)
                if res.returncode != 0:
                    sys.stderr.write(f"\n[AUTO-LINT ESLINT FAILED on {rel}]\n{res.stdout}\n{res.stderr}\n")
            except Exception:
                pass

    print(json.dumps({}))


if __name__ == "__main__":
    main()
