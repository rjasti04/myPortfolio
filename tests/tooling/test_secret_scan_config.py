"""CI's `secret-scan` job and `.gitleaks.toml` keep their shape, and the tree stays clean.

The job is four lines of YAML that are easy to weaken without anyone noticing: an
`@latest` instead of a version, a dropped `--redact` on a public repository, an
allowlist path widened until it exempts real configuration. The static cases
below hold those lines and always run.

gitleaks and actionlint are Go binaries, not Python dependencies, so the cases
that run them are skipped where neither `GITLEAKS_BIN`/`ACTIONLINT_BIN` nor PATH
finds one - the backend job in CI among them, where the `secret-scan` and
`workflow-lint` jobs are the runs that count. Locally, and for a read-only agent
that may run `pytest` but not an arbitrary binary, they are how the same checks
are run:

    GITLEAKS_BIN=/path/to/gitleaks PYTHONPATH=. pytest tests/tooling/test_secret_scan_config.py -rs

The planted credential is assembled at run time, as in test_secret_guard.py.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tomllib
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
CONFIG = ROOT / ".gitleaks.toml"
WORKFLOW = ROOT / ".github/workflows/ci.yml"

# An access key id and a secret key of the shapes gitleaks' AWS rules match.
PLANTED_ID = "AK" + "IA" + "QX7RBLMSZVTN3KWD"
PLANTED_SECRET = "wJalrXUtnFEMI/K7MDENG/" + "bPxRfiCYzT3qkLmN9v"


def binary(env_name: str, name: str) -> str:
    found = os.environ.get(env_name) or shutil.which(name)
    if not found:
        pytest.skip(f"no {name} binary: set {env_name} or put {name} on PATH")
    return found


def job_block() -> str:
    """The `secret-scan` job's text, up to the next job."""
    text = WORKFLOW.read_text(encoding="utf-8")
    match = re.search(r"^  secret-scan:\n(.*?)(?=^  [A-Za-z0-9_-]+:\n|\Z)", text, re.M | re.S)
    assert match, "ci.yml has no secret-scan job"
    return match.group(1)


def allowlist_paths() -> list[re.Pattern[str]]:
    data = tomllib.loads(CONFIG.read_text(encoding="utf-8"))
    return [re.compile(p) for entry in data["allowlists"] for p in entry.get("paths", [])]


# --- the configuration -----------------------------------------------------------


# The rules this config adds to gitleaks' defaults, and the name each one has in
# .claude/hooks/_secret_patterns.py: the CI scan and the write guards catch the
# same worker keys (2026-12-11-claude-setup-audit-fixes R4).
EXTRA_RULES = {
    "alpaca-api-key-id": "Alpaca API key id",
    "rapidapi-key": "RapidAPI key",
    "worker-api-key-assignment": "worker API key assignment",
}

# A value of each shape, assembled at run time like PLANTED_ID.
PLANTED_WORKER_KEYS = [
    ("alpaca-api-key-id", 'ALPACA_ID = "' + "P" + "K" + "TESTFAKE" + "0123456789" + '"'),
    ("rapidapi-key", 'KEY = "' + "0123456789" + "msh" + "0123456789abcde" + "p1"
     + "abcdef012345" + "jsn" + "0123456789ab" + '"'),
    ("worker-api-key-assignment", "NASDAQ_DATA_LINK_API_KEY=" + "Fake0Key1For2Tests3Only"),
    # Security review: an environ item, a typed config field and Alpaca's header.
    ("worker-api-key-assignment", 'os.environ["QUANT_ALPACA_SECRET_KEY"] = "' + "Fake0Secret1For2Tests3" + '"'),
    ("worker-api-key-assignment", 'alpaca_secret_key: str = "' + "Fake0Secret1For2Tests3" + '"'),
    ("worker-api-key-assignment", '{"APCA-API-SECRET-KEY": "' + "Fake0Secret1For2Tests3" + '"}'),
]
PLANTED_IDS = [f"{rule_id}-{i}" for i, (rule_id, _line) in enumerate(PLANTED_WORKER_KEYS)]


def test_config_extends_the_default_rules() -> None:
    """Without `useDefault` a config file *replaces* gitleaks' rules with its own,
    and the three it adds would then be the whole scan."""
    data = tomllib.loads(CONFIG.read_text(encoding="utf-8"))
    assert data["extend"]["useDefault"] is True
    assert {rule["id"] for rule in data.get("rules", [])} == set(EXTRA_RULES)
    assert allowlist_paths(), "the allowlist is empty; the baseline fixtures would fail the job"


def test_the_extra_rules_match_the_write_guards() -> None:
    import importlib.util
    spec = importlib.util.spec_from_file_location(
        "_secret_patterns", ROOT / ".claude/hooks/_secret_patterns.py")
    patterns = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(patterns)
    names = {name for name, _ in patterns.PATTERNS}
    assert set(EXTRA_RULES.values()) <= names
    for rule_id, value in PLANTED_WORKER_KEYS:
        found = {rule for rule, _, _ in patterns.scan(value)}
        assert EXTRA_RULES[rule_id] in found, f"the write guards miss {rule_id}"


