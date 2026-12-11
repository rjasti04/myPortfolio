"""R38: the hooks read shell syntax from one set of tables, in `_shell_rules.py`.

`protect-lockfiles.py` kept its own `python -m` parser, with `-c` read as an
option that takes a value, and `readonly-bash.py` its own option list for each
wrapper. Neither was wrong on the day it was written; each was a second copy for
the first to drift from. Every guard now steps over `env`, `nice`, `timeout` and
the rest, and finds the module `python -m` runs, the same way, and these tests
fail the day a hook grows its own table again.
"""

from __future__ import annotations

import ast
import importlib.util
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
HOOKS = ROOT / ".claude/hooks"
sys.path.insert(0, str(HOOKS))

import _shell_rules  # noqa: E402

SHARED_TABLES = {"PYTHON_VALUE_OPTS", "WRAPPER_VALUE_OPTS", "WRAPPER_OPERANDS"}
SHARED_PARSERS = {"python_module", "_python_module"}


def load(name: str):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), HOOKS / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def hook_sources() -> list[Path]:
    return sorted([*HOOKS.glob("*.py"), *(ROOT / ".agents/hooks").glob("*.py")])


def test_only_shell_rules_defines_the_parsing_tables() -> None:
    offenders = []
    for path in hook_sources():
        if path.name == "_shell_rules.py":
            continue
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Assign):
                names = [t.id for t in node.targets if isinstance(t, ast.Name)]
            elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
                names = [node.target.id]
            elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name in SHARED_PARSERS:
                names = [node.name]
            else:
                names = []
            offenders += [f"{path.relative_to(ROOT)}: {name}" for name in names
                          if name in SHARED_TABLES | SHARED_PARSERS]
    assert offenders == []


READONLY = load("readonly-bash")


def test_every_wrapper_readonly_bash_allows_has_a_shared_table() -> None:
    assert READONLY.WRAPPERS <= set(_shell_rules.WRAPPER_VALUE_OPTS)


@pytest.mark.parametrize("wrapper,args", [
    ("env", ["-u", "HOME", "FOO=1", "cat", "x"]),
    ("env", ["--chdir", "/tmp", "cat", "x"]),
    ("time", ["-p", "cat", "x"]),
    ("time", ["-f", "%e", "cat", "x"]),
    ("nice", ["-n", "5", "cat", "x"]),
    ("nice", ["--adjustment", "5", "cat", "x"]),
    ("nohup", ["cat", "x"]),
    ("timeout", ["10", "cat", "x"]),
    ("timeout", ["-k", "5", "--signal", "TERM", "10", "cat", "x"]),
    ("xargs", ["-n", "1", "-P", "2", "cat"]),
    ("xargs", ["--arg-file", "list", "--max-procs", "2", "cat"]),
    ("env", ["--argv0", "name", "cat", "x"]),
    ("exec", ["-a", "name", "cat", "x"]),
])
def test_unwrap_steps_options_as_command_words_does(wrapper: str, args: list[str]) -> None:
    name, rest = _shell_rules.command_words([wrapper, *args])
    assert READONLY.unwrap(wrapper, args) == [name, *rest]


@pytest.mark.parametrize("command", [
    "xargs --arg-file cat rm -rf x",
    "xargs --delimiter cat rm x",
    "env -a cat rm x",
    "env --argv0 cat rm x",
])
def test_a_long_option_value_is_not_read_as_the_command(command: str) -> None:
    """A wrapper's long option that takes a value as the next word (security
    review, 2026-12-11): the value was judged as the command, so `cat` passed
    and `rm` ran."""
    assert READONLY.refusal(command, ROOT) is not None
    assert _shell_rules.live_migration(command.replace("rm -rf x", "alembic upgrade head")
                                       .replace("rm x", "alembic upgrade head")) == "upgrade"


@pytest.mark.parametrize("wrapper", ["nice", "xargs", "nohup", "exec", "timeout 5"])
def test_an_assignment_after_another_wrapper_is_its_command(wrapper: str) -> None:
    """Only env reads `NAME=value` as an assignment; to the rest it is the
    program, and readonly-bash judges it as one (stricter than command_words,
    on purpose). It used to strip the word and judge `cat` instead."""
    name, *options = wrapper.split()
    assert READONLY.unwrap(name, [*options, "X=./run.sh", "cat"]) == ["X=./run.sh", "cat"]
    assert READONLY.refusal(f"{wrapper} X=./run.sh cat", ROOT) is not None
    assert READONLY.refusal(f"{wrapper} A=b cat", ROOT) is not None
    assert READONLY.refusal("env A=b cat docs/API.md", ROOT) is None


@pytest.mark.parametrize("args,expected", [
    (["-m", "pip", "install", "x"], ("pip", ["install", "x"])),
    (["-mpip", "install", "x"], ("pip", ["install", "x"])),
    (["-X", "utf8", "-W", "ignore", "-m", "alembic", "upgrade"], ("alembic", ["upgrade"])),
    (["-B", "-m", "pytest"], ("pytest", [])),
    # `-c` ends the options: what follows is the code's argv, not a module run.
    (["-c", "print(1)", "-m", "pip", "install", "x"], ("", [])),
    (["-", "-m", "pip"], ("", [])),
    (["scripts/check_docs.py", "-m", "x"], ("", [])),
    (["-m"], ("", [])),
    # A short-option cluster, read one flag at a time as CPython does.
    (["-Im", "pip", "install", "x"], ("pip", ["install", "x"])),
    (["-Impip", "install", "x"], ("pip", ["install", "x"])),
    (["-sm", "alembic", "upgrade"], ("alembic", ["upgrade"])),
    (["-Xdev", "-Wignore", "-m", "pip"], ("pip", [])),
    (["-Xm", "-m", "pip"], ("pip", [])),
    (["-Ic", "code", "-m", "pip"], ("", [])),
    (["-cimport os", "-m", "pip"], ("", [])),
    (["--check-hash-based-pycs", "always", "-m", "pip"], ("pip", [])),
    (["--", "-m", "pip"], ("", [])),
])
def test_python_module(args: list[str], expected: tuple[str, list[str]]) -> None:
    assert _shell_rules.python_module(args) == expected


def test_live_migration_reads_a_glued_module_flag() -> None:
    """The shared parser also reads `-malembic`, which `live_migration`'s own
    loop did not."""
    assert _shell_rules.live_migration("python3 -malembic upgrade head") == "upgrade"
    assert _shell_rules.live_migration("python3 -Im alembic upgrade head") == "upgrade"
    assert _shell_rules.live_migration("python3 -m alembic upgrade head --sql") is None
