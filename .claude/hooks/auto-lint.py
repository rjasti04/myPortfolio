#!/usr/bin/env python3
"""PostToolUse hook running targeted linter checks on the file just edited.

Which linters a path gets is decided in _edit_checks.py, which Antigravity's
.agents/hooks/post_tool_lint.py reads too. Everything here only reports,
formatting included: nothing rewrites the file under the agent.

Exit 2 returns the output to the model so issues can be fixed immediately.
Exit 0 allows the turn to continue cleanly.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from _edit_checks import failures, linters  # noqa: E402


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
    target = (root / raw_path).resolve()
    try:
        rel = target.relative_to(root).as_posix()
    except ValueError:
        return 0
    if not target.exists():
        return 0

    report = failures(rel, linters(rel, root))
    sys.stderr.write(report)
    return 2 if report else 0


if __name__ == "__main__":
    sys.exit(main())
