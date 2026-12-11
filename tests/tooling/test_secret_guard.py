"""`protect-secrets.py` must stop a credential being written, and nothing else.

The guards in `.claude/hooks/` had always stopped an agent *reading* `.env`. This
one covers the other direction: a key the agent was handed - pasted into a prompt,
echoed by a tool, copied out of a log - written into a tracked file. The cases are
split the way `test_bash_write_guard.py` splits its own: what must be refused, and
what must stay out of the way, because a tripwire that fires on a test fixture or
on a regex that merely *describes* a key gets switched off.

Every credential-shaped value below is assembled at run time. This file sits in an
exempt directory, but a literal would still be a finding for any scanner that does
not read `.gitleaks.toml`, and for GitHub's push protection.
"""

from __future__ import annotations

import importlib.util
import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
GUARD = ROOT / ".claude/hooks/protect-secrets.py"
PATTERNS = ROOT / ".claude/hooks/_secret_patterns.py"

BODY = "Q7RBLMSZVTN3KWDX"  # sixteen characters of an access key id's alphabet

# (case id, the rule that must be named, a value of that shape)
TOKENS = [
    ("aws-long-term", "AWS access key id", "AK" + "IA" + BODY),
    ("aws-temporary", "AWS access key id", "AS" + "IA" + BODY),
    ("pem-rsa", "private key block", "-----BEGIN " + "RSA PRIVATE KEY-----"),
    ("pem-pkcs8", "private key block", "-----BEGIN " + "PRIVATE KEY-----"),
    ("pem-openssh", "private key block", "-----BEGIN " + "OPENSSH PRIVATE KEY-----"),
    ("github-classic", "GitHub token", "gh" + "p_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"),
    ("github-fine-grained", "GitHub token", "github" + "_pat_" + "11ABCDEFG0" + "x" * 50),
    ("slack-bot", "Slack token", "xo" + "xb-" + "123456789012-abcdefghijkl"),
    ("anthropic", "Anthropic API key", "sk-" + "ant-" + "api03-" + "A" * 24),
    ("bedrock", "Bedrock API key", "AB" + "SK" + "QmVkcm9ja0FQSUtleS1leGFtcGxl"),
    ("alpaca-key-id", "Alpaca API key id", "P" + "K" + "TESTFAKE" + "0123456789"),
    ("rapidapi", "RapidAPI key",
     "0123456789" + "msh" + "0123456789abcde" + "p1" + "abcdef012345" + "jsn" + "0123456789ab"),
    ("nasdaq-assignment", "worker API key assignment",
     "NASDAQ_DATA_LINK_API_KEY=" + "Fake0Key1For2Tests3Only"),
    ("alpaca-secret-assignment", "worker API key assignment",
     'QUANT_ALPACA_SECRET_KEY: "' + "Fake0Secret1For2Tests3Only4abcdef" + '"'),
    ("jsearch-assignment", "worker API key assignment",
     "HUNTER_JOB_SEARCH_API_KEY = '" + "a1b2c3d4e5f6a7b8c9d0" + "'"),
    # Security review: the forms the first rule missed. Each token starts at the
    # name, where the match (and so the masked prefix) starts: the text before it
    # - `os.environ["`, `monkeypatch.setenv("`, `{"` - is not part of it.
    ("environ-item-assignment", "worker API key assignment",
     'QUANT_ALPACA_SECRET_KEY"] = "' + "Fake0Secret1For2Tests3" + '"'),
    ("setenv-call", "worker API key assignment",
     'QUANT_ALPACA_KEY_ID", "' + "Fake0KeyId1For2Tests3" + '"'),
    ("annotated-config-field", "worker API key assignment",
     'alpaca_secret_key: str = "' + "Fake0Secret1For2Tests3" + '"'),
    ("alpaca-header", "worker API key assignment",
     'APCA-API-SECRET-KEY": "' + "Fake0Secret1For2Tests3" + '"'),
]
AWS = TOKENS[0][2]


def load_patterns():
    spec = importlib.util.spec_from_file_location("_secret_patterns", PATTERNS)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def run(tool_input: dict, guard: Path = GUARD, root: Path = ROOT,
        tool: str = "Write") -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(guard)],
        input=json.dumps({"tool_name": tool, "tool_input": tool_input}),
        cwd=root, capture_output=True, text=True,
        env={"PATH": "/usr/bin:/bin:/usr/local/bin", "CLAUDE_PROJECT_DIR": str(root)},
    )


