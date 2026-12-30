"""The patch guard (scripts/pr_autopilot/guard.py).

An agent's patch reaches a branch only through this check, run in the agent
job and again, authoritatively, in the publish job. These cases pin what no
configuration can relax: forbidden paths, path escapes, symlinks, submodules,
binaries, deleted tests, and any added line that turns CI green by not
checking. Spec R9.
"""

from __future__ import annotations

import importlib.util
import subprocess

import pytest
from autopilot_support import ROOT
from pr_autopilot import config
from pr_autopilot.decide import glob_match
from pr_autopilot.gitops import staged_view
from pr_autopilot.guard import check_patch, check_with_config, glob_to_regex, parse_patch, unquote

CFG = config.load(ROOT / ".github" / "pr-autopilot.json")


def diff(path: str, added: list[str], removed: list[str] | None = None, *, header: str = "") -> str:
    body = [f"-{line}" for line in removed or []] + [f"+{line}" for line in added]
    return (f"diff --git a/{path} b/{path}\n{header}index 1111111..2222222 100644\n--- a/{path}\n+++ b/{path}\n"
            f"@@ -1,{len(removed or [])} +1,{len(added)} @@\n" + "\n".join(body) + "\n")


def remediate(text: str):
    return check_with_config(text, CFG, "remediate")


def test_a_plain_fix_passes():
    result = remediate(diff("server/services/chat.py", ["    return a * b"], ["    return a + b"]))
    assert result.ok, result.violations
    assert result.files == ["server/services/chat.py"]


@pytest.mark.parametrize("path", [
    ".github/workflows/ci.yml", ".github/pr-autopilot.json", "scripts/pr_autopilot/decide.py", "AGENTS.md",
    ".claude/settings.json", ".claude/hooks/workflow-gate.py", "package-lock.json", "server/requirements.txt",
    "server/alembic/versions/0042_x.py", ".gitleaks.toml", "scripts/check_docs.py", "ruff.toml", ".eslintrc.json",
])
def test_forbidden_paths_are_refused(path):
    result = remediate(diff(path, ["x = 1"]))
    assert not result.ok
    assert any("forbidden path" in v for v in result.violations)


@pytest.mark.parametrize("line, reason", [
    ("@pytest.mark.skip(reason='later')", "Python test"),
    ("    pytest.skip('flaky')", "Python test"),
    ("it.only('renders', () => {})", "JavaScript test"),
    ("test.skip('renders', () => {})", "JavaScript test"),
    ("import os  # noqa: F401", "lint or type"),
    ("// eslint-disable-next-line no-unused-vars", "lint or type"),
    ("x: int = 'a'  # type: ignore", "lint or type"),
    ("subprocess.call(cmd, shell=True)  # nosec", "security"),
    ("token = 'abc'  # gitleaks:allow", "security"),
    ("    continue-on-error: true", "gate"),
    ("npm test || true", "gate"),
    ("if x:  # pragma: no cover", "gate"),
])
def test_suppressions_are_refused_in_remediation(line, reason):
    result = remediate(diff("server/services/chat.py", [line]))
    assert not result.ok
    assert any(reason in v for v in result.violations), result.violations


def test_moving_an_existing_suppression_is_not_adding_one():
    result = remediate(diff("server/a.py", ["import os  # noqa: F401", "x = 2"], ["import os  # noqa: F401", "x = 1"]))
    assert result.ok, result.violations


def test_suppressions_are_flagged_not_refused_in_development():
    result = check_with_config(diff("server/services/chat.py", ["@pytest.mark.skip(reason='needs a db')"]), CFG, "develop")
    assert result.ok
    assert result.flags and "Python test" in result.flags[0]


def test_deleting_a_test_is_refused_in_remediation():
    patch = ("diff --git a/tests/backend/test_chat.py b/tests/backend/test_chat.py\ndeleted file mode 100644\n"
             "index 1111111..0000000\n--- a/tests/backend/test_chat.py\n+++ /dev/null\n@@ -1 +0,0 @@\n-def test_x(): pass\n")
    result = remediate(patch)
    assert any("may not delete a test" in v for v in result.violations)


def test_symlink_submodule_and_binary_are_refused():
    symlink = "diff --git a/link b/link\nnew file mode 120000\nindex 0000000..1111111\n--- /dev/null\n+++ b/link\n@@ -0,0 +1 @@\n+/etc/passwd\n"
    submodule = "diff --git a/vendor/x b/vendor/x\nnew file mode 160000\nindex 0000000..1111111\n--- /dev/null\n+++ b/vendor/x\n@@ -0,0 +1 @@\n+Subproject commit 1111111\n"
    binary = "diff --git a/img.png b/img.png\nindex 1111111..2222222 100644\nGIT binary patch\nliteral 3\nKcmZQz0000\n"
    assert any("symbolic link" in v for v in remediate(symlink).violations)
    assert any("submodule" in v for v in remediate(submodule).violations)
    assert any("binary" in v for v in remediate(binary).violations)


