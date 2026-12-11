""".claude/hooks/auto-lint.py lints with the project's own linters first.

A global ESLint on PATH can be a different major version from the one
package.json pins (ESLint 10 against the pinned 8 in this container), and then the
hook and `npm run lint` disagree about the same file. `resolve_tool` therefore
takes node_modules/.bin/eslint and server/.venv/bin/ruff before PATH.
"""

from __future__ import annotations

import importlib.util
import os
import stat
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("auto_lint", ROOT / ".claude/hooks/auto-lint.py")
auto_lint = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(auto_lint)

TOOLS = [("eslint", "node_modules/.bin/eslint"), ("ruff", "server/.venv/bin/ruff")]


def _stub(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    path.chmod(path.stat().st_mode | stat.S_IXUSR)
    return path


@pytest.mark.parametrize("name,local_rel", TOOLS)
def test_project_copy_wins_over_path(name: str, local_rel: str, tmp_path: Path,
                                     monkeypatch: pytest.MonkeyPatch) -> None:
    root = tmp_path / "repo"
    local = _stub(root / local_rel)
    _stub(tmp_path / "bin" / name)
    monkeypatch.setenv("PATH", str(tmp_path / "bin"))
    assert auto_lint.resolve_tool(name, root, local_rel) == str(local)


@pytest.mark.parametrize("name,local_rel", TOOLS)
def test_path_copy_is_the_fallback(name: str, local_rel: str, tmp_path: Path,
                                   monkeypatch: pytest.MonkeyPatch) -> None:
    on_path = _stub(tmp_path / "bin" / name)
    monkeypatch.setenv("PATH", str(tmp_path / "bin"))
    assert auto_lint.resolve_tool(name, tmp_path / "repo", local_rel) == str(on_path)


@pytest.mark.parametrize("name,local_rel", TOOLS)
def test_no_linter_anywhere_is_none(name: str, local_rel: str, tmp_path: Path,
                                    monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PATH", str(tmp_path / "empty"))
    assert auto_lint.resolve_tool(name, tmp_path / "repo", local_rel) is None


def test_a_non_executable_local_file_is_skipped(tmp_path: Path,
                                                monkeypatch: pytest.MonkeyPatch) -> None:
    root = tmp_path / "repo"
    local = root / "node_modules/.bin/eslint"
    local.parent.mkdir(parents=True)
    local.write_text("not a program", encoding="utf-8")
    local.chmod(0o644)
    on_path = _stub(tmp_path / "bin" / "eslint")
    monkeypatch.setenv("PATH", str(tmp_path / "bin"))
    if os.access(local, os.X_OK):  # running as root ignores the mode bits
        pytest.skip("this user can execute any file")
    assert auto_lint.resolve_tool("eslint", root, "node_modules/.bin/eslint") == str(on_path)


# R34 (D11): the hook lints what CI lints, read from package.json, not a second list.
@pytest.mark.parametrize("rel,linter", [
    ("server/routes/x.py", "ruff"),
    ("tests/tooling/x.py", "ruff"),
    ("scripts/optimize_images.py", None),
    (".claude/hooks/x.py", None),
    ("frontend/main.js", "eslint"),
    ("frontend/js/quant/dom.js", "eslint"),
    ("extension/hunter/background.js", "eslint"),
    ("scripts/build.mjs", "eslint"),
    ("scripts/tests/build.test.js", "eslint"),
    ("frontend/js/vendor/x.js", None),
    ("frontend/vendor/purify.min.js", None),
    ("frontend/styles.css", "stylelint"),
    ("frontend/quant.css", "stylelint"),
    ("frontend/styles/tokens.css", "stylelint"),
    ("docs/x.css", None),
    ("README.md", None),
])
def test_each_file_gets_the_linter_ci_runs_on_it(rel: str, linter: str | None) -> None:
    found = auto_lint.linter_for(rel, ROOT)
    assert (found[0] if found else None) == linter


@pytest.mark.parametrize("pattern,rel,matches", [
    ("frontend/*.js", "frontend/a.js", True),
    ("frontend/*.js", "frontend/js/a.js", False),
    ("frontend/**/*.css", "frontend/a.css", True),
    ("frontend/**/*.css", "frontend/x/y/a.css", True),
    ("frontend/**/*.css", "docs/a.css", False),
])
def test_star_stays_in_its_segment(pattern: str, rel: str, matches: bool) -> None:
    assert auto_lint.glob_matches(pattern, rel) is matches


def test_no_package_json_means_no_node_linter(tmp_path: Path) -> None:
    assert auto_lint.linter_for("frontend/main.js", tmp_path) is None
    assert auto_lint.linter_for("server/a.py", tmp_path) == ("ruff", "server/.venv/bin/ruff")
