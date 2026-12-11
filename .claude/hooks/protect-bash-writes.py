#!/usr/bin/env python3
"""PreToolUse guard for Bash, mirroring the Write/Edit guards in this directory.

`protect-migrations.sh` and `protect-spa-egress.sh` are matched on `Write|Edit`,
so `sed -i`, `tee`, a heredoc or a plain `>` slipped past all of them. This
covers the same invariants on the Bash path, plus the two rules that only ever
existed as prose in AGENTS.md: secrets are never read from the shell, and a
repo-wide search never descends into `server/.venv/`.

Two later additions follow the same split. A credential-shaped value in a command
that writes a tracked file is refused, from the patterns `protect-secrets.py`
reads. And a command that would migrate a live database (`alembic upgrade`,
`downgrade`, `stamp`) is not refused but handed to the person for a yes: it prints
a PreToolUse `ask` decision and exits 0.

Exit 2 blocks the call and returns stderr to the model.
"""

from __future__ import annotations

import fnmatch
import json
import os
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

# A broken parser must refuse, not crash: a traceback exits 1, which Claude Code
# treats as non-blocking and runs the command unchecked. The import sits above
# main()'s guard, so its failure is kept here and acted on there (20260928-CS3).
try:
    from _bash_targets import (  # noqa: E402
        DIR_CHANGERS, REDIRECTS, _search_operands, _utility, next_dir, normalize, parse,
        rebase, separated, strip_heredocs, tokenize,
    )
    from _shell_rules import (  # noqa: E402
        glob_mentions, is_key_file, is_outside_secret, is_secret, live_migration,
        outside_secret_word, resolve_all, secret_exposure, secret_glob,
    )
    PARSER_ERROR = None
except Exception as exc:  # noqa: BLE001
    PARSER_ERROR = exc


def die(*lines: str) -> None:
    for line in lines:
        print(line, file=sys.stderr)
    sys.exit(2)


SEARCHERS = {"grep", "egrep", "fgrep", "rgrep", "find", "du"}

# ADR-016. Deny by default: the guarded set was a hand-listed set of page names,
# so every page added after it was written - diff.html and json.html among them -
# matched nothing and shipped unguarded. fnmatch's `*` matches `/` as well, so
# "frontend/*.js" covers frontend/js/diff/diff.js. Kept identical to the case
# patterns in protect-spa-egress.sh.
SPA_GUARDED = ["frontend/*.html", "frontend/*.js", "frontend/*.css"]

# The deliberate ADR-016 exception: standalone single-file predictors outside the
# SPA's CSP (see AGENTS.md), plus test fixtures.
SPA_EXEMPT = ["frontend/ucl.html", "frontend/worldcup.html", "frontend/tests/*"]

# Single source of truth, shared with protect-spa-egress.sh so the two guards
# cannot drift apart.
_POLICY = Path(__file__).resolve().parent / "spa-egress.json"


def _allowed_origins() -> set[str]:
    try:
        return set(json.loads(_POLICY.read_text(encoding="utf-8"))["allowed_origins"])
    except (OSError, ValueError, KeyError):
        # Fail closed: an unreadable allowlist must not silently permit egress.
        die(f"Error: egress allowlist {_POLICY} is missing or unreadable;",
            "refusing to pass the command unchecked (ADR-016).")
        return set()  # unreachable; die() exits


# Search roots from which a plain find/grep can descend into server/.venv.
VENV_REACHABLE = {"", ".", "server"}


def tracked(root: Path, pathspec: str) -> set[str]:
    out = subprocess.run(["git", "ls-files", "--", pathspec],
                         cwd=root, capture_output=True, text=True)
    return {line for line in out.stdout.splitlines() if line}


# An origin reference: any scheme followed by `//host`, or a scheme-less `//host`
# that begins a token. `https?://` alone let `<script src="//cdn…">`,
# `import x from '//cdn…'` and `new WebSocket('wss://…')` through. The host must
# look like a host (a dotted name with an alphabetic TLD, or an IPv4 literal), so
# `// a comment` and `a//b` are not origins. Kept identical to the ERE in
# protect-spa-egress.sh: tests/tooling/test_edit_hooks.py runs one case table
# through both guards, so the two cannot drift apart.
ORIGIN_REF = re.compile(
    r"(?:^|[^A-Za-z0-9_/:.])//((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}|(?:[0-9]{1,3}\.){3}[0-9]{1,3})"
    r"|[A-Za-z][A-Za-z0-9+.-]*://([A-Za-z0-9.-]+)",
    re.M,
)


def check_spa_egress(command: str, written: set[str]) -> None:
    """ADR-016, on the Bash write path. The new text is the command itself."""
    guarded = [p for p in written
               if any(fnmatch.fnmatch(p, g) for g in SPA_GUARDED)
               and not any(fnmatch.fnmatch(p, e) for e in SPA_EXEMPT)]
    if not guarded:
        return
    allowed = _allowed_origins()
    for m in ORIGIN_REF.finditer(command):
        host = m.group(1) or m.group(2)
        if host in allowed:
            continue
        # A scheme-less match starts with the character before `//`; drop it.
        ref = m.group(0)[m.group(0).index("//"):] if m.group(1) else m.group(0)
        die(
            f"Error: Unapproved external asset/origin detected in {guarded[0]}: {ref}",
            "Egress protection blocked this modification per ADR-016.",
        )


