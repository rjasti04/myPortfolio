#!/usr/bin/env python3
"""PostToolUse hook running targeted linter checks on modified files.

It lints exactly what CI lints, so an edit it passes does not fail the pipeline
and an edit CI never sees is not refused for errors it did not add:
- a Python file under server/ or tests/ gets `ruff check` (CI runs `ruff check
  server tests`; three scripts/ files carry findings CI has never checked);
- a file one of package.json's `lint:js` globs names gets `eslint`;
- a file its `lint:css` glob names gets `stylelint`.
The globs are read from package.json, so a directory added there is linted here
too: extension/hunter/, scripts/*.mjs and scripts/tests/ were missed before.

Each linter is the project's own copy first (node_modules/.bin/eslint,
server/.venv/bin/ruff) and one on PATH only as a fallback. A global ESLint can be
a different major version from the one package.json pins, and then this hook and
`npm run lint` disagree about the same file.

Exit 2 returns the linter output to the model so issues can be fixed immediately.
Exit 0 allows the turn to continue cleanly.
"""

from __future__ import annotations

import fnmatch
import json
import os
import shlex
import shutil
import subprocess
import sys
from pathlib import Path

RUFF_ROOTS = ("server/", "tests/")
# linter -> (the package.json script whose globs say what it lints, its local copy)
NODE_LINTERS = {
    "eslint": ("lint:js", "node_modules/.bin/eslint"),
    "stylelint": ("lint:css", "node_modules/.bin/stylelint"),
}
# The arguments each linter is run with before the file.
LINT_ARGS = {"ruff": ["check"], "eslint": ["--no-ignore"], "stylelint": ["--allow-empty-input"]}


def resolve_tool(name: str, root: Path, local_rel: str) -> str | None:
    """The project-local binary if it exists, else the one on PATH, else None."""
    local = root / local_rel
    if local.is_file() and os.access(local, os.X_OK):
        return str(local)
    return shutil.which(name)


def glob_matches(pattern: str, rel: str) -> bool:
    """A shell glob as the linters read it: `*` stays inside one path segment,
    and `**` spans any number of them, none included."""
    def walk(parts: list[str], segments: list[str]) -> bool:
        if not parts:
            return not segments
        if parts[0] == "**":
            return any(walk(parts[1:], segments[i:]) for i in range(len(segments) + 1))
        return bool(segments) and fnmatch.fnmatchcase(segments[0], parts[0]) and walk(parts[1:], segments[1:])
    return walk(pattern.split("/"), rel.split("/"))


def script_globs(root: Path, script: str) -> list[str]:
    """The file globs package.json's `script` hands its linter."""
    try:
        command = json.loads((root / "package.json").read_text(encoding="utf-8"))["scripts"][script]
        words = shlex.split(command)
    except (OSError, ValueError, KeyError, TypeError):
        return []
    return [w for w in words[1:] if not w.startswith("-")]


def linter_for(rel: str, root: Path) -> tuple[str, str] | None:
    """(linter, its project-local path) for the file CI lints, or None."""
    if rel.endswith(".py"):
        return ("ruff", "server/.venv/bin/ruff") if rel.startswith(RUFF_ROOTS) else None
    for name, (script, local) in NODE_LINTERS.items():
        if any(glob_matches(pattern, rel) for pattern in script_globs(root, script)):
            return name, local
    return None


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

    found = linter_for(rel, root)
    if found is None:
        return 0
    name, local_rel = found
    binary = resolve_tool(name, root, local_rel)
    if binary is None:
        return 0
    res = subprocess.run([binary, *LINT_ARGS[name], rel], cwd=root, capture_output=True, text=True)
    if res.returncode != 0:
        sys.stderr.write(f"\n[AUTO-LINT {name.upper()} FAILED on {rel}]\n")
        sys.stderr.write(res.stdout + res.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
