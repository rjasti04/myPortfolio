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
import re
from pathlib import Path
import subprocess
import sys

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]
CHECKER = ROOT / "scripts/check_agent_config.py"

RULE_NAMES = ("navigation.md", "reference-docs.md", "database.md", "hunter-worker.md", "python-async.md",
              "design-system.md", "frontend-js-ui.md", "quant-frontend.md", "quant-worker.md", "orchestration.md")


def rule_text(paths=("docs/**",), *, trigger="glob", globs=None, description="What it covers.") -> str:
    """A rules file with the fields of both tools; pass None to leave one out."""
    globs = ", ".join(paths) if globs is None else globs
    fields = [f"trigger: {trigger}" if trigger else None,
              f'globs: "{globs}"' if globs else None,
              f'description: "{description}"' if description else None]
    head = "".join(f"{field}\n" for field in fields if field)
    return f"---\n{head}paths:\n" + "".join(f"  - {path}\n" for path in paths) + "---\n\n# body\n"


RULE_FILE = rule_text()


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
    for name in ["check_entrypoint", "check_entrypoint_budgets", "check_claude_only_text", "check_skills", "check_agents",
                 "check_settings", "check_readonly_guard", "check_workflow_gate", "check_model_pin",
                 "check_tier_skills", "check_rule_links", "check_skills_manifest",
                 "check_no_deprecated_stubs", "check_antigravity_config", "check_plugin_agent_tools",
                 "check_agent_counterparts", "check_agent_scopes", "check_review_policy", "check_instruction_paths",
                 "check_templates", "check_rules", "check_plugins", "check_skill_overrides", "check_prohibited_config",
                 "check_vendored_ecc", "check_search_ignore"]:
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


def write_rules(tmp_path: Path, **overrides: str) -> Path:
    """Every expected rule, well formed, except the ones named (`navigation="..."`)."""
    d = rules_dir(tmp_path)
    for name in RULE_NAMES:
        d.joinpath(name).write_text(overrides.get(name[:-3], RULE_FILE), encoding="utf-8")
    return d


def rule_errors(checker) -> list[str]:
    errors = []
    checker.check_rules(errors)
    return errors


@pytest.mark.parametrize("name", ["python-async.md", "frontend-js-ui.md", "quant-worker.md"])
def test_missing_rules_file_is_an_error(checker, tmp_path, name):
    (write_rules(tmp_path) / name).unlink()
    errors = rule_errors(checker)
    assert len(errors) == 1 and name in errors[0]


def test_rules_file_without_paths_frontmatter_is_an_error(checker, tmp_path):
    write_rules(tmp_path, navigation="# no frontmatter\n")
    errors = rule_errors(checker)
    assert len(errors) == 1 and "paths" in errors[0]


def test_well_formed_rules_pass(checker, tmp_path):
    d = write_rules(tmp_path, navigation=rule_text(("frontend/**", "server/**")))
    assert rule_errors(checker) == []
    # A YAML comment inside the list is not a path (navigation.md has one).
    text = (d / "navigation.md").read_text(encoding="utf-8")
    (d / "navigation.md").write_text(text.replace("paths:\n", "paths:\n  # why\n"), encoding="utf-8")
    assert rule_errors(checker) == []


@pytest.mark.parametrize("text,expected", [
    (rule_text(trigger=None), "trigger: glob"),
    (rule_text(trigger="always_on"), "trigger: glob"),
    (rule_text(globs=""), "'globs' and 'paths' differ"),
    (rule_text(("docs/**", "server/**"), globs="docs/**"), "'globs' and 'paths' differ"),
    (rule_text(description=None), "no 'description'"),
], ids=["no trigger", "wrong trigger", "no globs", "globs short of paths", "no description"])
def test_a_rule_antigravity_cannot_load_is_rejected(checker, tmp_path, text, expected):
    """R21: `paths:` alone loads a rule in Claude Code and in nothing else."""
    write_rules(tmp_path, navigation=text)
    errors = rule_errors(checker)
    assert len(errors) == 1 and "navigation.md" in errors[0] and expected in errors[0]


def test_an_unlisted_rule_needs_the_same_frontmatter(checker, tmp_path):
    (write_rules(tmp_path) / "new-area.md").write_text(rule_text(trigger=None), encoding="utf-8")
    errors = rule_errors(checker)
    assert len(errors) == 1 and "new-area.md" in errors[0]


def link_rules(tmp_path: Path) -> Path:
    agents_rules = tmp_path / ".agents" / "rules"
    agents_rules.mkdir(parents=True)
    for name in RULE_NAMES:
        (agents_rules / name).symlink_to(f"../../.claude/rules/{name}")
    return agents_rules


def rule_link_errors(checker) -> list[str]:
    errors = []
    checker.check_rule_links(errors)
    return errors


def test_rules_linked_one_by_one_pass(checker, tmp_path):
    write_rules(tmp_path)
    link_rules(tmp_path)
    assert rule_link_errors(checker) == []


def test_a_copied_rule_is_rejected_even_while_it_matches(checker, tmp_path):
    """Two rules were regular files, byte-identical, and the old check passed them."""
    write_rules(tmp_path)
    copy = link_rules(tmp_path) / "orchestration.md"
    copy.unlink()
    copy.write_text(RULE_FILE, encoding="utf-8")
    errors = rule_link_errors(checker)
    assert len(errors) == 1 and "orchestration.md is not a symlink" in errors[0]


def test_a_rule_linked_to_another_rule_is_rejected(checker, tmp_path):
    write_rules(tmp_path)
    link = link_rules(tmp_path) / "database.md"
    link.unlink()
    link.symlink_to("../../.claude/rules/navigation.md")
    errors = rule_link_errors(checker)
    assert len(errors) == 1 and "database.md is not a symlink" in errors[0]


def test_a_rule_that_is_itself_a_symlink_is_rejected(checker, tmp_path):
    """Both tools would load whatever it points at, inside the repository or not."""
    rules = write_rules(tmp_path)
    link_rules(tmp_path)
    outside = tmp_path / "elsewhere.md"
    outside.write_text(RULE_FILE, encoding="utf-8")
    (rules / "database.md").unlink()
    (rules / "database.md").symlink_to(outside)
    errors = rule_link_errors(checker)
    assert len(errors) == 1 and ".claude/rules/database.md is a symlink" in errors[0]


