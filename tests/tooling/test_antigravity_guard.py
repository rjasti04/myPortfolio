"""Antigravity's PreToolUse guard holds the two rules added beside Claude Code's.

`.agents/hooks/pre_tool_guard.py` had no test of its own; `check_agent_config.py`
only proved that `hooks.json` could find it. These cases run it the way
Antigravity does - `python3 hooks/pre_tool_guard.py` with `.agents/` as the
working directory, the tool call on stdin - and cover what the 2026-11-12 audit
added: credential-shaped content, read from the pattern module the Claude Code
guards use, and live database migrations.

Antigravity documents no "ask" decision for a hook, so a migration is refused
here where `protect-bash-writes.py` asks. The reason says who runs it instead.

Two rules came later. A command that would change, move or delete a committed migration
or a template is refused, on the table test_bash_write_guard.py runs through Claude
Code's guard. And a subagent's shell may only read, on the tables
test_readonly_bash_guard.py runs through readonly-bash.py.

Credential-shaped values are assembled at run time, as in test_secret_guard.py.
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

import pytest
from test_bash_write_guard import (
    FOLDER_REMOVALS, IMMUTABLE_WRITES, NOT_IMMUTABLE, SLOW, TEMPLATE_WRITES, fill, tracked_migration,
)
from test_readonly_bash_guard import ALLOWED as READ_ONLY_ALLOWED
from test_readonly_bash_guard import REFUSED as READ_ONLY_REFUSED

ROOT = Path(__file__).resolve().parents[2]
AGENTS_DIR = ROOT / ".agents"
FAKE_KEY = "AK" + "IA" + "Q7RBLMSZVTN3KWDX"


def call(name: str, args: dict, workspace: Path = ROOT, **common: object) -> dict:
    result = subprocess.run(
        [sys.executable, "hooks/pre_tool_guard.py"],
        input=json.dumps({"toolCall": {"name": name, "args": args},
                          "workspacePaths": [str(workspace)], **common}),
        cwd=AGENTS_DIR, capture_output=True, text=True,
        env={"PATH": "/usr/bin:/bin:/usr/local/bin", "HOME": "/home/x"},
    )
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


def shell(command: str) -> dict:
    return call("run_command", {"CommandLine": command})


# --- credential-shaped content -------------------------------------------------

SECRET_EDITS = [
    ("write_file", {"Path": "server/config/example.py", "Content": f'KEY = "{FAKE_KEY}"\n'}),
    ("edit_file", {"Path": "docs/NOTES.md", "Replacement": f"the key is {FAKE_KEY}"}),
    ("write_to_file", {"TargetFile": "README.md", "CodeContent": f"{FAKE_KEY}\n"}),
    ("replace_file_content", {"TargetFile": "server/main.py", "ReplacementContent": f"k = '{FAKE_KEY}'"}),
    ("multi_replace_file_content",
     {"TargetFile": "server/main.py",
      "ReplacementChunks": [{"ReplacementContent": "a = 1"}, {"ReplacementContent": f"k = '{FAKE_KEY}'"}]}),
]


@pytest.mark.parametrize("tool,args", SECRET_EDITS, ids=[c[0] for c in SECRET_EDITS])
def test_secret_in_a_file_edit_is_denied(tool: str, args: dict) -> None:
    result = call(tool, args)
    assert result["decision"] == "deny", tool
    assert "AWS access key id" in result["reason"]
    assert FAKE_KEY not in result["reason"], "the reason repeats the value"


SECRET_ALLOWED = [
    ("a test fixture", {"Path": "tests/backend/fixture.py", "Content": f'FAKE = "{FAKE_KEY}"\n'}),
    ("a frontend test", {"Path": "frontend/tests/x.test.js", "Content": f"const k = '{FAKE_KEY}';\n"}),
    ("ordinary source", {"Path": "server/config/example.py", "Content": "KEY = os.environ['KEY']\n"}),
    ("a regex describing the shape", {"Path": "server/utils/x.py", "Content": "r'AKIA[0-9A-Z]{16}'\n"}),
]


@pytest.mark.parametrize("label,args", SECRET_ALLOWED, ids=[c[0] for c in SECRET_ALLOWED])
def test_secret_scan_leaves_harmless_edits_alone(label: str, args: dict) -> None:
    assert call("write_file", args) == {"decision": "allow"}, label


def test_an_inline_marker_exempts_nothing() -> None:
    result = call("write_file", {"Path": "docs/NOTES.md", "Content": f"{FAKE_KEY} <!-- gitleaks:allow -->\n"})
    assert result["decision"] == "deny"
    assert "gitleaks:allow" not in result["reason"], "the reason teaches a way round"


def test_rules_are_the_shared_modules() -> None:
    """One set of rules for both tools: the guard loads them, it does not restate them."""
    source = (AGENTS_DIR / "hooks" / "pre_tool_guard.py").read_text(encoding="utf-8")
    assert '"_secret_patterns"' in source and '"_shell_rules"' in source
    assert "AKIA" not in source


def test_an_absolute_path_cannot_borrow_the_fixture_exemption() -> None:
    """`<root>/tests/../server/x.py` is server/x.py. Unresolved, its `tests/`
    prefix read as a fixture directory."""
    sneaky = f"{ROOT}/tests/../server/config/example.py"
    result = call("write_file", {"Path": sneaky, "Content": f'KEY = "{FAKE_KEY}"\n'})
    assert result["decision"] == "deny"
    assert "server/config/example.py" in result["reason"]


def test_a_workspace_reached_through_a_symlink_is_still_guarded(tmp_path: Path) -> None:
    """relative_to() failed when the workspace path and the target disagreed about
    a symlink, and a ValueError there allowed the edit past every rule."""
    link = tmp_path / "linked-workspace"
    link.symlink_to(ROOT, target_is_directory=True)
    result = call("write_file", {"Path": str(link / "server/config/example.py"),
                                 "Content": f'KEY = "{FAKE_KEY}"\n'}, workspace=link)
    assert result["decision"] == "deny"
    result = call("write_file", {"Path": str(ROOT / ".env"), "Content": "X=1\n"}, workspace=link)
    assert result["decision"] == "deny"


def test_content_that_is_not_text_still_gets_a_decision() -> None:
    """A list where a string belongs raised TypeError and printed no decision."""
    result = call("write_to_file", {"TargetFile": "server/main.py", "CodeContent": ["x"]})
    assert result == {"decision": "allow"}


# --- credential-shaped values and secret files on the shell path -----------------

SHELL_SECRET_DENIED = [
    ("redirect into source", f"echo 'KEY = \"{FAKE_KEY}\"' > server/config/example.py"),
    ("heredoc into a doc", f"cat > docs/NOTES.md <<'EOF'\nkey {FAKE_KEY}\nEOF"),
    ("tee into the readme", f"echo {FAKE_KEY} | tee -a README.md"),
    ("sed -i into source", f"sed -i 's/placeholder/{FAKE_KEY}/' server/main.py"),
    ("a commit message", f"git commit -m 'rotate {FAKE_KEY}'"),
    ("a pull request body", f"gh pr create --title x --body 'key {FAKE_KEY}'"),
]

SHELL_SECRET_ALLOWED = [
    ("searching the fixtures for a fake", f"grep -rn {FAKE_KEY} tests/backend"),
    ("printing it", f"echo {FAKE_KEY}"),
    ("writing a test fixture", f"echo 'FAKE = \"{FAKE_KEY}\"' > tests/backend/fixture.py"),
    ("a scratch file outside the workspace", f"echo {FAKE_KEY} > /tmp/scratch.txt"),
]


@pytest.mark.parametrize("label,command", SHELL_SECRET_DENIED, ids=[c[0] for c in SHELL_SECRET_DENIED])
def test_secret_written_or_published_through_the_shell_is_denied(label: str, command: str) -> None:
    result = shell(command)
    assert result["decision"] == "deny", label
    assert "AWS access key id" in result["reason"]
    assert FAKE_KEY not in result["reason"], "the reason repeats the value"


@pytest.mark.parametrize("label,command", SHELL_SECRET_ALLOWED, ids=[c[0] for c in SHELL_SECRET_ALLOWED])
def test_secret_shaped_text_that_goes_nowhere_is_allowed(label: str, command: str) -> None:
    assert shell(command) == {"decision": "allow"}, label


# Weekly audit 20261122-S4 (and its security review): a glob or brace that can
# name a secret file is judged by name, wherever the shell would run it.
@pytest.mark.parametrize("command", ["cat .e*v", "cd server && cat .e{n,}v", 'cat "$(echo .e*v)"'])
def test_a_glob_that_can_name_a_secret_file_is_denied(command: str) -> None:
    result = shell(command)
    assert result["decision"] == "deny", command
    assert "live credentials" in result["reason"]


SECRET_FILE = "." + "env"  # spelled out so this file is not itself a tripwire


@pytest.mark.parametrize("command", [
    f"cat {SECRET_FILE}", f"cat server/{SECRET_FILE}", f"grep JWT_SECRET {SECRET_FILE}",
    f"head -5 {SECRET_FILE}.local", f"cp {SECRET_FILE} /tmp/copy",
])
def test_secret_file_is_not_read_through_the_shell(command: str) -> None:
    """The removed MCP launcher was one way to DATABASE_URL; `cat` was another."""
    result = shell(command)
    assert result["decision"] == "deny", command
    assert "live credentials" in result["reason"]


@pytest.mark.parametrize("command", [
    f"cat {SECRET_FILE}.example", f"grep -rn '{SECRET_FILE}' docs", "git status --short",
])
def test_secret_file_rule_leaves_the_example_and_searches_alone(command: str) -> None:
    assert shell(command) == {"decision": "allow"}, command


def test_secret_scan_is_skipped_when_the_module_is_missing(tmp_path: Path) -> None:
    """Fails open, as the egress check does without its policy file. A workspace
    that has lost the module fails `check_agent_config.py` in CI, which is where
    a missing guard belongs - not in every edit being refused."""
    result = call("write_file", {"Path": "server/x.py", "Content": f"{FAKE_KEY}\n"}, workspace=tmp_path)
    assert result == {"decision": "allow"}


def test_an_earlier_rule_still_answers_first() -> None:
    """A secret file is refused as a secret file, whatever the new text holds."""
    result = call("write_file", {"Path": ".env", "Content": f"AWS_ACCESS_KEY_ID={FAKE_KEY}\n"})
    assert result["decision"] == "deny"
    assert "Protected secret file" in result["reason"]


# --- live database migrations ---------------------------------------------------

MIGRATION_DENIED = [
    ("upgrade", "alembic upgrade head", "upgrade"),
    ("the documented form", "cd server && PYTHONPATH=.. alembic upgrade head", "upgrade"),
    ("downgrade", "cd server && PYTHONPATH=.. alembic downgrade -1", "downgrade"),
    ("stamp", "alembic stamp head", "stamp"),
    ("the virtualenv's alembic", "server/.venv/bin/alembic upgrade head", "upgrade"),
    ("python -m", "python3 -m alembic upgrade head", "upgrade"),
    ("a config option first", "alembic -c server/alembic.ini upgrade head", "upgrade"),
    ("after another command", "git status; alembic upgrade head", "upgrade"),
    ("on a second line", "cd server\nPYTHONPATH=.. alembic upgrade head", "upgrade"),
    ("in a shell's heredoc", "bash <<'EOF'\nalembic upgrade head\nEOF", "upgrade"),
    ("between two apostrophes", "# it's\nalembic upgrade head\n# it's", "upgrade"),
    # The forms a first-word reading of the command missed.
    ("under timeout", "timeout 600 alembic upgrade head", "upgrade"),
    ("under nice", "nice -n 10 alembic upgrade head", "upgrade"),
    ("under sudo -u", "sudo -u postgres alembic upgrade head", "upgrade"),
    ("under env -u", "env -u DEBUG alembic downgrade -1", "downgrade"),
    ("under xargs", "echo head | xargs -n1 alembic upgrade", "upgrade"),
    ("under watch", "watch -n 5 alembic upgrade head", "upgrade"),
    ("through eval", "eval alembic stamp head", "stamp"),
    ("through a runner", "uv run alembic upgrade head", "upgrade"),
    ("inside bash -c", "bash -c 'cd server && alembic upgrade head'", "upgrade"),
    ("in the background", "true & alembic upgrade head", "upgrade"),
    ("in a brace group", "{ alembic upgrade head; }", "upgrade"),
    ("python with options before -m", "python3 -I -m alembic upgrade head", "upgrade"),
    ("the Windows executable", "alembic.exe upgrade head", "upgrade"),
    ("--sql only in a comment", "alembic upgrade head # --sql", "upgrade"),
]

MIGRATION_ALLOWED = [
    ("offline upgrade", "alembic upgrade head --sql"),
    ("offline downgrade", "cd server && PYTHONPATH=.. alembic downgrade head:base --sql"),
    ("check", "cd server && PYTHONPATH=.. alembic check"),
    ("current", "alembic current"),
    ("a new revision", "cd server && PYTHONPATH=.. alembic revision --autogenerate -m 'add table'"),
    ("searching for the words", "grep -rn 'alembic upgrade' docs"),
    ("echoing the words", "echo alembic upgrade head"),
    ("the test suite", "PYTHONPATH=. pytest -k upgrade"),
]


@pytest.mark.parametrize("label,command,sub", MIGRATION_DENIED, ids=[c[0] for c in MIGRATION_DENIED])
def test_live_migration_is_denied_with_a_reason(label: str, command: str, sub: str) -> None:
    result = shell(command)
    assert result["decision"] == "deny", label
    assert f"`alembic {sub}`" in result["reason"]
    assert "owner" in result["reason"], "the reason must say who runs it instead"


@pytest.mark.parametrize("label,command", MIGRATION_ALLOWED, ids=[c[0] for c in MIGRATION_ALLOWED])
def test_commands_that_migrate_nothing_are_allowed(label: str, command: str) -> None:
    assert shell(command) == {"decision": "allow"}, label


# --- files that are never changed in place ------------------------------------------


@pytest.mark.parametrize("template", IMMUTABLE_WRITES)
def test_a_committed_migration_is_not_written_through_the_shell(template: str) -> None:
    result = shell(fill(template))
    assert result["decision"] == "deny", template
    assert "immutable" in result["reason"]


@pytest.mark.parametrize("command", FOLDER_REMOVALS + TEMPLATE_WRITES)
def test_migration_folders_and_templates_stay_where_they_are(command: str) -> None:
    result = shell(command)
    assert result["decision"] == "deny", command
    assert "immutable" in result["reason"]


@pytest.mark.parametrize("template", NOT_IMMUTABLE)
def test_the_immutable_rule_leaves_other_work_alone(template: str) -> None:
    command = fill(template)
    assert shell(command) == {"decision": "allow"}, command


def test_the_folder_the_agent_works_in_counts() -> None:
    folder = str(ROOT / "server/alembic")
    assert call("run_command", {"CommandLine": "rm -rf versions"}, cwd=folder)["decision"] == "deny"
    assert call("run_command", {"CommandLine": "rm -rf versions"}, cwd=str(ROOT)) == {"decision": "allow"}


def test_a_command_that_takes_too_long_to_read_is_refused() -> None:
    """A hook that did not answer in its `timeout` does not block the call."""
    result = subprocess.run(
        [sys.executable, "-c", SLOW, str(AGENTS_DIR / "hooks/pre_tool_guard.py"), "check_shell_command"],
        input=json.dumps({"toolCall": {"name": "run_command", "args": {"CommandLine": "git status"}},
                          "workspacePaths": [str(ROOT)]}),
        cwd=AGENTS_DIR, capture_output=True, text=True, timeout=20,
        env={"PATH": "/usr/bin:/bin:/usr/local/bin", "HOME": "/home/x"},
    )
    assert result.returncode == 0
    assert json.loads(result.stdout)["decision"] == "deny"


def test_a_call_gets_one_answer_when_the_deadline_and_the_rules_meet() -> None:
    """Two decisions on stdout could be read as the first, which may be `allow`."""
    race = """