def check_secret_writes(command: str, written: set[str]) -> None:
    """protect-secrets.py's rule, on the Bash path.

    `_shell_rules.secret_exposure` decides, for this guard and Antigravity's
    alike: a credential-shaped value in a command that writes a tracked file
    which is not a test fixture, or that keeps or publishes its own text
    (`git commit -m`, `gh pr create --body`, a heredoc handed to `git apply`).
    """
    found = secret_exposure(command, written)
    if not found:
        return
    rule, masked, where = found
    die(
        f"Error: {rule} in {where}: {masked}",
        "A credential-shaped value must not be written to a tracked file or published.",
        "Read it from the environment instead (docs/CONFIGURATION.md). A deliberate",
        "fake belongs under tests/.",
    )


def migration_confirmation(command: str) -> None:
    """Hand a live migration to the person instead of running it unasked.

    `readonly-bash.py` already refuses these to read-only agents. The main session
    and `backend-implementer` may run them, and they migrate whichever database
    DATABASE_URL names - the repo-root .env by default, which nothing guarantees
    is a local one. So this asks rather than refuses: `permissionDecision: "ask"`
    puts the command in front of the person, with the reason, whatever the
    permission mode.
    """
    try:
        sub = live_migration(command)
    except Exception:  # noqa: BLE001 - syntax the lexer cannot follow still gets the question
        m = re.search(r"\balembic(?:\.exe)?\b[^\n;|&]*?\b(upgrade|downgrade|stamp)\b", command)
        sub = m.group(1) if m and "--sql" not in command else None
    if not sub:
        return
    print(json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "ask",
        "permissionDecisionReason": (
            f"`alembic {sub}` changes the schema of whichever database DATABASE_URL "
            "names (the repo-root .env by default). Confirm it is your local "
            "database. The offline `--sql` form prints the SQL and needs no confirmation."
        ),
    }}))


def _search_roots(name: str, args: list[str]) -> list[str]:
    """The directories a recursive search walks; [] for anything else."""
    if name not in SEARCHERS:
        return []
    operands = _search_operands(name, args)
    if name in ("find", "du"):
        return operands or ["."]
    recursive = any(
        a == "--recursive" or a == "--dereference-recursive"
        or (a.startswith("-") and not a.startswith("--") and ("r" in a or "R" in a))
        for a in args
    )
    if not recursive and name != "rgrep":
        return []
    pattern_given = any(a.startswith(("-e", "-f", "--regexp", "--file")) for a in args)
    return (operands if pattern_given else operands[1:]) or ["."]


def _reaches_venv(path: str, root: Path) -> bool:
    rel = normalize(path, root)
    return rel is not None and rel.rstrip("/") in VENV_REACHABLE


def check_venv_search(command: str, root: Path) -> None:
    """AGENTS.md's '--exclude-dir=.venv' rule, as an actual guarantee."""
    if ".venv" in command:
        return
    # CI's fresh clone has no server/.venv at all, and blocking a search there
    # cost the agent a tool call and a retry to avoid a directory walk that could
    # not happen. A web session does have one: session-start.sh creates it
    # before the first turn, so there the rule applies.
    if not (root / "server" / ".venv").exists():
        return
    # Heredoc bodies are text being written, not commands: once line breaks
    # split segments, a body line reading `find . -name x` looked like a search.
    #
    # A `cd` is followed only where it must have taken effect: chained by `&&`,
    # and not the right-hand side of a pipe, which runs in a subshell. After `;`,
    # `||`, `&`, a newline or a closing `)`, a later search may run where the
    # command began, so it is judged from both places, as on main.
    cwd: str | None = ""
    certain = True
    for before, segment, after in separated(tokenize(strip_heredocs(command))):
        clean = [t for t in segment if t not in REDIRECTS]
        name, args = _utility(clean)
        if name in DIR_CHANGERS:
            cwd, _ = next_dir(cwd, name, args)
            sound = after == "&&" and before not in ("|", "|&")
            certain = sound and (certain or (cwd or "").startswith("/"))
            continue
        for candidate in _search_roots(name, args):
            places = {rebase(candidate, cwd)} if certain else {candidate, rebase(candidate, cwd)}
            if any(_reaches_venv(place, root) for place in places):
                die(
                    f"Error: `{name}` over `{candidate}` descends into server/.venv/ "
                    "(thousands of dependency files) and takes minutes.",
                    "Pass --exclude-dir=.venv (grep/du) or -not -path '*/.venv/*' (find),",
                    "or use the ripgrep-backed Grep/Glob tools, which skip it already.",
                    "See .claude/rules/navigation.md.",
                )
        # Past anything but `&&`, the next command runs even if a `cd` failed.
        if after != "&&" and cwd:
            certain = False


