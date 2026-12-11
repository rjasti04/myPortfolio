#!/usr/bin/env python3
"""Holds AGENTS.md §2's verification loop to recorded state, not only to prose.

One script, registered under four events, dispatching on `hook_event_name`:

SessionStart  Records HEAD as this session's base, once per session id, so "what
              this session changed" still includes work it has since committed.
SubagentStart (matcher `verifier`) Records the working tree's fingerprint as the
              verifier starts, so its verdict can be held to the tree it read.
SubagentStop  (matcher `verifier`) Reads the verifier's final message, or the
              report it handed back. A report with no `Final status: PASS|FAIL`
              line is sent back once; a verdict is stored against the working
              tree's fingerprint - unless the tree changed while it ran.
Stop          When the session's changes touch a high-risk area, add an intent or
              spec, span frontend and backend code, or change more than a trivial
              amount of non-test code - and the current tree has no PASS - sends
              the turn back once, saying what is missing.

The fingerprint is the git tree of the working directory, tracked and untracked
files alike and ignored ones excluded, written through a throwaway index. So a
verified tree keeps its PASS when it is committed, and any edit after the PASS -
`check_docs.py --fix` included - voids it. State lives under the git directory,
so the gate never dirties the diff it judges.

It is a reminder with teeth, not a jail. Each (tree, verdict) pair is raised once
per session, `stop_hook_active` is honoured, and an error inside the hook exits 0.
The PreToolUse guards fail closed because a missed refusal is a bad write; a Stop
hook that failed closed would leave a session unable to end.

It reads git state only and never runs a test suite: a session with no changes
costs two short git calls.

Exit 2 returns stderr to the model.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

# Changed lines of non-test code above which a change is not a TRIVIAL edit.
TRIVIAL_CODE_LINES = 20

# Areas AGENTS.md §2 puts in the COMPLEX column whatever tier was stated. A
# prefix ending in "/" is a directory.
HIGH_RISK = [
    ("server/models/", "data model"),
    ("server/alembic/", "schema migration"),
    ("server/auth/", "authentication/authorization"),
    (".github/workflows/", "CI/CD"),
    (".claude/hooks/", "agent guardrails"),
    (".claude/settings.json", "agent guardrails"),
    (".claude/agents/", "agent definitions"),
    # The worker units carry the sandboxing (IPAddressDeny, the env scrub's
    # inputs), and the ignore files keep every .env out of a container build.
    ("server/hunter_worker/deploy/", "worker deployment"),
    ("server/quant_worker/deploy/", "worker deployment"),
    (".containerignore", "worker deployment"),
    (".dockerignore", "worker deployment"),
    ("frontend/.htaccess", "CSP/security headers"),
]
PLAN_DIRS = (".claude/intents/", ".claude/specs/")

# The CSP meta tag each standalone page carries. A change to it is a security
# change whatever else the file holds; a change elsewhere in the page is not.
CSP_META = re.compile(
    r"<meta\b[^>]*http-equiv\s*=\s*[\"']Content-Security-Policy[\"'][^>]*>",
    re.IGNORECASE | re.DOTALL,
)

CODE_SUFFIXES = {".py", ".js", ".mjs", ".cjs", ".sh"}
VENDORED = ("frontend/vendor/",)
TEST_DIRS = ("tests/", "frontend/tests/", "scripts/tests/")

# The verifier's last line. Tolerates the markdown a model wraps around it.
VERDICT = re.compile(r"^[\s>*_`#-]*Final status[\s*_`]*:[\s*_`]*(PASS|FAIL)\b", re.MULTILINE)

VERIFIER = "verifier"
PRUNE_AFTER_SECONDS = 30 * 24 * 3600


def git(root: Path, *args: str, env: dict[str, str] | None = None) -> str:
    out = subprocess.run(["git", *args], cwd=root, env=env, capture_output=True, check=True)
    return out.stdout.decode("utf-8", "surrogateescape")


def state_dir(root: Path) -> Path:
    common = Path(git(root, "rev-parse", "--git-common-dir").strip())
    d = (common if common.is_absolute() else root / common).resolve() / "claude-workflow"
    (d / "verdicts").mkdir(parents=True, exist_ok=True)
    return d


def safe(session_id: object) -> str:
    return re.sub(r"[^A-Za-z0-9_.-]", "_", str(session_id or "unknown"))[:128]


def is_test(path: str) -> bool:
    name = path.rsplit("/", 1)[-1]
    return (path.startswith(TEST_DIRS) or "/tests/" in path
            or (name.startswith("test_") and name.endswith(".py")) or name.endswith(".test.js"))


def is_code(path: str) -> bool:
    return (Path(path).suffix in CODE_SUFFIXES and not is_test(path)
            and not path.startswith(VENDORED))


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
    tracked = git(root, "diff", "--name-only", "--no-renames", "-z", base, "--").split("\0")
    untracked = git(root, "ls-files", "--others", "--exclude-standard", "-z").split("\0")
    return {p for p in tracked if p}, {p for p in untracked if p}


def code_churn(root: Path, base: str, untracked: set[str]) -> int:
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


def csp_tags(text: str) -> list[str]:
    return [" ".join(m.split()) for m in CSP_META.findall(text)]


def csp_changed(root: Path, base: str, paths: set[str]) -> bool:
    """True when a page's CSP meta tag differs from the one at `base`."""
    for rel in sorted(paths):
        if not (rel.startswith("frontend/") and rel.endswith(".html")):
            continue
        try:
            now = (root / rel).read_text(encoding="utf-8", errors="replace")
        except OSError:
            now = ""
        try:
            before = git(root, "show", f"{base}:{rel}")
        except subprocess.CalledProcessError:
            before = ""
        if csp_tags(now) != csp_tags(before):
            return True
    return False