import importlib.util, sys, threading
spec = importlib.util.spec_from_file_location("guard", sys.argv[1])
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)
go = threading.Barrier(2)
late = threading.Thread(target=lambda: (go.wait(), guard.too_slow()), daemon=True)
late.start()
go.wait()
guard.answer({"decision": "allow"})
late.join()
"""
    for _ in range(10):
        result = subprocess.run([sys.executable, "-c", race, str(AGENTS_DIR / "hooks/pre_tool_guard.py")],
                                capture_output=True, text=True, timeout=20)
        assert result.returncode == 0
        assert json.loads(result.stdout)["decision"] in ("allow", "deny")


def test_the_guard_answers_before_its_own_timeout() -> None:
    hooks = json.loads((AGENTS_DIR / "hooks.json").read_text(encoding="utf-8"))["portfolio-safety"]["PreToolUse"]
    source = (AGENTS_DIR / "hooks/pre_tool_guard.py").read_text(encoding="utf-8")
    deadline = int(re.search(r"^DEADLINE = (\d+)$", source, re.M)[1])
    assert hooks and all(deadline + 3 <= hook["timeout"] for group in hooks for hook in group["hooks"])


# --- a subagent's shell only reads -----------------------------------------------------


SUBAGENT = {"conversationId": "sub-1", "rootConversationId": "main-1"}


def subagent(command: str, **common: object) -> dict:
    return call("run_command", {"CommandLine": command}, **{"cwd": str(ROOT), **SUBAGENT, **common})


@pytest.mark.parametrize("label,command", READ_ONLY_REFUSED, ids=[c[0] for c in READ_ONLY_REFUSED])
def test_a_subagent_is_held_to_commands_that_read(label: str, command: str) -> None:
    result = subagent(command)
    if command in REGENERATES:
        assert result == {"decision": "allow"}, label
        return
    assert result["decision"] == "deny", label


@pytest.mark.parametrize("label,command", READ_ONLY_ALLOWED, ids=[c[0] for c in READ_ONLY_ALLOWED])
def test_a_subagent_runs_what_the_reviewers_and_the_verifier_run(label: str, command: str) -> None:
    # `$CLAUDE_PROJECT_DIR` is Claude Code's; the policy writes it out either way.
    assert subagent(command) == {"decision": "allow"}, label


# What the four implementers' contracts have them run that writes, in every documented form.
REGENERATES = [
    "npm run format",
    "python3 scripts/check_docs.py --fix",
    "python3 scripts/check_docs.py --fix --show-tokens",
    "cd server && PYTHONPATH=.. alembic revision --autogenerate -m \"add a table\"",
    "cd server && PYTHONPATH=.. alembic revision -m 'add (one) table' --autogenerate",
    "server/.venv/bin/alembic revision -m 'x'",
    "alembic revision -m \"hunter: add runs.model_id, drop runs-v1 (R4)\"",
]
# The same commands with something added, moved or pointed elsewhere.
NOT_REGENERATES = [
    "npm run format && rm README.md",
    "npm run format -- /tmp/x",
    "npm --prefix apps/quant run format",
    "npm run format:check -- --write",
    "cd /tmp && npm run format",
    "python3 scripts/check_docs.py --fix > docs/API.md",
    "python3 scripts/check_docs.py --fix; git add .",
    "python3 /tmp/check_docs.py --fix",
    "PYTHONPATH=/tmp alembic revision -m x",
    "cd /tmp && alembic revision -m 'x'",
    "/tmp/alembic revision -m 'x'",
    "alembic -c /tmp/alembic.ini revision -m 'x'",
    "alembic revision -m 'x' --version-path /tmp",
    "alembic revision -m 'x' --rev-id ../../main",
    "alembic revision -m \"$(rm README.md)\"",
    "alembic revision -m \"`rm README.md`\"",
    "alembic revision -m 'x' && git commit -am x",
    "alembic revision -m 'x\nrm README.md'\nrm README.md",
    # script.py.mako writes the message into the new file's docstring as it is, so a quote
    # would end the docstring and start code.
    "alembic revision -m '\"\"\"; __import__(\"os\").system(\"id > /tmp/p\"); \"\"\"'",
    "alembic revision -m '\"\"\"'",
    "alembic revision -m \"it's\"",
    "alembic revision -m 'a\\'",
    "alembic revision -m '${x}'",
    "alembic revision -m \"x'",
]


@pytest.mark.parametrize("command", REGENERATES)
def test_a_subagent_may_regenerate_files(command: str) -> None:
    assert subagent(command) == {"decision": "allow"}


@pytest.mark.parametrize("command", NOT_REGENERATES)
def test_regenerating_opens_nothing_else(command: str) -> None:
    result = subagent(command)
    assert result["decision"] == "deny", command


@pytest.mark.parametrize("command", REGENERATES)
def test_a_subagent_regenerates_only_from_the_repository(command: str) -> None:
    assert subagent(command, cwd="/tmp")["decision"] == "deny"


@pytest.mark.parametrize("argument,decision", [
    ({"Cwd": "/tmp"}, "deny"), ({"cwd": "/tmp"}, "deny"), ({"Cwd": ["/tmp"]}, "deny"), ({"Cwd": "../.."}, "deny"),
    ({"Cwd": str(ROOT)}, "allow"), ({"Cwd": "."}, "allow"), ({"Cwd": ""}, "allow"), ({"Cwd": None}, "allow"),
], ids=repr)
def test_a_folder_named_in_the_call_counts_too(argument: dict, decision: str) -> None:
    """The documentation gives `run_command` no such argument. If a version has one, the
    folder in it is where the command runs."""
    for command in ("npm test", "npm run format", "server/.venv/bin/alembic revision -m 'x'"):
        result = call("run_command", {"CommandLine": command, **argument}, cwd=str(ROOT), **SUBAGENT)
        assert result["decision"] == decision, command


def test_the_refusal_says_what_a_subagent_does_instead() -> None:
    reason = subagent("sed -i 's/a/b/' README.md")["reason"]
    for part in ("subagent", "edit tools", "npm run format", "main agent"):
        assert part in reason


@pytest.mark.parametrize("common", [
    {},
    {"conversationId": "main-1", "rootConversationId": "main-1"},
    {"conversationId": "main-1"},                                  # before App 2.38 and CLI 1.5.22
    {"conversationId": "main-1", "rootConversationId": ""},
    {"conversationId": "main-1", "rootConversationId": None},
], ids=["no ids", "top level", "older version", "empty root", "null root"])
def test_the_main_agent_is_not_held_to_it(common: dict) -> None:
    for command in ("sed -i 's/a/b/' README.md", "git commit -m x", "npm run generate:resume"):
        assert call("run_command", {"CommandLine": command}, **common) == {"decision": "allow"}, command


def test_a_subagent_still_edits_files_with_its_tools() -> None:
    edit = {"TargetFile": "docs/API.md", "ReplacementContent": "x"}
    assert call("replace_file_content", edit, **SUBAGENT) == {"decision": "allow"}


def test_the_other_rules_answer_first_in_a_subagent() -> None:
    """Their reason is the more useful one."""
    assert "immutable" in subagent(f"rm {tracked_migration()}")["reason"]
    assert "owner" in subagent("cd server && PYTHONPATH=.. alembic upgrade head")["reason"]


def test_a_subagent_is_refused_when_the_policy_is_missing(tmp_path: Path) -> None:
    """Fail closed: the main agent's commands go on, a subagent's cannot be checked."""
    assert call("run_command", {"CommandLine": "git status"}, workspace=tmp_path) == {"decision": "allow"}
    result = call("run_command", {"CommandLine": "git status"}, workspace=tmp_path, **SUBAGENT)
    assert result["decision"] == "deny" and "could not be loaded" in result["reason"]


def test_every_command_a_plugin_agent_is_told_to_run_is_allowed() -> None:
    """A gate the guard refuses is a gate that does not run."""
    fences = re.compile(r"`((?:npm|python3|ruff|PYTHONPATH=\S+|node|pytest)[^`]*)`")
    commands = {c for path in (AGENTS_DIR / "plugins/portfolio-agents/agents").glob("*.md")
                for c in fences.findall(path.read_text(encoding="utf-8"))}
    assert len(commands) >= 8, sorted(commands)
    for command in sorted(commands):
        assert subagent(command) == {"decision": "allow"}, command


# --- the rules that were already there -------------------------------------------


def test_stepping_over_env_assignments_keeps_the_dependency_rules() -> None:
    """The utility follows the assignments. `FOO=1 npm install x` used to read as
    a command named `FOO=1`, which no rule matched."""
    assert shell("npm install left-pad")["decision"] == "deny"
    assert shell("NODE_ENV=production npm install left-pad")["decision"] == "deny"
    assert shell("PIP_NO_CACHE_DIR=1 pip install requests")["decision"] == "deny"
    assert shell("npm ci --no-audit --no-fund") == {"decision": "allow"}
    assert shell("PYTHONPATH=. pytest") == {"decision": "allow"}


def test_plain_migrations_are_refused_without_the_shared_rules(tmp_path: Path) -> None:
    """A workspace that has lost .claude/hooks/ keeps the first-word fallback."""
    result = call("run_command", {"CommandLine": "cd server && PYTHONPATH=.. alembic upgrade head"},
                  workspace=tmp_path)
    assert result["decision"] == "deny"
    assert call("run_command", {"CommandLine": "alembic check"}, workspace=tmp_path) == {"decision": "allow"}


def test_malformed_payload_is_allowed() -> None:
    result = subprocess.run([sys.executable, "hooks/pre_tool_guard.py"], input="not json",
                            cwd=AGENTS_DIR, capture_output=True, text=True)
    assert json.loads(result.stdout) == {"decision": "allow"}


def test_quant_lockfile_and_egress_parity_in_antigravity_guard(tmp_path: Path) -> None:
    """ADR-016 / ADR-038 parity: quant lockfile, npm --prefix installs, shell egress, and fail-closed allowlist."""
    assert call("write_file", {"Path": "apps/quant/package-lock.json", "Content": "{}"})["decision"] == "deny"
    assert shell("npm --prefix apps/quant install left-pad")["decision"] == "deny"
    assert shell("printf 'fetch(\"https://evil.example/x\")' >> apps/quant/src/App.tsx")["decision"] == "deny"
    assert shell("npm --prefix apps/quant ci --no-audit --no-fund") == {"decision": "allow"}
    # Fail closed when spa-egress.json is missing on a guarded path.
    assert call("write_file", {"Path": "apps/quant/src/App.tsx", "Content": "export const x = 1;\n"},
                workspace=tmp_path)["decision"] == "deny"
