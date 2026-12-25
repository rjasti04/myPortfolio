#!/usr/bin/env python3
"""
.agents/hooks/pre_tool_guard.py

Antigravity PreToolUse hook enforcing repository safety guards:
1. Alembic migration immutability (server/alembic/versions/*.py)
2. Secret file protection (.env, .env.*)
3. Template immutability (.claude/templates/*)
4. Package lockfile protection (package-lock.json, server/requirements.txt)
5. SPA external asset egress validation (ADR-016 allowlist)
6. Credential-shaped content (the patterns in .claude/hooks/_secret_patterns.py)
7. Live database migrations (alembic upgrade / downgrade / stamp)
8. Secret files read through the shell (.env, .env.*)
9. What a subagent may run: commands that read, and three that regenerate files

Rules 1, 3 and 6-8 on the shell path come from .claude/hooks/_shell_rules.py, the
module Claude Code's own guard imports, so the two tools give one answer. Rule 9 is
the policy of .claude/hooks/readonly-bash.py.
"""

from __future__ import annotations

import importlib.util
import json
import os
import re
import shlex
import sys
import threading
from pathlib import Path

FILE_EDIT_TOOLS = (
    "write_file",
    "edit_file",
    "write_to_file",
    "replace_file_content",
    "multi_replace_file_content",
)


def get_allowed_egress(root: Path) -> set[str] | None:
    """Return the ADR-016 allowlist, or None when missing/unreadable (fail closed)."""
    policy = root / ".claude" / "hooks" / "spa-egress.json"
    if not policy.exists():
        return None
    try:
        data = json.loads(policy.read_text(encoding="utf-8"))
        origins = data.get("allowed_origins")
        return set(origins) if isinstance(origins, list) else None
    except Exception:
        return None


def load_hook_file(root: Path, filename: str, module_name: str):
    """Load a hyphenated hook script from .claude/hooks/ so rules stay single-sourced."""
    path = root / ".claude" / "hooks" / filename
    if not path.exists():
        return None
    hooks_dir = str(root / ".claude" / "hooks")
    if hooks_dir not in sys.path:
        sys.path.insert(0, hooks_dir)
    try:
        spec = importlib.util.spec_from_file_location(module_name, path)
        if spec is None or spec.loader is None:
            return None
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod
    except Exception:
        return None


def load_shared(root: Path, name: str):
    """A module from .claude/hooks/, where the Claude Code guards keep their rules.

    Returns None when it cannot be imported, and the caller skips the check, as
    the egress check is skipped when its policy file is missing.
    scripts/check_agent_config.py fails CI if the modules are gone, which is
    where that belongs.
    """
    hooks_dir = str(root / ".claude" / "hooks")
    if hooks_dir not in sys.path:
        sys.path.insert(0, hooks_dir)
    try:
        return __import__(name)
    except Exception:
        return None


def load_secret_patterns(root: Path):
    """The pattern module the Claude Code guards read, so the two cannot drift."""
    return load_shared(root, "_secret_patterns")


def new_content(args: dict) -> str:
    """Every piece of text a file-edit call would put on disk."""
    pieces = [
        args.get("Content") or "",
        args.get("Replacement") or "",
        args.get("CodeContent") or "",
        args.get("ReplacementContent") or "",
    ]
    chunks = args.get("ReplacementChunks") or []
    if isinstance(chunks, list):
        for c in chunks:
            if isinstance(c, dict):
                pieces.append(c.get("ReplacementContent") or "")
    return "\n".join(p for p in pieces if isinstance(p, str))


def is_egress_guarded_path(rel: str) -> bool:
    if (
        rel.startswith("frontend/")
        and (rel.endswith(".html") or rel.endswith(".js") or rel.endswith(".css"))
        and rel not in ("frontend/ucl.html", "frontend/worldcup.html")
        and not rel.startswith("frontend/tests/")
    ):
        return True
    if rel.startswith("apps/quant/src/test/") or rel.startswith("apps/quant/e2e/"):
        return False
    if rel == "apps/quant/index.html":
        return True
    if rel.startswith("apps/quant/public/") and rel.endswith((".js", ".mjs", ".html", ".css", ".svg")):
        return True
    if rel.startswith("apps/quant/src/") and rel.endswith((".ts", ".tsx", ".js", ".jsx", ".mjs", ".css")):
        return True
    return False


