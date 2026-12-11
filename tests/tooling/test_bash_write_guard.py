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
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
GUARD = ROOT / ".claude/hooks/protect-bash-writes.py"
VERIFY = ROOT / ".claude/hooks/verify-bash-edits.py"
SECRET = "." + "env"  # spelled out so this file is not itself a tripwire


def tracked_migration() -> str:
    out = subprocess.run(["git", "ls-files", "--", "server/alembic/versions"],
                         cwd=ROOT, capture_output=True, text=True)
    files = [line for line in out.stdout.splitlines() if line.endswith(".py")]
    if not files:
        pytest.skip("no tracked migration to test immutability against")
    return files[0]


def run(hook: Path, command: str, root: Path = ROOT) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(hook)],
        input=json.dumps({"tool_name": "Bash", "tool_input": {"command": command}}),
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
    ("exempt predictor page", "sed -i 's|a|https://flagcdn.com/x.png|' frontend/ucl.html"),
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
    # A pattern holding `=` is still the pattern, so `.` is still the root.
    ("pattern with = over .", "grep -rn 'a=b' ."),
    ("env prefix and pattern with =", "LC_ALL=C grep -rn 'a=b' server"),
    # `.` after a cd is the directory the cd reached.
    ("cd server then search .", "cd server && grep -rn 'FastAPI' ."),
    # A cd that may not have taken effect is not followed: a subshell's ends
    # with it, one on the right of a pipe runs in a subshell, and after `;` the
    # search runs where the command began if the cd failed (security review).
    ("subshell cd then search .", "(cd /tmp) && grep -r x ."),
    ("failed cd then search .", "cd /nonexistent 2>/dev/null; grep -r x ."),
    ("piped cd then search .", "cd /tmp | true; grep -r x ."),
    ("cd chain broken by ;", "cd docs && grep -rn x . ; grep -rn y ."),
    ("cd after a pipe", "true | cd docs && grep -rn x ."),
]

VENV_ALLOWED = [
    ("excluded grep", "grep -r 'async def' . --exclude-dir=.venv"),
    ("scoped grep", "grep -rn 'FastAPI' server/routes"),
    ("scoped find", "find frontend -name '*.js'"),
    # The audit's false positive: `=` in the pattern made `server/models` read
    # as the pattern and the search as one over `.`.
    ("pattern with =", "grep -rn 'schema=quant' server/models"),
    ("pattern with = and quotes", 'grep -rn \'"schema": *"quant"\' server/models'),
    ("cd elsewhere then search .", "cd docs && grep -rn 'Quant' ."),
    ("cd and search inside a subshell", "(cd docs && grep -rn 'Quant' .)"),
    ("absolute cd then search .", "cd /tmp && grep -r x ."),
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


@pytest.mark.parametrize("template", [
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
])
def test_tracked_migrations_are_immutable(template: str) -> None:
    result = run(GUARD, template.format(path=tracked_migration()))
    assert result.returncode == 2, f"migration write not blocked: {template}"
    assert "immutable" in result.stderr


@pytest.mark.parametrize("template", [
    "cd server/alembic/versions && sed -i 's/a/b/' {name}",
    "cd server/alembic && sed -i 's/a/b/' versions/{name}",
    "cd server && rm alembic/versions/{name}",
    "pushd server/alembic/versions && echo x > {name}",
    "cd server/alembic/versions\nperl -pi -e 's/a/b/' {name}",
    "cd server/alembic/versions; cd ..; sed -i 's/a/b/' versions/{name}",
    "cd ./server//alembic/versions/ && tee {name} < /dev/null",
])
def test_a_cd_into_the_migrations_is_followed(template: str) -> None:
    """The audit's bypass: a relative path after `cd` was read from the root."""
    name = Path(tracked_migration()).name
    result = run(GUARD, template.format(name=name))
    assert result.returncode == 2, f"migration write after cd not blocked: {template}"
    assert "immutable" in result.stderr
    assert "cd server && PYTHONPATH=.. alembic revision --autogenerate" in result.stderr


@pytest.mark.parametrize("command", [
    "cd server/alembic/versions && ls",
    "cd server/alembic/versions && git log --oneline -3 -- .",
    "cd server && PYTHONPATH=.. alembic heads",
    "cd /tmp && sed -i 's/a/b/' notes.txt",
])
def test_reading_or_writing_elsewhere_after_a_cd_is_allowed(command: str) -> None:
    result = run(GUARD, command)
    assert result.returncode == 0, f"blocked: {command}: {result.stderr.strip()}"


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


# Key material and the workers' environment files beyond .env*
# (2026-12-11-claude-setup-audit-fixes R3). A *.pem or *.key word is refused only
# when the file exists: `item.key` in a one-liner carries the suffix too.
@pytest.fixture
def project_with_keys(tmp_path: Path) -> Path:
    for rel in ("id_rsa", "certs/x.pem", "tls.key", "docs/notes.md",
                "server/quant_worker/deploy/worker.env", f"{SECRET}.example"):
        target = tmp_path / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text("x\n", encoding="utf-8")
    return tmp_path


@pytest.mark.parametrize("command", [
    "cat id_rsa",
    "cat ~/.ssh/id_ed25519",
    "cat certs/x.pem",
    "cat tls.key",
    "cat server/quant_worker/deploy/worker.env",
    "cat /etc/quant-worker/worker.env",
    "cat /etc/hunter-worker/worker.env",
    "ls /etc/quant-worker",
    "cat ~/.aws/credentials",
    'cat "$HOME/.aws/config"',
    "cd /etc/quant-worker && cat worker.env",
    # Security review: a key outside the project, a glob over keys in the tree
    # or under home, and the SSH directory itself.
    "cat /etc/ssl/private/site.key",
    "cat ~/certs/x.pem",
    'cat "$HOME/certs/x.pem"',
    "cat certs/*.pem",
    "cat *.key",
    "cat ~/certs/*.pem",
    "cat ~/.ssh/id_*",
    "ls ~/.ssh",
])
def test_key_files_and_worker_env_files_are_refused(project_with_keys: Path, command: str) -> None:
    result = run(GUARD, command, root=project_with_keys)
    assert result.returncode == 2, f"{command!r}: expected a block, got {result.returncode}"
    assert "holds live credentials" in result.stderr


@pytest.mark.parametrize("command", [
    f"cat {SECRET}.example",
    "python3 -c \"print(item.key)\"",
    "jq -r '.key' docs/notes.md",
    "cat missing.pem",
    "grep -n 'id_rsa' docs/notes.md",
    "cat server/quant_worker/deploy/quant-worker.service",
    "ls /etc/",
    # A key glob that matches nothing in the tree reads nothing.
    "cat docs/*.pem",
    "grep -rn '/etc/ssl/private/site.key' docs",
])
def test_names_that_only_look_like_keys_are_allowed(project_with_keys: Path, command: str) -> None:
    result = run(GUARD, command, root=project_with_keys)
    assert result.returncode == 0, f"{command!r}: blocked, stderr={result.stderr.strip()}"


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
    "cat ./.[e]nv",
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
], ids=["star", "bracket", "question", "nested-glob", "nested-literal", "nested-grep", "pattern-then-operand",
        "unquoted-grep-pattern", "after-cd", "brace", "brace-2", "substitution", "backticks", "home"])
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
