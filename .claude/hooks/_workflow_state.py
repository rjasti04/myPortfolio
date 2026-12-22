"""What a session changed, and where the workflow hooks keep their notes.

Shared by workflow-gate.py, plan-before-edit.py and .agents/hooks/stop_gate.py,
which used to answer the same questions differently: `git status` prints a new
folder as its parent, so the Antigravity gate never saw a file inside one.

Notes live in `<git common dir>/claude-workflow`, so no hook dirties the tree it
judges and every worktree of a clone shares them. Everything here may raise; each
caller decides what an error means, and for these three that is to stay silent.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

from _risk_paths import is_code

PRUNE_AFTER_SECONDS = 30 * 24 * 3600
# Every kind of note, by file name. A new kind that is not here is never pruned.
NOTES = ("base-*", "raised-*", "started-*", "planned-*", "antigravity-*", "verdicts/*", "reviews/*")


def git(root: Path, *args: str, env: dict[str, str] | None = None) -> str:
    out = subprocess.run(["git", *args], cwd=root, env=env, capture_output=True, check=True)
    return out.stdout.decode("utf-8", "surrogateescape")


def state_dir(root: Path) -> Path:
    common = Path(git(root, "rev-parse", "--git-common-dir").strip())
    d = (common if common.is_absolute() else root / common).resolve() / "claude-workflow"
    for sub in ("verdicts", "reviews"):
        (d / sub).mkdir(parents=True, exist_ok=True)
    return d


def safe(session_id: object) -> str:
    return re.sub(r"[^A-Za-z0-9_.-]", "_", str(session_id or "unknown"))[:128]


def fingerprint(root: Path) -> str:
    """The tree hash of the working directory, without touching the real index."""
    index = Path(git(root, "rev-parse", "--git-path", "index").strip())
    index = index if index.is_absolute() else root / index
    with tempfile.TemporaryDirectory() as tmp:
        scratch = Path(tmp) / "index"
        if index.exists():
            shutil.copyfile(index, scratch)  # keeps the stat cache: unchanged files are not rehashed
        env = {**os.environ, "GIT_INDEX_FILE": str(scratch)}
        git(root, "add", "-A", "--", ".", env=env)
        return git(root, "write-tree", env=env).strip()


def changed_paths(root: Path, base: str) -> tuple[set[str], set[str]]:
    """(tracked, untracked) paths that differ from `base`, each a file, never a folder."""
    tracked = git(root, "diff", "--name-only", "--no-renames", "-z", base, "--").split("\0")
    untracked = git(root, "ls-files", "--others", "--exclude-standard", "-z").split("\0")
    return {p for p in tracked if p}, {p for p in untracked if p}


def code_churn(root: Path, base: str, untracked: set[str]) -> int:
    """Changed lines of code outside the test directories."""
    total = 0
    for record in git(root, "diff", "--numstat", "--no-renames", "-z", base, "--").split("\0"):
        parts = record.split("\t", 2)
        if len(parts) == 3 and is_code(parts[2]) and parts[0].isdigit() and parts[1].isdigit():
            total += int(parts[0]) + int(parts[1])
    for path in untracked:
        if is_code(path):
            try:
                with open(root / path, "rb") as fh:
                    total += sum(1 for _ in fh)
            except OSError:
                pass
    return total


def session_base(root: Path, state: Path, session_id: object) -> str:
    """The commit this session's changes are measured from.

    SessionStart records it. When it did not (the hook did not run, or the session
    id changed after /clear), HEAD would make work this session had already
    committed count as no change at all (20261001-CS2), so where the branch left
    the default branch is the conservative stand-in.
    """
    recorded = state / f"base-{safe(session_id)}"
    if recorded.exists():
        base = recorded.read_text(encoding="utf-8").strip()
        try:
            git(root, "rev-parse", "--verify", "--quiet", f"{base}^{{commit}}")
            return base
        except subprocess.CalledProcessError:
            return "HEAD"
    for ref in ("origin/HEAD", "origin/main", "main"):
        try:
            return git(root, "merge-base", "HEAD", ref).strip()
        except subprocess.CalledProcessError:
            continue
    return "HEAD"


def first_time(note: Path, key: str) -> bool:
    """True once per key, recording it; False when the note already holds it."""
    if note.exists() and key in note.read_text(encoding="utf-8").split():
        return False
    with note.open("a", encoding="utf-8") as fh:
        fh.write(key + "\n")
    return True


def prune(state: Path) -> None:
    cutoff = time.time() - PRUNE_AFTER_SECONDS
    for pattern in NOTES:
        for path in state.glob(pattern):
            try:
                if path.stat().st_mtime < cutoff:
                    path.unlink()
            except OSError:
                pass
