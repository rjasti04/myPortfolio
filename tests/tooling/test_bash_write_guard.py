"""The Bash hooks in .claude/hooks/ must hold the same lines the Write/Edit ones do.

These guards exist because Claude Code matches hooks on tool name: everything in
`.claude/hooks/*.sh` is wired to `Write|Edit`, so a `sed -i` or a `>` reached
none of them. The cases below are split into what must be blocked and what must
stay out of the way -- a guard that blocks `npm ci` or a documented `sed -n`
recipe gets switched off by the first person it annoys, which is the same as not
having one.
"""

from __future__ import annotations

import json
import random
import re
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
GUARD = ROOT / ".claude/hooks/protect-bash-writes.py"
VERIFY = ROOT / ".claude/hooks/verify-bash-edits.py"
sys.path.insert(0, str(GUARD.parent))

import _shell_rules as shell_rules  # noqa: E402

SECRET = "." + "env"  # spelled out so this file is not itself a tripwire


def tracked_migration() -> str:
    out = subprocess.run(["git", "ls-files", "--", "server/alembic/versions"],
                         cwd=ROOT, capture_output=True, text=True)
    files = [line for line in out.stdout.splitlines() if line.endswith(".py")]
    if not files:
        pytest.skip("no tracked migration to test immutability against")
    return files[0]


def run(hook: Path, command: str, root: Path = ROOT, **payload: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(hook)],
        input=json.dumps({"tool_name": "Bash", "tool_input": {"command": command}, **payload}),
        cwd=root, capture_output=True, text=True,
        env={"PATH": "/usr/bin:/bin:/usr/local/bin", "CLAUDE_PROJECT_DIR": str(root)},
    )


BLOCKED = [
    ("secret read", f"cat {SECRET}"),
    ("secret grep", f"grep JWT_SECRET {SECRET}"),
    ("secret append", f"echo FOO=1 >> {SECRET}.local"),
    ("server secret", f"cat server/{SECRET}"),
    ("template overwrite", "cp draft.md .claude/templates/intent.md"),
    ("template redirect", "echo x > .claude/templates/spec.md"),
    ("egress via sed", "sed -i 's|a|https://evil.example.com/x|' frontend/js/form.js"),
    ("egress via redirect", "echo 'https://cdnjs.cloudflare.com/x.js' > frontend/sw.js"),
    # A line break ends a command. It used to be lexed as whitespace, so every
    # later line merged into the first line's segment and was never judged.
    ("egress on a second line", "cd /tmp\nsed -i 's|a|https://evil.example.com/x|' frontend/js/form.js"),
    ("template on a second line", "cd /tmp\ncp draft.md .claude/templates/intent.md"),
    # Scheme-less and non-http origins are origins too.
    ("protocol-relative egress", "sed -i 's|a|//evil.example.com/x.js|' frontend/js/form.js"),
    ("websocket egress", "sed -i \"s|a|new WebSocket('wss://evil.example.com')|\" frontend/js/form.js"),
    # An opaque writer into an SPA file is checked for origins, as it already
    # was for migrations and templates.
    ("egress through python3 -c",
     "python3 -c \"open('frontend/js/form.js', 'a').write('https://evil.example.com/x.js')\""),
]

ALLOWED = [
    ("read a migration", "cat server/alembic/versions/{migration}"),
    ("new untracked migration", "sed -i 's/a/b/' server/alembic/versions/9999_new_head.py"),
    ("documented sed recipe", "sed -n '284,298p' docs/JAVASCRIPT.md"),
    ("documented grep recipe", "grep -n '#region' frontend/styles.css"),
    ("install deps", "npm ci --no-audit --no-fund"),
    ("run the suite", "PYTHONPATH=. pytest"),
    ("allowlisted origin", "sed -i 's|a|https://formsubmit.co/y|' frontend/js/form.js"),
    ("exempt test fixture", "sed -i 's|a|https://flagcdn.com/x.png|' frontend/tests/utils.test.js"),
    ("scratch file", "echo hi > /tmp/scratch.txt"),
    ("plain status", "git status --short"),
    # The forms the tokenizer now looks into, used the way agents use them.
    ("multi-line reads", "git status --short\ngit diff --stat"),
    ("a comment, then a read", "# look first\ngit log --oneline -3"),
    ("xargs into a reader", "git ls-files docs | xargs wc -l"),
    ("find -exec into a reader", "find frontend -name '*.js' -exec grep -l fetch {{}} +"),
    ("allowlisted protocol-relative origin", "sed -i 's|a|//rjasti.com/x.js|' frontend/js/form.js"),
    ("a line comment is not an origin", "sed -i 's|a|// see below|' frontend/js/form.js"),
    # Clusters that read: no `i` among the flags, or one that is only text.
    ("sed -nE reads", "sed -nE '/x/p' server/alembic/versions/{migration}"),
    ("perl -ne reads", "perl -ne 'print if /i/' server/alembic/versions/{migration}"),
]


# The .venv rule is the one guard that is conditional by design: it fires only
# where server/.venv actually exists. CI's fresh clone has none, and blocking
# there costs a call and a retry to avoid a directory walk that cannot happen;
# a web session has one, because session-start.sh creates it. So the rule
# cannot be asserted against this repo, where the directory is present or absent
# depending on where it runs; it needs a root built either way, and both ways
# are pinned below.
VENV_BLOCKED = [
    ("venv-reachable grep", "grep -r 'async def' ."),
    ("venv-reachable grep on server", "grep -rn 'FastAPI' server"),
    ("venv-reachable find", "find . -name '*.py'"),
]

VENV_ALLOWED = [
    ("excluded grep", "grep -r 'async def' . --exclude-dir=.venv"),
    ("scoped grep", "grep -rn 'FastAPI' server/routes"),
    ("scoped find", "find frontend -name '*.js'"),
]