EXEMPT = [
    "tests/backend/hunter_helpers.py",
    "tests/tooling/test_secret_guard.py",
    "frontend/tests/auth-reset-password.test.js",
    "scripts/tests/build.test.js",
    "scripts/rabbitmq-commands.md",
    "server/services/hunter/question_catalog.json",
    ".claude/specs/2026-10-03-hunter.catalog.json",
    "node_modules/some-package/index.js",
    "server/.venv/lib/python3.11/site-packages/x.py",
    "dist/assets/app.js",
]

SCANNED = [
    "server/main.py",
    "server/config/settings.py",
    "server/services/hunter/job_search_api.py",
    "server/services/hunter/portal_vendors.py",
    "frontend/js/chat.js",
    "frontend/js/latests.js",
    "docs/SECURITY.md",
    "README.md",
    ".env.example",
    ".github/workflows/deploy.yml",
    "scripts/kafka-commands.md",
    "scripts/seed_mock_data.py",
    ".claude/specs/2026-11-12-agent-config-modernization.md",
    ".claude/specs/routine/20261109/x.catalog.json",
    ".claude/settings.json",
    # Anchored at the root: the same directory names deeper in the tree are scanned.
    "server/tests/fixtures/settings.py",
    "extension/hunter/dist/background.js",
    "frontend/node_modules/x/index.js",
    "docs/scripts/rabbitmq-commands.md",
]


@pytest.mark.parametrize("path", EXEMPT)
def test_allowlist_covers_the_fixtures_it_names(path: str) -> None:
    assert any(p.search(path) for p in allowlist_paths()), f"{path} would be scanned"


@pytest.mark.parametrize("path", SCANNED)
def test_allowlist_exempts_nothing_else(path: str) -> None:
    """A path is the bluntest exemption there is: it covers every future line in
    the file. None of them may reach source, configuration or documentation."""
    matched = [p.pattern for p in allowlist_paths() if p.search(path)]
    assert not matched, f"{path} is exempted by {matched}"


# --- the job -------------------------------------------------------------------------


def test_job_scans_the_pull_requests_commits_not_only_the_tree() -> None:
    """Weekly audit 20261122-S2: a key added in one PR commit and deleted in a
    later one passed `gitleaks dir`, yet stayed in the public history."""
    job = job_block()
    assert "fetch-depth: 0" in job
    assert "gitleaks\" dir ." in job, "the tree scan stays"
    commits = re.search(r"gitleaks\" git \. (.+)", job)
    assert commits, "no commit-range scan"
    flags = commits.group(1)
    assert '--log-opts="${BASE_SHA}..${HEAD_SHA}"' in flags
    for flag in ("--config .gitleaks.toml", "--redact", "--ignore-gitleaks-allow"):
        assert flag in flags, flag
    assert "BASE_SHA: ${{ github.event.pull_request.base.sha }}" in job
    assert "HEAD_SHA: ${{ github.event.pull_request.head.sha }}" in job
    assert "${{ github.event.pull_request" not in job.split("run: |")[-1], "SHAs go through env, not the script"


def test_job_runs_on_pull_requests_only() -> None:
    """Not on deploy.yml's `workflow_call`: a scan after the merge cannot un-publish
    a credential, and the deploy would wait on a module proxy for nothing."""
    assert "if: github.event_name == 'pull_request'" in job_block()


def test_job_pins_gitleaks_to_an_exact_version() -> None:
    block = job_block()
    assert re.search(r"GITLEAKS_VERSION: \d+\.\d+\.\d+\n", block)
    assert 'go install "github.com/zricethezav/gitleaks/v8@v${GITLEAKS_VERSION}"' in block
    assert "@latest" not in block


def test_job_redacts_findings_and_keeps_no_token() -> None:
    """The log of a public repository is public, so a finding's value stays out of
    it, and the checkout leaves no credential in .git/config."""
    block = job_block()
    scan = next(line for line in block.splitlines() if "gitleaks\" dir" in line)
    assert "--redact" in scan
    assert "--config .gitleaks.toml" in scan
    assert "persist-credentials: false" in block


def test_job_ignores_inline_allow_comments() -> None:
    """With `gitleaks:allow` honoured, any one line can wave itself through, and an
    agent told its write was refused has every reason to try. A reviewed exception
    is a fingerprint in .gitleaksignore or a path in .gitleaks.toml."""
    scan = next(line for line in job_block().splitlines() if "gitleaks\" dir" in line)
    assert "--ignore-gitleaks-allow" in scan


# --- the scanner, where one is installed ----------------------------------------------


