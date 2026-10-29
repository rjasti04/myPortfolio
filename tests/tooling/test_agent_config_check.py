""".claude/rules/ is config the validator must accept, not config it must reject.

check_agent_config.py listed `.claude/rules` as a prohibited path before the
directory existed; the path-scoped navigation tables landed later and CI has
failed on every commit since. These tests pin both directions so the two cannot
drift apart again: the real repository has to pass, and a rules file that would
silently stop loading has to fail.

The same file now also owns the ECC boundary. ECC installs skill directories flat
into .claude/skills/, next to the project's own, and ships 24 hooks this repo runs
none of - so the only thing separating a deliberate three-skill integration from a
292-skill one is check_vendored_ecc. These cases pin that too: an unlisted skill, a
vendored file that lost its provenance marker, an install-state with nothing left to
uninstall, and a hook that did not come from .claude/hooks/ are each an error.
"""

from __future__ import annotations

import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys

import pytest

ROOT = Path(__file__).resolve().parents[2]
CHECKER = ROOT / "scripts/check_agent_config.py"

RULE_FILE = "---\npaths:\n  - docs/**\n---\n\n# body\n"


def load_checker():
    spec = importlib.util.spec_from_file_location("check_agent_config", CHECKER)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def checker(monkeypatch, tmp_path):
    """The validator against a throwaway ROOT, so a case can shape the tree."""
    module = load_checker()
    monkeypatch.setattr(module, "ROOT", tmp_path)
    return module


def rules_dir(tmp_path: Path) -> Path:
    d = tmp_path / ".claude" / "rules"
    d.mkdir(parents=True)
    return d


def write_skill(tmp_path: Path, name: str, origin: str | None) -> None:
    """A minimal SKILL.md, with or without the marker the installer writes."""
    d = tmp_path / ".claude" / "skills" / name
    d.mkdir(parents=True, exist_ok=True)
    marker = f"metadata:\n  origin: {origin}\n" if origin else ""
    d.joinpath("SKILL.md").write_text(
        f"---\nname: {name}\ndescription: x\n{marker}---\n\n# body\n",
        encoding="utf-8",
    )


def write_install_state(tmp_path: Path) -> None:
    d = tmp_path / ".claude" / "ecc"
    d.mkdir(parents=True, exist_ok=True)
    d.joinpath("install-state.json").write_text("{}", encoding="utf-8")


def test_repository_passes_its_own_validator():
    errors = []
    module = load_checker()
    for name in ["check_entrypoint", "check_skills", "check_agents", "check_settings",
                 "check_readonly_guard", "check_workflow_gate", "check_model_pin",
                 "check_tier_skills", "check_mirror_drift", "check_antigravity_config",
                 "check_templates",
                 "check_rules", "check_plugins", "check_prohibited_config", "check_vendored_ecc"]:
        getattr(module, name)(errors)
    assert errors == []


def test_rules_directory_is_not_prohibited(checker, tmp_path):
    rules_dir(tmp_path)
    errors = []
    checker.check_prohibited_config(errors)
    assert errors == []


@pytest.mark.parametrize("name", [".claudeignore", ".claude/commands",
                                  ".claude/adrs", ".claude/memory"])
def test_prohibited_paths_still_rejected(checker, tmp_path, name):
    (tmp_path / name).mkdir(parents=True)
    errors = []
    checker.check_prohibited_config(errors)
    assert len(errors) == 1 and name.split("/")[-1] in errors[0]


def test_missing_rules_file_is_an_error(checker, tmp_path):
    d = rules_dir(tmp_path)
    for name in ("navigation.md", "reference-docs.md", "database.md", "hunter-worker.md",
                 "design-system.md", "orchestration.md"):
        d.joinpath(name).write_text(RULE_FILE, encoding="utf-8")
    errors = []
    checker.check_rules(errors)
    assert len(errors) == 1 and "python-async.md" in errors[0]