def write(path: str, content: str) -> subprocess.CompletedProcess[str]:
    return run({"file_path": path, "content": content})


# --- what must be refused ------------------------------------------------------


@pytest.mark.parametrize("case,rule,token", TOKENS, ids=[t[0] for t in TOKENS])
def test_write_of_a_credential_is_blocked(case: str, rule: str, token: str) -> None:
    result = write(str(ROOT / "server/config/example.py"), f'import os\n\nKEY = "{token}"\n')
    assert result.returncode == 2, f"{case}: expected a block, got {result.returncode}"
    assert rule in result.stderr, f"{case}: the rule is not named"
    assert "server/config/example.py" in result.stderr
    assert "line 3" in result.stderr


@pytest.mark.parametrize("case,rule,token", TOKENS, ids=[t[0] for t in TOKENS])
def test_the_message_never_repeats_the_credential(case: str, rule: str, token: str) -> None:
    """stderr goes back into the transcript; echoing the value would disclose it twice."""
    result = write(str(ROOT / "docs/NOTES.md"), f"the key is {token}\n")
    assert result.returncode == 2
    assert token not in result.stderr
    assert token[:4] + "…" in result.stderr


def test_edit_replacement_text_is_checked() -> None:
    result = run({"file_path": str(ROOT / "server/main.py"),
                  "old_string": 'KEY = os.environ["KEY"]', "new_string": f'KEY = "{AWS}"'},
                 tool="Edit")
    assert result.returncode == 2
    assert "AWS access key id" in result.stderr


def test_every_edit_in_a_batch_is_checked() -> None:
    result = run({"file_path": str(ROOT / "server/main.py"),
                  "edits": [{"old_string": "a", "new_string": "b"},
                            {"old_string": "c", "new_string": f"token = '{AWS}'"}]},
                 tool="Edit")
    assert result.returncode == 2


# Weekly audit 20261122-S3: an Edit's new_string was scanned alone, so a key
# could be assembled from a prefix already in the file and a body added later.
def _project_with(tmp_path: Path, rel: str, text: str) -> Path:
    target = tmp_path / rel
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(text, encoding="utf-8")
    return target


def test_a_key_split_across_the_file_and_an_edit_is_refused(tmp_path: Path) -> None:
    target = _project_with(tmp_path, "server/settings_extra.py", 'KEY = "AK' + 'IA"  # filled in later\n')
    result = run({"file_path": str(target), "old_string": '"  # filled in later',
                  "new_string": BODY + '"'}, root=tmp_path, tool="Edit")
    assert result.returncode == 2, result.stderr
    assert "AWS access key id" in result.stderr
    assert "of the file after this edit" in result.stderr
    assert BODY not in result.stderr


def test_a_deletion_that_joins_a_key_is_refused(tmp_path: Path) -> None:
    target = _project_with(tmp_path, "docs/NOTES.md", "AK" + "IA" + "<gap>" + BODY + "\n")
    result = run({"file_path": str(target), "old_string": "<gap>", "new_string": ""},
                 root=tmp_path, tool="Edit")
    assert result.returncode == 2, result.stderr


def test_a_multiedit_that_assembles_a_key_is_refused(tmp_path: Path) -> None:
    target = _project_with(tmp_path, "server/x.py", "A = 'one'\nB = 'two'\n")
    result = run({"file_path": str(target), "edits": [
        {"old_string": "'one'", "new_string": "'AK" + "IA"},
        {"old_string": "\nB = 'two'", "new_string": BODY + "'"},
    ]}, root=tmp_path, tool="MultiEdit")
    assert result.returncode == 2, result.stderr


def test_replacing_one_key_with_another_of_the_same_rule_is_refused(tmp_path: Path) -> None:
    """Security review of S3: the masked value is only the vendor prefix, so
    comparing by it let a swapped key of the same rule through."""
    other = "AK" + "IA" + "ZZZZ" + BODY[4:]
    target = _project_with(tmp_path, "docs/OLD.md", f"legacy {AWS}\\n")
    result = run({"file_path": str(target), "old_string": AWS, "new_string": other},
                 root=tmp_path, tool="Edit")
    assert result.returncode == 2, result.stderr
    assert other not in result.stderr