def check_spa_egress(content: str, rel_path: str, allowed: set[str] | None) -> str | None:
    if not content:
        return None
    if allowed is None:
        return (
            "Egress allowlist .claude/hooks/spa-egress.json is missing or unreadable; "
            "refusing modification to guarded file rather than passing unchecked (ADR-016)."
        )

    # Ref regex matching URLs and protocol-relative links
    ref_pattern = re.compile(
        r"(?:^|[^A-Za-z0-9_/:.])//(([A-Za-z0-9-]+\.)+[A-Za-z]{2,}|(?:[0-9]{1,3}\.){3}[0-9]{1,3})|"
        r"[A-Za-z][A-Za-z0-9+.-]*://([A-Za-z0-9.-]+)"
    )

    for match in ref_pattern.finditer(content):
        domain = match.group(1) or match.group(3)
        if domain and domain not in allowed:
            return (
                f"Egress protection blocked modification per ADR-016: "
                f"Unapproved external asset origin '{domain}' in {rel_path}. "
                f"Allowed origins: {', '.join(sorted(allowed))}."
            )
    return None


def check_file_edit(name: str, args: dict, root: Path, allowed_egress: set[str] | None) -> dict:
    target_raw = (
        args.get("Path")
        or args.get("TargetFile")
        or args.get("file_path")
        or args.get("path")
        or ""
    )
    if not target_raw:
        return {"decision": "allow"}

    # Resolved whether or not it arrived absolute. An absolute
    # `<root>/tests/../server/x.py` otherwise kept its `tests/` prefix and read as
    # a fixture, and a workspace reached through a symlink failed relative_to()
    # and was allowed past every rule below.
    target = Path(target_raw)
    target = (target if target.is_absolute() else root / target).resolve()

    try:
        rel = target.relative_to(root).as_posix()
    except ValueError:
        return {"decision": "allow"}

    # 1. Alembic Migration Immutability
    if rel.startswith("server/alembic/versions/") and rel.endswith(".py"):
        # Any replace/edit or overwrite of an existing file is forbidden
        if name in ("edit_file", "replace_file_content", "multi_replace_file_content") or target.exists():
            return {
                "decision": "deny",
                "reason": f"Alembic migrations are immutable once written. '{rel}' cannot be modified. Create a new Alembic revision instead.",
            }

    # 2. Secret File Protection (.env, .env.*)
    filename = target.name
    if filename == ".env" or (filename.startswith(".env.") and filename != ".env.example"):
        return {
            "decision": "deny",
            "reason": f"Protected secret file '{rel}'. Direct AI modifications to environment secrets are prohibited.",
        }

    # 3. Template Immutability (.claude/templates/*)
    if rel.startswith(".claude/templates/"):
        return {
            "decision": "deny",
            "reason": TEMPLATE_REASON.format(rel=rel),
        }

    # 4. Package Lockfile Direct Edit
    if rel in (
        "package-lock.json",
        "apps/quant/package-lock.json",
        "server/requirements.txt",
        "server/requirements-dev.txt",
    ):
        return {
            "decision": "deny",
            "reason": f"Direct file modification of '{rel}' is prohibited. Update source dependencies in package.json or server/requirements.in.",
        }

    # 6. Credential-shaped content. Before the egress check so a key in an SPA
    # file is reported as a key. The reason names the rule, never the value.
    full_content = new_content(args)
    patterns = load_secret_patterns(root)
    if patterns is not None and not patterns.is_exempt_path(rel):
        hits = patterns.scan(full_content)
        if hits:
            rule, line, masked = hits[0]
            return {
                "decision": "deny",
                "reason": (
                    f"{rule} in {rel} (line {line} of the new text): {masked}. "
                    "A credential-shaped value must not be written to a tracked file. "
                    "Read it from the environment instead; a deliberate fake belongs under tests/."
                ),
            }

    # 5. SPA & Quant External Egress Protection (ADR-016, ADR-038)
    if is_egress_guarded_path(rel):
        egress_error = check_spa_egress(full_content, rel, allowed_egress)
        if egress_error:
            return {"decision": "deny", "reason": egress_error}

    return {"decision": "allow"}


MIGRATION_REASON = (
    "`alembic {sub}` changes the schema of whichever database DATABASE_URL names "
    "(the repo-root .env by default), so an agent does not run it. Ask the owner to "
    "run it in a terminal after confirming the database is local. The offline "
    "`--sql` form prints the SQL and is allowed."
)


