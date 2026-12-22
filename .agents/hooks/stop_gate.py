#!/usr/bin/env python3
"""
.agents/hooks/stop_gate.py

Antigravity Stop lifecycle hook enforcing AGENTS.md §2 verification invariants:
keeps the turn going, once, when uncommitted work touches a high-risk area, changes
frontend and server code together, or changes a substantial amount of non-test code,
and asks for the test gates or the verifier.

What is high-risk, what is code and what is a test come from .claude/hooks/, the
modules Claude Code's own gate imports, so the two tools give one answer.

Fails open: once per state of the changes, never on top of a continuation this
hook already caused, never after a cancellation, an error or a limit, and never
when something in here breaks. A turn that cannot end is worse than a missed
reminder.
"""

from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

# The checkout this file is in, never a folder the payload names: a workspace can
# hold another repository first, and this imports and runs what it finds here.
ROOT = Path(__file__).resolve().parents[2]

TRIVIAL_CODE_LINE_THRESHOLD = 20

# Words in a `terminationReason` that mean the turn did not end by itself. Sources
# disagree on the exact values (USER_CANCELED or USER_CANCELLED, MAX_INVOCATIONS or
# max_steps_exceeded), so the words are matched, not a list of values.
ENDED_EARLY = ("CANCEL", "ERROR", "MAX_", "LIMIT", "EXCEEDED", "TERMINAL_CUSTOM_HOOK")


def field(payload: dict, camel: str):
    """A payload field, by its camelCase name or the snake_case one of the portable format."""
    snake = "".join(f"_{c.lower()}" if c.isupper() else c for c in camel)
    return payload.get(camel, payload.get(snake))


def may_end(payload: dict) -> bool:
    """Whether to let the turn end without looking at the changes."""
    if field(payload, "continuationActive") or payload.get("error"):
        return True
    reason = str(field(payload, "terminationReason") or "").upper()
    return any(word in reason for word in ENDED_EARLY)


def reminder(payload: dict) -> str | None:
    """Why the turn should go on, or None to let it end."""
    sys.path.insert(0, str(ROOT / ".claude" / "hooks"))
    from _risk_paths import cross_layer, risky_areas
    from _workflow_state import changed_paths, code_churn, first_time, prune, safe, state_dir

    tracked, untracked = changed_paths(ROOT, "HEAD")
    paths = tracked | untracked
    areas = risky_areas(paths) + cross_layer(paths)
    lines = code_churn(ROOT, "HEAD", untracked)
    if not areas and lines <= TRIVIAL_CODE_LINE_THRESHOLD:
        return None

    # The set of changed files, not their content: nothing records a verdict in
    # Antigravity, so a new reminder after every edit could never be satisfied.
    state = state_dir(ROOT)
    key = hashlib.sha256("\n".join(sorted(paths)).encode("utf-8", "surrogateescape")).hexdigest()
    if not first_time(state / f"antigravity-{safe(field(payload, 'conversationId'))}", key):
        return None
    prune(state)

    found = []
    if areas:
        found.append(f"high-risk areas changed ({', '.join(areas)})")
    if lines > TRIVIAL_CODE_LINE_THRESHOLD:
        found.append(f"{lines} lines of non-test code changed")
    return (f"Verification Gate (AGENTS.md §2): {' and '.join(found)}. Before you finish, run the "
            "test gates for the layers you changed (e.g. 'PYTHONPATH=. pytest' or 'npm test') or "
            "invoke the verifier subagent.")


def main() -> None:
    reason = None
    try:
        payload = json.load(sys.stdin)
        if not may_end(payload):
            reason = reminder(payload)
    except Exception as exc:  # fail open, see the module docstring
        sys.stderr.write(f"stop_gate: skipped ({type(exc).__name__}: {exc})\n")
    print(json.dumps({"decision": "continue", "reason": reason} if reason else {"decision": "allow"}))


if __name__ == "__main__":
    main()
