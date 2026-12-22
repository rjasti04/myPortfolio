#!/usr/bin/env python3
"""Holds AGENTS.md §2's verification loop to recorded state, not only to prose.

One script, registered under four events, dispatching on `hook_event_name`:

SessionStart  Records HEAD as this session's base, once per session id, so "what
              this session changed" still includes work it has since committed.
SubagentStart (matcher `verifier|security-reviewer`) Records a fingerprint as the
              agent starts, so its answer can be held to the code it read: the
              whole working tree for the verifier, the security-sensitive code
              alone for the reviewer.
SubagentStop  (same matcher) Reads the verifier's final message, or the report it
              handed back. A report with no `Final status: PASS|FAIL` line is
              sent back once; a verdict is stored against the working tree's
              fingerprint. A security review has no verdict line: that it ran is
              what is stored, against the sensitive code. Neither is stored when
              its fingerprint changed while the agent ran.
Stop          Sends the turn back once, saying what is missing, when either holds:
              - the session changed security-sensitive code that no
                `security-reviewer` run has read. This is asked first, because a
                verifier PASS does not answer it;
              - the session's changes touch a high-risk area, add an intent or
                spec, span a frontend and the backend, or change more than a
                trivial amount of non-test code - and the current tree has no PASS.

The verifier's fingerprint is the git tree of the working directory, tracked and
untracked files alike and ignored ones excluded, written through a throwaway
index. So a verified tree keeps its PASS when it is committed, and any edit after
the PASS - `check_docs.py --fix` included - voids it. The reviewer's covers the
paths in _risk_paths.py and each page as far as its CSP tag, so an unrelated edit
does not ask for a second review. State lives under the git directory, so the gate
never dirties the diff it judges.

It is a reminder with teeth, not a jail. Each state is raised once per session,
`stop_hook_active` is honoured, and an error inside the hook exits 0. The
PreToolUse guards fail closed because a missed refusal is a bad write; a Stop
hook that failed closed would leave a session unable to end.

It reads git state only and never runs a test suite: a session with no changes
costs two short git calls.

Exit 2 returns stderr to the model.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from _risk_paths import (  # noqa: E402
    cross_layer, csp_policy, is_code, is_plan, is_security_sensitive, is_test, may_carry_policy,
    risky_areas)
from _workflow_state import (  # noqa: E402
    changed_paths, code_churn, fingerprint, first_time, git, prune, safe, session_base, state_dir)

# Changed lines of non-test code above which a change is not a TRIVIAL edit.
TRIVIAL_CODE_LINES = 20
# Sensitive files a reminder names before it says how many more there are.
NAMED_FILES = 5

# The verifier's last line. Tolerates the markdown a model wraps around it.
VERDICT = re.compile(r"^[\s>*_`#-]*Final status[\s*_`]*:[\s*_`]*(PASS|FAIL)\b", re.MULTILINE)

VERIFIER = "verifier"
SECURITY_REVIEWER = "security-reviewer"


def high_risk(paths: set[str]) -> list[str]:
    reasons = risky_areas(paths)
    if any(is_plan(p) for p in paths):
        reasons.append("intent/spec written")
    return reasons + cross_layer(paths)


def policy_at(root: Path, revision: str, path: str) -> str:
    """A page as far as its CSP tag, in a commit or tree; "" when the page is not there."""
    try:
        return csp_policy(git(root, "show", f"{revision}:{path}"))
    except subprocess.CalledProcessError:
        return ""


def sensitive_changes(root: Path, base: str, tree: str, paths: set[str]) -> list[str]:
    """The changed paths a security review has to read. A page counts only when it
    changed at or above its policy."""
    return sorted(p for p in paths if is_security_sensitive(p) or (
        may_carry_policy(p) and policy_at(root, base, p) != policy_at(root, tree, p)))


def sensitive_fingerprint(root: Path, tree: str) -> str:
    """A hash of the security-sensitive code in `tree`, and of nothing else."""
    digest = hashlib.sha256()
    for entry in git(root, "ls-tree", "-r", "-z", tree).split("\0"):
        path = entry.partition("\t")[2]
        if is_security_sensitive(path):
            digest.update(f"{entry}\0".encode("utf-8", "surrogateescape"))
        elif may_carry_policy(path):
            digest.update(f"{path}\t{policy_at(root, tree, path)}\0".encode("utf-8", "surrogateescape"))
    return digest.hexdigest()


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


def judged(agent_type: object, root: Path) -> str | None:
    """The fingerprint of what this agent's answer is about; None for other agents."""
    if agent_type == VERIFIER:
        return fingerprint(root)
    if agent_type == SECURITY_REVIEWER:
        return sensitive_fingerprint(root, fingerprint(root))
    return None