def test_rules_file_without_paths_frontmatter_is_an_error(checker, tmp_path):
    d = rules_dir(tmp_path)
    d.joinpath("navigation.md").write_text("# no frontmatter\n", encoding="utf-8")
    for name in ("reference-docs.md", "database.md", "hunter-worker.md", "python-async.md",
                 "design-system.md", "orchestration.md"):
        d.joinpath(name).write_text(RULE_FILE, encoding="utf-8")
    errors = []
    checker.check_rules(errors)
    assert len(errors) == 1 and "paths" in errors[0]


def test_well_formed_rules_pass(checker, tmp_path):
    d = rules_dir(tmp_path)
    for name in ("navigation.md", "reference-docs.md", "database.md", "hunter-worker.md", "python-async.md",
                 "design-system.md", "orchestration.md"):
        d.joinpath(name).write_text(RULE_FILE, encoding="utf-8")
    errors = []
    checker.check_rules(errors)
    assert errors == []


def test_unlisted_skill_directory_is_rejected(checker, tmp_path):
    """The 293rd skill has to announce itself. `--profile` installs are how it arrives."""
    for name in checker.PROJECT_SKILLS:
        write_skill(tmp_path, name, None)
    for name in checker.VENDORED_ECC_SKILLS:
        write_skill(tmp_path, name, "ECC")
    write_install_state(tmp_path)
    write_skill(tmp_path, "tdd-workflow", "ECC")

    errors = []
    checker.check_vendored_ecc(errors)
    assert len(errors) == 1 and "tdd-workflow" in errors[0]


def test_vendored_skill_without_origin_marker_is_rejected(checker, tmp_path):
    """A lost marker means the file was hand-edited, which breaks the upgrade path."""
    for name in checker.PROJECT_SKILLS:
        write_skill(tmp_path, name, None)
    for name in checker.VENDORED_ECC_SKILLS:
        write_skill(tmp_path, name, "ECC")
    write_skill(tmp_path, checker.VENDORED_ECC_SKILLS[0], None)
    write_install_state(tmp_path)

    errors = []
    checker.check_vendored_ecc(errors)
    assert len(errors) == 1 and "origin: ECC" in errors[0]


def test_install_state_without_vendored_skills_is_rejected(checker, tmp_path):
    """Deleting the skills by hand leaves ECC state that nothing will ever collect."""
    for name in checker.PROJECT_SKILLS:
        write_skill(tmp_path, name, None)
    write_install_state(tmp_path)

    errors = []
    checker.check_vendored_ecc(errors)
    assert len(errors) == 1 and "install-state.json" in errors[0]


def test_hook_outside_project_hooks_directory_is_rejected(checker, tmp_path):
    """ECC's hooks are inline `node -e` commands under otherwise valid event names."""
    for name in checker.PROJECT_SKILLS:
        write_skill(tmp_path, name, None)
    settings = tmp_path / ".claude" / "settings.json"
    settings.parent.mkdir(parents=True, exist_ok=True)
    settings.write_text(
        '{"hooks": {"PreToolUse": [{"matcher": "Bash", "hooks": '
        '[{"type": "command", "command": "node -e \\"require(\'ecc\')\\""}]}]}}',
        encoding="utf-8",
    )

    errors = []
    checker.check_vendored_ecc(errors)
    assert len(errors) == 1 and ".claude/hooks/" in errors[0]


# --- settings.json invariants ---------------------------------------------
#
# These three came out of docs/review/claude-setup.md. Each replaces a rule that
# was previously either prose or a coincidence, and each fails loudly rather than
# letting the configuration drift quietly.


def write_settings(tmp_path: Path, payload: dict) -> None:
    settings = tmp_path / ".claude" / "settings.json"
    settings.parent.mkdir(parents=True, exist_ok=True)
    settings.write_text(json.dumps(payload), encoding="utf-8")


SECRET = "." + "env"  # spelled out so this file is not itself a tripwire


