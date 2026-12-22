#!/usr/bin/env python3
"""PreToolUse on Write|Edit: asks once whether a high-risk edit needs a plan first.

AGENTS.md §2 wants an intent and a spec before the first edit of COMPLEX work.
workflow-gate.py only says so at the end of the turn, when the code is written.
This says it at the first edit of a high-risk path (_risk_paths.py) in a session
that has written or changed no intent or spec.

It never blocks and never decides a permission: it exits 0 whatever happens, and
the edit goes ahead. A one-line fix in server/auth/ is ordinary SMALL work, and a
hook cannot tell it from a redesign. Said once a session, and never inside a
subagent, which works to a brief and writes no plan. An edit made through Bash is
not seen here; the Stop gate still catches it.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))


def reminder(payload: dict, root: Path) -> str | None:
    """The text to add beside the edit's result, or None."""
    from _risk_paths import is_plan, risky_areas
    from _workflow_state import changed_paths, safe, session_base, state_dir

    if payload.get("agent_id"):
        return None  # set only inside a subagent
    raw = (payload.get("tool_input") or {}).get("file_path")
    if not isinstance(raw, str) or not raw:
        return None
    try:
        rel = (root / raw).resolve().relative_to(root.resolve()).as_posix()
    except ValueError:
        return None  # outside the repository
    areas = risky_areas({rel})
    if not areas:
        return None

    state = state_dir(root)
    session = payload.get("session_id")
    said = state / f"planned-{safe(session)}"
    if said.exists():
        return None
    tracked, untracked = changed_paths(root, session_base(root, state, session))
    if any(is_plan(p) for p in tracked | untracked):
        return None
    said.write_text(rel + "\n", encoding="utf-8")
    return (f"plan-before-edit (AGENTS.md §2): {rel} is a high-risk path ({areas[0]}), and this "
            "session has written or changed no intent or spec. If this is COMPLEX work, write them "
            "with the `intent-planner` skill before going further. If it is a SMALL fix inside an "
            "existing flow, or an existing spec covers it, say so in one line and carry on. "
            "The edit was not blocked, and this is said once a session.")


def main() -> int:
    try:
        payload = json.load(sys.stdin)
        root = Path(os.environ.get("CLAUDE_PROJECT_DIR") or payload.get("cwd") or os.getcwd())
        text = reminder(payload, root)
    except Exception:  # noqa: BLE001 - a reminder must never cost an edit
        return 0
    if text:
        print(json.dumps({"hookSpecificOutput": {
            "hookEventName": "PreToolUse", "additionalContext": text}}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