def high_risk(paths: set[str], root: Path | None = None, base: str | None = None) -> list[str]:
    reasons: list[str] = []
    for prefix, label in HIGH_RISK:
        if label not in reasons and any(p.startswith(prefix) for p in paths):
            reasons.append(label)
    if root is not None and base is not None and csp_changed(root, base, paths):
        reasons.append("Content-Security-Policy")
    if any(p.startswith(PLAN_DIRS) and not p.endswith(".gitkeep") for p in paths):
        reasons.append("intent/spec written")
    if (any(p.startswith("frontend/") and is_code(p) for p in paths)
            and any(p.startswith("server/") and is_code(p) for p in paths)):
        reasons.append("frontend + backend code")
    return reasons


def parse_verdict(text: object) -> str | None:
    found = VERDICT.findall(text) if isinstance(text, str) else []
    return found[-1] if found else None


def transcript_verdict(transcript: object) -> str | None:
    """The last verdict the agent itself wrote, read from its JSONL transcript.

    A background subagent can deliver its report through a handback tool call
    (`SubagentHandback`, input `{"message": ...}`) instead of as final text, and
    then the payload's `last_assistant_message` has no verdict in it. So this
    reads assistant text blocks and handback messages - never other tool input,
    where a `grep 'Final status: PASS'` is a search, not a verdict.
    """
    if not isinstance(transcript, str) or not transcript:
        return None
    last = None
    try:
        with open(transcript, encoding="utf-8") as fh:
            for line in fh:
                try:
                    entry = json.loads(line)
                except ValueError:
                    continue
                message = entry.get("message") if isinstance(entry, dict) else None
                if not isinstance(message, dict) or message.get("role") != "assistant":
                    continue
                content = message.get("content")
                blocks = [{"type": "text", "text": content}] if isinstance(content, str) else content
                if not isinstance(blocks, list):
                    continue
                for block in blocks:
                    if not isinstance(block, dict):
                        continue
                    text = None
                    if block.get("type") == "text":
                        text = block.get("text")
                    elif (block.get("type") == "tool_use"
                          and str(block.get("name", "")).endswith("Handback")
                          and isinstance(block.get("input"), dict)):
                        text = block["input"].get("message")
                    last = parse_verdict(text) or last
    except OSError:
        return None
    return last


def prune(state: Path) -> None:
    cutoff = time.time() - PRUNE_AFTER_SECONDS
    for path in [*state.glob("base-*"), *state.glob("raised-*"), *state.glob("started-*"),
                 *(state / "verdicts").iterdir()]:
        try:
            if path.stat().st_mtime < cutoff:
                path.unlink()
        except OSError:
            pass


def fallback_base(root: Path) -> str:
    """The base when SessionStart recorded none (the hook did not run, or the
    session id changed after /clear). HEAD made work this session had already
    committed count as no change at all (20261001-CS2); where the branch left
    the default branch is the conservative stand-in."""
    for ref in ("origin/HEAD", "origin/main", "main"):
        try:
            return git(root, "merge-base", "HEAD", ref).strip()
        except subprocess.CalledProcessError:
            continue
    return "HEAD"


def on_session_start(payload: dict, root: Path) -> int:
    state = state_dir(root)
    base = state / f"base-{safe(payload.get('session_id'))}"
    if not base.exists():
        try:
            head = git(root, "rev-parse", "--verify", "HEAD").strip()
        except subprocess.CalledProcessError:
            return 0  # no commit yet: Stop falls back to HEAD and finds none either
        base.write_text(head + "\n", encoding="utf-8")
    prune(state)
    return 0


def on_subagent_start(payload: dict, root: Path) -> int:
    if payload.get("agent_type") != VERIFIER or not payload.get("agent_id"):
        return 0
    state = state_dir(root)
    (state / f"started-{safe(payload['agent_id'])}").write_text(fingerprint(root) + "\n", encoding="utf-8")
    return 0