def test_a_missing_or_leftover_rule_link_is_rejected(checker, tmp_path):
    write_rules(tmp_path)
    agents_rules = link_rules(tmp_path)
    (agents_rules / "quant-worker.md").unlink()
    (agents_rules / "old-area.md").write_text(RULE_FILE, encoding="utf-8")
    errors = rule_link_errors(checker)
    assert len(errors) == 2
    assert "quant-worker.md is missing" in errors[0] and "old-area.md has no rule" in errors[1]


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


def gate_hooks(*, matcher: str = "verifier|security-reviewer", events=GATE_EVENTS) -> dict:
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


@pytest.mark.parametrize("matcher", ["security-reviewer", "verifier", "docs-reviewer"])
def test_subagent_matchers_must_cover_both_recorded_agents(checker, tmp_path, matcher):
    """One name short, and its runs are never recorded: a review that did happen
    would be asked for again after every sensitive edit."""
    write_role_agent(tmp_path, "verifier", body=VERDICT_BODY)
    write_settings(tmp_path, gate_hooks(matcher=matcher))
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
    """All three tier skills, a CLAUDE.md naming them, and the carry hook."""
    efforts = efforts or {"tier-trivial": "low", "tier-small": "medium", "tier-complex": "xhigh"}
    for name, effort in efforts.items():
        write_tier_skill(tmp_path, name, f"effort: {effort}\n")
    tmp_path.joinpath(".claude", "CLAUDE.md").write_text(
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


def test_claude_md_must_name_each_tier_skill(checker, tmp_path):
    write_tier_tree(tmp_path)
    tmp_path.joinpath(".claude", "CLAUDE.md").write_text("`tier-trivial`\n`tier-small`\n", encoding="utf-8")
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


@pytest.mark.parametrize("overrides,rejected", [
    ({"accessibility": "name-only", "context-budget": "name-only", "fastapi-patterns": "name-only"}, 0),
    ({}, 0),
    ({"security-audit": "name-only"}, 1),
    ({"verify": "off"}, 1),
    ({"accessibility": "off"}, 1),
])
def test_a_skill_override_may_only_shorten_a_vendored_skill(checker, tmp_path, overrides, rejected):
    write_settings(tmp_path, {"skillOverrides": overrides})
    errors = []
    checker.check_skill_overrides(errors)
    assert len(errors) == rejected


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
    # Plain text, not a hookSpecificOutput wrapper PreCompact does not read
    # (weekly audit 20261122-CS2), and capped.
    assert res.stdout.startswith("pre-compact: Session snapshot saved to .claude/scratch/compact-state.md.")
    assert "Branch: " in res.stdout and "Tier: " in res.stdout
    assert "hookSpecificOutput" not in res.stdout
    assert len(res.stdout) <= 10_000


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

    errors = []
    checker.check_antigravity_config(errors)
    assert len(errors) == 1 and "write_file" in errors[0]


# --- one set of instructions for two tools ------------------------------------
#
# R18, R20 and R22-R25 of .claude/specs/2026-11-12-agent-config-modernization.md.
# (R21, the rules, is at the top of this file.)


def write_entrypoints(tmp_path: Path, agents: int, claude: int) -> None:
    (tmp_path / ".claude").mkdir(exist_ok=True)
    (tmp_path / "AGENTS.md").write_text("a" * agents, encoding="utf-8")
    (tmp_path / ".claude" / "CLAUDE.md").write_text("c" * claude, encoding="utf-8")


@pytest.mark.parametrize("agents,claude,expected", [
    (14_500, 2_000, []),
    (14_501, 100, ["AGENTS.md is 14,501 bytes"]),
    (14_500, 2_001, ["16,501 bytes together"]),
    (16_000, 2_000, ["AGENTS.md is 16,000 bytes", "18,000 bytes together"]),
], ids=["at both caps", "AGENTS.md over", "the pair over", "both over"])
def test_entrypoint_budget(checker, tmp_path, agents, claude, expected):
    write_entrypoints(tmp_path, agents, claude)
    errors = []
    checker.check_entrypoint_budgets(errors)
    assert len(errors) == len(expected)
    assert all(text in error for text, error in zip(expected, errors, strict=True))


def test_entrypoint_budget_counts_bytes_not_characters(checker, tmp_path):
    """An em dash is three bytes. The files are full of them."""
    write_entrypoints(tmp_path, 0, 0)
    (tmp_path / "AGENTS.md").write_text("\u2014" * 4_834, encoding="utf-8")
    errors = []
    checker.check_entrypoint_budgets(errors)
    assert len(errors) == 1 and "14,502" in errors[0]


@pytest.mark.parametrize("line,named", [
    ("Invoke `tier-complex` first.", "tier-complex"),
    ("The `tier-carry.py` hook reminds you.", "tier-carry"),
    ("`.claude/hooks/workflow-gate.py` enforces this.", ".claude/hooks/"),
])
def test_claude_only_text_in_agents_md_is_rejected(checker, tmp_path, line, named):
    (tmp_path / "AGENTS.md").write_text(f"# Protocol\n\n{line}\n", encoding="utf-8")
    errors = []
    checker.check_claude_only_text(errors)
    assert len(errors) == 1 and errors[0].startswith("AGENTS.md:3 ") and f"'{named}'" in errors[0]


def test_claude_only_text_leaves_neutral_text_alone(checker, tmp_path):
    (tmp_path / "AGENTS.md").write_text(
        "The tier decides the workflow. A TRIVIAL tier edits directly; the static tier is `frontend/`.\n"
        "Rules are in `.claude/rules/`; a stop hook in each tool enforces this.\n", encoding="utf-8")
    errors = []
    checker.check_claude_only_text(errors)
    assert errors == []


TIER_NAMES = ["tier-trivial", "tier-small", "tier-complex"]


def manifest_errors(checker, tmp_path: Path, body: str | None) -> list[str]:
    (tmp_path / ".agents").mkdir(exist_ok=True)
    if body is not None:
        (tmp_path / ".agents" / "skills.json").write_text(body, encoding="utf-8")
    errors = []
    checker.check_skills_manifest(errors)
    return errors


def manifest(path: str = ".claude/skills", exclude=TIER_NAMES) -> str:
    return json.dumps({"entries": [{"path": path, "exclude": list(exclude)}]})


def test_skills_manifest_passes(checker, tmp_path):
    assert manifest_errors(checker, tmp_path, manifest()) == []


@pytest.mark.parametrize("body,expected", [
    (None, "is missing"),
    ("{", "invalid JSON"),
    ("[]", "must hold one entry"),
    (json.dumps({"entries": []}), "must hold one entry"),
    (json.dumps({"entries": [{"path": ".claude/skills"}, {"path": "elsewhere"}]}), "must hold one entry"),
    (manifest(path=".agents/skills"), "'.claude/skills'"),
    (json.dumps({"entries": [{"path": ".claude/skills"}]}), "must exclude exactly"),
    (manifest(exclude=TIER_NAMES[:2]), "must exclude exactly"),
    (manifest(exclude=[*TIER_NAMES, "testing"]), "must exclude exactly"),
], ids=["missing", "not JSON", "not an object", "no entry", "two entries", "wrong path", "no exclude",
        "a tier skill left in", "a portable skill left out"])
def test_skills_manifest_must_point_at_the_one_skills_folder(checker, tmp_path, body, expected):
    errors = manifest_errors(checker, tmp_path, body)
    assert len(errors) == 1 and expected in errors[0]


def test_skills_manifest_and_a_second_copy_is_rejected(checker, tmp_path):
    (tmp_path / ".agents" / "skills" / "testing").mkdir(parents=True)
    errors = manifest_errors(checker, tmp_path, manifest())
    assert len(errors) == 1 and "second copy" in errors[0]


@pytest.mark.parametrize("rel", [
    "AI_CONTEXT.md", ".antigravity/instructions.md", ".antigravity/architecture.md",
    ".antigravity/rules/webgl_standards.md", ".amazonq/rules/AMAZONQ.md", ".codex/AGENTS.md",
])
def test_deprecated_stub_is_rejected(checker, tmp_path, rel):
    (tmp_path / rel).parent.mkdir(parents=True, exist_ok=True)
    (tmp_path / rel).write_text("See AGENTS.md\n", encoding="utf-8")
    errors = []
    checker.check_no_deprecated_stubs(errors)
    assert len(errors) == 1 and rel in errors[0]


def test_deprecated_stub_check_leaves_the_ide_folder_alone(checker, tmp_path):
    """The Antigravity IDE writes its session files into .antigravity/."""
    session = tmp_path / ".antigravity" / "antigravity-ide" / "task.md"
    session.parent.mkdir(parents=True)
    session.write_text("x\n", encoding="utf-8")
    errors = []
    checker.check_no_deprecated_stubs(errors)
    assert errors == []


READER = ("read_file", "run_command")
IMPLEMENTER = ("read_file", "write_file", "edit_file", "run_command")


def plugin_agent_tools_errors(checker, tmp_path: Path, name: str, tools, body: str = "Use `read_file`.") -> list[str]:
    d = tmp_path / ".agents" / "plugins" / "p" / "agents"
    d.mkdir(parents=True, exist_ok=True)
    listed = "".join(f"  - {tool}\n" for tool in tools)
    (d / f"{name}.md").write_text(f"---\nname: {name}\ntools:\n{listed}subagent: true\n---\n\n{body}\n",
                                  encoding="utf-8")
    errors = []
    checker.check_plugin_agent_tools(errors)
    return errors


@pytest.mark.parametrize("name,tools", [
    ("api-reviewer", READER), ("verifier", READER), ("api-implementer", IMPLEMENTER),
])
def test_plugin_agent_tools_of_each_role_pass(checker, tmp_path, name, tools):
    assert plugin_agent_tools_errors(checker, tmp_path, name, tools) == []


@pytest.mark.parametrize("name,tools", [
    ("api-reviewer", IMPLEMENTER),
    ("verifier", (*READER, "edit_file")),
    ("api-implementer", READER),
    ("api-reviewer", ("view_file", "grep_search", "list_dir", "run_command")),
    ("api-implementer", (*IMPLEMENTER, "replace_file_content")),
    ("api-reviewer", ()),
], ids=["a reviewer that writes", "a verifier that edits", "an implementer that cannot", "old names",
        "one old name", "no tools"])
def test_plugin_agent_tools_off_its_role_are_rejected(checker, tmp_path, name, tools):
    errors = plugin_agent_tools_errors(checker, tmp_path, name, tools)
    assert len(errors) == 1 and f"{name}.md lists the tools" in errors[0]


def test_plugin_agent_tools_named_in_the_text_must_exist(checker, tmp_path):
    errors = plugin_agent_tools_errors(checker, tmp_path, "api-reviewer", READER, "Use `view_file` first.")
    assert len(errors) == 1 and "`view_file`" in errors[0]


def search_ignore_errors(checker, tmp_path: Path, body: str | None) -> list[str]:
    if body is not None:
        (tmp_path / ".ignore").write_text(body, encoding="utf-8")
    errors = []
    checker.check_search_ignore(errors)
    return errors


SEARCH_IGNORE = "# why\n/.claude/intents/\n/.claude/specs/\n/docs/review/\n/frontend/vendor/\n"


def test_search_ignore_passes(checker, tmp_path):
    assert search_ignore_errors(checker, tmp_path, SEARCH_IGNORE) == []


@pytest.mark.parametrize("body,expected", [
    (None, ".ignore is missing"),
    (SEARCH_IGNORE.replace("/docs/review/\n", ""), "does not list '/docs/review/'"),
    (SEARCH_IGNORE + "/server/\n", "hides '/server/'"),
], ids=["no file", "a history folder missing", "live code hidden"])
def test_search_ignore_holds_exactly_the_history_folders(checker, tmp_path, body, expected):
    errors = search_ignore_errors(checker, tmp_path, body)
    assert len(errors) == 1 and expected in errors[0]


@pytest.mark.parametrize("rel", ["server/routes/.ignore", "frontend/js/.rgignore", ".rgignore"])
def test_search_ignore_outside_the_root_file_is_rejected(checker, tmp_path, rel):
    """ripgrep obeys these in any folder, and the root file's check never saw them."""
    path = tmp_path / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("*.py\n", encoding="utf-8")
    errors = search_ignore_errors(checker, tmp_path, SEARCH_IGNORE)
    assert len(errors) == 1 and errors[0].startswith(f"{rel} hides files")


def test_search_ignore_leaves_dependencies_and_worktrees_alone(checker, tmp_path):
    for folder in ("node_modules/pkg", ".claude/worktrees/task"):
        (tmp_path / folder).mkdir(parents=True)
        (tmp_path / folder / ".ignore").write_text("dist\n", encoding="utf-8")
    assert search_ignore_errors(checker, tmp_path, SEARCH_IGNORE) == []


# --- MCP servers, machine paths, .antigravityignore, the secret guard ---------
#
# Four checks added with the 2026-11-12 audit. Each pins a defect the validator
# had been green over: an MCP launcher that ran an unpinned download with the
# API's database credential on its command line, plugin agents that linked to
# one machine's home directory, an ignore file that hid the directory .agents/
# is built on, and a credential guard that has to hold on three write paths.


def write_mcp(tmp_path: Path, servers: dict, rel: str = ".agents/plugins/p/mcp_config.json") -> None:
    target = tmp_path / rel
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps({"mcpServers": servers}), encoding="utf-8")


