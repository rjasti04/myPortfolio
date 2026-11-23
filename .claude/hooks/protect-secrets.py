#!/usr/bin/env python3
"""PreToolUse guard for Write, Edit and NotebookEdit: no credential-shaped text in a tracked file.

`permissions.deny` and `protect-bash-writes.py` stop an agent *reading* `.env`.
Nothing stopped one *writing* a key it had been handed - pasted into a prompt,
echoed by a tool, copied out of a log - into source, a fixture or a doc, where it
is one `git push` from public. This checks the text about to be written against
the shapes in `_secret_patterns.py` - and, for Edit and MultiEdit, the file as it
will read once the replacements are applied, so a key cannot be assembled from
a prefix already on disk and a body added by an edit (weekly audit 20261122-S3).
Only findings the edit *adds* count there; one already in the file is left to
CI's gitleaks job rather than blocking every unrelated edit to that file.

Files outside the repository pass (a scratch file is not tracked), and so do the
test directories, which carry deliberate fakes. Nothing else is exempt, and no
inline marker makes it so: see `_secret_patterns.py` for why.

Exit 2 blocks the call and returns stderr to the model. The message names the
rule, the file and the line, and never the value.

A payload that is not a JSON object passes, as it does in
`protect-bash-writes.py`: there is no write in it to judge, and refusing would
turn a harness hiccup into a session that cannot edit. Every error *after* the
payload is read refuses.
"""

from __future__ import annotations

import hashlib
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

# A missing pattern module must refuse, not crash: a traceback exits 1, which
# Claude Code treats as non-blocking and lets the write through unchecked.
try:
    from _secret_patterns import PATTERNS, is_exempt_path, mask, scan  # noqa: E402
    IMPORT_ERROR = None
except Exception as exc:  # noqa: BLE001
    IMPORT_ERROR = exc


def die(*lines: str) -> None:
    for line in lines:
        print(line, file=sys.stderr)
    sys.exit(2)


def new_text(tool_input: dict) -> str:
    """What the call would put on disk: Write's content, Edit's replacement, or a
    notebook cell's new source."""
    pieces = [tool_input.get("content"), tool_input.get("new_string"), tool_input.get("new_source")]
    for edit in tool_input.get("edits") or []:
        if isinstance(edit, dict):
            pieces.append(edit.get("new_string"))
    return "\n".join(p for p in pieces if isinstance(p, str) and p)


def edits_of(tool_input: dict) -> list[tuple[str, str, bool]]:
    """(old, new, replace_all) for an Edit or each edit of a MultiEdit."""
    found = []
    candidates = [tool_input, *(e for e in tool_input.get("edits") or [] if isinstance(e, dict))]
    for edit in candidates:
        old, new = edit.get("old_string"), edit.get("new_string")
        if isinstance(old, str) and isinstance(new, str) and old:
            found.append((old, new, bool(edit.get("replace_all"))))
    return found


def resulting_text(tool_input: dict, target: Path) -> tuple[str, str] | None:
    """(the file now, the file after the edits), or None when there is no edit
    to apply or the file cannot be read as text. An `old_string` that is not
    in the file is skipped: the Edit tool refuses that call anyway."""
    edits = edits_of(tool_input)
    if not edits:
        return None
    try:
        # surrogateescape: a byte that is not UTF-8 must not make the file
        # unreadable here, or the after-edit scan would be skipped silently.
        before = target.read_text(encoding="utf-8", errors="surrogateescape")
    except OSError:
        return None
    after = before
    for old, new, replace_all in edits:
        if old in after:
            after = after.replace(old, new) if replace_all else after.replace(old, new, 1)
    return before, after


def _matches(text: str):
    """(rule, line, digest of the full match, masked match) for every match.

    Every match on a line, not the first per rule as `scan()` reports, and
    keyed by a digest of the whole value: the masked form keeps only the vendor
    prefix, so comparing that counted keys per rule, and an edit that replaced
    one key with another of the same rule read as adding nothing (security
    review of 20261122-S3). The digest never leaves this process.
    """
    for number, line in enumerate(text.splitlines(), 1):
        for rule, pattern in PATTERNS:
            for match in pattern.finditer(line):
                value = match.group(0)
                digest = hashlib.sha256(value.encode("utf-8", "surrogateescape")).hexdigest()
                yield rule, number, digest, mask(value)


def added_hits(before: str, after: str) -> list[tuple[str, int, str]]:
    """Findings in `after` that `before` did not already hold, matched by
    rule and full value - line numbers move under an edit, so they cannot."""
    remaining: dict[tuple[str, str], int] = {}
    for rule, _line, digest, _masked in _matches(before):
        remaining[(rule, digest)] = remaining.get((rule, digest), 0) + 1
    added = []
    for rule, line, digest, masked in _matches(after):
        if remaining.get((rule, digest), 0):
            remaining[(rule, digest)] -= 1
        else:
            added.append((rule, line, masked))
    return added


def main() -> int:
    try:
        payload = json.load(sys.stdin)
    except (json.JSONDecodeError, ValueError):
        return 0
    if not isinstance(payload, dict):
        return 0

    tool_input = payload.get("tool_input") or {}
    raw_path = (tool_input.get("file_path") or tool_input.get("notebook_path")
                or tool_input.get("path") or "")
    text = new_text(tool_input)
    # An edit with an empty replacement still counts: deleting what sits
    # between two halves of a key joins them.
    if not raw_path or not (text or edits_of(tool_input)):
        return 0

    if IMPORT_ERROR is not None:
        die(f"Error: {Path(__file__).name} could not load its patterns "
            f"({type(IMPORT_ERROR).__name__}: {IMPORT_ERROR}); refusing this write "
            "rather than passing it unchecked.")

    root = Path(os.environ.get("CLAUDE_PROJECT_DIR") or os.getcwd()).resolve()
    target = Path(raw_path)
    if not target.is_absolute():
        target = root / target
    try:
        rel = target.resolve().relative_to(root).as_posix()
    except ValueError:
        return 0  # outside the repository: nothing here is ever committed
    if is_exempt_path(rel):
        return 0

    hits = scan(text)
    where = "of the new text"
    if not hits:
        texts = resulting_text(tool_input, target)
        if texts is not None:
            hits = added_hits(*texts)
            where = "of the file after this edit"
    if not hits:
        return 0
    rule, line, masked = hits[0]
    more = f" (and {len(hits) - 1} more)" if len(hits) > 1 else ""
    die(
        f"Error: {rule} in {rel} (line {line} {where}): {masked}{more}",
        "A credential-shaped value must not be written to a tracked file.",
        "Read it from the environment instead (docs/CONFIGURATION.md). A deliberate",
        "fake belongs under tests/.",
    )
    return 2  # unreachable; die() exits


if __name__ == "__main__":
    try:
        sys.exit(main())
    except SystemExit:
        raise
    except Exception as exc:  # noqa: BLE001
        die(f"Error: {Path(__file__).name} could not check this write "
            f"({type(exc).__name__}: {exc}); refusing it rather than passing it unchecked.")
