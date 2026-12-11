"""`protect-lockfiles.py` keeps ad-hoc installs and lockfile writes out, and nothing else.

Weekly audit 20261122-CS1: the guard split the command with a regex and judged
the first word of each piece, so `pip3`, `python3 -m pip`, `uv pip install`,
`yarn add`, `sudo pip install` and a quoted `bash -c` all stepped round it, and
a traceback (exit 1) let the command run unchecked. It now reads the command
through `_shell_rules.py`, as the other Bash guards do, and fails closed.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
GUARD = ROOT / ".claude/hooks/protect-lockfiles.py"


def run(command: str, guard: Path = GUARD, root: Path = ROOT) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(guard)],
        input=json.dumps({"tool_name": "Bash", "tool_input": {"command": command}}),
        cwd=root, capture_output=True, text=True,
        env={"PATH": "/usr/bin:/bin:/usr/local/bin", "CLAUDE_PROJECT_DIR": str(root)},
    )


BLOCKED = [
    "npm install left-pad",
    "npm i -D left-pad",
    "npm add left-pad",
    "pnpm add left-pad",
    "yarn add left-pad",
    "pip install requests",
    "pip3 install requests",
    "pip3.11 install requests",
    "python -m pip install requests",
    "python3 -m pip install requests",
    "server/.venv/bin/python3 -m pip install requests",
    # `-m` inside a short-option cluster (security review, 2026-12-11).
    "python3 -Im pip install requests",
    "python3 -Impip install requests",
    "python3 -sm pip install requests",
    "xargs --arg-file cat pip install requests",
    "uv pip install requests",
    "uv run pip install requests",
    "sudo pip install requests",
    "env PIP_NO_CACHE_DIR=1 pip install requests",
    "timeout 60 pip install requests",
    "bash -c 'pip install requests'",
    "cd server && pip install requests",
    "pip install -r server/requirements.txt requests",
    "pip install -r /tmp/other.txt",
    "pip install --requirement=/tmp/other.txt",
    "echo {} > package-lock.json",
    "rm package-lock.json",
    "rm -f server/requirements.txt",
    "mv /tmp/x server/requirements-dev.txt",
    "printf x | tee server/requirements.txt",
    # The security review's bypasses: global options before the subcommand,
    # interpreter options, glued -m, editable installs, npm aliases.
    "pip -q install requests",
    "pip --isolated install requests",
    "python3 -X utf8 -m pip install requests",
    "python3 -W ignore -m pip install requests",
    "python3 -mpip install requests",
    "pip install -e git+https://example.invalid/x.git",
    "pip install --editable=git+https://example.invalid/x.git",
    "pip install -egit+https://example.invalid/x.git",
    "npm --prefix . install lodash",
    "npm instal lodash",
    "npm uninstall lodash",
    "npm update lodash",
    # npm audit fix rewrites the lock (and package.json with --force).
    "npm audit fix",
    "npm audit fix --force",
    "npm --prefix . audit fix",
    "npm audit --omit=dev fix",
    # An option's value as its own word comes before `fix` (security review).
    "npm audit --audit-level high fix",
    "npm audit --omit dev fix",
    # An opaque writer that names a lockfile may have written it.
    "python3 -c \"open('package-lock.json', 'w')\"",
    "python3 -m pip install -r server/requirements.txt && python3 -c \"open('server/requirements.txt', 'w')\"",
]

ALLOWED = [
    "npm ci",
    "npm ci --no-audit --no-fund",
    "npm install",
    "npm test",
    "npm run lint",
    "npm --prefix . ci",
    "npm audit",
    "npm audit --omit=dev",
    "npm audit --audit-level high",
    "npm run audit",
    "pip -q install -r server/requirements.txt",
    "python3 -X utf8 -m pip install -r server/requirements.txt",
    "pip install -r server/requirements.txt",
    "server/.venv/bin/pip install -r server/requirements.txt -r server/requirements-dev.txt",
    "python3 -m pip install -r ./server/requirements-dev.txt",
    "pip list",
    "pip show fonttools",
    "uv pip compile server/requirements.in --universal --python-version 3.11 --generate-hashes -o server/requirements.txt",
    "grep -n fonttools server/requirements.txt",
    "git diff package-lock.json",
    "echo 'run pip install requests to reproduce' > /tmp/notes.txt",
    # A lockfile named outside the opaque segment, or in a heredoc body, is not
    # written by it.
    "python3 scripts/check_docs.py --fix && git commit -m 'touches package-lock.json'",
    "python3 - <<'EOF'\nprint('package-lock.json')\nEOF",
]


@pytest.mark.parametrize("command", BLOCKED)
def test_an_ad_hoc_install_or_lockfile_write_is_blocked(command: str) -> None:
    result = run(command)
    assert result.returncode == 2, f"{command!r}: expected a block, got {result.returncode}"
    assert "BLOCKED by protect-lockfiles.py" in result.stderr


@pytest.mark.parametrize("command", ALLOWED)
def test_the_sanctioned_commands_still_run(command: str) -> None:
    result = run(command)
    assert result.returncode == 0, f"{command!r}: blocked, stderr={result.stderr.strip()}"


@pytest.mark.parametrize("command", ["npm install left-pad", "yarn add left-pad"])
def test_an_ad_hoc_install_is_told_to_run_npm_install(command: str) -> None:
    """R36: `npm ci` installs the lock as it stands and fails once package.json
    no longer matches it, so it is not the step after editing package.json."""
    result = run(command)
    assert result.returncode == 2
    assert "Edit package.json first, then run 'npm install'." in result.stderr
    assert "npm ci" not in result.stderr


@pytest.mark.parametrize("command,message", [
    ("python3 -c \"print(open('package-lock.json').read())\"", "cannot tell whether"),
    ("bash -c 'cat package-lock.json'", "cannot tell whether"),
    ("cp /tmp/x package-lock.json", "Writing package-lock.json from the shell is prohibited"),
    ("echo '{}' > package-lock.json", "Writing package-lock.json from the shell is prohibited"),
])
def test_an_opaque_mention_and_a_known_write_say_different_things(command: str, message: str) -> None:
    """R37: both are refused, but only the known write is called a write."""
    result = run(command)
    assert result.returncode == 2, result.stderr
    assert message in result.stderr
    if message == "cannot tell whether":
        assert "Read tool or grep" in result.stderr


def test_guard_ignores_malformed_payload() -> None:
    result = subprocess.run([sys.executable, str(GUARD)], input="not json",
                            cwd=ROOT, capture_output=True, text=True)
    assert result.returncode == 0


def test_guard_refuses_when_its_parser_is_missing(tmp_path: Path) -> None:
    """Fail closed: without `_shell_rules.py` beside it the guard cannot judge."""
    hooks = tmp_path / ".claude" / "hooks"
    hooks.mkdir(parents=True)
    lone = hooks / GUARD.name
    shutil.copy(GUARD, lone)
    result = run("npm ci", guard=lone, root=tmp_path)
    assert result.returncode == 2
    assert "could not load its shell parser" in result.stderr


def test_guard_is_registered_for_bash() -> None:
    settings = json.loads((ROOT / ".claude/settings.json").read_text(encoding="utf-8"))
    commands = [hook.get("command", "")
                for entry in settings["hooks"]["PreToolUse"] if "Bash" in entry.get("matcher", "")
                for hook in entry.get("hooks", [])]
    assert any("protect-lockfiles.py" in command for command in commands)