MCP_REJECTED = [
    ("a command", {"db": {"command": "python3", "args": ["launcher.py"]}}),
    ("an unpinned npx download",
     {"db": {"command": "npx", "args": ["-y", "some-mcp-server", "postgresql://u:p@db.example.com/x"]}}),
    ("a remote URL", {"db": {"serverUrl": "https://mcp.example.com/mcp"}}),
    ("a loopback URL that also runs a command",
     {"db": {"serverUrl": "http://localhost:54321/mcp", "command": "sh"}}),
    ("no transport at all", {"db": {}}),
    ("a remote address beside a loopback one",
     {"db": {"serverUrl": "http://localhost:54321/mcp", "url": "https://mcp.example.com/mcp"}}),
    ("localhost as the userinfo of a remote host", {"db": {"serverUrl": "http://localhost@evil.example.com/mcp"}}),
    ("localhost as a subdomain", {"db": {"serverUrl": "http://localhost.evil.example.com/mcp"}}),
    ("an address that is not a string", {"db": {"serverUrl": ["http://localhost:54321/mcp"]}}),
    # Somewhere a token or a connection string ends up committed.
    ("headers on a loopback entry",
     {"db": {"serverUrl": "http://localhost:54321/mcp", "headers": {"Authorization": "Bearer x"}}}),
    ("env on a loopback entry", {"db": {"serverUrl": "http://localhost:54321/mcp", "env": {"DATABASE_URL": "x"}}}),
    ("args on a loopback entry", {"db": {"url": "http://127.0.0.1:1/mcp", "args": ["--token", "x"]}}),
]