@pytest.mark.parametrize("pattern", [
    f"Read(**/{SECRET}.*)",
    f"Edit(**/{SECRET}.*)",
    f"Read(./{SECRET}.example)",
    f"Read({SECRET}.*)",
])
def test_deny_rule_covering_the_example_file_is_rejected(checker, tmp_path, pattern):
    """`**/` is not a literal path segment, which fnmatch alone got wrong.

    .env.example is tracked and is the documented variable reference. A glob that
    swallows it makes the one file an agent is supposed to read unreadable, and
    Read also governs Edit and Write, so the block is total.
    """
    (tmp_path / f"{SECRET}.example").write_text("X=1\n", encoding="utf-8")
    write_settings(tmp_path, {"permissions": {"deny": [pattern]}})

    errors = []
    checker.check_settings(errors)
    assert any(".example" in e for e in errors), errors


def test_negation_after_the_rule_carves_the_example_back_out(checker, tmp_path):
    """A `!` rule is a gitignore negation against the rules listed before it."""
    (tmp_path / f"{SECRET}.example").write_text("X=1\n", encoding="utf-8")
    write_settings(tmp_path, {"permissions": {"deny": [
        f"Read(**/{SECRET})", f"Read(**/{SECRET}.*)", f"Read(!**/{SECRET}.example)",
        f"Edit(**/{SECRET})", f"Edit(**/{SECRET}.*)", f"Edit(!**/{SECRET}.example)",
    ]}})

    errors = []
    checker.check_settings(errors)
    assert not [e for e in errors if ".example" in e], errors


def test_negation_listed_first_carves_nothing_out(checker, tmp_path):
    """Order matters: a `!` rule only affects the rules above it."""
    (tmp_path / f"{SECRET}.example").write_text("X=1\n", encoding="utf-8")
    write_settings(tmp_path, {"permissions": {"deny": [
        f"Read(!**/{SECRET}.example)", f"Read(**/{SECRET}.*)",
    ]}})

    errors = []
    checker.check_settings(errors)
    assert any(".example" in e for e in errors), errors


def test_deprecated_attribution_key_is_rejected(checker, tmp_path):
    """ECC's installer writes this key back; its return must not be silent."""
    write_settings(tmp_path, {"includeCoAuthoredBy": False, "permissions": {"deny": []}})

    errors = []
    checker.check_settings(errors)
    assert any("includeCoAuthoredBy" in e for e in errors), errors


@pytest.mark.parametrize("event", [
    "Setup", "PostToolUseFailure", "FileChanged", "InstructionsLoaded", "PostCompact",
])
def test_documented_hook_events_are_accepted(checker, tmp_path, event):
    """The allowlist held nine of thirty-three and failed CI on legitimate hooks."""
    write_settings(tmp_path, {"hooks": {event: [{"hooks": [
        {"type": "command", "command": '"$CLAUDE_PROJECT_DIR"/.claude/hooks/x.sh'},
    ]}]}})

    errors = []
    checker.check_settings(errors)
    assert not [e for e in errors if "Invalid hook event" in e], errors


def test_misspelt_hook_event_is_still_rejected(checker, tmp_path):
    """The point of a closed allowlist: a typo'd event is never dispatched."""
    write_settings(tmp_path, {"hooks": {"SessionStrat": [{"hooks": [
        {"type": "command", "command": '"$CLAUDE_PROJECT_DIR"/.claude/hooks/x.sh'},
    ]}]}})

    errors = []
    checker.check_settings(errors)
    assert any("Invalid hook event" in e for e in errors), errors


def test_if_filter_on_a_write_and_edit_group_is_rejected(checker, tmp_path):
    """`if` names one tool, so on a Write|Edit group it disables half the gate."""
    write_settings(tmp_path, {"hooks": {"PostToolUse": [{
        "matcher": "Write|Edit",
        "hooks": [{
            "type": "command",
            "if": "Edit(frontend/index.html)",
            "command": '"$CLAUDE_PROJECT_DIR"/.claude/hooks/verify-csp.sh',
        }],
    }]}})

    errors = []
    checker.check_settings(errors)
    assert any("covers both Write and Edit" in e for e in errors), errors


