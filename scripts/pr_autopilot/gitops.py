"""Git plumbing: build an agent's patch, prove it locally, publish it.

Publishing runs in a job that executes nothing from the repository: it fetches,
applies a patch, hands git's own record of the staged change to the guard,
and commits and pushes only if the guard accepts it. Hooks are disabled, the token
reaches git through `GIT_CONFIG_*` environment variables (never argv, so `ps`
does not show it), pushes are fast-forward only, and the base branch is refused
outright.
"""

from __future__ import annotations

import base64
import os
import subprocess
from collections.abc import Callable
from pathlib import Path

from .guard import Staged


class GitError(RuntimeError):
    pass


class Superseded(GitError):
    """The branch moved after the agent started: its patch is for a commit that is no longer the head."""


def _env(token: str | None = None, extra: dict | None = None) -> dict:
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_CONFIG_")}
    env.update({"GIT_TERMINAL_PROMPT": "0", "GIT_CONFIG_NOSYSTEM": "1", "GIT_ASKPASS": "true"})
    pairs = [("core.hooksPath", "/dev/null"), ("advice.detachedHead", "false"), ("init.defaultBranch", "main"),
             ("core.quotePath", "false"), ("diff.renames", "false")]
    if token:
        basic = base64.b64encode(f"x-access-token:{token}".encode()).decode()
        pairs.append(("http.https://github.com/.extraheader", f"AUTHORIZATION: basic {basic}"))
    env["GIT_CONFIG_COUNT"] = str(len(pairs))
    for i, (key, value) in enumerate(pairs):
        env[f"GIT_CONFIG_KEY_{i}"] = key
        env[f"GIT_CONFIG_VALUE_{i}"] = value
    env.update(extra or {})
    return env


def git(args: list[str], cwd: str | Path, *, env: dict | None = None, input: bytes | None = None,
        check: bool = True, strip: bool = True) -> str:
    proc = subprocess.run(["git", *args], cwd=cwd, env=env or _env(), input=input, capture_output=True)
    if check and proc.returncode != 0:
        raise GitError(f"git {args[0]} failed ({proc.returncode}): {proc.stderr.decode('utf-8', 'replace').strip()[:800]}")
    out = proc.stdout.decode("utf-8", "replace")
    return out.strip() if strip else out


DIFF_ARGS = ["diff", "--cached", "--binary", "--full-index", "--no-renames", "--no-color", "--no-ext-diff",
             "--no-textconv", "HEAD"]


def make_patch(workdir: str | Path) -> str:
    """Everything the agent changed, as a binary-safe patch against HEAD (index left as found)."""
    git(["add", "-A"], workdir)
    try:
        return git(DIFF_ARGS, workdir) + "\n"
    finally:
        git(["reset", "-q"], workdir)


def staged_view(workdir: str | Path, env: dict | None = None) -> tuple[str, list[Staged]]:
    """What the next commit will change, as git itself records it: its canonical diff and a raw listing.

    The raw listing comes from `-z` output, where git prints paths verbatim
    rather than quoting them, and `--no-renames` gives one path per entry.
    """
    text = git(DIFF_ARGS, workdir, env=env, strip=False)
    raw = git(["diff", "--cached", "--raw", "-z", "--no-renames", "--no-abbrev", "HEAD"], workdir, env=env, strip=False)
    numstat = git(["diff", "--cached", "--numstat", "-z", "--no-renames", "HEAD"], workdir, env=env, strip=False)
    binary = set()
    for record in numstat.split("\0"):
        added, _, rest = record.partition("\t")
        removed, _, path = rest.partition("\t")
        if added == "-" and removed == "-":
            binary.add(path)
    fields = raw.split("\0")
    staged = []
    for i in range(0, len(fields) - 1, 2):
        meta = fields[i].lstrip(":").split()
        if len(meta) != 5:
            raise GitError(f"unexpected raw diff record: {fields[i][:80]!r}")
        old_mode, new_mode, _, _, status = meta
        staged.append(Staged(path=fields[i + 1], status=status[:1], old_mode=old_mode, new_mode=new_mode,
                             binary=fields[i + 1] in binary))
    return text, staged


# Called with git's view of the staged change; raises to stop the commit and push.
Verify = Callable[[str, list[Staged]], None]


def remote_head(remote: str, branch: str, *, token: str | None = None, cwd: str | Path = ".") -> str | None:
    out = git(["ls-remote", remote, f"refs/heads/{branch}"], cwd, env=_env(token))
    return out.split()[0] if out else None


def _identity(author: dict) -> dict:
    return {"GIT_AUTHOR_NAME": author["name"], "GIT_AUTHOR_EMAIL": author["email"],
            "GIT_COMMITTER_NAME": author["name"], "GIT_COMMITTER_EMAIL": author["email"]}