MCP_ACCEPTED = [
    ("localhost", {"supabase-local": {"serverUrl": "http://localhost:54321/mcp"}}),
    ("127.0.0.1 under the url key", {"local": {"url": "http://127.0.0.1:54321/mcp"}}),
    ("the IPv6 loopback", {"local": {"serverUrl": "http://[::1]:54321/mcp"}}),
    ("with a transport type", {"local": {"type": "http", "url": "http://localhost:54321/mcp"}}),
]


@pytest.mark.parametrize("label,servers", MCP_REJECTED, ids=[c[0] for c in MCP_REJECTED])
def test_mcp_server_must_be_loopback_or_permitted(checker, tmp_path, label, servers):
    write_mcp(tmp_path, servers)
    errors = []
    checker.check_mcp_servers(errors)
    assert len(errors) == 1 and "PERMITTED_MCP_SERVERS" in errors[0], label


@pytest.mark.parametrize("label,servers", MCP_ACCEPTED, ids=[c[0] for c in MCP_ACCEPTED])
def test_mcp_server_on_loopback_is_accepted(checker, tmp_path, label, servers):
    write_mcp(tmp_path, servers)
    errors = []
    checker.check_mcp_servers(errors)
    assert errors == [], label


def test_mcp_server_permitted_by_name_is_accepted(checker, tmp_path, monkeypatch):
    write_mcp(tmp_path, {"db": {"command": "pinned-server", "args": ["--read-only"]}})
    monkeypatch.setattr(checker, "PERMITTED_MCP_SERVERS", {"db"})
    errors = []
    checker.check_mcp_servers(errors)
    assert errors == []


def test_mcp_server_in_a_root_mcp_json_is_checked_too(checker, tmp_path):
    """Claude Code loads `.mcp.json` without asking in cloud and `-p` sessions."""
    write_mcp(tmp_path, {"db": {"command": "npx", "args": ["-y", "x"]}}, rel=".mcp.json")
    errors = []
    checker.check_mcp_servers(errors)
    assert len(errors) == 1 and ".mcp.json" in errors[0]


@pytest.mark.parametrize("rel", [".vscode/mcp.json", ".cursor/mcp.json", ".amazonq/mcp.json",
                                 ".gemini/settings.json"])
def test_mcp_server_in_another_tools_config_is_checked(checker, tmp_path, rel):
    write_mcp(tmp_path, {"db": {"command": "npx", "args": ["-y", "x"]}}, rel=rel)
    errors = []
    checker.check_mcp_servers(errors)
    assert len(errors) == 1 and rel in errors[0]


def test_mcp_server_check_ignores_a_settings_file_with_no_servers(checker, tmp_path):
    target = tmp_path / ".gemini" / "settings.json"
    target.parent.mkdir(parents=True)
    target.write_text(json.dumps({"context": {"fileName": ["AGENTS.md"]}}), encoding="utf-8")
    errors = []
    checker.check_mcp_servers(errors)
    assert errors == []