def test_if_filter_on_a_single_tool_group_is_allowed(checker, tmp_path):
    """Narrowing is fine once the group cannot span both write paths."""
    write_settings(tmp_path, {"hooks": {"PostToolUse": [{
        "matcher": "Bash",
        "hooks": [{
            "type": "command",
            "if": "Bash(git *)",
            "command": '"$CLAUDE_PROJECT_DIR"/.claude/hooks/x.sh',
        }],
    }]}})

    errors = []
    checker.check_settings(errors)
    assert not [e for e in errors if "covers both Write and Edit" in e], errors


# --- read-only agents -------------------------------------------------------
#
# From docs/review/codebase_review_20260924.md CS1. `disallowedTools` removed
# Write and Edit from the four reviewers, and Bash could still write for them.
# The guard that closes that is only as good as its registration, so the
# validator checks the registration exists wherever an agent needs it.


GUARD_COMMAND = '"$CLAUDE_PROJECT_DIR"/.claude/hooks/readonly-bash.py'


def write_agent(tmp_path: Path, name: str, disallowed: list[str]) -> None:
    d = tmp_path / ".claude" / "agents"
    d.mkdir(parents=True, exist_ok=True)
    items = "".join(f"  - {tool}\n" for tool in disallowed)
    d.joinpath(f"{name}.md").write_text(
        f"---\nname: {name}\ndescription: x\ndisallowedTools:\n{items}---\n\n# body\n",
        encoding="utf-8",
    )


def test_read_only_agent_without_the_bash_guard_is_rejected(checker, tmp_path):
    write_agent(tmp_path, "auditor", ["Write", "Edit"])
    write_settings(tmp_path, {"hooks": {}})

    errors = []
    checker.check_readonly_guard(errors)
    assert len(errors) == 1 and "readonly-bash.py" in errors[0] and "auditor" in errors[0]


def test_bash_guard_registered_for_other_tools_does_not_count(checker, tmp_path):
    write_agent(tmp_path, "auditor", ["Write", "Edit"])
    write_settings(tmp_path, {"hooks": {"PreToolUse": [
        {"matcher": "Write|Edit", "hooks": [{"type": "command", "command": GUARD_COMMAND}]},
    ]}})

    errors = []
    checker.check_readonly_guard(errors)
    assert len(errors) == 1


def test_bash_guard_registered_for_bash_passes(checker, tmp_path):
    write_agent(tmp_path, "auditor", ["Write", "Edit"])
    write_settings(tmp_path, {"hooks": {"PreToolUse": [
        {"matcher": "Bash", "hooks": [{"type": "command", "command": GUARD_COMMAND}]},
    ]}})

    errors = []
    checker.check_readonly_guard(errors)
    assert errors == []


def test_agent_that_keeps_write_needs_no_guard(checker, tmp_path):
    write_agent(tmp_path, "helper", ["NotebookEdit"])
    write_settings(tmp_path, {"hooks": {}})

    errors = []
    checker.check_readonly_guard(errors)
    assert errors == []


# --- agent roles and the verification loop -----------------------------------
#
# From .claude/specs/2026-10-01-task-orchestration.md. AGENTS.md §2 routes work
# through three agent roles and a verifier whose verdict a hook records. Each of
# these is a way that routing could quietly stop holding.


GATE_COMMAND = '"$CLAUDE_PROJECT_DIR"/.claude/hooks/workflow-gate.py'
VERDICT_BODY = "## Contract\n\nFinal status: PASS\nFinal status: FAIL\n"