@pytest.fixture(scope="module")
def venv_root(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """A project root holding server/.venv, so the repo never grows a fake one."""
    root = tmp_path_factory.mktemp("with-venv")
    (root / "server" / ".venv").mkdir(parents=True)
    return root


@pytest.mark.parametrize("label,command", BLOCKED, ids=[c[0] for c in BLOCKED])
def test_guard_blocks(label: str, command: str) -> None:
    result = run(GUARD, command)
    assert result.returncode == 2, f"{label}: expected a block, got {result.returncode}"
    assert result.stderr.strip(), f"{label}: blocked without telling the model why"


@pytest.mark.parametrize("label,command", ALLOWED, ids=[c[0] for c in ALLOWED])
def test_guard_allows(label: str, command: str) -> None:
    command = command.format(migration=Path(tracked_migration()).name)
    result = run(GUARD, command)
    assert result.returncode == 0, f"{label}: blocked, stderr={result.stderr.strip()}"


@pytest.mark.parametrize("label,command", VENV_BLOCKED, ids=[c[0] for c in VENV_BLOCKED])
def test_guard_blocks_venv_reachable_search(label: str, command: str, venv_root: Path) -> None:
    result = run(GUARD, command, root=venv_root)
    assert result.returncode == 2, f"{label}: expected a block, got {result.returncode}"
    assert result.stderr.strip(), f"{label}: blocked without telling the model why"


@pytest.mark.parametrize("label,command", VENV_ALLOWED, ids=[c[0] for c in VENV_ALLOWED])
def test_guard_allows_scoped_search(label: str, command: str, venv_root: Path) -> None:
    result = run(GUARD, command, root=venv_root)
    assert result.returncode == 0, f"{label}: blocked, stderr={result.stderr.strip()}"


@pytest.mark.parametrize("label,command", VENV_BLOCKED, ids=[c[0] for c in VENV_BLOCKED])
def test_venv_rule_is_quiet_without_a_venv(label: str, command: str, tmp_path: Path) -> None:
    """Nothing to descend into, so the same searches must cost nothing (#217)."""
    (tmp_path / "server").mkdir()
    result = run(GUARD, command, root=tmp_path)
    assert result.returncode == 0, f"{label}: blocked, stderr={result.stderr.strip()}"


# test_antigravity_guard.py runs these through Antigravity's guard as well: one table,
# so the rule cannot hold in one tool and not in the other.
IMMUTABLE_WRITES = [
    # A set of characters as the shell reads it; Python's own glob reads each of these otherwise.
    "sed -i 's/a/b/' server/alembic/versions/[^_]*.py",
    "sed -i 's/a/b/' server/alembic/versions/[[:alnum:]]*.py",
    "rm server/alembic/versions/**.py",
    "sed -i 's/a/b/' {path}",
    "echo x > {path}",
    "tee {path} < /dev/null",
    "cp /tmp/other.py {path}",
    "rm {path}",
    "python3 -c \"open('{path}', 'w')\"",
    # Segmentation: each of these reached the write from a place the old
    # tokenizer merged away or split wrongly.
    "cd /tmp\nsed -i 's/a/b/' {path}",
    "sed -i \\\n  's/a/b/' {path}",
    "echo start # tidy up\nsed -i 's/a/b/' {path}",
    "(sed -i 's/a/b/' {path})",
    "(true);sed -i 's/a/b/' {path}",
    "if sed -i 's/a/b/' {path}; then :; fi",
    "{{ sed -i 's/a/b/' {path}; }}",
    # Opacity: text run as a command somewhere no segment sees it.
    "bash -c \"sed -i 's/a/b/' {path}\"",
    "sh -c 'rm {path}'",
    "eval \"rm {path}\"",
    "x=$(rm {path})",
    "echo $(sed -i 's/a/b/' {path})",
    "echo `rm {path}`",
    "find {path} -delete",
    "echo {path} | xargs rm",
    # In place from inside an option cluster, which `startswith("-i")` missed.
    "perl -pi -e 's/a/b/' {path}",
    "sed -ni 's/a/b/p' {path}",
    "sed -Ei 's/a/b/' {path}",
    # Hidden by a comment, a quote or a heredoc that the parser read differently from
    # bash (test_bash_lexer.py has the rest).
    "# what's here\nsed -i 's/a/b/' {path}\n# that's all",
    "echo a # x \\\nsed -i 's/a/b/' {path}",
    "grep -n '<<X' docs/API.md\nsed -i 's/a/b/' {path}",
    "cat <<< word\nsed -i 's/a/b/' {path}",
    "cat <<END-X\nb\nEND-X\nsed -i 's/a/b/' {path}\nEND",
    "echo $'\\'' ; sed -i s/a/b/ {path} #'",
    "((1<<y))\nsed -i 's/a/b/' {path}\ny",
    "sed s/a/b/ {path} ';' '#' -i",
    # A script that an interpreter reads from a heredoc.
    "python3 - <<'EOF'\nopen(\"{path}\", 'w').write('x')\nEOF",
    "cat <<'EOF' | python3 -\nopen('{path}', 'w')\nEOF",
    "bash <<'EOF'\n# it's\nsed -i 's/a/b/' {path}\nEOF",
    "bash -s <<EOF\npython3 -c \"open('{path}', 'w')\"\nEOF",
    "patch -p1 <<'EOF'\n--- a/{path}\n+++ b/{path}\n@@ -1 +1 @@\n-a\n+b\nEOF",
    "git apply <<'EOF'\n--- a/{path}\n+++ b/{path}\n@@ -1 +1 @@\n-a\n+b\nEOF",
    # Taken away rather than written: a move named only where the file went.
    "mv {path} /tmp/old.py",
    "mv -t /tmp {path}",
    "mv --target-directory=/tmp {path}",
    "git mv {path} server/old.py",
    "git rm -q {path}",
    "git -C . rm {path}",
    "sudo -u root mv {path} /tmp/old.py",
    # Named from the folder that a `cd` or a `git -C` goes to.
    "cd server/alembic/versions && rm {name}",
    "cd server/alembic/versions; sed -i 's/a/b/' {name}",
    "cd server && cd alembic/versions && mv {name} /tmp/old.py",
    "cd server/alembic/versions && echo x > {name}",
    "git -C server/alembic/versions rm {name}",
    "git -C server -C alembic rm versions/{name}",
    "bash -c 'cd server/alembic/versions && sed -i s/a/b/ {name}'",
    "bash -c \"cd server/alembic/versions && echo x > {name}\"",
    "cd server/alembic/versions && ls | xargs rm",
    "cd /tmp || cd server/alembic/versions && rm {name}",
    # Inside a wrapper, or handed to a command by a listing.
    "timeout 60 sed -i 's/a/b/' {path}",
    "sudo -u root sed -i 's/a/b/' {path}",
    "nice -n 5 rm {path}",
    "find server/alembic/versions -name '{name}' -delete",
    "find . -name '{name}' -exec sed -i 's/a/b/' {{}} +",
    "git ls-files {path} | xargs sed -i 's/a/b/'",
    "ls {path} | xargs rm",
    "python3 -c \"import os; os.remove('{path}')\"",
    "python3 -c \"import os; os.replace('{path}', '/tmp/x')\"",
    "node -e \"require('fs').unlinkSync('{path}')\"",
]
# A folder goes with every migration it holds.
FOLDER_REMOVALS = [
    "rm -rf server/alembic/versions", "rm -rf server/alembic/", "git rm -r server/alembic",
    "mv server/alembic/versions /tmp/versions", "rm -rf server", "rm -rf .",
    "cd server/alembic && rm -rf versions", "cd server && rm -rf ./alembic", "cd docs && rm -rf ../server",
    "git -C server rm -r alembic/versions", "rm -rf ..", "cd server && rm -rf ..", "rm -rf /",
    "rm -rf server/alembic/*", "bash -c 'rm -rf server/alembic'", "timeout 60 rm -rf server/alembic",
    "find server/alembic/versions -name '*.py' -delete", "find server/alembic -type f -delete",
    "find . -name versions -exec rm -rf {} +", "find server -name '*.py' | xargs rm",
    "find server -name '*.py' -print0 | xargs -0 sed -i 's/a/b/'", "git ls-files server | xargs rm",
    "cd server && find . -name '*.py' -delete", "ls -d server/alembic/versions | xargs rm -rf",
    "python3 -c \"import shutil; shutil.rmtree('server/alembic')\"",
    "python3 - <<'EOF'\nimport shutil\nshutil.rmtree('server/alembic/versions')\nEOF",
    "node -e \"require('fs').rmSync('server/alembic', {recursive: true})\"",
    "python3 - <<'EOF'\nimport shutil\nshutil.rmtree('server')\nEOF",
    "python3 - <<'EOF'\nimport shutil\nold = 'server/alembic/versions'\nshutil.rmtree(old)\nEOF",
    "python3 -c \"import os; os.rename('server/alembic', '/tmp/x')\"",
    "python3 -c \"from pathlib import Path; Path('server/alembic').rename('/tmp/x')\"",
    "python3 -c \"import os; p='server/alembic'; os.rename(p, '/tmp/x')\"",
    "python3 -c \"import os; os.rename(src='server/alembic', dst='/tmp/x')\"",
    "python3 -c \"import os; p=r'server/alembic'; os.rename(p, '/tmp/x')\"",
    "python3 -c \"from pathlib import Path; Path(r'server/alembic').rename('/tmp/x')\"",
    "python3 - <<'EOF'\nfrom pathlib import Path\nold = Path('server/alembic')\nold.rename('/tmp/x')\nEOF",
    "ruby -e \"FileUtils.rm_rf('server')\"",
    "cd /tmp && cd - && rm -rf server/alembic", "cd /tmp; cd \"$OLDPWD\"; rm -rf server", "rm -rf /*",
]
TEMPLATE_WRITES = [
    "sed -i 's/a/b/' .claude/templates/spec.md", "cp draft.md .claude/templates/intent.md",
    "echo x > .claude/templates/spec.md", "mv .claude/templates/spec.md /tmp/spec.md",
    "git rm .claude/templates/intent.md", "rm -rf .claude/templates",
    "cd .claude/templates && rm spec.md", "cd .claude && sed -i 's/a/b/' templates/spec.md",
    "find .claude/templates -type f | xargs rm", "find .claude -name spec.md -delete",
    "python3 -c \"import shutil; shutil.rmtree('.claude/templates')\"",
]
# Reading one, copying one out, and work on files that are not yet committed.
NOT_IMMUTABLE = [
    "cat {path}", "grep -n revision {path}", "git diff -- server/alembic/versions",
    "ls server/alembic/versions", "cp {path} /tmp/copy.py", "git log --oneline -- {path}",
    "cp .claude/templates/spec.md .claude/specs/2026-12-22-example.md",
    "sed -i 's/a/b/' server/alembic/versions/0000_not_committed.py",
    "rm server/alembic/versions/0000_not_committed.py",
    "mv /tmp/0000_new.py server/alembic/versions/", "mv -t server/alembic/versions /tmp/0000_new.py",
    "rm -rf server/alembic/versions/__pycache__", "git rm docs/OLD.md",
    "cd server/alembic/versions && rm 0000_not_committed.py", "cd server/alembic/versions && cat {name}",
    "cd server && rm -rf .pytest_cache", "cd docs && sed -i 's/a/b/' API.md", "cd /tmp && rm -rf versions",
    "rm -rf /tmp/work", "cd apps/quant && rm -rf dist", "git -C server/alembic/versions log --oneline -- {name}",
    "find server/alembic -name '*.pyc' -delete", "find server/alembic -name __pycache__ -exec rm -rf {{}} +",
    "find server/alembic -type d -name __pycache__ | xargs rm -rf",
    "find server/alembic -name '*.py' | xargs grep -l revision",
    "find server/alembic -name '*.py' | xargs sed -n '1,5p'", "find server/alembic -name '*.py' -newer README.md",
    "find frontend -name '*.css' | xargs sed -i 's/a/b/'", "git ls-files docs | xargs sed -i 's/a/b/'",
    "ls server/alembic/versions | wc -l && rm /tmp/x", "grep -rn 'rmtree' server/alembic",
    "python3 -c \"import os; print(os.listdir('server/alembic/versions'))\"",
    # Somewhere else altogether.
    "cd /tmp && rm -rf .", "git -C /tmp rm -r .", "cd /tmp && git rm -r .",
    "cd server/alembic/versions && ls *.tmp | xargs rm",
    # The text of a removal, where nothing is removed, or not from here.
    "cd " + str(ROOT) + " && python3 -c \"import shutil; shutil.rmtree('/tmp/x')\"",
    "cd " + str(ROOT) + "; cat > /tmp/x.py <<'EOF'\nshutil.rmtree('server/alembic')\nEOF\npython3 --version",
    "git commit -m 'Drop shutil.rmtree(server/alembic) from the script'",
    "python3 - <<'EOF'\nimport os\nFOLDER = 'server/alembic/versions'\nos.replace(tmp, path)\nEOF",
    "python3 - <<'EOF'\nname = 'server/alembic/versions'\nprint(name.replace('/', '.'))\nEOF",
]


def fill(template: str) -> str:
    path = tracked_migration()
    return template.format(path=path, name=Path(path).name)


@pytest.mark.parametrize("template", IMMUTABLE_WRITES)
def test_tracked_migrations_are_immutable(template: str) -> None:
    result = run(GUARD, fill(template))
    assert result.returncode == 2, f"migration write not blocked: {template}"
    assert "immutable" in result.stderr


@pytest.mark.parametrize("command", FOLDER_REMOVALS)
def test_a_folder_of_migrations_is_not_removed(command: str) -> None:
    result = run(GUARD, command)
    assert result.returncode == 2, f"not blocked: {command}"
    assert "immutable" in result.stderr or "is a template" in result.stderr


@pytest.mark.parametrize("command", TEMPLATE_WRITES)
def test_templates_are_never_written_in_place(command: str) -> None:
    result = run(GUARD, command)
    assert result.returncode == 2, f"not blocked: {command}"
    assert "is a template" in result.stderr


@pytest.mark.parametrize("template", NOT_IMMUTABLE)
def test_the_immutable_rule_leaves_other_work_alone(template: str) -> None:
    result = run(GUARD, fill(template))
    assert result.returncode == 0, f"blocked: {template}, stderr={result.stderr.strip()}"


def test_the_folder_the_tool_runs_in_counts() -> None:
    """A `cd` in an earlier call lasts, and no word of this one shows it."""
    versions = str(ROOT / "server/alembic")
    assert run(GUARD, "rm -rf versions", cwd=versions).returncode == 2
    assert run(GUARD, "rm -rf versions/__pycache__", cwd=versions).returncode == 0
    assert run(GUARD, "rm -rf versions", cwd=str(ROOT)).returncode == 0


def _would_change(command: str) -> str | None:
    return shell_rules.immutable_write(command, set(), ROOT)


@pytest.mark.parametrize("command", [
    "cd ~/{repo}/server/alembic && rm -rf versions", "cd ~/{repo} && rm -rf server", "rm -rf ~", "rm -rf ~/*",
    "cd && rm -rf {repo}/server", "cd; rm -rf {repo}", "rm -rf \"$HOME/{repo}/server\"", "rm -rf ${{HOME}}/{repo}",
    "git -C ~/{repo} rm -r server",
])
def test_the_home_folder_is_written_out(command: str, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("HOME", str(ROOT.parent))
    assert _would_change(command.format(repo=ROOT.name))
    monkeypatch.setenv("HOME", "/nowhere")
    if not command.startswith("cd"):  # one that goes nowhere leaves the command at the root
        assert not _would_change(command.format(repo=ROOT.name))


# Straight to the rule: the guard refuses a `find` over the whole repository for its time.
FIND_REACHES = [
    r"find server \( -name '*.js' -o -name '*.py' \) -delete",
    r"find server ! \( -name '*.js' -o -name '*.css' \) -delete",
    "find server -name '*.js' -o -delete",
    "find server/alembic ! -name versions -type f -delete",
    "cd server && find . -path './alembic/*' -delete",
    "find . -ipath '*/VERSIONS/*' -delete",
    "find server -maxdepth 3 -name '*.py' -delete",
    "find server -maxdepth 1 -exec rm -rf {} +",
    r"find server -type d -name versions -exec rm -r {} \;",
    "find server -name '*.py' -exec sh -c 'rm \"$@\"' _ {} +",
    "find . -name versions -prune -exec rm -rf {} +",
    "find . -name versions -prune | xargs rm -rf",
    "find docs server -type f | xargs rm",
    # A prune that never happens, or not for sure, keeps find out of nothing.
    "find . -name versions -false -prune -o -name '*.py' -exec sed -i 's/a/b/' {} +",
    "find . -name versions -newer README.md -prune -o -name '*.py' -exec rm {} +",
    "find . -name versions ! -readable -prune -o -name '*.py' -exec sed -i 's/a/b/' {} +",
    "find . -name '[^v]ersions' -prune -o -name '*.py' -exec sed -i 's/a/b/' {} +",
    "find server/alembic -name '[^_]*.py' -exec sed -i 's/a/b/' {} +",
    "find server/alembic -name '[[:alnum:]]*.py' -delete",
    "find . -type d -o -name versions -prune -o -name '*.py' -exec rm {} +",
    "find . -depth -name versions -prune -o -name '*.py' -exec rm {} +",
    r"find . -name x \( -name y -o -name versions -prune \) -o -name '*.py' -exec rm {} +",
    r"find . \( -name versions -prune -o -name x \) -exec rm -rf {} +",
    "find . -name versions -prune , -name '*.py' -exec rm {} +",
    "find . ! ! -name '*.py' -exec sed -i 's/a/b/' {} +",
    # What stands behind an action does not limit it.
    "find server -delete -name '*.pyc'", "find server -exec rm -rf {} + -name __pycache__",
    "find server -print -name '*.pyc' | xargs rm",
    "cd /tmp && find -O3 {root}/server/alembic -delete", "cd /tmp && find -D tree {root}/server -name '*.py' -delete",
]
FIND_PASSES_BY = [
    "find . -name versions -prune -o -name '*.bak' -delete",
    "find . -name versions -prune -o -name '*.py' -exec rm {} +",
    "find server -maxdepth 1 -type f -delete",
    "find server -maxdepth 2 -name '*.py' -delete",
    "find server -mindepth 4 -name '*.py' -delete",
    "find . -path './server/*' -name '*.pyc' -delete",
    "find . -not -path './server/*' -name '*.py' -delete",
    "find . -type d -empty -delete",
    "find . -name __pycache__ -prune -exec rm -rf {} +",
    "find . -name '*.pyc' -delete",
    "find server -name '*.py' -exec grep -l x {} +",
    "find server -name '*.py' | xargs grep -l revision",
    "find . -path ./apps/quant -prune -o -path ./server -prune -o -name '*.py' -exec rm {} +",
    "find server -print -name '*.pyc' -delete", "find . ! ! -name '*.bak' -delete", "find -O3 docs -name '*.py' -delete",
]


@pytest.mark.parametrize("command", FIND_REACHES)
def test_a_find_that_comes_to_a_migration_is_seen(command: str) -> None:
    assert _would_change(command.replace("{root}", str(ROOT)))


@pytest.mark.parametrize("command", FIND_PASSES_BY)
def test_a_find_that_passes_them_by_is_not(command: str) -> None:
    assert not _would_change(command)


FIND_TESTS = [
    ["-name", "*.py"], ["-name", "versions"], ["-name", "server"], ["-name", "*.md"], ["-iname", "VERSIONS"],
    ["-name", "[^v]*"], ["-name", "[[:alpha:]].py"], ["-name", r"\*.py"], ["-readable"], ["-newer", "docs/d.md"],
    ["-path", "./server/*"], ["-path", "*/versions"], ["-path", "server/*"], ["-type", "f"], ["-type", "d"],
    ["-empty"], ["-false"], ["-true"], ["-size", "+100k"], ["-maxdepth", "1"], ["-mindepth", "1"], ["-depth"],
    ["-prune"], ["-prune"], ["-prune"], ["-print"], ["-print"],
]


def _random_find(rnd: random.Random, level: int = 0) -> list[str]:
    words: list[str] = []
    for i in range(rnd.randint(1, 3)):
        words += rnd.choice([[], ["-o"], ["-o"], [","]]) if i else []
        for _ in range(rnd.randint(1, 3)):
            words += ["!"] * rnd.choice([0, 0, 0, 1, 2])
            words += ["(", *_random_find(rnd, 1), ")"] if not level and rnd.random() < 0.15 else rnd.choice(FIND_TESTS)
    return words


def test_the_rule_expects_whatever_find_comes_to(tmp_path: Path) -> None:
    """Random expressions through the real `find`. The rule may refuse more than `find`
    reaches, never less: the first run found that `-delete -name x` deletes everything."""
    root = tmp_path.resolve()
    files = {"server/versions/a.py", "server/versions/b.py", "notes/c.md"}
    for name in files | {"server/main.py", "server/versions/a.pyc", "docs/d.md"}:
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text("x", encoding="utf-8")
    rnd, compared = random.Random(20261222), 0
    for _ in range(400):
        args = rnd.choice([["."], [], ["server"], ["./server/"], ["server", "notes"]]) + _random_find(rnd)
        result = subprocess.run(["find", *args], cwd=root, capture_output=True, text=True)
        if result.returncode:
            continue
        printed = {(root / line).resolve() for line in result.stdout.splitlines()}
        came_to = {name for name in files if printed & {root / name, *(root / name).parents}}
        expected = shell_rules._find_hits(args, root, root, files, folders_too=True, listed=True)
        assert came_to <= expected, f"find {args} also comes to {came_to - expected}"
        compared += bool(came_to)
    assert compared >= 50, "the comparison ran on next to nothing"


# Past the hook's own `timeout` Claude Code runs the command unchecked, so the guard has to
# answer first. The slow rule stands in for a command that is long enough.
SLOW = """
import importlib.util, sys, time
spec = importlib.util.spec_from_file_location("guard", sys.argv[1])
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)
guard.DEADLINE = 0.2
setattr(guard, sys.argv[2], lambda *a, **k: time.sleep(30))
guard.main()
"""


def test_a_command_that_takes_too_long_to_read_is_refused() -> None:
    result = subprocess.run(
        [sys.executable, "-c", SLOW, str(GUARD), "immutable_write"],
        input=json.dumps({"tool_name": "Bash", "tool_input": {"command": "git status"}}),
        cwd=ROOT, capture_output=True, text=True, timeout=20,
        env={"PATH": "/usr/bin:/bin:/usr/local/bin", "CLAUDE_PROJECT_DIR": str(ROOT)},
    )
    assert result.returncode == 2
    assert "refusing" in result.stderr


def test_the_guard_answers_before_its_own_timeout() -> None:
    entries = [hook for group in json.loads((ROOT / ".claude/settings.json").read_text())["hooks"]["PreToolUse"]
               for hook in group["hooks"] if GUARD.name in hook["command"]]
    deadline = int(re.search(r"^DEADLINE = (\d+)$", GUARD.read_text(encoding="utf-8"), re.M)[1])
    assert entries and all(deadline + 3 <= hook["timeout"] for hook in entries)


# A read-only search whose *pattern* spells a guarded path touches nothing. The
# guard refused these for as long as it existed, which meant the deny list could
# not be grepped, audited or documented from the shell -- and the refusal arrived
# citing credential disclosure, which is not what happened. The exemption is
# positional and stops at the utilities that cannot write: the pattern operand of
# grep and friends, and nothing else.
SEARCH_PATTERN_ALLOWED = [
    ("grep the deny list", r"""grep -n 'Read(\./\{s})' .claude/settings.json"""),
    ("double-quoted pattern", r"""grep -n "Read(\./\{s})" .claude/settings.json"""),
    ("recursive search", r"""grep -rn '\{s}' scripts/"""),
    ("explicit -e pattern", r"""grep -e '{s}.local' docs/SECURITY.md"""),
    ("--regexp= form", r"""grep --regexp='\{s}' docs/SECURITY.md"""),
    ("egrep alternation", r"""egrep '(\{s}|secret)' docs/SECURITY.md"""),
    ("ripgrep", r"""rg '\{s}\.' docs/"""),
    # A directory-qualified pattern is the stronger case: `\{s}` on its own is
    # dropped by normalize() when it cannot be made repo-relative, while
    # `server/{s}` resolves to a real guarded path and is exempt only because of
    # the argument position it sits in.
    ("directory-qualified pattern", r"""grep -rn 'server/{s}' docs/"""),
]

# The same text in an argument position that really is a path stays refused.
SEARCH_PATTERN_BLOCKED = [
    ("pattern is a flag, file is the secret", "grep -n 'JWT' {s}"),
    ("pattern file is a real path", "grep -f {s} docs/SECURITY.md"),
    ("--file= is a real path", "grep --file={s} docs/SECURITY.md"),
    ("short cluster -nf takes a file", "grep -nf {s} docs/SECURITY.md"),
    ("-e given, so the operand is a file", "grep -e JWT {s}"),
    ("pattern in one command, read in the next", "grep {s} notes.md && cat {s}"),
    # awk, sed and perl can write from inside their own program text -- which is
    # why awk and perl are OPAQUE -- so their scripts are deliberately outside
    # the exemption even though they look like search patterns.
    ("awk program can write", "awk '{{print > \"server/{s}\"}}' notes.md"),
    ("sed w-command can write", "sed 's/a/b/w' server/{s} notes.md"),
]


@pytest.mark.parametrize("label,command", SEARCH_PATTERN_ALLOWED,
                         ids=[c[0] for c in SEARCH_PATTERN_ALLOWED])
def test_search_pattern_naming_a_secret_is_allowed(label: str, command: str) -> None:
    result = run(GUARD, command.format(s=SECRET))
    assert result.returncode == 0, f"{label}: blocked, stderr={result.stderr.strip()}"


@pytest.mark.parametrize("label,command", SEARCH_PATTERN_BLOCKED,
                         ids=[c[0] for c in SEARCH_PATTERN_BLOCKED])
def test_secret_in_a_path_position_is_still_blocked(label: str, command: str) -> None:
    result = run(GUARD, command.format(s=SECRET))
    assert result.returncode == 2, f"{label}: expected a block, got {result.returncode}"
    assert result.stderr.strip(), f"{label}: blocked without telling the model why"


def test_search_exemption_does_not_reach_write_targets() -> None:
    """The pattern is exempt; a redirection or a tee in the same command is not."""
    assert run(GUARD, f"grep -rn '{SECRET}' docs/ > {SECRET}").returncode == 2
    assert run(GUARD, f"grep -rn 'x' docs/ | tee {SECRET}").returncode == 2


# Weekly audit 20261122-S4: a glob named no path to the mention scan, and only
# the root and server/ were checked, so these all read a secret unasked.
@pytest.fixture
def project_with_secrets(tmp_path: Path) -> Path:
    for rel in (SECRET, f"server/hunter_worker/{SECRET}", f"server/hunter_worker/{SECRET}.example",
                "docs/notes.md"):
        target = tmp_path / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text("X=1\n", encoding="utf-8")
    return tmp_path


@pytest.mark.parametrize("command", [
    "cat .e*v",
    "cat ./.[e]nv", "cat .[^x]nv", "cat .[[:alpha:]]nv",
    "cat .?nv",
    "head -n 3 server/*/.e*",
    f"cat server/hunter_worker/{SECRET}",
    f"grep -n KEY server/hunter_worker/{SECRET}",
    "grep -n '.e*v' docs/notes.md && cat .e*v",
    # The security review's bypasses: judged by name, not by the tree.
    "grep -v .[a-e]* docs/notes.md",
    "cd server/hunter_worker && cat .e*v",
    "cat .e{n,}v",
    "cat .{e,}nv",
    'cat "$(echo .e*v)"',
    "cat `ls .e*v`",
    "cat ~/project/.e*v",
], ids=["star", "bracket", "negated-set", "class", "question", "nested-glob", "nested-literal", "nested-grep",
        "pattern-then-operand", "unquoted-grep-pattern", "after-cd", "brace", "brace-2", "substitution", "backticks", "home"])
def test_a_glob_or_nested_secret_read_is_blocked(project_with_secrets: Path, command: str) -> None:
    result = run(GUARD, command, root=project_with_secrets)
    assert result.returncode == 2, f"{command!r}: expected a block, got {result.returncode}"
    assert "holds live credentials" in result.stderr


@pytest.mark.parametrize("command", [
    "ls *",
    "cat docs/*.md",
    "grep -n '.e*v' docs/notes.md",
    f"cat server/hunter_worker/{SECRET}.example",
    "cat .x*",
])
def test_globs_that_cannot_reach_a_secret_are_allowed(project_with_secrets: Path, command: str) -> None:
    """The shell's own rule: only a pattern whose last part starts with a dot
    matches a dotfile, a search pattern is not a path, and the committed
    template stays readable at any depth."""
    result = run(GUARD, command, root=project_with_secrets)
    assert result.returncode == 0, f"{command!r}: blocked, stderr={result.stderr.strip()}"


def test_heredoc_body_is_not_read_as_operands() -> None:
    """Writing a file that merely mentions a guarded path must not be blocked."""
    body = f"cat > notes.md <<'EOF'\nwe never read {SECRET} from the shell\nEOF"
    assert run(GUARD, body).returncode == 0


def test_heredoc_body_is_not_a_search(venv_root: Path) -> None:
    """A body line is text being written. Once line breaks split segments, a
    body line reading `find .` looked like a search that descends into .venv."""
    body = "cat > notes.md <<'EOF'\nfind . -name '*.py'\ngrep -r x .\nEOF"
    assert run(GUARD, body, root=venv_root).returncode == 0


def test_commit_message_naming_guarded_paths_is_allowed() -> None:
    """`$(…)` makes a command opaque, and an opaque command falls back to the
    paths it mentions. The heredoc body is stripped before mentions are
    collected, so the usual commit idiom stays usable even when the message
    names a migration, an SPA file and an origin."""
    message = f"Touch {tracked_migration()} and frontend/index.html (https://evil.example.com)"
    command = f"git commit -m \"$(cat <<'EOF'\n{message}\nEOF\n)\""
    result = run(GUARD, command)
    assert result.returncode == 0, result.stderr.strip()


def test_a_script_may_carry_text_about_guarded_paths() -> None:
    """Only a string that is a path names one. A paragraph for a document does not, and
    neither does a body that no interpreter runs."""
    text = f"Never edit {tracked_migration()} or `{SECRET}`; use 'cat {SECRET}'."
    for command in (f"python3 - <<'EOF'\nold = \"\"\"{text}\"\"\"\nopen('docs/x.md', 'w').write(old)\nEOF",
                    "python3 - <<'EOF'\nfrom pathlib import Path\nprint(*Path().glob('*'))\nEOF",
                    f"cat > /tmp/x.md <<'EOF'\n'{SECRET}' {text}\nEOF\npython3 scripts/check_docs.py"):
        result = run(GUARD, command)
        assert result.returncode == 0, result.stderr


def test_a_secret_read_by_a_heredoc_script_is_refused() -> None:
    for command in (f"python3 - <<'EOF'\nprint(open('{SECRET}').read())\nEOF", f"sh <<'EOF'\ncat {SECRET}\nEOF"):
        assert run(GUARD, command).returncode == 2, command


def test_guard_refuses_when_it_cannot_check(tmp_path: Path) -> None:
    """Only exit 2 blocks. A traceback exits 1, and the command would run
    unchecked, so an unexpected error refuses instead. A project root that does
    not exist makes `git ls-files` raise."""
    result = subprocess.run(
        [sys.executable, str(GUARD)],
        input=json.dumps({"tool_name": "Bash", "tool_input": {"command": "git status"}}),
        cwd=ROOT, capture_output=True, text=True,
        env={"PATH": "/usr/bin:/bin:/usr/local/bin", "CLAUDE_PROJECT_DIR": str(tmp_path / "missing")},
    )
    assert result.returncode == 2
    assert "refusing" in result.stderr


def test_guard_ignores_malformed_payload() -> None:
    result = subprocess.run([sys.executable, str(GUARD)], input="not json",
                            cwd=ROOT, capture_output=True, text=True)
    assert result.returncode == 0


def test_verify_runs_gates_for_covered_paths() -> None:
    # Both gates pass on a clean tree, so a covered path must come back green
    # rather than quietly not running at all.
    assert run(VERIFY, "sed -i 's/a/a/' frontend/index.html").returncode == 0
    assert run(VERIFY, "sed -i 's/a/a/' docs/API.md").returncode == 0


def test_verify_skips_uncovered_paths() -> None:
    assert run(VERIFY, "echo hi > /tmp/scratch.txt").returncode == 0


def test_verify_sees_a_write_on_a_second_line(tmp_path: Path) -> None:
    """The CSP gate has to run for a write found only after a line break.

    Against this repo the gate passes whether it runs or not, so the root here
    is a stub whose check exits 1: exit 2 is then proof that it ran.
    """
    (tmp_path / "scripts").mkdir()
    (tmp_path / "scripts" / "check_csp_hashes.py").write_text("raise SystemExit(1)\n", encoding="utf-8")
    result = run(VERIFY, "cd /tmp\nsed -i 's/a/a/' frontend/index.html", root=tmp_path)
    assert result.returncode == 2


# --- the PowerShell tool (20260928-CS2) ---------------------------------------


def run_powershell(command: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(GUARD)],
        input=json.dumps({"tool_name": "PowerShell", "tool_input": {"command": command}}),
        cwd=ROOT, capture_output=True, text=True,
        env={"PATH": "/usr/bin:/bin:/usr/local/bin", "CLAUDE_PROJECT_DIR": str(ROOT)},
    )


def test_a_powershell_write_to_a_tracked_migration_is_refused():
    """The lexer reads POSIX shell, so for PowerShell every path the command
    mentions counts as written to - a cmdlet's target is not missed."""
    result = run_powershell(f"Set-Content -Path {tracked_migration()} -Value x")
    assert result.returncode == 2


@pytest.mark.parametrize("command", [
    "Remove-Item -Recurse -Force server\\alembic\\versions",
    "Remove-Item -Recurse docs,server",
    "Set-Location server/alembic; Remove-Item -Recurse versions",
    "Set-Location server; Remove-Item -Recurse -Force ..",
    "Move-Item -Destination C:\\old -Path server\\alembic",
    "rm -r -fo .claude\\templates",
    "Get-ChildItem server\\alembic\\versions | Remove-Item",
    "Get-ChildItem server\\alembic\\versions | ForEach-Object { Remove-Item $_ }",
    "Get-ChildItem server\\alembic\\versions | %{Remove-Item $_}",
    "$old = 'server\\alembic\\versions'; Remove-Item -Recurse $old",
    "cmd /c \"rd /s /q server\\alembic\"",
    "[IO.Directory]::Delete('server/alembic', $true)",
    "python -c \"import shutil; shutil.rmtree('server/alembic')\"",
])
def test_a_powershell_command_that_takes_a_folder_away_is_refused(command: str) -> None:
    result = run_powershell(command)
    assert result.returncode == 2, command
    assert "immutable" in result.stderr or "is a template" in result.stderr


@pytest.mark.parametrize("command", [
    "git add .claude/; git commit -m \"move hooks\"",
    "git add server/; git commit -m 'Do not del or rm anything'",
    "Remove-Item -Recurse server\\__pycache__; pytest tests/",
    "Set-Location server; Remove-Item -Recurse .pytest_cache",
    "Move-Item C:\\new.py server\\alembic\\versions\\",
    "Get-ChildItem server\\alembic\\versions",
])
def test_other_powershell_commands_are_left_alone(command: str) -> None:
    result = run_powershell(command)
    assert result.returncode == 0, f"{command}: {result.stderr.strip()}"


def test_a_powershell_secret_read_is_refused():
    assert run_powershell(f"Get-Content {SECRET}").returncode == 2


def test_a_harmless_powershell_command_runs():
    assert run_powershell("Get-ChildItem docs").returncode == 0


# --- credential-shaped values on the Bash write path ---------------------------
#
# protect-secrets.py is matched on Write|Edit, so `echo … > file`, a heredoc and
# `sed -i` reached it no more than they reached the migration guard. The value is
# assembled at run time, as SECRET is: this file must not carry one itself.

FAKE_KEY = "AK" + "IA" + "Q7RBLMSZVTN3KWDX"

SECRET_WRITE_BLOCKED = [
    ("redirect into source", f"echo 'KEY = \"{FAKE_KEY}\"' > server/config/example.py"),
    ("heredoc into a doc", f"cat > docs/NOTES.md <<'EOF'\nkey {FAKE_KEY}\nEOF"),
    ("sed -i into source", f"sed -i 's/placeholder/{FAKE_KEY}/' server/main.py"),
    ("tee into the readme", f"echo {FAKE_KEY} | tee -a README.md"),
    ("an opaque writer",
     f"python3 -c \"open('server/main.py', 'a').write('{FAKE_KEY}')\""),
    ("a write on a second line", f"cd /tmp\necho {FAKE_KEY} >> server/main.py"),
    # No write target shows these, and a scan of the tree never reads them: a
    # diff applied from a heredoc, and text that is kept or published as it is.
    ("git apply from a heredoc",
     f"git apply <<'P'\n--- a/server/main.py\n+++ b/server/main.py\n@@ -1 +1,2 @@\n x\n+k = '{FAKE_KEY}'\nP"),
    ("patch from a heredoc",
     f"patch -p1 <<'P'\n--- a/server/main.py\n+++ b/server/main.py\n@@ -1 +1,2 @@\n x\n+k = '{FAKE_KEY}'\nP"),
    ("a commit message", f"git commit -m 'rotate {FAKE_KEY}'"),
    ("a commit message from a heredoc", f"git commit -F - <<'M'\nrotate {FAKE_KEY}\nM"),
    ("a commit in another directory", f"git -C /tmp/clone commit -m 'key {FAKE_KEY}'"),
    ("a note", f"git notes add -m '{FAKE_KEY}'"),
    ("a pull request body", f"gh pr create --title x --body 'key {FAKE_KEY}'"),
    ("an issue comment", f"gh issue comment 12 --body '{FAKE_KEY}'"),
]

SECRET_WRITE_ALLOWED = [
    ("searching the fixtures for a fake", f"grep -rn {FAKE_KEY} tests/backend"),
    ("searching source for it", f"grep -n {FAKE_KEY} server/main.py"),
    ("printing it", f"echo {FAKE_KEY}"),
    ("writing a test fixture", f"echo 'FAKE = \"{FAKE_KEY}\"' > tests/backend/fixture.py"),
    ("a scratch file outside the repo", f"echo {FAKE_KEY} > /tmp/scratch.txt"),
    ("a pattern that only describes the shape",
     "grep -nE 'AKIA[0-9A-Z]{16}' server/main.py > /tmp/hits.txt"),
    ("a patch that only touches a fixture",
     f"git apply <<'P'\n--- a/tests/backend/x.py\n+++ b/tests/backend/x.py\n@@ -1 +1,2 @@\n x\n+k = '{FAKE_KEY}'\nP"),
    ("searching history for it", f"git log -S {FAKE_KEY} --oneline"),
    ("a commit message that names only the prefix", "git commit -m 'redact AKIA and ASIA key ids in logs'"),
]


@pytest.mark.parametrize("label,command", SECRET_WRITE_BLOCKED,
                         ids=[c[0] for c in SECRET_WRITE_BLOCKED])
def test_secret_written_through_the_shell_is_blocked(label: str, command: str) -> None:
    result = run(GUARD, command)
    assert result.returncode == 2, f"{label}: expected a block, got {result.returncode}"
    assert "AWS access key id" in result.stderr, f"{label}: the rule is not named"
    assert FAKE_KEY not in result.stderr, f"{label}: the message repeats the value"


@pytest.mark.parametrize("label,command", SECRET_WRITE_ALLOWED,
                         ids=[c[0] for c in SECRET_WRITE_ALLOWED])
def test_secret_shaped_text_that_writes_nothing_tracked_is_allowed(label: str, command: str) -> None:
    result = run(GUARD, command)
    assert result.returncode == 0, f"{label}: blocked, stderr={result.stderr.strip()}"
    assert result.stdout.strip() == ""


# --- live database migrations: asked about, not refused ------------------------
#
# readonly-bash.py refuses these to read-only agents. Everyone else could run
# them, against whichever database .env names. The guard answers with a
# PreToolUse "ask" decision, so the person sees the command before it runs.

MIGRATION_ASK = [
    ("upgrade", "alembic upgrade head", "upgrade"),
    ("the documented form", "cd server && PYTHONPATH=.. alembic upgrade head", "upgrade"),
    ("downgrade", "cd server && PYTHONPATH=.. alembic downgrade -1", "downgrade"),
    ("stamp", "alembic stamp head", "stamp"),
    ("the virtualenv's alembic", "server/.venv/bin/alembic upgrade head", "upgrade"),
    ("python -m", "python3 -m alembic upgrade head", "upgrade"),
    ("a config option first", "alembic -c server/alembic.ini upgrade head", "upgrade"),
    ("on a second line", "cd server\nPYTHONPATH=.. alembic upgrade head", "upgrade"),
    ("inside bash -c", "bash -c 'cd server && alembic upgrade head'", "upgrade"),
    ("through a runner", "uv run alembic downgrade base", "downgrade"),
    ("the round trip", "alembic upgrade head && alembic check", "upgrade"),
    # Wrappers run their operand as the command; reading the wrapper as the
    # utility is how each of these went unasked.
    ("under timeout", "timeout 600 alembic upgrade head", "upgrade"),
    ("under timeout with a signal", "timeout -s KILL 600 alembic upgrade head", "upgrade"),
    ("under nice", "nice -n 10 alembic upgrade head", "upgrade"),
    ("under sudo -u", "sudo -u postgres alembic upgrade head", "upgrade"),
    ("under env -u", "env -u DEBUG PYTHONPATH=.. alembic downgrade -1", "downgrade"),
    ("under xargs", "echo head | xargs -n1 alembic upgrade", "upgrade"),
    ("under watch", "watch -n 5 alembic upgrade head", "upgrade"),
    ("quoted for watch", "watch 'alembic upgrade head'", "upgrade"),
    ("through eval", "eval alembic upgrade head", "upgrade"),
    ("python with options before -m", "python3 -I -m alembic upgrade head", "upgrade"),
    ("a runner with its own options", "uv run --quiet alembic stamp head", "stamp"),
    ("the Windows executable", "alembic.exe upgrade head", "upgrade"),
    ("in a brace group", "{ alembic upgrade head; }", "upgrade"),
    ("in the background", "true & alembic upgrade head", "upgrade"),
    ("--sql only in a comment", "alembic upgrade head # --sql", "upgrade"),
]

MIGRATION_SILENT = [
    ("offline upgrade", "alembic upgrade head --sql"),
    ("offline downgrade", "cd server && PYTHONPATH=.. alembic downgrade head:base --sql"),
    ("check", "cd server && PYTHONPATH=.. alembic check"),
    ("current", "alembic current"),
    ("heads", "cd server && PYTHONPATH=.. alembic heads"),
    ("history", "alembic history --verbose"),
    ("a new revision", "cd server && PYTHONPATH=.. alembic revision --autogenerate -m 'add table'"),
    ("searching for the words", "grep -rn 'alembic upgrade' docs"),
    ("echoing the words", "echo alembic upgrade head"),
    ("a commit message", "git commit -m 'run alembic upgrade head after deploy'"),
    ("the test suite", "PYTHONPATH=. pytest -k upgrade"),
]


def decision(result: subprocess.CompletedProcess[str]) -> dict:
    return json.loads(result.stdout)["hookSpecificOutput"]


@pytest.mark.parametrize("label,command,sub", MIGRATION_ASK, ids=[c[0] for c in MIGRATION_ASK])
def test_live_migration_asks_the_person(label: str, command: str, sub: str) -> None:
    result = run(GUARD, command)
    assert result.returncode == 0, f"{label}: {result.stderr.strip()}"
    output = decision(result)
    assert output["hookEventName"] == "PreToolUse"
    assert output["permissionDecision"] == "ask", label
    assert f"`alembic {sub}`" in output["permissionDecisionReason"]


@pytest.mark.parametrize("label,command", MIGRATION_SILENT, ids=[c[0] for c in MIGRATION_SILENT])
def test_no_migration_no_question(label: str, command: str) -> None:
    """Asking about a search or a commit message teaches the person to click through."""
    result = run(GUARD, command)
    assert result.returncode == 0, f"{label}: blocked, stderr={result.stderr.strip()}"
    assert result.stdout.strip() == "", f"{label}: asked about a command that migrates nothing"


def test_a_refusal_outranks_the_migration_question() -> None:
    """The question is the last check: a command that is refused is never asked about."""
    result = run(GUARD, "alembic upgrade head && echo x > .claude/templates/spec.md")
    assert result.returncode == 2
    assert result.stdout.strip() == ""


def test_a_key_inside_an_origin_is_not_repeated_by_the_egress_message() -> None:
    """The egress check quotes the origin it refuses, so the secret check runs first."""
    result = run(GUARD, f"echo \"<img src='https://{FAKE_KEY}.example.com/a.png'>\" >> frontend/index.html")
    assert result.returncode == 2
    assert FAKE_KEY not in result.stderr
    assert "AWS access key id" in result.stderr


def test_powershell_paths_are_read_with_their_backslashes() -> None:
    """A backslash separates path segments in PowerShell; the POSIX lexer drops it."""
    result = run_powershell(f"'{FAKE_KEY}' | Out-File server\\config\\example.py")
    assert result.returncode == 2
    assert "AWS access key id" in result.stderr
    result = run_powershell("server\\.venv\\Scripts\\alembic.exe upgrade head")
    assert result.returncode == 0, result.stderr.strip()
    assert decision(result)["permissionDecision"] == "ask"


def test_a_powershell_migration_asks_too() -> None:
    result = run_powershell("cd server; $env:PYTHONPATH='..'; alembic upgrade head")
    assert result.returncode == 0, result.stderr.strip()
    assert decision(result)["permissionDecision"] == "ask"