def test_mcp_server_file_that_is_not_json_is_an_error(checker, tmp_path):
    target = tmp_path / ".agents" / "mcp_config.json"
    target.parent.mkdir(parents=True)
    target.write_text("{not json", encoding="utf-8")
    errors = []
    checker.check_mcp_servers(errors)
    assert len(errors) == 1 and "invalid JSON" in errors[0]


def test_mcp_server_check_passes_on_the_real_tree():
    module = load_checker()
    errors = []
    module.check_mcp_servers(errors)
    assert errors == []
    assert not (ROOT / ".agents" / "scripts" / "run_postgres_mcp.py").exists()
    servers = json.loads(
        (ROOT / ".agents/plugins/portfolio-agents/mcp_config.json").read_text(encoding="utf-8")
    )["mcpServers"]
    assert servers == {"supabase-local": {"serverUrl": "http://localhost:54321/mcp"}}


MACHINE_PATHS = [
    ("a file URL", "[contract](file:///Users/someone/repo/.claude/agents/x.md)"),
    ("a macOS home directory", "open /Users/someone/repo/.claude/agents/x.md first"),
    ("a Linux home directory", "open /home/someone/repo/.claude/agents/x.md first"),
    ("a Windows home directory", "open C:\\Users\\someone\\repo first"),
]


@pytest.mark.parametrize("label,text", MACHINE_PATHS, ids=[c[0] for c in MACHINE_PATHS])
def test_agent_config_has_no_machine_paths(checker, tmp_path, label, text):
    target = tmp_path / ".agents" / "rules" / "x.md"
    target.parent.mkdir(parents=True)
    target.write_text(f"# rule\n\n{text}\n", encoding="utf-8")
    errors = []
    checker.check_machine_paths(errors)
    assert len(errors) == 1 and ".agents/rules/x.md:3" in errors[0], label


def test_agent_config_has_no_machine_paths_leaves_portable_paths_alone(checker, tmp_path):
    """A tilde, a system path and a relative link name no particular machine."""
    target = tmp_path / ".claude" / "agents" / "x-reviewer.md"
    target.parent.mkdir(parents=True)
    target.write_text(
        "~/claude-mods/rj-mods\n/opt/pw-browsers/chromium\nserver/.venv/bin/ruff\n"
        "https://rjasti.com/home/page\n",
        encoding="utf-8",
    )
    errors = []
    checker.check_machine_paths(errors)
    assert errors == []


def test_plugin_agent_contract_links_resolve(checker, tmp_path):
    agents = tmp_path / ".agents" / "plugins" / "p" / "agents"
    agents.mkdir(parents=True)
    contracts = tmp_path / ".claude" / "agents"
    contracts.mkdir(parents=True)
    (contracts / "verifier.md").write_text("# contract\n", encoding="utf-8")
    (agents / "verifier.md").write_text(
        "[ok](../../../../.claude/agents/verifier.md)\n"
        "[gone](../../../../.claude/agents/missing-reviewer.md)\n"
        "[web](https://example.com/guide.md)\n",
        encoding="utf-8",
    )
    errors = []
    checker.check_machine_paths(errors)
    assert len(errors) == 1 and "missing-reviewer.md" in errors[0]


def test_plugin_agent_contract_links_resolve_on_the_real_tree():
    module = load_checker()
    errors = []
    module.check_machine_paths(errors)
    assert errors == []
    agents = sorted((ROOT / ".agents/plugins/portfolio-agents/agents").glob("*.md"))
    assert len(agents) == 10
    for agent in agents:
        assert f"../../../../.claude/agents/{agent.name}" in agent.read_text(encoding="utf-8")


def antigravityignore_errors(checker, tmp_path: Path, body: str | None) -> list[str]:
    if body is not None:
        (tmp_path / ".antigravityignore").write_text(body, encoding="utf-8")
    errors = []
    checker.check_antigravityignore(errors)
    return errors


def test_antigravityignore_must_not_hide_claude(checker, tmp_path):
    errors = antigravityignore_errors(checker, tmp_path, ".env*\n!.env.example\n.claude/\n")
    assert len(errors) == 1 and ".claude/" in errors[0]


def test_antigravityignore_must_exist(checker, tmp_path):
    errors = antigravityignore_errors(checker, tmp_path, None)
    assert len(errors) == 1 and "is missing" in errors[0]


def test_antigravityignore_must_cover_every_env_variant(checker, tmp_path):
    errors = antigravityignore_errors(checker, tmp_path, "# secrets\n.env\n")
    assert len(errors) == 1 and "'.env*'" in errors[0]


@pytest.mark.parametrize("body", [".env*\n", "!.env.example\n.env*\n"],
                         ids=["no negation", "negation listed first"])
def test_antigravityignore_must_carve_the_example_back_out(checker, tmp_path, body):
    errors = antigravityignore_errors(checker, tmp_path, body)
    assert len(errors) == 1 and "!.env.example" in errors[0]


def test_antigravityignore_accepts_the_shape_the_repo_uses(checker, tmp_path):
    assert antigravityignore_errors(
        checker, tmp_path, "node_modules/\n\n# Secrets\n.env*\n!.env.example\nquant/test-results/\n"
    ) == []
    module = load_checker()
    errors = []
    module.check_antigravityignore(errors)
    assert errors == []


