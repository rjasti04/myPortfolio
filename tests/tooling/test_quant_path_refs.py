"""R11 of the Phase 6 integration spec: Quant's frontend lives in `apps/quant/`.

A guard rail, CI filter, Dependabot entry, lockfile guard, hook, agent file, rule,
script or doc that still names `quant/` as a path points at a directory that is
gone. A hook keyed on it stops guarding, a CI filter stops firing and an agent
told to read it reports it missing, all without an error. This walks those places
and fails on any line that names the old directory.

Not every `quant` is that directory. The `/quant/` address, `dist/quant/` (the
release output), `server/**/quant/`, `tests/backend/quant/`, `quant_worker` and the
`quant` schema, role and permission strings are something else and pass.

History keeps its wording: specs, intents, reviews and ADR records describe the
tree as it was when they were written.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
THIS = Path(__file__).resolve()

# Folders walked whole, and root files read one by one.
WALKED = (".github", ".claude", ".agents", "scripts", "docs", "shared", "deploy", "tests/tooling",
          "frontend/tests", "ai_prompts", "apps")
# Quant itself: its own files name its own folders (`src/`, `public/`), not the old directory.
OWN_DIR = "apps/quant/"
ROOT_FILES = ("AGENTS.md", "REVIEW.md", "README.md", "package.json", ".prettierignore", ".antigravityignore",
              ".gitignore", ".dockerignore", ".containerignore", ".ignore", ".gitleaks.toml")
# Records of what was decided or found at the time, not instructions about today's tree.
HISTORY = (".claude/specs/", ".claude/intents/", ".claude/reviews/", "docs/review/", "docs/ADR.md")
# Made by an install or a build, never edited.
SKIPPED_DIRS = {"node_modules", "dist", ".venv", "__pycache__", "playwright-report", "test-results"}
BINARY_SUFFIXES = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".svg", ".woff", ".woff2", ".ttf", ".otf",
                   ".pdf", ".zip", ".gz", ".pyc", ".mp4", ".webm"}

# Each form a path to Quant's old directory takes.
OLD_DIR_FORMS = (
    # `quant/...` at the start of a path: not `apps/quant/`, `/quant/`, `dist/quant/`,
    # `services/quant/`, `.quant/`, `x-quant/`, nor a child drawn in a tree (`├── quant/`).
    re.compile(r"(?<![\w./-])(?<!── )quant/"),
    # `./quant` (but not `../quant`, a relative path from a sibling in apps/).
    re.compile(r"(?<![\w.])\./quant(?![\w-])"),
    # npm's prefix, spelled any way npm takes it.
    re.compile(r"--prefix(?:=|\s+)(?:\./)?quant(?![\w-])"),
    # A shell that moves into it.
    re.compile(r"(?<![\w-])cd\s+(?:\./)?quant(?![\w-])"),
    # A GitHub Actions step's directory.
    re.compile(r"working-directory:\s*['\"]?(?:\./)?quant(?![\w-])"),
    # A Dependabot entry.
    re.compile(r"(?<![\w-])directory:\s*['\"]?/quant(?![\w-])"),
    # A shell join onto a directory variable, `$ROOT/quant/`, `${PROJECT_DIR}/quant` or
    # `$root/quant`. Not onto an address (`$SITE_URL/quant/`, `${base}/quant`), where
    # `/quant/` is the URL; `$DATABASE` is not an address.
    re.compile(r"\$\{?(?!(?:[A-Z0-9_]*_)?(?:URL|ORIGIN|HOST|BASE)(?![A-Z0-9_]))[A-Z_][A-Z0-9_]*\}?/quant(?![\w-])"),
    re.compile(r"\$\{?(?!(?:[a-z0-9_]*_)?(?:url|origin|host|base)(?![a-z0-9_]))[a-z_][a-z0-9_]*\}?/quant(?![\w-])"),
    # A GitHub Actions expression joined onto it, `${{ github.workspace }}/quant`.
    re.compile(r"\}\}\s*/quant(?![\w-])"),
    # A comma join, `join(ROOT, "quant")`, but not `join(ROOT, "apps", "quant")`.
    re.compile(r"join\((?![^)]*(['\"])apps\1\s*,\s*['\"]quant['\"])[^)]*,\s*(['\"])quant\2"),
)
# A pathlib join, `ROOT / "quant"`. Checked apart, so `ROOT / "apps" / "quant"` passes.
PATHLIB_JOIN = re.compile(r"/\s*(['\"])quant\1")
APPS_BEFORE = re.compile(r"(['\"])apps\1\s*$")
# Naming the move itself, "`quant/` → `apps/quant/`", is not a stale path.
THE_MOVE = re.compile(r"`?quant/`?\s*(?:→|->|to)\s*`?apps/quant/")


def names_old_dir(line: str) -> bool:
    """True when a line names Quant's frontend directory as it was before `apps/quant/`."""
    line = THE_MOVE.sub("", line)
    if any(form.search(line) for form in OLD_DIR_FORMS):
        return True
    return any(not APPS_BEFORE.search(line[:join.start()]) for join in PATHLIB_JOIN.finditer(line))