def _apply_commit_push(workdir: Path, remote: str, branch: str, patch: str, message: str, author: dict,
                       token: str | None, verify: Verify) -> str:
    env = _env(token)
    git(["apply", "--index", "--whitespace=nowarn", "-"], workdir, env=env, input=patch.encode("utf-8"))
    verify(*staged_view(workdir, env))
    git(["commit", "--no-verify", "-q", "-F", "-"], workdir, env=_env(token, _identity(author)), input=message.encode("utf-8"))
    proc = subprocess.run(["git", "push", "--porcelain", remote, f"HEAD:refs/heads/{branch}"], cwd=workdir, env=env,
                          capture_output=True)
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", "replace") + proc.stdout.decode("utf-8", "replace")
        if any(s in err for s in ("rejected", "non-fast-forward", "fetch first", "stale info")):
            raise Superseded(f"push to {branch} rejected: the branch moved")
        raise GitError(f"push failed: {err.strip()[:800]}")
    return git(["rev-parse", "HEAD"], workdir)


def publish_fix(*, remote: str, branch: str, expected_sha: str, patch: str, message: str, author: dict,
                token: str | None, workdir: str | Path, base_branch: str, verify: Verify) -> str:
    """Commit `patch` on top of `expected_sha` and fast-forward `branch` to it."""
    if branch == base_branch:
        raise GitError(f"refusing to push to the base branch {base_branch}")
    workdir = Path(workdir)
    workdir.mkdir(parents=True, exist_ok=True)
    env = _env(token)
    git(["init", "-q"], workdir, env=env)
    git(["fetch", "-q", "--no-tags", "--depth=1", remote, f"+refs/heads/{branch}:refs/remotes/target/head"], workdir, env=env)
    tip = git(["rev-parse", "refs/remotes/target/head"], workdir, env=env)
    if tip != expected_sha:
        raise Superseded(f"{branch} is at {tip[:7]}, not {expected_sha[:7]}")
    git(["checkout", "-q", "--detach", tip], workdir, env=env)
    return _apply_commit_push(workdir, remote, branch, patch, message, author, token, verify)


def publish_branch(*, remote: str, base_branch: str, base_sha: str, branch: str, patch: str, message: str,
                   author: dict, token: str | None, workdir: str | Path, verify: Verify) -> str:
    """Create `branch` from `base_sha` with `patch` as its one commit."""
    if branch == base_branch:
        raise GitError(f"refusing to push to the base branch {base_branch}")
    workdir = Path(workdir)
    workdir.mkdir(parents=True, exist_ok=True)
    env = _env(token)
    git(["init", "-q"], workdir, env=env)
    if remote_head(remote, branch, token=token, cwd=workdir):
        raise GitError(f"branch {branch} already exists")
    git(["fetch", "-q", "--no-tags", "--depth=50", remote, f"+refs/heads/{base_branch}:refs/remotes/target/base"],
        workdir, env=env)
    if git(["cat-file", "-t", base_sha], workdir, env=env, check=False) != "commit":
        raise Superseded(f"{base_sha[:7]} is no longer within the last 50 commits of {base_branch}")
    git(["checkout", "-q", "--detach", base_sha], workdir, env=env)
    return _apply_commit_push(workdir, remote, branch, patch, message, author, token, verify)


def run_validation(commands: list[str], cwd: str | Path, *, env: dict | None = None, timeout: int = 1500) -> list[dict]:
    """Run each command (from the default branch's config) and record its result."""
    results = []
    for command in commands:
        try:
            proc = subprocess.run(command, shell=True, cwd=cwd, env=env, capture_output=True, timeout=timeout)
            code = proc.returncode
            out = (proc.stdout + proc.stderr).decode("utf-8", "replace")
        except subprocess.TimeoutExpired as exc:
            code = 124
            out = ((exc.stdout or b"") + (exc.stderr or b"")).decode("utf-8", "replace") + f"\n(timed out after {timeout}s)"
        results.append({"command": command, "exit_code": code, "passed": code == 0,
                        "tail": "\n".join(out.strip().splitlines()[-30:])[-3000:]})
    return results


def commit_message(*, subject: str, body: str, trailers: dict[str, str]) -> str:
    subject = " ".join(subject.split())[:72] or "autopilot change"
    lines = [subject, ""]
    if body.strip():
        lines += [body.strip()[:2000], ""]
    lines += [f"{k}: {' '.join(str(v).split())}" for k, v in trailers.items() if v not in (None, "")]
    return "\n".join(lines) + "\n"
