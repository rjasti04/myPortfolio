#!/usr/bin/env python3
"""PostToolUse hook running targeted linter checks on modified files.

When a Python file in server/, tests/ or scripts/ is edited, runs `ruff check`.
When a JavaScript file in frontend/ or scripts/ is edited, runs `eslint`.

Each linter is the project's own copy first (node_modules/.bin/eslint,
server/.venv/bin/ruff) and one on PATH only as a fallback. A global ESLint can be
a different major version from the one package.json pins, and then this hook and
`npm run lint` disagree about the same file.

Exit 2 returns the linter output to the model so issues can be fixed immediately.
Exit 0 allows the turn to continue cleanly.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path


def resolve_tool(name: str, root: Path, local_rel: str) -> str | None:
    """The project-local binary if it exists, else the one on PATH, else None."""
    local = root / local_rel
    if local.is_file() and os.access(local, os.X_OK):
        return str(local)
    return shutil.which(name)


def main() -> int:
    try:
        payload = json.load(sys.stdin)
    except (json.JSONDecodeError, ValueError):
        return 0

    tool_input = payload.get("tool_input") or {}
    tool_response = payload.get("tool_response") or {}
    raw_path = (
        tool_input.get("file_path")
        or tool_input.get("path")
        or tool_response.get("filePath")
        or ""
    )
    if not raw_path:
        return 0

    root = Path(os.environ.get("CLAUDE_PROJECT_DIR") or os.getcwd()).resolve()
    target = Path(raw_path)
    if not target.is_absolute():
        target = (root / target).resolve()

    try:
        rel = target.relative_to(root).as_posix()
    except ValueError:
        return 0

    if not target.exists():
        return 0

    # Python linting
    if rel.endswith(".py") and (rel.startswith("server/") or rel.startswith("tests/") or rel.startswith("scripts/")):
        ruff_bin = resolve_tool("ruff", root, "server/.venv/bin/ruff")
        if ruff_bin:
            cmd = [ruff_bin, "check", rel]
            res = subprocess.run(cmd, cwd=root, capture_output=True, text=True)
            if res.returncode != 0:
                sys.stderr.write(f"\n[AUTO-LINT RUFF FAILED on {rel}]\n")
                sys.stderr.write(res.stdout + res.stderr)
                return 2

    # JavaScript linting
    elif rel.endswith(".js") and (rel.startswith("frontend/") or rel.startswith("scripts/")):
        eslint_bin = resolve_tool("eslint", root, "node_modules/.bin/eslint")
        if eslint_bin:
            cmd = [eslint_bin, "--no-ignore", rel]
            res = subprocess.run(cmd, cwd=root, capture_output=True, text=True)
            if res.returncode != 0:
                sys.stderr.write(f"\n[AUTO-LINT ESLINT FAILED on {rel}]\n")
                sys.stderr.write(res.stdout + res.stderr)
                return 2

    return 0


if __name__ == "__main__":
    sys.exit(main())