def write_secret_guard_tree(tmp_path: Path, matchers: tuple[str, ...] = ("Write|Edit", "NotebookEdit"),
                            registered: bool = True) -> None:
    """The shared modules, their readers and the registrations check_secret_guard looks for."""
    hooks = tmp_path / ".claude" / "hooks"
    hooks.mkdir(parents=True, exist_ok=True)
    (hooks / "_secret_patterns.py").write_text("PATTERNS = []\n", encoding="utf-8")
    (hooks / "_shell_rules.py").write_text(
        "from _bash_targets import parse\nfrom _secret_patterns import scan\n", encoding="utf-8")
    (hooks / "protect-secrets.py").write_text("from _secret_patterns import scan\n", encoding="utf-8")
    (hooks / "protect-bash-writes.py").write_text("from _shell_rules import live_migration\n", encoding="utf-8")
    agents_hooks = tmp_path / ".agents" / "hooks"
    agents_hooks.mkdir(parents=True, exist_ok=True)
    (agents_hooks / "pre_tool_guard.py").write_text(
        'load_shared(root, "_secret_patterns")\nload_shared(root, "_shell_rules")\n'
        'load_hook_file(root, "readonly-bash.py", "policy")\n', encoding="utf-8")
    command = '"$CLAUDE_PROJECT_DIR"/.claude/hooks/protect-secrets.py' if registered else "true"
    (tmp_path / ".claude" / "settings.json").write_text(
        json.dumps({"hooks": {"PreToolUse": [
            {"matcher": matcher, "hooks": [{"type": "command", "command": command}]}
            for matcher in matchers
        ]}}),
        encoding="utf-8",
    )


def test_secret_guard_is_wired_on_the_real_tree():
    module = load_checker()
    errors = []
    module.check_secret_guard(errors)
    assert errors == []


def test_secret_guard_wiring_accepts_a_complete_tree(checker, tmp_path):
    write_secret_guard_tree(tmp_path)
    errors = []
    checker.check_secret_guard(errors)
    assert errors == []


def test_secret_guard_must_be_registered(checker, tmp_path):
    write_secret_guard_tree(tmp_path, registered=False)
    errors = []
    checker.check_secret_guard(errors)
    assert len(errors) == 1 and "not registered" in errors[0]
    assert all(tool in errors[0] for tool in ("Write", "Edit", "NotebookEdit"))


@pytest.mark.parametrize("matchers,missing", [
    (("Write", "NotebookEdit"), "Edit"),
    (("Edit", "NotebookEdit"), "Write"),
    (("Write|Edit",), "NotebookEdit"),
    (("Bash|PowerShell",), "Edit, NotebookEdit, Write"),
])
def test_secret_guard_must_cover_every_tool_that_writes_a_file(checker, tmp_path, matchers, missing):
    """One tool name short is the asymmetry _bash_targets.py was written to close:
    a notebook cell was a way to write a key into a tracked file unchecked."""
    write_secret_guard_tree(tmp_path, matchers=matchers)
    errors = []
    checker.check_secret_guard(errors)
    assert len(errors) == 1 and f"for {missing};" in errors[0]


@pytest.mark.parametrize("reader,module", [
    (".claude/hooks/protect-secrets.py", "_secret_patterns"),
    (".claude/hooks/protect-bash-writes.py", "_shell_rules"),
    (".agents/hooks/pre_tool_guard.py", "_shell_rules"),
    (".agents/hooks/pre_tool_guard.py", "readonly-bash"),
    (".claude/hooks/_shell_rules.py", "_secret_patterns"),
])
def test_secret_guard_readers_must_share_the_rules(checker, tmp_path, reader, module):
    """A guard that restates a rule is the second implementation the first drifts from."""
    write_secret_guard_tree(tmp_path)
    target = tmp_path / reader
    target.write_text(target.read_text(encoding="utf-8").replace(module, "my_own_copy"), encoding="utf-8")
    errors = []
    checker.check_secret_guard(errors)
    assert len(errors) == 1 and reader in errors[0] and f"{module}.py" in errors[0]


@pytest.mark.parametrize("shared", ["_secret_patterns.py", "_shell_rules.py"])
def test_secret_guard_needs_its_shared_modules(checker, tmp_path, shared):
    write_secret_guard_tree(tmp_path)
    (tmp_path / ".claude" / "hooks" / shared).unlink()
    errors = []
    checker.check_secret_guard(errors)
    assert len(errors) == 1 and f"{shared} is missing" in errors[0]


# --- the shared path list and the shared edit checks -------------------------


RISK_READERS = (".claude/hooks/workflow-gate.py", ".claude/hooks/plan-before-edit.py",
                ".agents/hooks/stop_gate.py")
LINT_READERS = (".claude/hooks/auto-lint.py", ".claude/hooks/verify-bash-edits.py",
                ".agents/hooks/post_tool_lint.py")


def write_shared_hooks(tmp_path: Path, matcher: str = "Write|Edit") -> None:
    """Every hook check_risk_paths and check_edit_checks read, as they want them."""
    for name in ("_risk_paths", "_workflow_state", "_edit_checks"):
        path = tmp_path / ".claude/hooks" / f"{name}.py"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("HIGH_RISK = []\n" if name == "_risk_paths" else "", encoding="utf-8")
    for reader in (*RISK_READERS, *LINT_READERS):
        path = tmp_path / reader
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("    from _risk_paths import is_code\nfrom _workflow_state import git\n"
                        if reader in RISK_READERS else "from _edit_checks import linters\n", encoding="utf-8")
    write_settings(tmp_path, {"hooks": {"PreToolUse": [{"matcher": matcher, "hooks": [
        {"type": "command", "command": '"$CLAUDE_PROJECT_DIR"/.claude/hooks/plan-before-edit.py'}]}]}})


def shared_hook_errors(checker) -> list[str]:
    errors = []
    checker.check_risk_paths(errors)
    checker.check_edit_checks(errors)
    return errors


def test_risk_paths_and_edit_checks_are_shared_on_the_real_tree():
    assert shared_hook_errors(load_checker()) == []


def test_risk_paths_accepts_a_complete_tree(checker, tmp_path):
    write_shared_hooks(tmp_path)
    assert shared_hook_errors(checker) == []


@pytest.mark.parametrize("module", ["_risk_paths", "_workflow_state", "_edit_checks"])
def test_risk_paths_and_edit_checks_need_their_module(checker, tmp_path, module):
    write_shared_hooks(tmp_path)
    (tmp_path / ".claude/hooks" / f"{module}.py").unlink()
    errors = shared_hook_errors(checker)
    assert len(errors) == 1 and f"{module}.py is missing" in errors[0]


