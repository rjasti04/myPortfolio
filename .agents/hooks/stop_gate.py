#!/usr/bin/env python3
"""
.agents/hooks/stop_gate.py

Antigravity Stop lifecycle hook enforcing AGENTS.md §2 verification invariants:
Intercepts task completion when the session modified high-risk areas
(models, auth, migrations, CI/CD, hooks) or substantial non-test code,
prompting the agent to run test gates or invoke the verifier.

Fails open after a single warning per git fingerprint to prevent infinite loops.
"""

from __future__ import annotations

import hashlib
import json
import subprocess
import sys
from pathlib import Path

HIGH_RISK_PREFIXES = (
    ("server/models/", "data models"),
    ("server/alembic/", "schema migrations"),
    ("server/auth/", "authentication/authorization"),
    ("server/config/", "server settings"),
    (".github/workflows/", "CI/CD workflows"),
    (".claude/hooks/", "Claude guardrails"),
    (".agents/hooks/", "Antigravity guardrails"),
)

TRIVIAL_CODE_LINE_THRESHOLD = 20


def get_git_status(root: Path) -> list[str]:
    try:
        res = subprocess.run(
            ["git", "status", "--porcelain"],
            cwd=root,
            capture_output=True,
            text=True,
            timeout=5,
        )
        if res.returncode == 0:
            return [line.strip() for line in res.stdout.splitlines() if line.strip()]
    except Exception:
        pass
    return []


def count_changed_code_lines(root: Path) -> int:
    try:
        res = subprocess.run(
            ["git", "diff", "--numstat", "HEAD"],
            cwd=root,
            capture_output=True,
            text=True,
            timeout=5,
        )
        if res.returncode == 0:
            total = 0
            for line in res.stdout.splitlines():
                parts = line.split()
                if len(parts) >= 3:
                    add, delete, path = parts[0], parts[1], parts[2]
                    # Exclude tests and docs from line count check
                    if not (path.startswith("tests/") or path.startswith("docs/") or "test" in path):
                        if add.isdigit():
                            total += int(add)
                        if delete.isdigit():
                            total += int(delete)
            return total
    except Exception:
        pass
    return 0


def main() -> None:
    try:
        payload = json.load(sys.stdin)
    except Exception:
        print(json.dumps({"decision": "allow"}))
        return

    workspace_paths = payload.get("workspacePaths") or []
    default_root = Path(__file__).resolve().parents[2]
    root = Path(workspace_paths[0]).resolve() if workspace_paths else default_root
    conv_id = payload.get("conversationId") or "default"

    status_lines = get_git_status(root)
    if not status_lines:
        print(json.dumps({"decision": "allow"}))
        return

    # Check for high-risk files
    affected_areas = set()
    for line in status_lines:
        # Extract filename (strip status codes like ' M', '??', etc.)
        parts = line.split(maxsplit=1)
        if len(parts) < 2:
            continue
        rel_path = parts[1]
        for prefix, desc in HIGH_RISK_PREFIXES:
            if rel_path.startswith(prefix):
                affected_areas.add(desc)

    changed_lines = count_changed_code_lines(root)
    is_complex_or_high_risk = bool(affected_areas) or (changed_lines > TRIVIAL_CODE_LINE_THRESHOLD)

    if not is_complex_or_high_risk:
        print(json.dumps({"decision": "allow"}))
        return

    # Fingerprint current dirty state to ensure we only warn once per state
    status_str = "\n".join(sorted(status_lines))
    fingerprint = hashlib.sha256(status_str.encode("utf-8")).hexdigest()[:16]

    warn_file = Path(f"/tmp/antigravity_stop_gate_{conv_id}_{fingerprint}.warned")
    if warn_file.exists():
        # Already warned on this exact state; allow agent to exit without blocking
        print(json.dumps({"decision": "allow"}))
        return

    try:
        warn_file.write_text(fingerprint, encoding="utf-8")
    except Exception:
        pass

    reasons = []
    if affected_areas:
        reasons.append(f"sensitive areas modified ({', '.join(sorted(affected_areas))})")
    if changed_lines > TRIVIAL_CODE_LINE_THRESHOLD:
        reasons.append(f"significant code modified ({changed_lines} non-test lines)")

    reason_msg = (
        f"Verification Gate (AGENTS.md §2): Detected {' and '.join(reasons)}. "
        "Before concluding this task, please ensure automated tests have been executed "
        "(e.g., 'PYTHONPATH=. pytest' or 'npm test') or invoke the verifier subagent."
    )

    print(json.dumps({"decision": "continue", "reason": reason_msg}))


if __name__ == "__main__":
    main()