TEMPLATE_REASON = (
    "Template '{rel}' is immutable. Create active specs or intents under "
    ".claude/specs/ or .claude/intents/ instead."
)
IMMUTABLE_REASON = (
    "Alembic migrations are immutable once committed. '{rel}' cannot be modified, moved "
    "or deleted. Create a new Alembic revision instead."
)

# What a subagent's shell may write: three commands that regenerate files, each in the
# one form that needs no reading. Every one is judged as the command beside it, which
# reads and runs from the same place, so where it starts and what it is given stay
# under the read-only policy. Alembic copies the message into the new file's docstring as it
# is (script.py.mako), so the message is plain words: a quote in it could start code.
REGENERATORS = (
    (re.compile(r"npm run format"), "npm run format:check"),
    (re.compile(r"python3 scripts/check_docs\.py(?: --(?:fix|show-tokens))+"),
     "python3 scripts/check_docs.py"),
    (re.compile(r"""(?P<alembic>(?:cd server && )?(?:PYTHONPATH=\.\.? )?(?:server/\.venv/bin/)?alembic) revision"""
                r"""(?: --autogenerate)?(?: (?:-m|--message) (?P<quote>["'])[\w .,:()-]*(?P=quote))?"""
                r"""(?: --autogenerate)?"""),
     r"\g<alembic> check"),
)


def deny(reason: str) -> dict:
    return {"decision": "deny", "reason": reason}


def is_subagent(payload: dict) -> bool:
    """Whether a subagent made this call.

    `rootConversationId` is the top-level conversation a call belongs to, and differs
    from `conversationId` inside a subagent only. Antigravity sends it from App 2.38.0
    and CLI 1.5.22; before that nothing tells the two apart, and a call is taken for
    the main agent's.
    """
    own, top = payload.get("conversationId"), payload.get("rootConversationId")
    return bool(own and top) and own != top


def folders(payload: dict, args: dict, root: Path) -> list[object]:
    """Where a command may run: the agent's own folder, and one named in the call.

    Antigravity documents no such argument for `run_command`. If a version has one, the
    command runs there, so both have to pass. A relative one is read from the root.
    """
    named = [value for key, value in args.items() if key.lower() == "cwd" and value]
    return [payload.get("cwd"), *(str(root / value) if isinstance(value, str) else value for value in named)]


def check_subagent_command(cmd: str, root: Path, places: list[object]) -> dict | None:
    """Hold a subagent's shell to commands that read.

    Claude Code names the calling agent, so readonly-bash.py applies this policy to the
    reviewers and the verifier alone. Antigravity says that a subagent is calling and
    not which one, so the policy holds for all of them. An implementer loses little: it
    edits through its file tools, which a read-only agent does not have, and the three
    commands above stay open.
    """
    policy = load_hook_file(root, "readonly-bash.py", "_claude_readonly_bash")
    if policy is None or policy.PARSER_ERROR is not None:
        return deny("The read-only policy (.claude/hooks/readonly-bash.py) could not be loaded, "
                    "so a subagent's command cannot be checked.")
    if any(place and not isinstance(place, str) for place in places):
        return deny("The folder this command would run in could not be read, so it cannot be checked.")
    command = cmd.strip()
    for form, reads in REGENERATORS:
        match = form.fullmatch(command)
        if match:
            command = match.expand(reads)
            break
    reason = next(filter(None, (policy.refusal(command, root, place) for place in places)), None)
    if reason is None:
        return None
    return deny(
        f"Refused in a subagent: {reason}. A subagent's shell may only read, whichever "
        "subagent it is, because Antigravity does not say which one is calling. Edit files "
        "with the edit tools, if you have them. `npm run format`, `python3 "
        "scripts/check_docs.py --fix` and `alembic revision -m '...'` are allowed on their "
        "own. Report anything else to the main agent instead of working around this."
    )