def walked_files():
    for rel in ROOT_FILES:
        path = ROOT / rel
        if path.is_file():
            yield path
    for folder in WALKED:
        base = ROOT / folder
        if not base.is_dir():
            continue
        for path in sorted(base.rglob("*")):
            rel = path.relative_to(ROOT).as_posix()
            if (not path.is_file() or path.resolve() == THIS or SKIPPED_DIRS & set(path.parts)
                    or path.suffix.lower() in BINARY_SUFFIXES or rel.startswith(HISTORY)
                    or rel.startswith(OWN_DIR)):
                continue
            yield path


def read_text(path: Path) -> str | None:
    data = path.read_bytes()
    if b"\0" in data:
        return None
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return None


def test_nothing_names_quants_old_directory():
    hits = []
    for path in walked_files():
        text = read_text(path)
        if text is None:
            continue
        for number, line in enumerate(text.splitlines(), 1):
            if names_old_dir(line):
                hits.append(f"{path.relative_to(ROOT).as_posix()}:{number}: {line.strip()[:160]}")
    assert not hits, "Quant's frontend is apps/quant/, but these still name quant/:\n" + "\n".join(hits)


def test_the_old_directory_is_gone():
    assert not (ROOT / "quant").exists(), "quant/ is back beside apps/quant/: two copies of Quant's frontend."


def test_the_walk_reaches_the_files_that_matter():
    """A walk that silently read nothing would pass the check above."""
    seen = {path.relative_to(ROOT).as_posix() for path in walked_files()}
    for rel in ("AGENTS.md", ".github/workflows/ci.yml", ".claude/hooks/readonly-bash.py", ".claude/settings.json",
                ".agents/hooks/pre_tool_guard.py", "scripts/serve.py", "docs/QUANT_FRONTEND.md",
                "tests/tooling/test_readonly_bash_guard.py", "apps/admin/tests/unit/boundaries.test.ts"):
        assert rel in seen, rel
    assert not any(rel.startswith(HISTORY) for rel in seen)
    assert "tests/tooling/test_quant_path_refs.py" not in seen
    assert not any(rel.startswith(OWN_DIR) for rel in seen)


FLAGGED = [
    "npm --prefix quant run build",
    "npm --prefix=quant test",
    "npm --prefix ./quant run check:budget",
    "npm --prefix quant/ run check:boundaries",
    "Quant's frontend is in `quant/`.",
    "quant/src/App.tsx",
    '"quant/package-lock.json",',
    "  - 'quant/**'",
    "!quant/dist",
    "cd ./quant && npm ci",
    "      working-directory: quant",
    "      working-directory: ./quant",
    "    directory: /quant",
    '    directory: "/quant"',
    'QUANT_DIST_DIR = ROOT / "quant" / "dist"',
    "cwd=root / 'quant'",
    'QUANT_LSP="$PROJECT_DIR/quant/node_modules/.bin/tsc"',
    "test -f ${CLAUDE_PROJECT_DIR}/quant/package.json",
    '"$ROOT/quant"',
    "cd quant && npm test -- -u",
    "find . -path ./quant -prune",
    "Move `quant/` to `apps/quant/`, and `quant/src/x.ts` with it.",
    "cd ${{ github.workspace }}/quant",
    'test -d "$root/quant"',
    "cp -a ${release}/quant/dist out/",
    "$DATABASE/quant/",
    "$CODEBASE/quant/src",
    'join(ROOT, "quant")',
    "path.join(repoRoot, 'quant', 'src')",
]

PASSES = [
    "https://rjasti.com/quant/",
    "/quant/",
    "Location: /quant/?tab=risk",
    "apps/quant/src",
    "npm --prefix apps/quant run build",
    "npm --prefix=apps/quant test",
    "      working-directory: apps/quant",
    "    directory: /apps/quant",
    'QUANT_DIST_DIR = ROOT / "apps" / "quant" / "dist"',
    'ROOT / "apps/quant"',
    "$PROJECT_DIR/apps/quant/node_modules",
    "server/services/quant/x.py",
    "server/models/quant/_base.py",
    "tests/backend/quant/test_x.py",
    "server/quant_worker/guard.py",
    "quant_worker",
    'schema="quant"',
    '__table_args__ = {"schema": "quant"}',
    "INSERT INTO quant.deployments (id) VALUES ($1)",
    "dist/quant/",
    "../quant/src/api",
    "require_permission(Permission.QUANT)",
    "the quant worker",
    'curl -sS "$SITE_URL/quant/"',
    "fetch(`${API_BASE}/quant/deployments`)",
    "│   │   ├── quant/               # ParamsFormFields, UniversePicker",
    "| 6 Integration | Cutovers, `quant/` → `apps/quant/` |",
    "- Whether to move `quant/` to `apps/quant/`: decided 2026-12-24, it moves.",
    "cd apps/quant && npm test",
    "cd ${{ github.workspace }}/apps/quant",
    '"$root/apps/quant"',
    'curl "${base}/quant/"',
    'fetch(`${origin}/quant/api`)',
    'fetch(`${api_url}/quant/x`)',
    'join(ROOT, "apps", "quant")',
    "path.join(repoRoot, 'apps', 'quant', 'src')",
    "${{ env.SITE_URL }}/apps/quant",
]


@pytest.mark.parametrize("line", FLAGGED)
def test_the_matcher_flags_the_old_directory(line):
    assert names_old_dir(line)


@pytest.mark.parametrize("line", PASSES)
def test_the_matcher_passes_what_is_not_the_old_directory(line):
    assert not names_old_dir(line)
