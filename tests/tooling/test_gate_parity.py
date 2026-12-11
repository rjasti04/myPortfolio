"""The script gates CI runs, the verifier runs and the testing skill lists stay one set.

AGENTS.md promises that a green local run means a green pipeline, and the
verifier is what decides "done". Both break quietly when CI gains a script gate
that neither `.claude/agents/verifier.md` nor `.claude/skills/testing/SKILL.md`
mentions: generate_resume.py --check and check_backdrop_traces.py ran in CI for
months while the verifier never ran either. The verifier is also read-only, so
every script it is told to run has to be one readonly-bash.py lets through, or
the instruction is one it cannot follow.

The two worker-grant checks are the deliberate exception. They need a live
PostgreSQL with migrations applied, the read-only guard refuses them, and the
verifier reports them as not run; the testing skill still lists them.
"""

from __future__ import annotations

import importlib.util
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CI = ROOT / ".github/workflows/ci.yml"
VERIFIER = ROOT / ".claude/agents/verifier.md"
TESTING = ROOT / ".claude/skills/testing/SKILL.md"
GUARD = ROOT / ".claude/hooks/readonly-bash.py"

SCRIPT = re.compile(r"\bpython3? (scripts/[A-Za-z0-9_]+\.py)")
NEEDS_POSTGRES = {"scripts/check_hunter_worker_grants.py", "scripts/check_quant_worker_grants.py"}


def ci_scripts() -> set[str]:
    """Scripts a workflow step runs; a mention in a YAML comment does not count."""
    lines = (line for line in CI.read_text().splitlines() if not line.lstrip().startswith("#"))
    return {m.group(1) for line in lines for m in SCRIPT.finditer(line)}


def run_blocks(path: Path) -> str:
    """The fenced bash blocks of a markdown file: what it tells an agent to run."""
    return "\n".join(re.findall(r"```bash\n(.*?)```", path.read_text(), re.DOTALL))


def verifier_scripts() -> set[str]:
    return {m.group(1) for m in SCRIPT.finditer(run_blocks(VERIFIER))}


def load_guard():
    spec = importlib.util.spec_from_file_location("readonly_bash", GUARD)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_ci_runs_the_script_gates_this_file_expects():
    # A guard against the parser, not the policy: if the regex stopped matching
    # CI's `run:` lines, every comparison below would pass on an empty set.
    found = ci_scripts()
    assert {"scripts/check_agent_config.py", "scripts/check_docs.py"} <= found
    assert NEEDS_POSTGRES <= found


def test_the_verifier_runs_every_ci_script_gate_it_can():
    missing = ci_scripts() - NEEDS_POSTGRES - verifier_scripts()
    assert not missing, f"CI runs these and verifier.md's gate blocks do not: {sorted(missing)}"


def test_the_testing_skill_lists_every_ci_script_gate():
    text = TESTING.read_text()
    missing = {s for s in ci_scripts() if s not in text}
    assert not missing, f"CI runs these and testing/SKILL.md never names them: {sorted(missing)}"


def test_the_verifier_says_why_the_grant_checks_are_not_run():
    text = VERIFIER.read_text()
    for script in NEEDS_POSTGRES:
        assert script in text, f"verifier.md should name {script} and report it as not run"
    assert "not run" in text


def test_every_script_the_verifier_runs_is_allowed_by_the_read_only_guard():
    allowed = load_guard().PY_SCRIPTS
    refused = verifier_scripts() - allowed
    assert not refused, f"verifier.md runs these and readonly-bash.py refuses them: {sorted(refused)}"


def test_the_grant_checks_stay_off_the_read_only_guard():
    allowed = load_guard().PY_SCRIPTS
    assert not (NEEDS_POSTGRES & allowed), "a grant check writes to the database it checks"