def shared_shell_rules(rules, cmd: str, root: Path, allowed_egress: set[str] | None,
                       cwd: object = None) -> dict | None:
    """What .claude/hooks/_shell_rules.py says about a command, as a decision.

    Antigravity documents no "ask" decision for a hook, so a live migration is
    refused here where protect-bash-writes.py asks. An error inside the shared
    parser refuses too: a command that could not be read is not a command that
    was checked.
    """
    try:
        written, mentioned = rules.paths(cmd, root)
        for rel in sorted(mentioned):
            if rules.is_secret(rel):
                return deny(
                    f"{rel} holds live credentials. Reading or writing it through the "
                    "shell is the same disclosure as opening it. Use docs/CONFIGURATION.md "
                    "for what a variable means, or ask the owner."
                )
        found = rules.secret_glob(cmd)
        if found:
            return deny(
                f"`{found}` can expand to a file that holds live credentials (.env*). "
                "Name the file you mean, or single-quote a search pattern."
            )
        immutable = rules.immutable_write(cmd, written, root, cwd)
        if immutable:
            template = immutable.startswith(rules.TEMPLATES)
            return deny((TEMPLATE_REASON if template else IMMUTABLE_REASON).format(rel=immutable))
        migration = rules.live_migration(cmd)
        if migration:
            return deny(MIGRATION_REASON.format(sub=migration))
        exposure = rules.secret_exposure(cmd, written)
        if exposure:
            rule, masked, where = exposure
            return deny(
                f"{rule} in {where}: {masked}. A credential-shaped value must not be "
                "written to a tracked file or published. Read it from the environment "
                "instead; a deliberate fake belongs under tests/."
            )
        guarded_written = [p for p in sorted(written) if is_egress_guarded_path(p)]
        if guarded_written:
            egress_error = check_spa_egress(cmd, guarded_written[0], allowed_egress)
            if egress_error:
                return deny(egress_error)
    except Exception as exc:
        return deny(
            f"The guard could not read this command ({type(exc).__name__}: {exc}); "
            "refusing it rather than running it unchecked."
        )
    return None


# Subcommands that change a live database's schema or its version table.
MIGRATION_WRITERS = {"upgrade", "downgrade", "stamp"}


def fallback_migration(tokens: list[str]) -> str | None:
    """The alembic subcommand these tokens run, when the shared rules are missing.

    A first-word reading, kept so a workspace that has lost .claude/hooks/ still
    refuses the plain forms. shared_shell_rules() is the real check: it follows
    wrappers, runners and `bash -c`, which this does not.
    """
    name = Path(tokens[0]).name
    args = tokens[1:]
    if re.fullmatch(r"python[0-9.]*", name) and args[:2] == ["-m", "alembic"]:
        name, args = "alembic", args[2:]
    if name != "alembic":
        return None
    i = 0
    while i < len(args) and args[i].startswith("-"):
        i += 2 if args[i] in ("-c", "--config", "-n", "--name", "-x") else 1
    if i < len(args) and args[i] in MIGRATION_WRITERS and "--sql" not in args[i + 1:]:
        return args[i]
    return None


