#!/usr/bin/env python3
"""Carries AGENTS.md §2's task tier across turns, so its effort level does too.

Registered under UserPromptSubmit. The orchestrator raises its effort for a tier
by invoking that tier's skill (`tier-trivial`, `tier-small`, `tier-complex`),
whose `effort` frontmatter lasts the rest of the current turn and no longer: the
session's level comes back with the next prompt. A COMPLEX task that pauses for
"Proceed" would run its implementation turn at the baseline.

So before each prompt this reads the session transcript for the last
`Task classification: <TIER>` line the orchestrator wrote and, when there is one,
adds a sentence reminding it to re-invoke that tier's skill if the prompt
continues the task. With no classification yet it prints nothing: §2 already
covers the turn that classifies.

It informs and never blocks. The context it adds is one fixed sentence naming a
tier from a closed set - transcript text is never echoed - and it reads only, so
any error, a missing transcript or malformed input exits 0 with no output.
"""

from __future__ import annotations

import json
import re
import sys

# The orchestrator's one-line classification, with the emphasis a model wraps
# around it. Three things are deliberately narrower than workflow-gate.py's
# VERDICT: the padding is `[ \t]`, not `\s`, so `^` under MULTILINE cannot
# rescan a long run of blank lines from every line start; `>` is not accepted,
# so a blockquoted example - AGENTS.md §2 quotes two - is not a classification;
# and re.ASCII keeps IGNORECASE from folding `İ` or `ſ` into a tier name.
CLASSIFICATION = re.compile(
    r"^[ \t*_`#-]*Task classification[ \t*_`]*:[ \t*_`]*(TRIVIAL|SMALL|COMPLEX)\b",
    re.MULTILINE | re.IGNORECASE | re.ASCII,
)
TIERS = {"TRIVIAL", "SMALL", "COMPLEX"}
NEEDLE = "task classification"


def assistant_texts(entry: object) -> list[str]:
    """The text blocks of a main-conversation assistant message, nothing else.

    A tier quoted in a user prompt, a tool result or a tool's input is not a
    classification the orchestrator made.
    """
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
    return [b["text"] for b in content
            if isinstance(b, dict) and b.get("type") == "text" and isinstance(b.get("text"), str)]


def last_tier(transcript: object) -> str | None:
    if not isinstance(transcript, str) or not transcript:
        return None
    tier = None
    try:
        with open(transcript, encoding="utf-8", errors="replace") as fh:
            for line in fh:
                # A long session's transcript runs to megabytes; parse only the
                # lines that can hold a classification.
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
    return tier


def main() -> int:
    try:
        payload = json.load(sys.stdin)
    except (ValueError, OSError):
        return 0
    if not isinstance(payload, dict):
        return 0
    tier = last_tier(payload.get("transcript_path"))
    if tier not in TIERS:
        return 0
    skill = f"tier-{tier.lower()}"
    context = (
        f"tier-carry: the task in progress was classified {tier}. If this prompt "
        f"continues it, invoke the `{skill}` skill before any other tool call - its "
        "effort lasts one turn. If this prompt starts a new task, classify it afresh "
        "(AGENTS.md §2) and invoke that tier's skill instead."
    )
    json.dump({"hookSpecificOutput": {"hookEventName": "UserPromptSubmit",
                                      "additionalContext": context}}, sys.stdout)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:  # noqa: BLE001 - fail open, see the module docstring
        sys.stderr.write(f"tier-carry: skipped ({type(exc).__name__}: {exc})\n")
        sys.exit(0)