def write_role_agent(tmp_path: Path, name: str, body: str = "## Contract\n", extra: str = "",
                     read_only: bool = True) -> None:
    d = tmp_path / ".claude" / "agents"
    d.mkdir(parents=True, exist_ok=True)
    # Read-only frontmatter by default, so the reviewer and verifier cases do not
    # also trip check_agents' read-only rule unless that is what they test.
    readonly = "disallowedTools:\n  - Write\n  - Edit\n" if read_only else ""
    d.joinpath(f"{name}.md").write_text(
        f"---\nname: {name}\ndescription: x\n{readonly}{extra}---\n\n{body}", encoding="utf-8")


GATE_EVENTS = ("SessionStart", "SubagentStart", "SubagentStop", "Stop")


def gate_hooks(*, matcher: str = "verifier", events=GATE_EVENTS) -> dict:
    hooks = {}
    for event in events:
        group = {"hooks": [{"type": "command", "command": GATE_COMMAND}]}
        if event.startswith("Subagent"):
            group["matcher"] = matcher
        hooks[event] = [group]
    return {"hooks": hooks}


def role_errors(checker) -> list[str]:
    errors = []
    checker.check_agents(errors)
    # The expected-agent list is about the real roster; these cases shape their own.
    return [e for e in errors if "Expected agent missing" not in e]


def test_agent_with_unrecognised_role_is_rejected(checker, tmp_path):
    write_role_agent(tmp_path, "planner")
    errors = role_errors(checker)
    assert len(errors) == 1 and "planner" in errors[0] and "recognised role" in errors[0]


@pytest.mark.parametrize("name", ["verifier", "api-reviewer", "data-implementer"])
def test_each_role_with_a_contract_passes(checker, tmp_path, name):
    write_role_agent(tmp_path, name)
    assert role_errors(checker) == []


def test_agent_without_contract_section_is_rejected(checker, tmp_path):
    write_role_agent(tmp_path, "api-reviewer", body="# Protocol\n\nNo contract here.\n")
    errors = role_errors(checker)
    assert len(errors) == 1 and "## Contract" in errors[0]


@pytest.mark.parametrize("name", ["verifier", "data-implementer"])
def test_isolation_on_verifier_or_implementer_is_rejected(checker, tmp_path, name):
    write_role_agent(tmp_path, name, extra="isolation: worktree\n")
    errors = role_errors(checker)
    assert len(errors) == 1 and "isolation" in errors[0]


def test_any_reviewer_that_keeps_write_is_rejected(checker, tmp_path):
    """Read-only follows the role, not the pinned roster of four."""
    write_role_agent(tmp_path, "api-reviewer", read_only=False)
    errors = role_errors(checker)
    assert len(errors) == 1 and "api-reviewer" in errors[0] and "disallowedTools" in errors[0]


def test_an_implementer_may_keep_write(checker, tmp_path):
    write_role_agent(tmp_path, "data-implementer", read_only=False)
    assert role_errors(checker) == []


def test_workflow_gate_registered_for_all_four_events_passes(checker, tmp_path):
    write_role_agent(tmp_path, "verifier", body=VERDICT_BODY)
    write_settings(tmp_path, gate_hooks())
    errors = []
    checker.check_workflow_gate(errors)
    assert errors == []


@pytest.mark.parametrize("missing", GATE_EVENTS)
def test_workflow_gate_missing_an_event_is_rejected(checker, tmp_path, missing):
    write_role_agent(tmp_path, "verifier", body=VERDICT_BODY)
    events = [e for e in GATE_EVENTS if e != missing]
    write_settings(tmp_path, gate_hooks(events=events))
    errors = []
    checker.check_workflow_gate(errors)
    assert len(errors) == 1 and missing in errors[0]


def test_subagent_matchers_must_cover_the_verifier(checker, tmp_path):
    write_role_agent(tmp_path, "verifier", body=VERDICT_BODY)
    write_settings(tmp_path, gate_hooks(matcher="security-reviewer"))
    errors = []
    checker.check_workflow_gate(errors)
    assert len(errors) == 2
    assert "SubagentStart" in errors[0] and "SubagentStop" in errors[1]


