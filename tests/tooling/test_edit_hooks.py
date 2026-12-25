"""The Write/Edit hooks in .claude/hooks/ refuse when they cannot check.

Claude Code blocks a PreToolUse call on exit 2 and on nothing else: exit 1, 127
or a timeout is a "non-blocking error" and the edit goes ahead. Both shell guards
run under `set -euo pipefail` and read their input with `jq`, so a missing `jq`
(127) or input it cannot parse (5) used to wave through exactly the edit the
guard exists to stop. They now turn every failure into a refusal, and these
tests hold them to it.

The ADR-016 origin rule lives in two places, an ERE in protect-spa-egress.sh for
the Write/Edit path and a Python regex in protect-bash-writes.py for the Bash
path. One case table runs through both, so the two cannot drift apart. That is
the same promise spa-egress.json makes for the allowlist they share.

The two verify hooks exist to surface check_docs.py drift at edit time, so each
has to watch every file check_docs.py reads. README.md was missing from both,
and its drift first appeared in CI. That set is derived here from check_docs.py's
own tables, so the next file added to them cannot reopen the gap.

auto-lint.py runs what _edit_checks.py names for a path, and Antigravity's hook
runs the same (test_antigravity_hooks.py). The linters are stand-ins here, because
the job that runs these tests installs no npm packages.
"""

from __future__ import annotations

import importlib.util
import json
import re
import shlex
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
HOOKS = ROOT / ".claude/hooks"
BASH = shutil.which("bash") or "/bin/bash"
GUARDS = ["protect-migrations.sh", "protect-spa-egress.sh"]


def tracked_migration() -> str:
    out = subprocess.run(["git", "ls-files", "--", "server/alembic/versions"],
                         cwd=ROOT, capture_output=True, text=True)
    files = [line for line in out.stdout.splitlines() if line.endswith(".py")]
    if not files:
        pytest.skip("no tracked migration to test immutability against")
    return files[0]


def edit(rel: str, new_string: str = "x", root: Path = ROOT) -> str:
    return json.dumps({"tool_name": "Edit", "tool_input": {
        "file_path": str(root / rel), "old_string": "a", "new_string": new_string}})


def run_hook(name: str, stdin: str, path: str = "/usr/bin:/bin:/usr/local/bin",
             root: Path = ROOT) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [BASH, str(HOOKS / name)], input=stdin, cwd=root, capture_output=True,
        text=True, env={"PATH": path, "CLAUDE_PROJECT_DIR": str(root)},
    )


def guarded_path(guard: str) -> str:
    return tracked_migration() if guard == "protect-migrations.sh" else "frontend/js/form.js"


@pytest.mark.parametrize("guard", GUARDS)
def test_guard_refuses_when_jq_is_missing(guard: str, tmp_path: Path) -> None:
    """Every other tool the guard uses is on PATH; only jq is not."""
    bindir = tmp_path / "bin"
    bindir.mkdir()
    for tool in ("cat", "dirname", "git", "grep", "sed", "sort", "tr"):
        found = shutil.which(tool)
        if found:
            (bindir / tool).symlink_to(found)
    result = run_hook(guard, edit(guarded_path(guard)), path=str(bindir))
    assert result.returncode == 2, f"exit {result.returncode}: {result.stderr.strip()}"
    assert "jq" in result.stderr


@pytest.mark.parametrize("guard", GUARDS)
def test_guard_refuses_input_it_cannot_parse(guard: str) -> None:
    result = run_hook(guard, "not json")
    assert result.returncode == 2, f"exit {result.returncode}: {result.stderr.strip()}"
    assert "refusing" in result.stderr


@pytest.mark.parametrize("guard", GUARDS)
def test_guard_still_passes_an_unguarded_edit(guard: str) -> None:
    """The trap must not turn the ordinary no-op path into a refusal."""
    result = run_hook(guard, edit("docs/API.md"))
    assert result.returncode == 0, result.stderr.strip()


def test_migration_guard_refuses_a_tracked_migration() -> None:
    result = run_hook("protect-migrations.sh", edit(tracked_migration()))
    assert result.returncode == 2
    assert "immutable" in result.stderr


