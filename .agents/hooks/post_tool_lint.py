#!/usr/bin/env python3
"""
.agents/hooks/post_tool_lint.py

Antigravity PostToolUse hook running targeted checks on the file just edited:
the linters .claude/hooks/_edit_checks.py names for its path, the same ones Claude
Code's auto-lint.py runs, then scripts/check_csp_hashes.py and scripts/check_docs.py
when the edit touched a file they read. Everything only reports.

Findings go to stderr and stdout is always `{}`. Antigravity logs stderr and
documents no field that hands an agent text from this event, so an agent may not
see a finding. CI runs every one of these checks.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path


# The checkout this file is in, never a folder the payload names: a workspace can
# hold another repository first, and this imports and runs what it finds here.
ROOT = Path(__file__).resolve().parents[2]


def report(payload: dict) -> str:
    args = (payload.get("toolCall") or {}).get("args") or {}
    raw_path = (
        args.get("Path")
        or args.get("TargetFile")
        or args.get("file_path")
        or args.get("path")
        or ""
    )
    if not raw_path:
        return ""

    target = (ROOT / raw_path).resolve()
    try:
        rel = target.relative_to(ROOT).as_posix()
    except ValueError:
        return ""  # a file in another folder of the workspace
    if not target.exists():
        return ""

    sys.path.insert(0, str(ROOT / ".claude" / "hooks"))
    from _edit_checks import CSP_COVERED, DOCS_COVERED, Check, covered, failures, linters

    checks = linters(rel, ROOT)
    for label, patterns, script in (("CSP HASHES", CSP_COVERED, "scripts/check_csp_hashes.py"),
                                    ("DOCUMENTED COUNTS", DOCS_COVERED, "scripts/check_docs.py")):
        if covered({rel}, patterns):
            checks.append(Check(label, [sys.executable, script], ROOT))
    return failures(rel, checks)


def main() -> None:
    try:
        sys.stderr.write(report(json.load(sys.stdin)))
    except Exception as exc:  # the edit has landed: a broken check must not fail the call
        sys.stderr.write(f"post_tool_lint: skipped ({type(exc).__name__}: {exc})\n")
    print(json.dumps({}))


if __name__ == "__main__":
    main()