def test_verifier_without_verdict_lines_is_rejected(checker, tmp_path):
    write_role_agent(tmp_path, "verifier", body="## Contract\n\nVERIFICATION PASSED\n")
    write_settings(tmp_path, gate_hooks())
    errors = []
    checker.check_workflow_gate(errors)
    assert len(errors) == 2 and all("verdict line" in e for e in errors)


def test_a_shell_guard_matched_on_bash_alone_is_rejected(checker, tmp_path):
    """The PowerShell tool fills tool_input.command like Bash; a guard matched
    on Bash alone never sees it (20260928-CS2)."""
    write_settings(tmp_path, {"hooks": {"PreToolUse": [{
        "matcher": "Bash",
        "hooks": [{"type": "command", "command": '"$CLAUDE_PROJECT_DIR"/.claude/hooks/protect-bash-writes.py'}],
    }]}})
    errors = []
    checker.check_shell_guards_cover_powershell(errors)
    assert len(errors) == 1 and "PowerShell" in errors[0]


def test_a_shell_guard_matched_on_both_passes(checker, tmp_path):
    write_settings(tmp_path, {"hooks": {"PreToolUse": [{
        "matcher": "Bash|PowerShell",
        "hooks": [{"type": "command", "command": '"$CLAUDE_PROJECT_DIR"/.claude/hooks/protect-bash-writes.py'}],
    }]}})
    errors = []
    checker.check_shell_guards_cover_powershell(errors)
    assert errors == []


# --- tier effort on a pinned model -------------------------------------------
#
# From .claude/specs/2026-10-02-tier-effort.md. A tier skill's `effort` is how the
# orchestrator changes its own effort, and a `model` key beside it would turn
# every tier change into an uncached re-read of the conversation. Agents pin the
# same model and their own effort, so neither follows the turn's tier.


PIN = "model: claude-opus-5-5\n"
CARRY_COMMAND = '"$CLAUDE_PROJECT_DIR"/.claude/hooks/tier-carry.py'


def write_tier_skill(tmp_path: Path, name: str, extra: str) -> None:
    d = tmp_path / ".claude" / "skills" / name
    d.mkdir(parents=True, exist_ok=True)
    d.joinpath("SKILL.md").write_text(
        f"---\nname: {name}\ndescription: x\n{extra}---\n\n# body\n", encoding="utf-8")


def write_tier_tree(tmp_path: Path, efforts: dict[str, str] | None = None,
                    hooks: dict | None = None) -> None:
    """All three tier skills, an AGENTS.md naming them, and the carry hook."""
    efforts = efforts or {"tier-trivial": "low", "tier-small": "medium", "tier-complex": "xhigh"}
    for name, effort in efforts.items():
        write_tier_skill(tmp_path, name, f"effort: {effort}\n")
    tmp_path.joinpath("AGENTS.md").write_text(
        "".join(f"`{name}`\n" for name in efforts), encoding="utf-8")
    if hooks is None:
        hooks = {"UserPromptSubmit": [{"hooks": [{"type": "command", "command": CARRY_COMMAND}]}]}
    write_settings(tmp_path, {"model": "claude-opus-5-5", "hooks": hooks})


def tier_errors(checker) -> list[str]:
    errors = []
    checker.check_tier_skills(errors)
    return errors


def pin_errors(checker) -> list[str]:
    errors = []
    checker.check_model_pin(errors)
    return errors


def test_tier_skills_with_their_efforts_pass(checker, tmp_path):
    write_tier_tree(tmp_path)
    assert tier_errors(checker) == []


def test_a_tier_skill_with_the_wrong_effort_is_rejected(checker, tmp_path):
    write_tier_tree(tmp_path, efforts={"tier-trivial": "low", "tier-small": "medium",
                                       "tier-complex": "high"})
    errors = tier_errors(checker)
    assert len(errors) == 1 and "tier-complex" in errors[0] and "'xhigh'" in errors[0]