@pytest.mark.parametrize("path", ["../outside.py", "server/../../etc/x", ".git/hooks/pre-commit", "server/.git/config"])
def test_path_escapes_are_refused(path):
    result = check_patch(diff(path, ["x"]), mode="develop", forbidden=[], max_bytes=10**6, max_files=10)
    assert any("unsafe path" in v for v in result.violations)


def test_size_file_count_and_empty_limits():
    many = "".join(diff(f"server/f{i}.py", ["x = 1"]) for i in range(5))
    assert any("5 files" in v for v in check_patch(many, mode="develop", forbidden=[], max_bytes=10**6, max_files=4).violations)
    assert any("bytes" in v for v in check_patch(many, mode="develop", forbidden=[], max_bytes=100, max_files=10).violations)
    assert check_patch("", mode="develop", forbidden=[], max_bytes=100, max_files=10).violations == ["the patch is empty"]


def test_rename_checks_both_paths():
    patch = ("diff --git a/server/a.py b/.github/workflows/a.yml\nsimilarity index 100%\n"
             "rename from server/a.py\nrename to .github/workflows/a.yml\n")
    [entry] = parse_patch(patch)
    assert (entry.old_path, entry.new_path) == ("server/a.py", ".github/workflows/a.yml")
    assert not remediate(patch).ok


@pytest.mark.parametrize("pattern, path, matches", [
    ("server/alembic/**", "server/alembic/versions/x.py", True),
    ("server/requirements*", "server/requirements-dev.txt", True),
    ("scripts/check_*.py", "scripts/sub/check_x.py", False),
    (".github/**", ".github/workflows/ci.yml", True),
    ("**/secrets.py", "server/config/secrets.py", True),
    ("deploy/", "deploy/apache/site.conf", True),
    ("AGENTS.md", "docs/AGENTS.md", False),
])
def test_glob_semantics(pattern, path, matches):
    assert (glob_to_regex(pattern).fullmatch(path) is not None) is matches


# ─── Patches git reads differently from a naive parser (security review H1) ──


def traditional(path: str, added: list[str], context: list[str] | None = None) -> str:
    """A unified diff without a `diff --git` header, which `git apply` also accepts."""
    ctx = context or []
    old = f"-1,{len(ctx)}" if ctx else "-0,0"
    src = f"a/{path}" if ctx else "/dev/null"
    return (f"--- {src}\n+++ b/{path}\n@@ {old} +1,{len(ctx) + len(added)} @@\n"
            + "".join(f" {line}\n" for line in ctx) + "".join(f"+{line}\n" for line in added))


def test_a_patch_with_only_traditional_headers_is_refused():
    result = remediate(traditional(".gitleaks.toml", ["[allowlist]"]))
    assert not result.ok and "before its first `diff --git` header" in result.violations[0]


def test_a_traditional_header_after_a_git_hunk_is_refused():
    text = diff("server/services/chat.py", ["    return a * b"], ["    return a + b"]) + traditional(".gitleaks.toml", ["x"])
    result = remediate(text)
    assert not result.ok and any("unexpected line after a hunk" in v for v in result.violations)


def test_hunks_are_read_for_their_counted_lines():
    # "--- old" here is a removed line whose text starts with "-- ", not a header.
    result = remediate(diff("server/services/chat.py", ["-- new"], ["-- old"]))
    assert result.ok, result.violations
    [patch] = parse_patch(diff("server/services/chat.py", ["-- new"], ["-- old"]))
    assert patch.removed == ["-- old"] and patch.added == ["-- new"]


@pytest.mark.parametrize("separator", ["\x0c", "\x0b", "\x1c", "\x85", "\u2028"])
def test_a_line_separator_does_not_hide_a_suppression(separator):
    result = remediate(diff("server/services/chat.py", [f"x = f(){separator}# noqa"]))
    assert any("suppresses a lint" in v for v in result.violations)


def test_a_quoted_rename_target_is_unquoted_before_matching():
    text = ('diff --git a/notes.json "b/.github/pr-autopilot.json"\nsimilarity index 100%\n'
            'rename from notes.json\nrename to ".github/pr-autopilot.json"\n')
    result = remediate(text)
    assert any(v.startswith(".github/pr-autopilot.json: forbidden") for v in result.violations)


def test_unquote_reads_git_c_quoting():
    assert unquote('"caf\\303\\251 \\"x\\"\\t"') == 'café "x"\t'
    assert unquote("plain/path.py") == "plain/path.py"


def _git(cwd, *args, stdin: str | None = None) -> str:
    env = {"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t",
           "GIT_CONFIG_NOSYSTEM": "1", "HOME": str(cwd), "PATH": "/usr/bin:/bin"}
    proc = subprocess.run(["git", *args], cwd=cwd, env=env, input=stdin, capture_output=True, text=True, check=True)
    return proc.stdout


