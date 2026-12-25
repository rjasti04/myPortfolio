"""What to check in a file an agent just edited, for both tools.

auto-lint.py (Claude Code) and .agents/hooks/post_tool_lint.py (Antigravity) run
what `linters` returns, so one edit gets one answer whichever tool made it. They
used to hold a list each: neither knew TypeScript or CSS, and only one of them
linted an `.mjs` file. scripts/check_agent_config.py fails when either stops
importing this module.

Every linter here only reports. None is given a flag that writes: a file that
changes under an agent between two edits breaks the second one.

The path follows a `--`, so a file named like an option is still read as a file.

A linter that is not installed is left out rather than reported. CI runs all of
them, and a hook that complains about the machine is not about the edit.
"""

from __future__ import annotations

import fnmatch
import shutil
import subprocess
from pathlib import Path
from typing import NamedTuple

# Files whose edit can break a figure CI recomputes. scripts/check_csp_hashes.py
# reads the first list.
CSP_COVERED = ["frontend/index.html"]

# Every file scripts/check_docs.py reads, kept identical to the case list in
# verify-docs.sh. tests/tooling/test_edit_hooks.py derives that set from
# check_docs.py's own tables and fails when a file is missing here: README.md
# was, and its drift surfaced only in CI. A package-lock.json mostly changes
# through `npm install`, which names no target, so CI stays its backstop.
DOCS_COVERED = [
    "docs/*.md",
    "AGENTS.md",
    "README.md",
    "package-lock.json",
    ".claude/rules/*.md",
    "frontend/styles.css",
    "frontend/index.html",
    "frontend/js/*.js",
    "frontend/js/*/*.js",
    "frontend/tests/*.test.js",
    "scripts/tests/*.test.js",
    "apps/quant/package-lock.json",
    "apps/quant/src/pages/DeploymentWorkspacePage.tsx",
    "apps/quant/src/pages/ValidationPage.tsx",
    "apps/quant/src/pages/RiskPage.tsx",
    "apps/quant/src/components/charts/QuantCharts.tsx",
]

PYTHON_DIRS = ("server/", "tests/", "scripts/")
# `npm run format:check` covers these; .prettierignore takes some files back out,
# and Prettier passes a file it ignores.
PRETTIER_SUFFIXES = (".html", ".css", ".js", ".mjs", ".ts", ".tsx", ".json", ".yml", ".yaml")
VENDORED = "frontend/vendor/"


class Check(NamedTuple):
    label: str
    argv: list[str]
    cwd: Path


def covered(paths: set[str], patterns: list[str]) -> bool:
    return any(fnmatch.fnmatch(p, pat) for p in paths for pat in patterns)


def _tool(root: Path, local: str) -> str | None:
    """The repository's own copy of a tool, else the one on PATH.

    The local one first: a global ESLint of another major version cannot read this
    repository's configuration.
    """
    path = root / local
    return str(path) if path.exists() else shutil.which(path.name)


def linters(rel: str, root: Path) -> list[Check]:
    """The checks for one repository-relative path, in the order to run them."""
    suffix = Path(rel).suffix
    found: list[tuple[str, str | None, list[str], Path]] = []
    if suffix == ".py" and rel.startswith(PYTHON_DIRS):
        found.append(("RUFF", _tool(root, "server/.venv/bin/ruff"), ["check", "--", rel], root))
    if (rel.startswith("frontend/") and suffix == ".js" and not rel.startswith(VENDORED)) or (
            rel.startswith("scripts/") and suffix in (".js", ".mjs")):
        found.append(("ESLINT", _tool(root, "node_modules/.bin/eslint"), ["--", rel], root))
    if rel.startswith("apps/quant/") and suffix in (".ts", ".tsx", ".js", ".mjs"):
        # Quant's configuration needs Quant's own ESLint, run from its folder.
        # There is no fallback: the root's is an older major version.
        eslint = root / "apps/quant/node_modules/.bin/eslint"
        found.append(("ESLINT", str(eslint) if eslint.exists() else None,
                      ["--", rel.removeprefix("apps/quant/")], root / "apps/quant"))
    if rel.startswith("frontend/") and suffix == ".css":
        found.append(("STYLELINT", _tool(root, "node_modules/.bin/stylelint"), ["--", rel], root))
    if suffix in PRETTIER_SUFFIXES:
        found.append(("PRETTIER", _tool(root, "node_modules/.bin/prettier"), ["--check", "--", rel], root))
    return [Check(label, [tool, *args], cwd) for label, tool, args, cwd in found if tool]


def failures(rel: str, checks: list[Check]) -> str:
    """Runs the checks; the output of each that failed under a heading, "" when none did."""
    report = []
    for check in checks:
        res = subprocess.run(check.argv, cwd=check.cwd, capture_output=True, text=True)
        if res.returncode == 0:
            continue
        report.append(f"\n[AUTO-LINT {check.label} FAILED on {rel}]\n{res.stdout}{res.stderr}")
        if check.label == "PRETTIER":
            report.append(f"The file was not changed. When you have finished editing it: npx prettier --write {rel}\n")
    return "".join(report)