def test_a_tier_skill_that_switches_model_is_rejected(checker, tmp_path):
    write_tier_tree(tmp_path)
    write_tier_skill(tmp_path, "tier-trivial", "effort: low\nmodel: sonnet\n")
    errors = tier_errors(checker)
    assert len(errors) == 1 and "tier-trivial" in errors[0] and "'model'" in errors[0]


def test_agents_md_must_name_each_tier_skill(checker, tmp_path):
    write_tier_tree(tmp_path)
    tmp_path.joinpath("AGENTS.md").write_text("`tier-trivial`\n`tier-small`\n", encoding="utf-8")
    errors = tier_errors(checker)
    assert len(errors) == 1 and "tier-complex" in errors[0]


def test_tier_carry_must_be_registered_under_user_prompt_submit(checker, tmp_path):
    """Registered under another event, it never runs before a prompt."""
    write_tier_tree(tmp_path, hooks={"Stop": [{"hooks": [
        {"type": "command", "command": CARRY_COMMAND}]}]})
    errors = tier_errors(checker)
    assert len(errors) == 1 and "UserPromptSubmit" in errors[0]


def test_pinned_session_and_agents_pass(checker, tmp_path):
    write_settings(tmp_path, {"model": "claude-opus-5-5"})
    write_role_agent(tmp_path, "verifier", extra=PIN + "effort: high\n")
    write_role_agent(tmp_path, "api-reviewer", extra=PIN + "effort: medium\n")
    assert pin_errors(checker) == []


@pytest.mark.parametrize("model", [None, "opus", "sonnet"])
def test_a_session_off_the_pinned_model_is_rejected(checker, tmp_path, model):
    """`opus` is an alias that moves with each release; the pin is the ID."""
    write_settings(tmp_path, {} if model is None else {"model": model})
    errors = pin_errors(checker)
    assert len(errors) == 1 and "settings.json" in errors[0]


@pytest.mark.parametrize("model", ["sonnet", "inherit"])
def test_an_agent_off_the_pinned_model_is_rejected(checker, tmp_path, model):
    write_settings(tmp_path, {"model": "claude-opus-5-5"})
    write_role_agent(tmp_path, "api-reviewer", extra=f"model: {model}\neffort: medium\n")
    errors = pin_errors(checker)
    assert len(errors) == 1 and "api-reviewer" in errors[0] and repr(model) in errors[0]


@pytest.mark.parametrize("effort", [None, "extreme"])
def test_an_agent_without_a_valid_effort_is_rejected(checker, tmp_path, effort):
    """No effort means the agent inherits the turn's tier level, `low` included."""
    write_settings(tmp_path, {"model": "claude-opus-5-5"})
    extra = PIN + ("" if effort is None else f"effort: {effort}\n")
    write_role_agent(tmp_path, "verifier", extra=extra)
    errors = pin_errors(checker)
    assert len(errors) == 1 and "verifier" in errors[0] and "effort" in errors[0]


def test_permitted_plugins_pass(checker, tmp_path):
    write_settings(tmp_path, {
        "enabledPlugins": {
            "playwright@claude-plugins-official": True,
            "pyright-lsp@claude-plugins-official": True,
            "streaming-skills-plugin@claude-plugins-official": False,
        }
    })
    errors = []
    checker.check_plugins(errors)
    assert errors == []


def test_unpermitted_plugin_is_rejected(checker, tmp_path):
    write_settings(tmp_path, {
        "enabledPlugins": {
            "hyperframes@claude-plugins-official": True,
        }
    })
    errors = []
    checker.check_plugins(errors)
    assert len(errors) == 1 and "hyperframes@claude-plugins-official" in errors[0]