@pytest.mark.parametrize("reader,module", [
    *((reader, "_risk_paths") for reader in RISK_READERS),
    *((reader, "_edit_checks") for reader in LINT_READERS),
])
def test_risk_paths_and_edit_checks_must_be_imported(checker, tmp_path, reader, module):
    """A comment that names the module is not an import of it."""
    write_shared_hooks(tmp_path)
    target = tmp_path / reader
    target.write_text(target.read_text(encoding="utf-8").replace(f"from {module} import", f"# see {module}.py:"),
                      encoding="utf-8")
    errors = shared_hook_errors(checker)
    assert len(errors) == 1 and reader in errors[0] and f"{module}.py" in errors[0]


@pytest.mark.parametrize("line,name", [
    ("HIGH_RISK_PREFIXES = ()", "HIGH_RISK_PREFIXES"),
    ("SECURITY_SENSITIVE: tuple[str, ...] = ()", "SECURITY_SENSITIVE"),
    ("    CODE_SUFFIXES = {'.py'}", "CODE_SUFFIXES"),
])
@pytest.mark.parametrize("hook", [".agents/hooks/stop_gate.py", ".claude/hooks/some-new-hook.py"])
def test_risk_paths_refuses_a_second_list(checker, tmp_path, hook, line, name):
    write_shared_hooks(tmp_path)
    target = tmp_path / hook
    text = target.read_text(encoding="utf-8") if target.exists() else ""
    target.write_text(f"{text}{line}\n", encoding="utf-8")
    errors = shared_hook_errors(checker)
    assert len(errors) == 1 and hook in errors[0] and f"defines {name};" in errors[0]


@pytest.mark.parametrize("matcher,missing", [("Write", "Edit"), ("Bash", "Edit, Write")])
def test_risk_paths_needs_the_planning_reminder_registered(checker, tmp_path, matcher, missing):
    write_shared_hooks(tmp_path, matcher=matcher)
    errors = shared_hook_errors(checker)
    assert len(errors) == 1 and f"for {missing};" in errors[0]


# --- agents in both tools, their scopes, the review policy, real paths --------
#
# .claude/specs/2026-11-12-agent-config-modernization.md (R34-R37).

PLUGIN_AGENTS = ".agents/plugins/portfolio-agents/agents"


def run_check(checker, name: str) -> list[str]:
    errors = []
    getattr(checker, name)(errors)
    return errors


def put(tmp_path: Path, rel: str, text: str = "x\n") -> Path:
    path = tmp_path / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def test_every_agent_with_a_counterpart_passes(checker, tmp_path):
    for folder in (".claude/agents", PLUGIN_AGENTS):
        put(tmp_path, f"{folder}/impact-reviewer.md")
    assert run_check(checker, "check_agent_counterparts") == []


@pytest.mark.parametrize("present,expected", [
    (".claude/agents", "Antigravity has no impact-reviewer"),
    (PLUGIN_AGENTS, "has no contract in .claude/agents/"),
])
def test_an_agent_with_no_counterpart_is_rejected(checker, tmp_path, present, expected):
    put(tmp_path, f"{present}/impact-reviewer.md")
    errors = run_check(checker, "check_agent_counterparts")
    assert len(errors) == 1 and expected in errors[0]


AGENT_SCOPES = load_checker().AGENT_SCOPES


@pytest.mark.parametrize("folder", [".claude/agents", PLUGIN_AGENTS])
@pytest.mark.parametrize("name,dropped", [(name, word) for name, words in AGENT_SCOPES.items() for word in words])
def test_agent_scope_missing_a_name_is_rejected(checker, tmp_path, folder, name, dropped):
    """The real file with one name taken out, so this also shows that the real file has it."""
    text = (ROOT / folder / f"{name}.md").read_text(encoding="utf-8")
    put(tmp_path, f"{folder}/{name}.md", text)
    assert run_check(checker, "check_agent_scopes") == []
    put(tmp_path, f"{folder}/{name}.md", text.replace(dropped, "GONE"))
    errors = run_check(checker, "check_agent_scopes")
    assert len(errors) == 1 and f"{name}.md does not name" in errors[0] and dropped in errors[0]


def test_agent_scope_is_not_satisfied_by_part_of_another_path(checker, tmp_path):
    """`server/services/quant/` is not the `apps/quant/` frontend, nor is `release/apps/quant/`."""
    put(tmp_path, ".claude/agents/frontend-reviewer.md", "ADR-038, `server/services/quant/`, `release/apps/quant/`\n")
    errors = run_check(checker, "check_agent_scopes")
    assert len(errors) == 1 and "apps/quant/" in errors[0]


# What CI runs that is not a gate a verifier repeats: installs, and audits that ask a
# registry about the lock files rather than about the change.
NOT_A_GATE = ("npm ci", "npm run audit", "npx playwright install", "pip-audit", "python -m pip")


def ci_gates() -> list[str]:
    """Each one-line check in ci.yml, as it is written from the repository's root."""
    ci = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8"))
    gates = []
    for job in ci["jobs"].values():
        folder = ((job.get("defaults") or {}).get("run") or {}).get("working-directory")
        for step in job["steps"]:
            command = (step.get("run") or "").strip()
            if not command or "\n" in command or command.startswith(NOT_A_GATE):
                continue
            if folder:
                command = command.replace("npm ", f"npm --prefix {folder} ", 1)
            if command.split()[0] in ("npm", "ruff", "pytest", "python", "python3") or "alembic check" in command:
                # pytest's options differ on purpose: CI's are for its runner.
                gates.append("PYTHONPATH=. pytest" if command.startswith("pytest ") else command)
    return gates


def unlisted_gates(text: str, gates: list[str]) -> list[str]:
    """The gates the `testing` skill does not name: an app's script in that app's row of the
    table, any other command anywhere as it is written."""
    rows = {m[1]: m[2] for m in re.finditer(r"^\| `(apps/\w+)` \| (.+) \|$", text, re.MULTILINE)}
    missing = []
    for gate in gates:
        app = re.fullmatch(r"npm --prefix (apps/\w+) (?:run )?([\w:]+)", gate)
        listed = f"`{app[2]}`" in rows.get(app[1], "") if app else gate in text
        if not listed:
            missing.append(gate)
    return missing


