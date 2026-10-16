#!/usr/bin/env python3
"""PreToolUse guard blocking unsafe package installations and lockfile mutations.

In rjWebApp:
1. Node dependencies are locked in package-lock.json and installed via `npm ci`.
   Ad-hoc `npm install <pkg>` or `npm add` rewrites package-lock.json without review.
2. Python dependencies are strictly hash-pinned in server/requirements.txt (ADR-021).
   Direct `pip install <pkg>` breaks the hash contract. New dependencies must be
   added to server/requirements.in and compiled with:
     uv pip compile server/requirements.in --universal --python-version 3.10 \
       --generate-hashes -o server/requirements.txt

Exit 2 blocks the PreToolUse shell command. Exit 0 allows it.
"""

from __future__ import annotations

import json
import re
import shlex
import sys


def is_unsafe_command(cmd: str) -> str | None:
    # Check for direct file truncation or deletion of lockfiles
    for target in ("package-lock.json", "server/requirements.txt"):
        if re.search(rf">\s*{re.escape(target)}", cmd):
            return f"Direct shell redirection to {target} is prohibited."
        if re.search(rf"\brm\s+.*{re.escape(target)}", cmd):
            return f"Deleting {target} is prohibited."

    # Parse command tokens safely
    # Handle compound commands (&&, ||, ;, |)
    subcommands = re.split(r"&&|\|\||;|\|", cmd)
    for sub in subcommands:
        sub_str = sub.strip()
        if not sub_str:
            continue
        try:
            tokens = shlex.split(sub_str)
        except ValueError:
            tokens = sub_str.split()
        if not tokens:
            continue

        prog = tokens[0].lower()
        if prog.endswith("npm"):
            # Block npm install <pkg> or npm add <pkg>, allow npm ci, npm install, npm test, npm run
            if len(tokens) > 1 and tokens[1] in ("install", "i", "add"):
                args = [t for t in tokens[2:] if not t.startswith("-")]
                if args:
                    return (
                        f"Direct 'npm {tokens[1]} {' '.join(args)}' is prohibited. "
                        "Edit package.json first, then run 'npm install' or 'npm ci'."
                    )

        elif prog.endswith("pip") or (len(tokens) > 1 and tokens[0] == "python" and tokens[1] == "-m" and len(tokens) > 2 and tokens[2] == "pip"):
            pip_idx = 1 if prog.endswith("pip") else 3
            if len(tokens) > pip_idx and tokens[pip_idx] == "install":
                # Allow pip install -r server/requirements.txt or -r server/requirements-dev.txt
                install_args = tokens[pip_idx + 1:]
                has_req_flag = any(a in ("-r", "--requirement") for a in install_args)
                pkgs = [a for a in install_args if not a.startswith("-") and not (install_args and install_args[max(0, install_args.index(a) - 1)] in ("-r", "--requirement", "-c", "--constraint"))]
                if pkgs and not has_req_flag:
                    return (
                        f"Direct 'pip install {' '.join(pkgs)}' is prohibited. "
                        "Dependencies must be added to server/requirements.in and compiled "
                        "with 'uv pip compile server/requirements.in --universal --python-version 3.10 "
                        "--generate-hashes -o server/requirements.txt'."
                    )

    return None


def main() -> int:
    try:
        payload = json.load(sys.stdin)
    except (json.JSONDecodeError, ValueError):
        return 0

    command = (payload.get("tool_input") or {}).get("command") or ""
    if not command.strip():
        return 0

    violation = is_unsafe_command(command)
    if violation:
        sys.stderr.write(f"\n[BLOCKED by protect-lockfiles.py]\n{violation}\n\n")
        return 2

    return 0


if __name__ == "__main__":
    sys.exit(main())