def test_pre_compact_hook_executes_cleanly():
    hook_script = ROOT / ".claude" / "hooks" / "pre-compact.py"
    assert hook_script.exists()
    assert os.access(hook_script, os.X_OK)

    res = subprocess.run(
        [sys.executable, str(hook_script)],
        input=json.dumps({"transcript_path": ""}),
        capture_output=True,
        text=True,
        check=False,
    )
    assert res.returncode == 0
    data = json.loads(res.stdout)
    hook_output = data.get("hookSpecificOutput", {})
    assert hook_output.get("hookEventName") == "PreCompact"
    assert "additionalContext" in hook_output


def test_antigravity_hooks_rejects_doubled_agents_prefix(checker, tmp_path):
    """Antigravity runs .agents/hooks.json with cwd=.agents/, so .agents/hooks/x.py fails."""
    agents_dir = tmp_path / ".agents"
    hooks_dir = agents_dir / "hooks"
    hooks_dir.mkdir(parents=True)
    (hooks_dir / "pre_tool_guard.py").write_text("# guard\n", encoding="utf-8")
    (agents_dir / "hooks.json").write_text(
        json.dumps({
            "portfolio-safety": {
                "PreToolUse": [{
                    "matcher": "run_command|write_file|edit_file",
                    "hooks": [{"type": "command", "command": "python3 .agents/hooks/pre_tool_guard.py"}],
                }],
            }
        }),
        encoding="utf-8",
    )
    ag_dir = tmp_path / ".antigravity"
    ag_dir.mkdir()
    (ag_dir / "instructions.md").write_text("AGENTS.md\n", encoding="utf-8")
    (ag_dir / "architecture.md").write_text("docs/ARCHITECTURE.md\n", encoding="utf-8")

    errors = []
    checker.check_antigravity_config(errors)
    assert len(errors) == 1 and "does not resolve relative to .agents/" in errors[0]


def test_antigravity_hooks_requires_v2_file_tool_matchers(checker, tmp_path):
    """PreToolUse and PostToolUse must cover write_file and edit_file."""
    agents_dir = tmp_path / ".agents"
    hooks_dir = agents_dir / "hooks"
    hooks_dir.mkdir(parents=True)
    (hooks_dir / "pre_tool_guard.py").write_text("# guard\n", encoding="utf-8")
    (agents_dir / "hooks.json").write_text(
        json.dumps({
            "portfolio-safety": {
                "PreToolUse": [{
                    "matcher": "run_command|write_to_file",
                    "hooks": [{"type": "command", "command": "python3 hooks/pre_tool_guard.py"}],
                }],
            }
        }),
        encoding="utf-8",
    )
    ag_dir = tmp_path / ".antigravity"
    ag_dir.mkdir()
    (ag_dir / "instructions.md").write_text("AGENTS.md\n", encoding="utf-8")
    (ag_dir / "architecture.md").write_text("docs/ARCHITECTURE.md\n", encoding="utf-8")

    errors = []
    checker.check_antigravity_config(errors)
    assert len(errors) == 1 and "write_file" in errors[0]


def test_mirror_drift_detects_missing_or_drifted_agents_rules(checker, tmp_path):
    """Every rule in .claude/rules/ must exist and match in .agents/rules/."""
    write_skill(tmp_path, "testing", None)
    a_skill = tmp_path / ".agents" / "skills" / "testing"
    a_skill.mkdir(parents=True)
    (a_skill / "SKILL.md").write_bytes((tmp_path / ".claude/skills/testing/SKILL.md").read_bytes())

    c_rules = tmp_path / ".claude" / "rules"
    a_rules = tmp_path / ".agents" / "rules"
    c_rules.mkdir(parents=True)
    a_rules.mkdir(parents=True)
    (c_rules / "navigation.md").write_text("# nav v1\n", encoding="utf-8")
    (c_rules / "orchestration.md").write_text("# orch\n", encoding="utf-8")
    (a_rules / "navigation.md").write_text("# nav drifted\n", encoding="utf-8")

    errors = []
    checker.check_mirror_drift(errors)
    assert any("orchestration.md" in e for e in errors)
    assert any("Rule mirror drift detected" in e for e in errors)