def test_a_second_key_on_a_line_that_has_one_is_refused(tmp_path: Path) -> None:
    other = "AK" + "IA" + "ZZZZ" + BODY[4:]
    target = _project_with(tmp_path, "docs/OLD.md", f"legacy {AWS} AK" + "IA tail\\n")
    result = run({"file_path": str(target), "old_string": " tail", "new_string": other[4:]},
                 root=tmp_path, tool="Edit")
    assert result.returncode == 2, result.stderr


def test_an_unrelated_edit_to_a_file_already_holding_a_finding_passes(tmp_path: Path) -> None:
    """Only what the edit adds counts; an existing finding is CI's to report,
    or no edit to that file could ever land, including the one removing it."""
    target = _project_with(tmp_path, "docs/OLD.md", f"legacy {AWS}\ntitle\n")
    result = run({"file_path": str(target), "old_string": "title", "new_string": "Title"},
                 root=tmp_path, tool="Edit")
    assert result.returncode == 0, result.stderr
    removal = run({"file_path": str(target), "old_string": f"legacy {AWS}\n", "new_string": ""},
                  root=tmp_path, tool="Edit")
    assert removal.returncode == 0, removal.stderr


def test_a_path_relative_to_the_project_is_resolved() -> None:
    assert write("server/config/example.py", f"KEY = '{AWS}'\n").returncode == 2


def test_more_than_one_finding_is_counted_not_listed() -> None:
    result = write(str(ROOT / "README.md"), f"{AWS}\n{TOKENS[7][2]}\n")
    assert result.returncode == 2
    assert "and 1 more" in result.stderr


def test_guard_refuses_when_its_patterns_are_missing(tmp_path: Path) -> None:
    """Only exit 2 blocks. Without the pattern module the guard cannot check, and
    a traceback would exit 1 and let the write through."""
    lone = tmp_path / "protect-secrets.py"
    shutil.copy(GUARD, lone)
    result = run({"file_path": str(tmp_path / "x.py"), "content": "x = 1\n"}, guard=lone, root=tmp_path)
    assert result.returncode == 2
    assert "refusing" in result.stderr


# --- what must stay out of the way ---------------------------------------------


EXEMPT = ["tests/backend/test_x.py", "tests/tooling/test_x.py",
          "frontend/tests/x.test.js", "scripts/tests/x.test.js"]


@pytest.mark.parametrize("path", EXEMPT)
def test_test_directories_may_carry_fakes(path: str) -> None:
    result = write(str(ROOT / path), f"FAKE = '{AWS}'\n")
    assert result.returncode == 0, result.stderr.strip()


MARKERS = ["  <!-- gitleaks:allow -->", "  # gitleaks:allow", "  // nosec", "  # noqa"]


@pytest.mark.parametrize("marker", MARKERS)
def test_an_inline_marker_exempts_nothing(marker: str) -> None:
    """A path is the only exemption. An agent holding a value it believes fake
    could otherwise append a comment and wave it through this guard and CI's scan
    together, which runs with --ignore-gitleaks-allow for the same reason."""
    result = write(str(ROOT / "docs/SECURITY.md"), f"Example id: {AWS}{marker}\n")
    assert result.returncode == 2


def test_the_refusal_does_not_teach_a_way_round() -> None:
    result = write(str(ROOT / "server/main.py"), f"KEY = '{AWS}'\n")
    assert result.returncode == 2
    assert "gitleaks:allow" not in result.stderr
    assert "tests/" in result.stderr, "the one legitimate home for a fake is not named"


def test_a_notebook_cell_is_checked() -> None:
    """scripts/*.ipynb are tracked, and NotebookEdit names its text `new_source`."""
    result = run({"notebook_path": str(ROOT / "scripts/kafka-poc.ipynb"),
                  "new_source": f"producer = connect(key='{AWS}')"}, tool="NotebookEdit")
    assert result.returncode == 2
    assert "scripts/kafka-poc.ipynb" in result.stderr