def test_the_authoritative_check_reads_gits_staged_view(tmp_path):
    """Whatever the text parser makes of a patch, publish guards what git staged."""
    _git(tmp_path, "init", "-q")
    (tmp_path / "server").mkdir()
    (tmp_path / "server" / "app.py").write_text("x = 1\n")
    (tmp_path / ".gitleaks.toml").write_text('title = "x"\n')
    _git(tmp_path, "add", "-A")
    _git(tmp_path, "commit", "-q", "-m", "seed")
    text = (diff("server/app.py", ["x = 2"], ["x = 1"])
            + traditional(".gitleaks.toml", ["[allowlist]"], context=['title = "x"']))
    _git(tmp_path, "apply", "--index", "-", stdin=text)  # git accepts the mixed patch
    canonical, staged = staged_view(tmp_path)
    assert {(s.path, s.status) for s in staged} == {("server/app.py", "M"), (".gitleaks.toml", "M")}
    result = check_with_config(canonical, CFG, "remediate", staged)
    assert any(v.startswith(".gitleaks.toml: forbidden") for v in result.violations)


def test_the_staged_view_reports_modes_and_binaries(tmp_path):
    _git(tmp_path, "init", "-q")
    (tmp_path / "keep.txt").write_text("k\n")
    _git(tmp_path, "add", "-A")
    _git(tmp_path, "commit", "-q", "-m", "seed")
    (tmp_path / "server").mkdir()
    (tmp_path / "server" / "link").symlink_to("../keep.txt")
    (tmp_path / "server" / "blob.bin").write_bytes(b"\x00\x01\x02binary")
    _git(tmp_path, "add", "-A")
    canonical, staged = staged_view(tmp_path)
    result = check_with_config(canonical, CFG, "remediate", staged)
    assert any("symbolic links" in v for v in result.violations)
    assert any("binary changes" in v for v in result.violations)


@pytest.mark.parametrize("path", [
    ".npmrc", "frontend/.npmrc", "sitecustomize.py", "usercustomize.py", ".coveragerc", "server/.coveragerc",
    ".gitattributes", "CLAUDE.md", "server/CLAUDE.md", "CLAUDE.local.md", "AGENTS.md", "frontend/AGENTS.md",
    ".mcp.json", "server/ruff.toml", "pyproject.toml", "frontend/.eslintrc.json", "tests/backend/conftest.py",
    ".ignore", "server/routes/.ignore", "frontend/js/.rgignore",
])
def test_files_tools_load_by_convention_are_gated(path):
    """Config a tool picks up without being named can disable a gate or steer a later agent.

    Forbidden to both agents, except `conftest.py`, which development may need
    for new fixtures; there it is approval-required, so a human reviews it.
    """
    for mode in ("remediate",) if path.endswith("conftest.py") else ("remediate", "develop"):
        result = check_with_config(diff(path, ["x"]), CFG, mode)
        assert any(v.startswith(f"{path}: forbidden") for v in result.violations), (mode, result.violations)
    assert any(glob_to_regex(p).fullmatch(path) for p in CFG.merge["approval_required_paths"])


def load_risk_paths():
    spec = importlib.util.spec_from_file_location("_risk_paths", ROOT / ".claude/hooks/_risk_paths.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def security_sensitive_files() -> list[str]:
    """Every tracked file the hooks call security-sensitive, a new file in each listed
    folder, and every page that declares a CSP."""
    risk = load_risk_paths()
    tracked = subprocess.run(["git", "ls-files", "-z"], cwd=ROOT, capture_output=True, text=True,
                             check=True).stdout.split("\0")
    files = {p for p in tracked if p and risk.is_security_sensitive(p)}
    files |= {f"{entry}new/file.py" for entry in risk.SECURITY_SENSITIVE if entry.endswith("/")}
    files |= {p for p in tracked if risk.may_carry_policy(p)
              and risk.csp_policy((ROOT / p).read_text(encoding="utf-8"))}
    return sorted(files)


@pytest.mark.parametrize("path", ["REVIEW.md", ".ignore"])
def test_review_policy_and_search_ignore_need_the_owners_approval(path):
    """What a reviewer looks for, and what an agent's search leaves out
    (2026-11-12-agent-config-modernization R38). An agent may not touch either: it would be
    choosing the rules its own patch is judged by."""
    assert (ROOT / path).is_file()
    assert any(glob_match(path, p) for p in CFG.merge["approval_required_paths"])
    for mode, forbidden in CFG.guard["forbidden_paths"].items():
        assert any(glob_match(path, p) for p in forbidden), mode


def test_every_security_sensitive_path_needs_the_owners_approval():
    """The hooks ask for a security review of these; Autopilot must not merge one alone
    (2026-11-12-agent-config-modernization R28)."""
    files = security_sensitive_files()
    assert {"server/auth/dependencies.py", "frontend/index.html", "apps/quant/index.html",
            "frontend/privacy.html", "apps/admin/index.html", "apps/shelf/cron.html"} <= set(files), "the lists were not read"
    unguarded = [f for f in files if not any(glob_match(f, p) for p in CFG.merge["approval_required_paths"])]
    assert not unguarded, f"approval_required_paths in .github/pr-autopilot.json misses {unguarded}"