# (label, text written into an SPA file, refused?)
EGRESS_CASES = [
    ("https scheme", '<script src="https://cdn.example.com/x.js"></script>', True),
    ("protocol-relative src", '<script src="//cdn.example.com/x.js"></script>', True),
    ("protocol-relative import", "import x from '//cdn.example.com/x.js';", True),
    ("protocol-relative css url()", "url(//fonts.example.com/a.woff2)", True),
    ("second srcset candidate", '<img srcset="a.png 1x, //cdn.example.com/b.png 2x">', True),
    ("websocket scheme", "new WebSocket('wss://live.example.com/s')", True),
    ("ip literal", 'fetch("//10.0.0.5/beacon")', True),
    ("allowlisted protocol-relative", "//rjasti.com/x.js", False),
    ("allowlisted https", "https://formsubmit.co/ajax/x", False),
    ("line comment", "// see below", False),
    ("comment without a space", "//TODO fix", False),
    ("double slash inside a path", "a//b.c", False),
    ("loopback with a port", "http://localhost:8000/api", False),
]


@pytest.mark.parametrize("label,text,refused", EGRESS_CASES, ids=[c[0] for c in EGRESS_CASES])
def test_both_egress_guards_agree(label: str, text: str, refused: bool) -> None:
    """The Edit guard sees the new text; the Bash guard sees a command writing it."""
    by_edit = run_hook("protect-spa-egress.sh", edit("frontend/js/form.js", text))
    command = f"printf '%s' {shlex.quote(text)} >> frontend/js/form.js"
    by_bash = subprocess.run(
        [sys.executable, str(HOOKS / "protect-bash-writes.py")],
        input=json.dumps({"tool_name": "Bash", "tool_input": {"command": command}}),
        cwd=ROOT, capture_output=True, text=True,
        env={"PATH": "/usr/bin:/bin:/usr/local/bin", "CLAUDE_PROJECT_DIR": str(ROOT)},
    )
    expected = 2 if refused else 0
    assert (by_edit.returncode, by_bash.returncode) == (expected, expected), (
        f"{label}: Edit guard {by_edit.returncode} ({by_edit.stderr.strip()}), "
        f"Bash guard {by_bash.returncode} ({by_bash.stderr.strip()})"
    )


def test_quant_source_files_are_egress_guarded_and_tests_exempt() -> None:
    """ADR-016 / ADR-038: apps/quant/src/* blocks unapproved external origins; quant tests are exempt."""
    bad = 'fetch("https://cdn.example.com/lib.js")'
    by_edit = run_hook("protect-spa-egress.sh", edit("apps/quant/src/App.tsx", bad))
    cmd = f"printf '%s' {shlex.quote(bad)} >> apps/quant/src/App.tsx"
    by_bash = subprocess.run(
        [sys.executable, str(HOOKS / "protect-bash-writes.py")],
        input=json.dumps({"tool_name": "Bash", "tool_input": {"command": cmd}}),
        cwd=ROOT, capture_output=True, text=True,
        env={"PATH": "/usr/bin:/bin:/usr/local/bin", "CLAUDE_PROJECT_DIR": str(ROOT)},
    )
    assert by_edit.returncode == 2
    assert by_bash.returncode == 2

    exempt_edit = run_hook("protect-spa-egress.sh", edit("apps/quant/src/test/foo.test.ts", bad))
    assert exempt_edit.returncode == 0


def load_module(path: Path, name: str):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# A table row whose first cell is a backticked path: both rules tables name the
# files check_docs.py measures this way.
TABLE_ROW = re.compile(r"^\| `([\w./-]+)` \|", re.M)


