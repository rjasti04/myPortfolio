#!/usr/bin/env python3
"""PreToolUse guard blocking unsafe package installations and lockfile mutations.

In rjWebApp:
1. Node dependencies are locked in package-lock.json and installed via `npm ci`.
   Ad-hoc `npm install <pkg>`, `npm add` or `yarn add` rewrites the lock without
   review.
2. Python dependencies are strictly hash-pinned in server/requirements.txt (ADR-021).
   Direct `pip install <pkg>` breaks the hash contract. New dependencies must be
   added to server/requirements.in and compiled with:
     uv pip compile server/requirements.in --universal --python-version 3.11 \\
       --generate-hashes -o server/requirements.txt

The command is read the way `_shell_rules.py` reads it for the other guards - the
utility each segment really runs, past `sudo`/`env`/`timeout`, `uv run`, and a
command quoted into `bash -c` - rather than by the first word of a regex split,
which `pip3`, `python3 -m pip`, `uv pip install` and `yarn add` all stepped
around (weekly audit 20261122-CS1). A lockfile is protected as a write target
through `_shell_rules.paths()`, so `rm`, `mv`, `tee` and a redirection count, and
a mention in a search pattern does not.

Allowed, as before: `npm ci`, a bare `npm install`, and `pip install -r` of
`server/requirements.txt` or `server/requirements-dev.txt` with nothing else to
install.

Exit 2 blocks the PreToolUse shell command. Exit 0 allows it. A payload that is
not a JSON object passes; any error after that refuses (fail closed), because a
traceback exits 1, which Claude Code treats as non-blocking.
"""

from __future__ import annotations

import json
import os
import re
import shlex
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

try:
    from _bash_targets import parse  # noqa: E402
    from _shell_rules import (  # noqa: E402
        PYTHON, RUNNERS, SHELLS, command_segments, command_words, paths, python_module,
        resolve_all,
    )
    PARSER_ERROR = None
except Exception as exc:  # noqa: BLE001
    PARSER_ERROR = exc

LOCKFILES = ("package-lock.json", "server/requirements.txt", "server/requirements-dev.txt")
REQUIREMENT_FILES = re.compile(r"(?:\./)?server/requirements(?:-dev)?\.txt")
PIP = re.compile(r"pip[0-9.]*")
# Every spelling npm accepts for install, plus the subcommands that rewrite the
# lock for the packages they name (security review of 20261122-CS1).
NPM_INSTALLERS = {"install", "i", "add", "in", "ins", "inst", "insta", "instal", "isnt", "isnta",
                  "isntal", "isntall", "it", "install-test", "uninstall", "un", "unlink", "remove",
                  "rm", "r", "update", "up", "upgrade", "udpate", "dedupe", "ddp"}
# npm and pip global options that take a value, stepped over to the subcommand.
NPM_VALUE_OPTS = {"--prefix", "-C", "--workspace", "-w", "--userconfig", "--cache", "--registry"}
PIP_GLOBAL_VALUE_OPTS = {"--python", "--log", "--proxy", "--retries", "--timeout", "--exists-action",
                         "--trusted-host", "--cert", "--client-cert", "--cache-dir", "--use-feature",
                         "--use-deprecated"}
# pip install options that take a value; the value is not a package.
PIP_VALUE_OPTS = {"-c", "--constraint", "-t", "--target", "--prefix", "--root", "-i",
                  "--index-url", "--extra-index-url", "-f", "--find-links", "--python-version",
                  "--platform", "--implementation", "--abi", "--src", "--cache-dir", "--log",
                  "--progress-bar", "--trusted-host", "--python"}
PIP_ADVICE = ("Dependencies must be added to server/requirements.in and compiled with "
              "'uv pip compile server/requirements.in --universal --python-version 3.11 "
              "--generate-hashes -o server/requirements.txt'.")


def die(message: str) -> None:
    sys.stderr.write(f"\n[BLOCKED by protect-lockfiles.py]\n{message}\n\n")
    sys.exit(2)


def _pip_install(args: list[str]) -> str | None:
    """The refusal for `pip install <args>`, or None when it only installs
    the project's own requirement files."""
    packages: list[str] = []
    i = 0
    while i < len(args):
        arg = args[i]
        value, step = None, 1
        if arg in ("-r", "--requirement"):
            value, step = (args[i + 1] if i + 1 < len(args) else ""), 2
        elif arg.startswith("--requirement="):
            value = arg.split("=", 1)[1]
        elif arg.startswith("-r") and not arg.startswith("--") and len(arg) > 2:
            value = arg[2:]
        if value is not None:
            if not REQUIREMENT_FILES.fullmatch(value):
                return f"'pip install -r {value}' installs outside the project's locked requirements. {PIP_ADVICE}"
            i += step
            continue
        if arg in ("-e", "--editable"):
            packages.append(args[i + 1] if i + 1 < len(args) else arg)
            i += 2
            continue
        if arg.startswith("--editable=") or (arg.startswith("-e") and not arg.startswith("--") and len(arg) > 2):
            packages.append(arg)
            i += 1
            continue
        if arg in PIP_VALUE_OPTS:
            i += 2
            continue
        if not arg.startswith("-"):
            packages.append(arg)
        i += 1
    if packages:
        return f"Direct 'pip install {' '.join(packages)}' is prohibited. {PIP_ADVICE}"
    return None


def _subcommand(args: list[str], value_opts: set[str]) -> tuple[str, list[str]]:
    """The first operand past global options (`pip -q install`, `npm --prefix . i`)."""
    i = 0
    while i < len(args) and args[i].startswith("-"):
        i += 2 if args[i] in value_opts else 1
    return (args[i], args[i + 1:]) if i < len(args) else ("", [])