def check_shell_command(cmd: str, root: Path, allowed_egress: set[str] | None = None,
                        cwd: object = None) -> dict:
    if not cmd:
        return {"decision": "allow"}

    rules = load_shared(root, "_shell_rules")
    if rules is not None:
        verdict = shared_shell_rules(rules, cmd, root, allowed_egress, cwd)
        if verdict:
            return verdict

    # Delegate lockfile & package-manager checks to Claude Code's protect-lockfiles.py
    # so `npm --prefix apps/quant install <pkg>`, `tee`, `mv`, `uninstall`, and `requirements-dev.txt`
    # receive identical enforcement across both tools.
    lock_guard = load_hook_file(root, "protect-lockfiles.py", "_claude_protect_lockfiles")
    if lock_guard is not None and getattr(lock_guard, "PARSER_ERROR", None) is None:
        lockfile = lock_guard.lockfile_written(cmd, root)
        if lockfile:
            return deny(
                f"Writing {lockfile} from the shell is prohibited. Regenerate it with its "
                "tool instead: 'npm install' for package-lock.json, 'uv pip compile' for "
                "the requirement files."
            )
        violation = lock_guard.unsafe_command(cmd)
        if violation:
            return deny(violation)

    # Block direct redirection or deletion of lockfiles and migrations
    for target in (
        "package-lock.json",
        "apps/quant/package-lock.json",
        "server/requirements.txt",
        "server/requirements-dev.txt",
    ):
        if re.search(rf">\s*(?:\./)?{re.escape(target)}", cmd):
            return {"decision": "deny", "reason": f"Direct shell redirection to {target} is prohibited."}
        if re.search(rf"\brm\s+.*{re.escape(target)}", cmd):
            return {"decision": "deny", "reason": f"Deleting {target} is prohibited."}

    # Block shell redirection into existing alembic revisions or secrets
    if re.search(r">\s*server/alembic/versions/", cmd):
        return {"decision": "deny", "reason": "Direct shell writes to server/alembic/versions/ are prohibited."}
    if re.search(r">\s*(\./)?\.env(?:\.[^/\s]+)?(?:\s|$)", cmd) and ".env.example" not in cmd:
        return {"decision": "deny", "reason": "Direct shell writes to .env secret files are prohibited."}

    # Parse subcommands
    # A line break ends a command as `;` does; without it every later line
    # merged into the first line's tokens and was never judged.
    subcommands = re.split(r"&&|\|\||;|\||\n", cmd)
    for sub in subcommands:
        sub_str = sub.strip()
        if not sub_str:
            continue
        try:
            tokens = shlex.split(sub_str)
        except ValueError:
            tokens = sub_str.split()
        # `PYTHONPATH=.. alembic upgrade head`: the utility follows the assignments.
        while tokens and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*=.*", tokens[0]):
            tokens = tokens[1:]
        if not tokens:
            continue

        migration = fallback_migration(tokens) if rules is None else None
        if migration:
            return deny(MIGRATION_REASON.format(sub=migration))

        prog = tokens[0].lower()
        if prog.endswith("npm"):
            if len(tokens) > 1 and tokens[1] in ("install", "i", "add"):
                args = [t for t in tokens[2:] if not t.startswith("-")]
                if args:
                    return {
                        "decision": "deny",
                        "reason": (
                            f"Direct 'npm {tokens[1]} {' '.join(args)}' is prohibited. "
                            "Edit package.json first, then run 'npm install' or 'npm ci'."
                        ),
                    }
        elif prog.endswith("pip") or (len(tokens) > 2 and tokens[0] == "python" and tokens[1] == "-m" and tokens[2] == "pip"):
            pip_idx = 1 if prog.endswith("pip") else 3
            if len(tokens) > pip_idx and tokens[pip_idx] == "install":
                install_args = tokens[pip_idx + 1:]
                has_req_flag = any(a in ("-r", "--requirement") for a in install_args)
                pkgs = [
                    a for a in install_args
                    if not a.startswith("-") and not (install_args and install_args[max(0, install_args.index(a) - 1)] in ("-r", "--requirement", "-c", "--constraint"))
                ]
                if pkgs and not has_req_flag:
                    return {
                        "decision": "deny",
                        "reason": (
                            f"Direct 'pip install {' '.join(pkgs)}' is prohibited. "
                            "Dependencies must be added to server/requirements.in and compiled with uv pip compile."
                        ),
                    }

    return {"decision": "allow"}


# Seconds. Past its `timeout` in hooks.json (15) the hook is stopped, and a hook that did
# not answer does not block the call, so this answers first.
DEADLINE = 10


ONE_ANSWER = threading.Lock()


def answer(decision: dict) -> None:
    """Print the call's one decision. If the deadline is answering, this waits for good:
    too_slow() ends the process."""
    ONE_ANSWER.acquire()
    print(json.dumps(decision), flush=True)


def too_slow() -> None:
    if not ONE_ANSWER.acquire(blocking=False):
        return
    try:
        print(json.dumps(deny(
            f"The guard could not read this command in {DEADLINE} seconds; refusing it rather than "
            "running it unchecked. Split it into shorter ones."
        )), flush=True)
    finally:
        os._exit(0)


def main() -> None:
    try:
        payload = json.load(sys.stdin)
    except Exception:
        # If payload cannot be parsed, allow by default
        answer({"decision": "allow"})
        return

    tool_call = payload.get("toolCall") or {}
    name = tool_call.get("name") or ""
    args = tool_call.get("args") or {}

    workspace_paths = payload.get("workspacePaths") or []
    default_root = Path(__file__).resolve().parents[2]
    root = Path(workspace_paths[0]).resolve() if workspace_paths else default_root
    allowed_egress = get_allowed_egress(root)

    if name in FILE_EDIT_TOOLS:
        res = check_file_edit(name, args, root, allowed_egress)
        answer(res)
        return

    if name == "run_command":
        cmd = args.get("CommandLine") or ""
        watch = threading.Timer(DEADLINE, too_slow)
        watch.daemon = True
        watch.start()
        res = check_shell_command(cmd, root, allowed_egress, payload.get("cwd"))
        if res["decision"] == "allow" and cmd.strip() and is_subagent(payload):
            res = check_subagent_command(cmd, root, folders(payload, args, root)) or res
        answer(res)
        return

    answer({"decision": "allow"})


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        # A traceback prints no decision at all, and what Antigravity does with
        # that is undocumented. A guard that could not check refuses instead.
        answer(deny(
            f"pre_tool_guard.py failed ({type(exc).__name__}: {exc}); refusing this "
            "call rather than passing it unchecked."
        ))