def export_tree(destination: Path) -> None:
    """What CI's checkout holds: tracked files plus new ones, nothing ignored."""
    listed = subprocess.run(
        ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
        cwd=ROOT, capture_output=True, check=True,
    ).stdout.decode("utf-8").split("\0")
    for rel in filter(None, listed):
        source = ROOT / rel
        if not source.is_symlink() and not source.is_file():
            continue  # deleted in the working tree
        target = destination / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, target, follow_symlinks=False)


def scan(gitleaks: str, tree: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [gitleaks, "dir", ".", "--config", ".gitleaks.toml", "--no-banner", "--redact",
         "--ignore-gitleaks-allow"],
        cwd=tree, capture_output=True, text=True,
    )


def test_the_tree_is_clean_under_the_config(tmp_path: Path) -> None:
    gitleaks = binary("GITLEAKS_BIN", "gitleaks")
    export_tree(tmp_path)
    result = scan(gitleaks, tmp_path)
    assert result.returncode == 0, result.stdout + result.stderr


def test_a_planted_credential_fails_the_scan_without_being_printed(tmp_path: Path) -> None:
    gitleaks = binary("GITLEAKS_BIN", "gitleaks")
    shutil.copy2(CONFIG, tmp_path / ".gitleaks.toml")
    planted = tmp_path / "server" / "config"
    planted.mkdir(parents=True)
    (planted / "leak.py").write_text(
        f'aws_access_key_id = "{PLANTED_ID}"\naws_secret_access_key = "{PLANTED_SECRET}"\n',
        encoding="utf-8",
    )
    result = scan(gitleaks, tmp_path)
    assert result.returncode == 1, result.stdout + result.stderr
    assert PLANTED_ID not in result.stdout + result.stderr
    assert PLANTED_SECRET not in result.stdout + result.stderr


@pytest.mark.parametrize("rule_id,line", PLANTED_WORKER_KEYS, ids=PLANTED_IDS)
def test_a_planted_worker_key_fails_the_scan(rule_id: str, line: str, tmp_path: Path) -> None:
    gitleaks = binary("GITLEAKS_BIN", "gitleaks")
    shutil.copy2(CONFIG, tmp_path / ".gitleaks.toml")
    planted = tmp_path / "server" / "quant_worker"
    planted.mkdir(parents=True)
    (planted / "leak.py").write_text(line + "\n", encoding="utf-8")
    report = tmp_path.parent / f"{tmp_path.name}-report.json"
    result = subprocess.run(
        [gitleaks, "dir", ".", "--config", ".gitleaks.toml", "--no-banner", "--redact",
         "--ignore-gitleaks-allow", "--report-format", "json", "--report-path", str(report)],
        cwd=tmp_path, capture_output=True, text=True,
    )
    assert result.returncode == 1, result.stdout + result.stderr
    findings = json.loads(report.read_text(encoding="utf-8"))
    assert rule_id in {f["RuleID"] for f in findings}


def test_placeholder_worker_keys_pass_the_scan(tmp_path: Path) -> None:
    gitleaks = binary("GITLEAKS_BIN", "gitleaks")
    shutil.copy2(CONFIG, tmp_path / ".gitleaks.toml")
    (tmp_path / "worker.env.example").write_text(
        "NASDAQ_DATA_LINK_API_KEY=<key>\nQUANT_ALPACA_KEY_ID=<paper key id>\n"
        "QUANT_ALPACA_SECRET_KEY=changeme\nHUNTER_JOB_SEARCH_API_KEY=\n",
        encoding="utf-8",
    )
    assert scan(gitleaks, tmp_path).returncode == 0


def test_an_inline_allow_comment_does_not_clear_a_finding(tmp_path: Path) -> None:
    gitleaks = binary("GITLEAKS_BIN", "gitleaks")
    shutil.copy2(CONFIG, tmp_path / ".gitleaks.toml")
    (tmp_path / "settings.py").write_text(
        f'aws_access_key_id = "{PLANTED_ID}"  # gitleaks:allow\n'
        f'aws_secret_access_key = "{PLANTED_SECRET}"  # gitleaks:allow\n',
        encoding="utf-8",
    )
    assert scan(gitleaks, tmp_path).returncode == 1


def test_the_same_credential_under_tests_is_allowlisted(tmp_path: Path) -> None:
    gitleaks = binary("GITLEAKS_BIN", "gitleaks")
    shutil.copy2(CONFIG, tmp_path / ".gitleaks.toml")
    fixtures = tmp_path / "tests" / "backend"
    fixtures.mkdir(parents=True)
    (fixtures / "fixture.py").write_text(
        f'aws_access_key_id = "{PLANTED_ID}"\naws_secret_access_key = "{PLANTED_SECRET}"\n',
        encoding="utf-8",
    )
    assert scan(gitleaks, tmp_path).returncode == 0


def test_workflows_pass_actionlint() -> None:
    actionlint = binary("ACTIONLINT_BIN", "actionlint")
    result = subprocess.run([actionlint, "-no-color"], cwd=ROOT, capture_output=True, text=True)
    assert result.returncode == 0, result.stdout + result.stderr