def check_docs_inputs() -> tuple[set[str], set[str]]:
    """(files the two rules tables name, every other file check_docs.py reads).

    Derived the way check_docs.py derives them, with its own JS_EXCLUDED and
    TEST_ROOTS imported rather than copied.
    """
    check_docs = load_module(ROOT / "scripts/check_docs.py", "check_docs")
    rules = ROOT / ".claude/rules"
    named: set[str] = set()
    for table in ("navigation.md", "reference-docs.md"):
        named |= set(TABLE_ROW.findall((rules / table).read_text(encoding="utf-8")))
    other = {".claude/rules/navigation.md", ".claude/rules/reference-docs.md"}
    other |= {p.relative_to(ROOT).as_posix() for p in (ROOT / "docs").glob("*.md")}
    for path in ROOT.glob("frontend/**/*.js"):
        rel = path.relative_to(ROOT).as_posix()
        if "vendor" not in path.parts and "tests" not in path.parts and rel not in check_docs.JS_EXCLUDED:
            other.add(rel)
    for test_root in check_docs.TEST_ROOTS:
        other |= {p.relative_to(ROOT).as_posix() for p in (ROOT / test_root).glob("*.test.js")}
    return named, other - named


def test_the_tables_name_what_check_docs_measures() -> None:
    """Guards the derivation itself: if the row format changed, `named` would
    come back empty and the coverage tests below would pass vacuously."""
    named, _other = check_docs_inputs()
    assert {"README.md", "package-lock.json", "frontend/styles.css", "docs/API.md"} <= named


def test_bash_verify_hook_covers_every_check_docs_input() -> None:
    verify = load_module(HOOKS / "verify-bash-edits.py", "verify_bash_edits")
    named, other = check_docs_inputs()
    missing = sorted(p for p in named | other if not verify.covered({p}, verify.DOCS_COVERED))
    assert not missing, f"verify-bash-edits.py's DOCS_COVERED misses {missing}"


def edit_verify_samples() -> list[str]:
    """Every table-named input, plus the first file in each other directory."""
    named, other = check_docs_inputs()
    firsts: dict[str, str] = {}
    for rel in sorted(other):
        firsts.setdefault(rel.rsplit("/", 1)[0], rel)
    return sorted(named | set(firsts.values()))


