#!/usr/bin/env python3
"""PreToolUse guard for Write, Edit and NotebookEdit: no credential-shaped text in a tracked file.

`permissions.deny` and `protect-bash-writes.py` stop an agent *reading* `.env`.
Nothing stopped one *writing* a key it had been handed - pasted into a prompt,
echoed by a tool, copied out of a log - into source, a fixture or a doc, where it
is one `git push` from public. This checks the text about to be written against
the shapes in `_secret_patterns.py`.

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

import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

# A missing pattern module must refuse, not crash: a traceback exits 1, which
# Claude Code treats as non-blocking and lets the write through unchecked.
try:
    from _secret_patterns import is_exempt_path, scan  # noqa: E402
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
    if not raw_path or not text:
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
    if not hits:
        return 0
    rule, line, masked = hits[0]
    more = f" (and {len(hits) - 1} more)" if len(hits) > 1 else ""
    die(
        f"Error: {rule} in {rel} (line {line} of the new text): {masked}{more}",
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
