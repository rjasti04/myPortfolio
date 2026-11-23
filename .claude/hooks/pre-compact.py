#!/usr/bin/env python3
"""Captures session state before context compaction.

Registered under PreCompact in .claude/settings.json.
Captures:
- Git branch & short status (modified, staged, untracked)
- Active intent and spec files (.claude/intents/ & .claude/specs/)
- Current task tier (from transcript if available)

Saves snapshot to .claude/scratch/compact-state.md and prints a plain-text
summary on stdout (at most MAX_OUTPUT_CHARS characters). PreCompact has no
`hookSpecificOutput` / `additionalContext` field: a JSON wrapper printed here
was read as opaque text at best (weekly audit 20261122-CS2), so the summary is
the text itself.

Fails open (exit 0) on any exception so compaction is never blocked.
"""

from __future__ import annotations

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import subprocess
import sys

CLASSIFICATION = re.compile(
    r"^[ \t*_`#-]*Task classification[ \t*_`]*:[ \t*_`]*(TRIVIAL|SMALL|COMPLEX)\b",
    re.MULTILINE | re.IGNORECASE | re.ASCII,
)
TIERS = {"TRIVIAL", "SMALL", "COMPLEX"}
# Claude Code caps a hook's stdout; stay well under it rather than be cut off.
MAX_OUTPUT_CHARS = 10_000
NEEDLE = "task classification"


def assistant_texts(entry: object) -> list[str]:
    if not isinstance(entry, dict) or entry.get("isSidechain"):
        return []
    message = entry.get("message")
    if not isinstance(message, dict) or message.get("role") != "assistant":
        return []
    content = message.get("content")
    if isinstance(content, str):
        return [content]
    if not isinstance(content, list):
        return []
    return [
        b["text"]
        for b in content
        if isinstance(b, dict) and b.get("type") == "text" and isinstance(b.get("text"), str)
    ]


def find_last_tier(transcript: object) -> str | None:
    if not isinstance(transcript, str) or not transcript:
        return None
    tier = None
    try:
        with open(transcript, encoding="utf-8", errors="replace") as fh:
            for line in fh:
                if NEEDLE not in line.lower():
                    continue
                try:
                    entry = json.loads(line)
                except ValueError:
                    continue
                for text in assistant_texts(entry):
                    found = CLASSIFICATION.findall(text)
                    if found:
                        tier = found[-1].upper()
    except OSError:
        return None
    return tier if tier in TIERS else None


def get_latest_file(directory: Path) -> str:
    if not directory.is_dir():
        return "None"
    files = [f for f in directory.glob("*.md") if f.is_file()]
    if not files:
        return "None"
    files.sort(key=lambda p: (p.name, p.stat().st_mtime), reverse=True)
    return files[0].name


def run_git(root: Path, *args: str) -> str:
    try:
        res = subprocess.run(
            ["git", *args],
            cwd=root,
            capture_output=True,
            text=True,
            check=False,
        )
        return res.stdout.strip()
    except Exception:
        return ""


def main() -> int:
    try:
        payload = json.load(sys.stdin)
    except (ValueError, OSError):
        payload = {}
    if not isinstance(payload, dict):
        payload = {}

    root = Path(os.environ.get("CLAUDE_PROJECT_DIR") or Path(__file__).resolve().parents[2])

    branch = run_git(root, "branch", "--show-current") or run_git(root, "rev-parse", "--abbrev-ref", "HEAD") or "unknown"
    status = run_git(root, "status", "--short")

    tier = find_last_tier(payload.get("transcript_path")) or "Unclassified"

    latest_intent = get_latest_file(root / ".claude" / "intents")
    latest_spec = get_latest_file(root / ".claude" / "specs")

    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    scratch_dir = root / ".claude" / "scratch"
    scratch_dir.mkdir(parents=True, exist_ok=True)
    compact_file = scratch_dir / "compact-state.md"

    snapshot_md = (
        f"# Pre-Compaction Session Snapshot\n\n"
        f"- **Timestamp**: `{now_iso}`\n"
        f"- **Git Branch**: `{branch}`\n"
        f"- **Task Tier**: `{tier}`\n"
        f"- **Latest Intent**: `{latest_intent}`\n"
        f"- **Latest Spec**: `{latest_spec}`\n\n"
        f"## Working Tree Status (`git status --short`)\n\n"
        f"```\n{status if status else '(working directory clean)'}\n```\n"
    )

    try:
        compact_file.write_text(snapshot_md, encoding="utf-8")
    except OSError as err:
        sys.stderr.write(f"pre-compact: failed to write snapshot ({err})\n")

    status_summary = "\n".join(status.splitlines()[:15]) if status else "(clean)"
    if status and len(status.splitlines()) > 15:
        status_summary += f"\n... ({len(status.splitlines()) - 15} more files)"

    additional_context = (
        f"pre-compact: Session snapshot saved to .claude/scratch/compact-state.md.\n"
        f"Branch: {branch} | Tier: {tier}\n"
        f"Active Intent: {latest_intent} | Active Spec: {latest_spec}\n"
        f"Working tree status:\n{status_summary}"
    )

    sys.stdout.write(additional_context[:MAX_OUTPUT_CHARS])
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:  # noqa: BLE001 - fail open, hook must never block compaction
        sys.stderr.write(f"pre-compact: skipped ({type(exc).__name__}: {exc})\n")
        sys.exit(0)