@pytest.fixture(scope="module")
def stub_root(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """A project root whose check_docs.py always fails, so exit 2 proves it ran."""
    root = tmp_path_factory.mktemp("stub")
    (root / "scripts").mkdir()
    (root / "scripts" / "check_docs.py").write_text("raise SystemExit(1)\n", encoding="utf-8")
    return root


@pytest.mark.parametrize("rel", edit_verify_samples())
def test_edit_verify_hook_covers_check_docs_inputs(rel: str, stub_root: Path) -> None:
    payload = json.dumps({"tool_name": "Edit", "tool_input": {"file_path": str(stub_root / rel)}})
    result = run_hook("verify-docs.sh", payload, root=stub_root)
    assert result.returncode == 2, f"verify-docs.sh does not run check_docs.py after an edit to {rel}"


# --- auto-lint.py: which linters run, and that they only report (R32) --------


# (path, the labels of its checks, in order)
LINTED = [
    ("server/services/a.py", ["RUFF"]),
    ("tests/tooling/test_a.py", ["RUFF"]),
    ("scripts/check_docs.py", ["RUFF"]),
    ("frontend/js/chat.js", ["ESLINT", "PRETTIER"]),
    ("frontend/tests/a.test.js", ["ESLINT", "PRETTIER"]),
    ("frontend/styles.css", ["STYLELINT", "PRETTIER"]),
    ("frontend/styles/tokens.css", ["STYLELINT", "PRETTIER"]),
    ("frontend/index.html", ["PRETTIER"]),
    ("scripts/build.mjs", ["ESLINT", "PRETTIER"]),
    ("scripts/tests/build.test.js", ["ESLINT", "PRETTIER"]),
    ("apps/quant/src/App.tsx", ["ESLINT", "PRETTIER"]),
    ("apps/quant/src/api/auth.ts", ["ESLINT", "PRETTIER"]),
    ("apps/quant/scripts/check-budget.mjs", ["ESLINT", "PRETTIER"]),
    ("apps/quant/eslint.config.js", ["ESLINT", "PRETTIER"]),
    ("apps/quant/src/styles/index.css", ["PRETTIER"]),
    (".github/workflows/ci.yml", ["PRETTIER"]),
    ("docs/API.md", []),
    ("frontend/vendor/purify.min.js", ["PRETTIER"]),  # Prettier's own ignore file passes it
    (".claude/hooks/auto-lint.py", []),
]
TOOLS = {"RUFF": "server/.venv/bin/ruff", "ESLINT": "node_modules/.bin/eslint",
         "STYLELINT": "node_modules/.bin/stylelint", "PRETTIER": "node_modules/.bin/prettier",
         "QUANT ESLINT": "apps/quant/node_modules/.bin/eslint"}
WRITING_FLAGS = {"--fix", "--write", "-w", "--fix-type", "--cache"}


@pytest.fixture
def linted_root(tmp_path: Path) -> Path:
    """A project root whose linters are stand-ins that all fail and say how they were run."""
    root = tmp_path / "project"
    for tool in TOOLS.values():
        path = root / tool
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(f'#!/bin/sh\necho "{tool} in $(basename "$PWD"): $*"\nexit 1\n', encoding="utf-8")
        path.chmod(0o755)
    return root


def edit_checks():
    return load_module(HOOKS / "_edit_checks.py", "_edit_checks")


@pytest.mark.parametrize("rel,labels", LINTED, ids=[c[0] for c in LINTED])
def test_each_path_gets_its_linters(rel: str, labels: list[str], linted_root: Path) -> None:
    checks = edit_checks().linters(rel, linted_root)
    assert [c.label for c in checks] == labels
    for check in checks:
        assert not WRITING_FLAGS & set(check.argv), f"{check.argv} can rewrite the file"
        quant_eslint = check.label == "ESLINT" and rel.startswith("apps/quant/")
        assert check.argv[0] == str(linted_root / TOOLS["QUANT ESLINT" if quant_eslint else check.label])
        assert (check.cwd / check.argv[-1]).relative_to(linted_root).as_posix() == rel
        assert check.argv[-2] == "--", "a file named like an option would be read as one"


def test_a_linter_that_is_not_installed_is_left_out(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PATH", str(tmp_path))
    assert edit_checks().linters("apps/quant/src/App.tsx", tmp_path) == []


def test_auto_lint_reports_every_failure_and_leaves_the_file(linted_root: Path) -> None:
    target = linted_root / "apps/quant/src/App.tsx"
    target.parent.mkdir(parents=True)
    target.write_text("export  const a=1", encoding="utf-8")
    result = subprocess.run(
        [sys.executable, str(HOOKS / "auto-lint.py")], cwd=linted_root, capture_output=True, text=True,
        input=json.dumps({"tool_name": "Edit", "tool_input": {"file_path": str(target)}}),
        env={"PATH": "/usr/bin:/bin", "CLAUDE_PROJECT_DIR": str(linted_root)})
    assert result.returncode == 2
    assert "[AUTO-LINT ESLINT FAILED on apps/quant/src/App.tsx]" in result.stderr
    assert "apps/quant/node_modules/.bin/eslint in quant: -- src/App.tsx" in result.stderr
    assert "[AUTO-LINT PRETTIER FAILED on apps/quant/src/App.tsx]" in result.stderr
    assert "The file was not changed" in result.stderr
    assert target.read_text(encoding="utf-8") == "export  const a=1"


@pytest.mark.skipif(not (ROOT / "node_modules/.bin/prettier").exists(), reason="npm packages not installed")
def test_auto_lint_with_the_real_prettier(tmp_path: Path) -> None:
    """The stand-ins cannot show that the real command line works."""
    (tmp_path / "node_modules/.bin").mkdir(parents=True)
    (tmp_path / "node_modules/.bin/prettier").symlink_to(ROOT / "node_modules/.bin/prettier")
    (tmp_path / "apps" / "quant").mkdir(parents=True)
    for rel in ("apps/quant/a.json", "--config=b.json"):  # the second is a file, not an option
        for text, failed in (('{"a":1}\n', True), ('{ "a": 1 }\n', False)):
            (tmp_path / rel).write_text(text, encoding="utf-8")
            report = edit_checks().failures(rel, edit_checks().linters(rel, tmp_path))
            assert ("PRETTIER FAILED" in report) is failed, report
            assert (tmp_path / rel).read_text(encoding="utf-8") == text