HARMLESS = [
    ("ordinary source", "import os\n\nKEY = os.environ['AWS_ACCESS_KEY_ID']\n"),
    ("a prefix on its own", "Access key ids start with AKIA or ASIA.\n"),
    ("a regex that describes the shape", "AWS = re.compile(r'AKIA[0-9A-Z]{16}')\n"),
    ("the shape inside a longer run", f"blob = 'X{AWS}X'\n"),
    ("a short token-like word", "ghp_short and xoxb-1 and sk-ant-x\n"),
    ("a public key block", "-----BEGIN PUBLIC KEY-----\n"),
    ("a certificate", "-----BEGIN CERTIFICATE-----\n"),
    ("an empty worker key", "NASDAQ_DATA_LINK_API_KEY=\n"),
    ("placeholder worker keys", "QUANT_ALPACA_KEY_ID=<paper key id>\nQUANT_ALPACA_SECRET_KEY=changeme\n"),
    ("a word-only placeholder", "NASDAQ_DATA_LINK_API_KEY=your-nasdaq-data-link-api-key\n"),
    ("the settings read of a key",
     'HUNTER_JOB_SEARCH_API_KEY = SecretStr(_env_text("HUNTER_JOB_SEARCH_API_KEY"))\n'),
    ("an Alpaca-shaped id inside a longer run", "blob = 'X" + "P" + "K" + "TESTFAKE0123456789X'\n"),
    # The worker's own code names every key and assigns none (quant_worker/).
    ("the config fields",
     "    alpaca_key_id: Optional[str] = field(default=None, repr=False)\n"
     "    alpaca_secret_key: Optional[str] = field(default=None, repr=False)\n"),
    ("the config read", '        alpaca_secret_key=_text(environ, "QUANT_ALPACA_SECRET_KEY"),\n'),
    ("the header names", 'KEY_ID_HEADER = "APCA-API-KEY-ID"\nSECRET_KEY_HEADER = "APCA-API-SECRET-KEY"\n'),
    ("keys passed on", "broker = alpaca.AlpacaPaperBroker(cfg.alpaca_key_id, cfg.alpaca_secret_key)\n"),
    ("an empty environ item", 'os.environ["QUANT_ALPACA_SECRET_KEY"] = ""\n'),
]


@pytest.mark.parametrize("label,content", HARMLESS, ids=[c[0] for c in HARMLESS])
def test_harmless_content_is_allowed(label: str, content: str) -> None:
    result = write(str(ROOT / "server/config/example.py"), content)
    assert result.returncode == 0, f"{label}: blocked, stderr={result.stderr.strip()}"


def test_a_file_outside_the_repository_is_not_this_guards_business(tmp_path: Path) -> None:
    assert write(str(tmp_path / "scratch.txt"), f"{AWS}\n").returncode == 0


def test_guard_ignores_malformed_payload() -> None:
    result = subprocess.run([sys.executable, str(GUARD)], input="not json",
                            cwd=ROOT, capture_output=True, text=True)
    assert result.returncode == 0


def test_a_call_with_no_new_text_passes() -> None:
    assert run({"file_path": str(ROOT / "server/main.py")}).returncode == 0
    assert run({"content": AWS}).returncode == 0  # no path: nothing to place it in


# --- the shared pattern module --------------------------------------------------


def test_every_pattern_has_a_case_above() -> None:
    """A rule added to the module without a case here is a rule nobody has run."""
    assert {rule for rule, _ in load_patterns().PATTERNS} == {rule for _, rule, _ in TOKENS}


def test_scan_reports_rule_line_and_a_masked_value() -> None:
    hits = load_patterns().scan(f"first line\nkey = {AWS}\n")
    assert hits == [("AWS access key id", 2, "AKIA…")]


def test_exempt_paths_are_the_three_test_roots_only() -> None:
    patterns = load_patterns()
    for path in EXEMPT:
        assert patterns.is_exempt_path(path)
    for path in ("server/tests_helper.py", "docs/TESTING.md", "frontend/js/tests.js", "tests.py"):
        assert not patterns.is_exempt_path(path)


def test_guard_is_executable_and_registered() -> None:
    """settings.json runs the path directly, so the mode bit is part of the wiring."""
    assert GUARD.stat().st_mode & 0o111
    settings = json.loads((ROOT / ".claude/settings.json").read_text(encoding="utf-8"))
    for matcher in ("Write|Edit", "NotebookEdit"):
        groups = [g for g in settings["hooks"]["PreToolUse"] if g.get("matcher") == matcher]
        assert any("protect-secrets.py" in h["command"] for g in groups for h in g["hooks"]), matcher