def main() -> int:
    try:
        payload = json.load(sys.stdin)
    except (json.JSONDecodeError, ValueError):
        return 0

    command = (payload.get("tool_input") or {}).get("command") or ""
    if not command.strip():
        return 0
    if PARSER_ERROR is not None:
        die(f"Error: {Path(__file__).name} could not load its shell parser "
            f"({type(PARSER_ERROR).__name__}: {PARSER_ERROR}); refusing this command "
            "rather than running it unchecked.")

    root = Path(os.environ.get("CLAUDE_PROJECT_DIR") or os.getcwd())
    if payload.get("tool_name") == "PowerShell":
        # A backslash separates path segments in PowerShell and escapes the next
        # character in POSIX shell, so the lexer read `server\x.py` as
        # `serverx.py` and a path rule could not match it. Nothing here runs the
        # command, so reading it with forward slashes costs nothing.
        command = command.replace("\\", "/")
        # The PowerShell tool fills tool_input.command like Bash, but this
        # parser lexes POSIX shell. Nothing it finds is trusted as the whole
        # set of targets: every path the command mentions is treated as
        # written to, so the path rules still hold (20260928-CS2).
        try:
            _, mentioned_raw, _ = parse(command)
        except Exception:  # noqa: BLE001 - PowerShell syntax the lexer cannot follow
            mentioned_raw = set(re.findall(r"[\w./\\-]+", command))
        targets_raw, opaque = set(), True
    else:
        targets_raw, mentioned_raw, opaque = parse(command)
    targets = resolve_all(targets_raw, root)
    mentioned = resolve_all(mentioned_raw, root)

    # Secrets: reading one from the shell is as bad as writing it, and the
    # permissions deny list in settings.json only covers Read/Edit/Write. A
    # glob that names one counts too (`cat .e*v`; 20261122-S4).
    # A *.pem or *.key word counts only when that file exists: `item.key` in a
    # one-liner has the suffix too (2026-12-11-claude-setup-audit-fixes R3).
    for rel in sorted(mentioned | glob_mentions(command, root)):
        if is_secret(rel) and (not is_key_file(rel) or (root / rel).is_file()):
            die(
                f"Error: {rel} holds live credentials and is denied to Read/Edit/Write.",
                "Reading it through Bash is the same disclosure. Use "
                "docs/CONFIGURATION.md for what a variable means, or ask the owner.",
            )
    # Outside the project: the workers' environment files, ~/.aws, ~/.ssh and
    # key files, named as a path or as a glob.
    word = outside_secret_word(command)
    for tok in sorted(mentioned_raw) + ([word] if word else []):
        if is_outside_secret(tok):
            die(
                f"Error: {tok} holds live credentials and is denied to Read/Edit/Write.",
                "Reading it through Bash is the same disclosure. Use "
                "docs/CONFIGURATION.md for what a variable means, or ask the owner.",
            )
    found = secret_glob(command)
    if found:
        die(
            f"Error: `{found}` can expand to a file that holds live credentials (.env*).",
            "Reading it through Bash is the same disclosure. Name the file you mean,",
            "or single-quote a search pattern so the shell does not expand it.",
        )

    # Tracked migrations are immutable (ADR-014). Untracked ones are new work.
    immutable = tracked(root, "server/alembic/versions")
    at_risk = targets | (mentioned if opaque else set())
    for rel in sorted(at_risk & immutable):
        die(
            f"Error: Migration {rel} is already tracked by git and immutable.",
            "Add a new revision instead: "
            "cd server && PYTHONPATH=.. alembic revision --autogenerate -m '<change>'.",
            "Refer to .claude/skills/alembic-guard/SKILL.md 1 for migration rules.",
        )

    # AGENTS.md 2: the intent/spec templates are copied, never overwritten.
    for rel in sorted(at_risk):
        if rel.startswith(".claude/templates/"):
            die(
                f"Error: {rel} is a template and is never written in place.",
                "Save to .claude/intents/YYYY-MM-DD-<slug>.md or "
                ".claude/specs/YYYY-MM-DD-<slug>.md instead (AGENTS.md 2).",
            )

    # Opaque writers too, like the migration rule: a `python3 -c` appending to
    # an SPA file was never checked for origins.
    # Before the egress check, which quotes the origin it refuses: a key inside
    # a URL would be repeated in that message.
    check_secret_writes(command, at_risk)
    check_spa_egress(command, at_risk)
    check_venv_search(command, root)
    # Last on purpose: every refusal above exits 2 before this can ask.
    migration_confirmation(command)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except SystemExit:
        raise
    except Exception as exc:
        # Only exit 2 blocks. A traceback exits 1, which Claude Code treats as a
        # non-blocking error and runs the command unchecked - so a guard that
        # cannot check refuses instead. A payload that is not JSON is still
        # passed, deliberately, in main() (test_guard_ignores_malformed_payload).
        die(f"Error: {Path(__file__).name} could not check this command "
            f"({type(exc).__name__}: {exc}); refusing it rather than running it unchecked.")