def on_subagent_start(payload: dict, root: Path) -> int:
    if not payload.get("agent_id"):
        return 0
    current = judged(payload.get("agent_type"), root)
    if current is not None:
        started = state_dir(root) / f"started-{safe(payload['agent_id'])}"
        started.write_text(current + "\n", encoding="utf-8")
    return 0


def changed_since_start(payload: dict, state: Path, current: str) -> bool:
    """Whether what the agent read moved under it; forgets the note it started with.

    An agent runs in the background by default, and the tree can change while it
    does. Its answer is about the code it started on: filed under a later state, a
    PASS would clear work no verifier read (20261001-CS1).
    """
    started = state / f"started-{safe(payload.get('agent_id'))}"
    if not payload.get("agent_id") or not started.exists():
        return False
    began = started.read_text(encoding="utf-8").strip()
    started.unlink()
    return began != current


def on_subagent_stop(payload: dict, root: Path) -> int:
    agent_type = payload.get("agent_type")
    if agent_type == SECURITY_REVIEWER:
        return record_review(payload, root)
    if agent_type != VERIFIER:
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
    if changed_since_start(payload, state, tree):
        sys.stderr.write("workflow-gate: the working tree changed while the verifier ran, "
                         "so its verdict is not recorded. Verify the current tree again.\n")
        return 0
    (state / "verdicts" / tree).write_text(status + "\n", encoding="utf-8")
    return 0


def record_review(payload: dict, root: Path) -> int:
    """Note that this state of the sensitive code has been read. What the review
    found is for the orchestrator to act on; a finding fixed there is a new state."""
    state = state_dir(root)
    current = sensitive_fingerprint(root, fingerprint(root))
    if changed_since_start(payload, state, current):
        sys.stderr.write("workflow-gate: security-sensitive code changed while security-reviewer "
                         "ran, so its review is not recorded. Run it again on the current code.\n")
        return 0
    (state / "reviews" / current).write_text("reviewed\n", encoding="utf-8")
    return 0


def review_lines(root: Path, state: Path, raised: Path, tree: str, sensitive: list[str]) -> list[str]:
    """What to say about a missing security review; [] when none is due or it was said."""
    if not sensitive:
        return []
    current = sensitive_fingerprint(root, tree)
    if (state / "reviews" / current).exists() or not first_time(raised, f"review:{current}"):
        return []
    named = ", ".join(sensitive[:NAMED_FILES])
    if len(sensitive) > NAMED_FILES:
        named += f" and {len(sensitive) - NAMED_FILES} more"
    return [f"- No `security-reviewer` run has read this security-sensitive code: {named}. Run it "
            "before `verify` and fix its Critical and High findings, or say why the change needs none."]


def verification_lines(root: Path, state: Path, raised: Path, tree: str, base: str,
                       paths: set[str], untracked: set[str]) -> list[str]:
    """What to say about missing verification; [] when none is due or it was said."""
    reasons = high_risk(paths)
    churn = code_churn(root, base, untracked)
    if not reasons and churn <= TRIVIAL_CODE_LINES:
        return []
    verdict_file = state / "verdicts" / tree
    verdict = verdict_file.read_text(encoding="utf-8").strip() if verdict_file.exists() else None
    if verdict == "PASS" or not first_time(raised, f"{tree}:{verdict or 'none'}"):
        return []

    lines = ["- This session's changes are not independently verified."]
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
    if reasons and not any(is_plan(p) for p in paths):
        lines.append("- No intent or spec was written this session. These areas are COMPLEX "
                     "by default: write them, or say which existing spec covers this, or why "
                     "it is a SMALL fix inside an existing flow.")
    if any(is_code(p) for p in paths) and not any(is_test(p) for p in paths):
        lines.append("- No test file changed. Add one, or state why behaviour is unchanged.")
    return lines


def on_stop(payload: dict, root: Path) -> int:
    if payload.get("stop_hook_active"):
        return 0
    state = state_dir(root)
    session = payload.get("session_id")
    base = session_base(root, state, session)
    tracked, untracked = changed_paths(root, base)
    paths = tracked | untracked
    if not paths:
        return 0

    tree = fingerprint(root)
    raised = state / f"raised-{safe(session)}"
    # Both are asked every time. A PASS says the requirements are met, not that
    # anyone read the change for security, so it must not end the turn on its own.
    lines = (review_lines(root, state, raised, tree, sensitive_changes(root, base, tree, paths))
             + verification_lines(root, state, raised, tree, base, paths, untracked))
    if not lines:
        return 0
    lines.insert(0, "workflow-gate (AGENTS.md §2): the work is not finished.")
    lines.append("If a step is blocked, or the task really is TRIVIAL, say so in your reply and "
                 "end the turn: this check fires once per state of the code.")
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
