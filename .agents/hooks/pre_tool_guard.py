#!/usr/bin/env python3
"""
.agents/hooks/pre_tool_guard.py

Antigravity PreToolUse hook enforcing repository safety guards:
1. Alembic migration immutability (server/alembic/versions/*.py)
2. Secret file protection (.env, .env.*)
3. Template immutability (.claude/templates/*)
4. Package lockfile protection (package-lock.json, server/requirements.txt)
5. SPA external asset egress validation (ADR-016 allowlist)
"""

from __future__ import annotations

import json
import re
import shlex
import sys
from pathlib import Path

FILE_EDIT_TOOLS = (
    "write_file",
    "edit_file",
    "write_to_file",
    "replace_file_content",
    "multi_replace_file_content",
)


def get_allowed_egress(root: Path) -> set[str]:
    policy = root / ".claude" / "hooks" / "spa-egress.json"
    if not policy.exists():
        return set()
    try:
        data = json.loads(policy.read_text(encoding="utf-8"))
        return set(data.get("allowed_origins", []))
    except Exception:
        return set()


def check_spa_egress(content: str, rel_path: str, allowed: set[str]) -> str | None:
    if not content or not allowed:
        return None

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


def check_file_edit(name: str, args: dict, root: Path, allowed_egress: set[str]) -> dict:
    target_raw = (
        args.get("Path")
        or args.get("TargetFile")
        or args.get("file_path")
        or args.get("path")
        or ""
    )
    if not target_raw:
        return {"decision": "allow"}

    target = Path(target_raw)
    if not target.is_absolute():
        target = (root / target).resolve()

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
            "reason": f"Template '{rel}' is immutable. Create active specs or intents under .claude/specs/ or .claude/intents/ instead.",
        }

    # 4. Package Lockfile Direct Edit
    if rel in ("package-lock.json", "server/requirements.txt"):
        return {
            "decision": "deny",
            "reason": f"Direct file modification of '{rel}' is prohibited. Update source dependencies in package.json or server/requirements.in.",
        }

    # 5. SPA External Egress Protection
    is_spa_guarded = (
        rel.startswith("frontend/")
        and (rel.endswith(".html") or rel.endswith(".js") or rel.endswith(".css"))
        and rel not in ("frontend/ucl.html", "frontend/worldcup.html")
        and not rel.startswith("frontend/tests/")
    )
    if is_spa_guarded:
        content_pieces = [
            args.get("Content") or "",
            args.get("Replacement") or "",
            args.get("CodeContent") or "",
            args.get("ReplacementContent") or "",
        ]
        chunks = args.get("ReplacementChunks") or []
        if isinstance(chunks, list):
            for c in chunks:
                if isinstance(c, dict):
                    content_pieces.append(c.get("ReplacementContent") or "")
        full_content = "\n".join(content_pieces)
        egress_error = check_spa_egress(full_content, rel, allowed_egress)
        if egress_error:
            return {"decision": "deny", "reason": egress_error}

    return {"decision": "allow"}


def check_shell_command(cmd: str) -> dict:
    if not cmd:
        return {"decision": "allow"}

    # Block direct redirection or deletion of lockfiles and migrations
    for target in ("package-lock.json", "server/requirements.txt"):
        if re.search(rf">\s*{re.escape(target)}", cmd):
            return {"decision": "deny", "reason": f"Direct shell redirection to {target} is prohibited."}
        if re.search(rf"\brm\s+.*{re.escape(target)}", cmd):
            return {"decision": "deny", "reason": f"Deleting {target} is prohibited."}

    # Block shell redirection into existing alembic revisions or secrets
    if re.search(r">\s*server/alembic/versions/", cmd):
        return {"decision": "deny", "reason": "Direct shell writes to server/alembic/versions/ are prohibited."}
    if re.search(r">\s*(\./)?\.env(?:\.[^/\s]+)?(?:\s|$)", cmd) and ".env.example" not in cmd:
        return {"decision": "deny", "reason": "Direct shell writes to .env secret files are prohibited."}

    # Parse subcommands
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


def main() -> None:
    try:
        payload = json.load(sys.stdin)
    except Exception:
        # If payload cannot be parsed, allow by default
        print(json.dumps({"decision": "allow"}))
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
        print(json.dumps(res))
        return

    if name == "run_command":
        cmd = args.get("CommandLine") or ""
        res = check_shell_command(cmd)
        print(json.dumps(res))
        return

    print(json.dumps({"decision": "allow"}))


if __name__ == "__main__":
    main()