def on_subagent_stop(payload: dict, root: Path) -> int:
    if payload.get("agent_type") != VERIFIER:
        return 0
    status = (parse_verdict(payload.get("last_assistant_message"))
              or transcript_verdict(payload.get("agent_transcript_path")))
    if status is None:
        if payload.get("stop_hook_active"):
            return 0
        sys.stderr.write(
            "workflow-gate: this verification report has no verdict. End it with the "
            "Verification Report from your protocol; its last line must be exactly "
            "`Final status: PASS` or `Final status: FAIL`.\n")
        return 2
    state = state_dir(root)
    tree = fingerprint(root)
    # A verifier runs in the background by default, and the tree can change
    # under it. Its verdict is about the tree it started on: filed under a
    # later one, a PASS would clear work no verifier read (20261001-CS1).
    started = state / f"started-{safe(payload.get('agent_id'))}"
    if payload.get("agent_id") and started.exists():
        began = started.read_text(encoding="utf-8").strip()
        started.unlink()
        if began != tree:
            sys.stderr.write("workflow-gate: the working tree changed while the verifier ran, "
                             "so its verdict is not recorded. Verify the current tree again.\n")
            return 0
    (state / "verdicts" / tree).write_text(status + "\n", encoding="utf-8")
    return 0


def on_stop(payload: dict, root: Path) -> int:
    if payload.get("stop_hook_active"):
        return 0
    state = state_dir(root)
    session = safe(payload.get("session_id"))
    base_file = state / f"base-{session}"
    base = base_file.read_text(encoding="utf-8").strip() if base_file.exists() else fallback_base(root)
    try:
        git(root, "rev-parse", "--verify", "--quiet", f"{base}^{{commit}}")
    except subprocess.CalledProcessError:
        base = "HEAD"

    tracked, untracked = changed_paths(root, base)
    paths = tracked | untracked
    if not paths:
        return 0
    reasons = high_risk(paths, root, base)
    churn = code_churn(root, base, untracked)
    if not reasons and churn <= TRIVIAL_CODE_LINES:
        return 0

    tree = fingerprint(root)
    verdict_file = state / "verdicts" / tree
    verdict = verdict_file.read_text(encoding="utf-8").strip() if verdict_file.exists() else None
    if verdict == "PASS":
        return 0

    key = f"{tree}:{verdict or 'none'}"
    raised = state / f"raised-{session}"
    if raised.exists() and key in raised.read_text(encoding="utf-8").split():
        return 0
    with raised.open("a", encoding="utf-8") as fh:
        fh.write(key + "\n")

    lines = ["workflow-gate (AGENTS.md §2): this session's changes are not independently verified."]
    if reasons:
        lines.append(f"- High-risk changes: {', '.join(reasons)}.")
    if churn > TRIVIAL_CODE_LINES:
        lines.append(f"- {churn} changed lines of non-test code: more than a TRIVIAL edit.")
    if verdict == "FAIL":
        lines.append("- The verifier's verdict on this exact tree is FAIL. Fix each failed "
                     "requirement, re-run its gate, and verify again (`verify` skill §3).")
    else:
        lines.append("- No verifier PASS exists for the current tree (an edit after a PASS "
                     "voids it). Run the `verify` skill.")
    if reasons and not any(p.startswith(PLAN_DIRS) for p in paths):
        lines.append("- No intent or spec was written this session. These areas are COMPLEX "
                     "by default: write them, or say which existing spec covers this, or why "
                     "it is a SMALL fix inside an existing flow.")
    if any(is_code(p) for p in paths) and not any(is_test(p) for p in paths):
        lines.append("- No test file changed. Add one, or state why behaviour is unchanged.")
    lines.append("If verification is blocked, or the task really is TRIVIAL, say so in your "
                 "reply and end the turn: this check fires once per state of the tree.")
    sys.stderr.write("\n".join(lines) + "\n")
    return 2


HANDLERS = {
    "SessionStart": on_session_start,
    "SubagentStart": on_subagent_start,
    "SubagentStop": on_subagent_stop,
    "Stop": on_stop,
}


def main() -> int:
    try:
        payload = json.load(sys.stdin)
    except (ValueError, OSError):
        return 0
    if not isinstance(payload, dict):
        return 0
    handler = HANDLERS.get(payload.get("hook_event_name"))
    if handler is None:
        return 0
    root = Path(os.environ.get("CLAUDE_PROJECT_DIR") or payload.get("cwd") or os.getcwd())
    try:
        return handler(payload, root)
    except Exception as exc:  # noqa: BLE001 - fail open, see the module docstring
        sys.stderr.write(f"workflow-gate: skipped ({type(exc).__name__}: {exc})\n")
        return 0


if __name__ == "__main__":
    sys.exit(main())