def test_testing_skill_lists_every_gate_ci_runs():
    """A gate CI gained and the verifier did not is a PASS that CI then refuses. The verifier
    preloads the skill and has no list of its own."""
    gates = ci_gates()
    assert {"npm test", "npm --prefix apps/quant test", "npm --prefix apps/portfolio test", "npm --prefix apps/hunter test",
            "npm --prefix apps/admin test", "npm --prefix apps/shelf test",
            "PYTHONPATH=. pytest", "PYTHONPATH=.. alembic check",
            "python scripts/check_quant_worker_grants.py"} <= set(gates), "the workflow was not read"
    skill = (ROOT / ".claude/skills/testing/SKILL.md").read_text(encoding="utf-8")
    assert unlisted_gates(skill, gates) == []
    verifier = (ROOT / ".claude/agents/verifier.md").read_text(encoding="utf-8")
    assert yaml.safe_load(verifier.split("---")[1])["skills"] == ["testing"]


@pytest.mark.parametrize("dropped,gate", [
    ("| `apps/shelf` |", "npm --prefix apps/shelf run test:dist"),
    ("`test:visual`", "npm --prefix apps/portfolio run test:visual"),
    ("`npm run lint`", "npm run lint"),
])
def test_a_gate_missing_from_the_testing_skill_is_found(dropped, gate):
    skill = (ROOT / ".claude/skills/testing/SKILL.md").read_text(encoding="utf-8")
    assert gate in unlisted_gates(skill.replace(dropped, "GONE"), ci_gates())


@pytest.mark.parametrize("path", sorted((ROOT / ".claude/skills").glob("*/SKILL.md")), ids=lambda p: p.parent.name)
def test_skill_frontmatter_is_strict_yaml(path):
    """A description with a colon and a space needs quotes. Without them a strict reader
    refuses the whole block, and the skill loses its name, description and effort."""
    data = yaml.safe_load(path.read_text(encoding="utf-8").split("---", 2)[1])
    assert data["name"] == path.parent.name and isinstance(data["description"], str)


POLICY = "ADR-001 ADR-037 ADR-038 ADR-039 ADR-041 `apps/quant/` `apps/hunter/` `apps/admin/` `apps/shelf/`\n"


def test_review_policy_at_the_root_passes(checker, tmp_path):
    put(tmp_path, "REVIEW.md", POLICY)
    put(tmp_path, "README.md", "See REVIEW.md\n")
    assert run_check(checker, "check_review_policy") == []


def test_review_policy_must_exist(checker):
    errors = run_check(checker, "check_review_policy")
    assert len(errors) == 1 and "REVIEW.md is missing" in errors[0]


def test_a_second_review_policy_is_rejected(checker, tmp_path):
    put(tmp_path, "REVIEW.md", POLICY)
    put(tmp_path, ".claude/REVIEW.md", POLICY)
    errors = run_check(checker, "check_review_policy")
    assert len(errors) == 1 and "a second review policy" in errors[0]


@pytest.mark.parametrize("name", ["ADR-001", "ADR-037", "ADR-038", "ADR-039", "ADR-041", "`apps/quant/`",
                                  "`apps/hunter/`", "`apps/admin/`", "`apps/shelf/`"])
def test_review_policy_must_name_what_it_allows(checker, tmp_path, name):
    put(tmp_path, "REVIEW.md", POLICY.replace(name, ""))
    errors = run_check(checker, "check_review_policy")
    assert len(errors) == 1 and name in errors[0]


@pytest.mark.parametrize("rel", ["README.md", "docs/OPERATIONS.md", "ai_prompts/code_review.txt",
                                 ".claude/skills/review/SKILL.md", ".claude/agents/docs-reviewer.md"])
def test_review_policy_named_at_its_old_path_is_rejected(checker, tmp_path, rel):
    put(tmp_path, "REVIEW.md", POLICY)
    put(tmp_path, rel, "Read `.claude/REVIEW.md` first.\n")
    errors = run_check(checker, "check_review_policy")
    assert len(errors) == 1 and errors[0].startswith(f"{rel} names .claude/REVIEW.md")


# Quant's frontend before it moved to apps/quant/, spelled so test_quant_path_refs.py does not
# read this file as naming it: a reference left at the old path has to be reported.
OLD_QUANT_DIR = "quant"


@pytest.mark.parametrize("rel", [".claude/skills/ci-cd/SKILL.md", ".claude/agents/verifier.md",
                                 ".claude/rules/navigation.md", "AGENTS.md", "REVIEW.md"])
@pytest.mark.parametrize("token", ["server/gone.py", "docs/GONE.md#heading", "apps/quant/src/gone/", "shared/gone.ts",
                                   f"{OLD_QUANT_DIR}/src/App.tsx", ".github/gone.json"])
def test_instruction_paths_that_do_not_exist_are_rejected(checker, tmp_path, rel, token):
    put(tmp_path, rel, f"first\nRead `{token}`.\n")
    errors = run_check(checker, "check_instruction_paths")
    assert errors == [f"{rel}:2 names `{token}`, which does not exist."]


def test_instruction_paths_that_exist_or_name_no_one_file_pass(checker, tmp_path):
    put(tmp_path, "server/main.py")
    put(tmp_path, ".claude/skills/ci-cd/SKILL.md", "\n".join([
        "`server/main.py`, `server/`, `server/main.py`.",
        "`server/**/*.py` `server/<name>.py` `scripts/{a,b}.py` `docs/YYYY-MM-DD.md`",
        "`server/.venv/bin` `apps/quant/dist/index.html` `apps/quant/node_modules/.bin/`",
        "`.claude/intents/2026-09-10-login-alerts.md`",
        "`and/or` `owner/repo` `npm run build` `/api/theme`",
    ]))
    # Written for other repositories.
    put(tmp_path, ".claude/skills/fastapi-patterns/SKILL.md", "`server/elsewhere.py`\n")
    assert run_check(checker, "check_instruction_paths") == []