def unsafe_segment(words: list[str], depth: int = 0) -> str | None:
    name, args = command_words(words)
    if name in RUNNERS and "run" in args:
        rest = args[args.index("run") + 1:]
        while rest and rest[0].startswith("-"):
            rest = rest[1:]
        name, args = command_words(rest)
    if any(c.isspace() for c in name):
        # A whole command quoted into one word, for a wrapper to run.
        return unsafe_command(name, depth + 1) if depth < 3 else None
    if name == "eval" or name in SHELLS:
        inner = " ".join(args) if name == "eval" else next(
            (args[i + 1] for i, a in enumerate(args[:-1])
             if a.startswith("-") and not a.startswith("--") and "c" in a), "")
        return unsafe_command(inner, depth + 1) if inner and depth < 3 else None

    if name in ("npm", "pnpm"):
        sub, rest = _subcommand(args, NPM_VALUE_OPTS)
        if sub in NPM_INSTALLERS:
            packages = [a for a in rest if not a.startswith("-")]
            if packages:
                # Not `npm ci`: it installs the lock as it stands, and fails once
                # package.json no longer matches it.
                return (f"Direct '{name} {sub} {' '.join(packages)}' is prohibited. "
                        "Edit package.json first, then run 'npm install'.")
        if sub == "audit" and "fix" in [a for a in rest if not a.startswith("-")]:
            # It rewrites package-lock.json, and with --force package.json too.
            # Any position: an option's value written as its own word
            # (`--audit-level high fix`) comes before it otherwise.
            return (f"'{name} audit fix' rewrites package-lock.json and is prohibited. "
                    "Read 'npm run audit', bump the package in package.json, then run "
                    "'npm install'.")
        return None
    if name == "yarn":
        if args and args[0] == "add":
            return "Direct 'yarn add' is prohibited. Edit package.json first, then run 'npm install'."
        return None

    if PYTHON.fullmatch(name):
        name, args = python_module(args)
    elif name == "uv" and args[:1] == ["pip"]:
        name, args = "pip", args[1:]
    if PIP.fullmatch(name):
        sub, rest = _subcommand(args, PIP_GLOBAL_VALUE_OPTS)
        if sub == "install":
            return _pip_install(rest)
    return None


def _installs_only_requirements(words: list[str]) -> bool:
    """Is this segment a pip install of the project's requirement files only?"""
    name, args = command_words(words)
    if PYTHON.fullmatch(name):
        name, args = python_module(args)
    elif name == "uv" and args[:1] == ["pip"]:
        name, args = "pip", args[1:]
    if not PIP.fullmatch(name):
        return False
    sub, rest = _subcommand(args, PIP_GLOBAL_VALUE_OPTS)
    return sub == "install" and _pip_install(rest) is None


def lockfile_written(command: str, root: Path) -> tuple[str, bool] | None:
    """(a lockfile this command may write, whether it is only named in opaque
    code), by `_shell_rules.paths()`.

    `paths()` counts every path an opaque command mentions as written, and
    `python3 -m pip` is opaque - so the sanctioned `python3 -m pip install -r
    server/requirements.txt` would read as writing the file it reads. Opacity
    is therefore judged per segment, against what that segment itself names:
    a segment that only installs the project's requirement files is not
    opaque, and a lockfile named by another segment's argument (a commit
    message, an echo) or a heredoc body is not written by this one.
    """
    targets, _, _ = parse(command)
    explicit = resolve_all(targets, root)
    for lockfile in LOCKFILES:
        if lockfile in explicit:
            return lockfile, False
    for words in command_segments(command):
        segment = shlex.join(words)
        if not parse(segment)[2] or _installs_only_requirements(words):
            continue
        _, mentioned = paths(segment, root)
        for lockfile in LOCKFILES:
            # `package-lock.json` has no slash, so the shared scanner does not
            # take it for a path; in an opaque segment its name is enough.
            if lockfile in mentioned or lockfile in segment:
                return lockfile, True
    return None


def unsafe_command(command: str, depth: int = 0) -> str | None:
    for words in command_segments(command):
        found = unsafe_segment(words, depth)
        if found:
            return found
    return None


def main() -> int:
    try:
        payload = json.load(sys.stdin)
    except (json.JSONDecodeError, ValueError):
        return 0
    if not isinstance(payload, dict):
        return 0
    command = (payload.get("tool_input") or {}).get("command") or ""
    if not command.strip():
        return 0
    if PARSER_ERROR is not None:
        die(f"{Path(__file__).name} could not load its shell parser "
            f"({type(PARSER_ERROR).__name__}: {PARSER_ERROR}); refusing this command "
            "rather than running it unchecked.")

    root = Path(os.environ.get("CLAUDE_PROJECT_DIR") or os.getcwd())
    found = lockfile_written(command, root)
    if found:
        lockfile, opaque = found
        regenerate = ("Regenerate it with its tool instead: 'npm install' for "
                      "package-lock.json, 'uv pip compile' for the requirement files.")
        if opaque:
            # Still refused: code the guard cannot read writes as easily as it reads.
            die(f"This command names {lockfile} inside code the guard cannot read "
                "(python -c, a shell string, eval), so it cannot tell whether the "
                f"command writes it. To read {lockfile}, use the Read tool or grep. "
                f"To change it: {regenerate}")
        die(f"Writing {lockfile} from the shell is prohibited. {regenerate}")

    violation = unsafe_command(command)
    if violation:
        die(violation)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except SystemExit:
        raise
    except Exception as exc:  # noqa: BLE001
        # A traceback exits 1, which Claude Code treats as non-blocking and runs
        # the command unchecked - so a guard that cannot check refuses instead.
        die(f"{Path(__file__).name} could not check this command "
            f"({type(exc).__name__}: {exc}); refusing it rather than running it unchecked.")
