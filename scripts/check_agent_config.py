#!/usr/bin/env python3
"""
scripts/check_agent_config.py

Validator for AI agent configuration across .claude/, .agents/, and related CI workflows.
Ensures entrypoints, skills, agents, settings, permissions, templates, mirror drift, and
the vendored-ECC boundary comply with repository standards.
"""

import fnmatch
import hashlib
import json
import os
import re
import sys
from pathlib import Path
from urllib.parse import urlparse

# Every lifecycle event Claude Code dispatches a hook for, as the hooks
# reference documents them (33 rows, in table order).
#
# This is a typo catcher, not a policy: `SessionStrat` has to fail loudly,
# because a hook under a misspelt event is simply never dispatched and nothing
# else in the repo would notice. That is why it stays a closed allowlist rather
# than becoming a deny list of events this project has decided against - an
# inverted check accepts every typo by construction.
#
# It held nine of the thirty-three, which rejected legitimate hooks: `Setup`,
# `PostToolUseFailure`, `FileChanged`, `InstructionsLoaded` and `PostCompact`
# among them. It is not, and never was, what keeps third-party hooks out -
# check_vendored_ecc enforces that by authorship, and does so under any event
# name. When the docs add an event, add it here.
VALID_HOOK_EVENTS = {
    "SessionStart", "Setup", "UserPromptSubmit", "UserPromptExpansion",
    "PreToolUse", "PermissionRequest", "PermissionDenied", "PostToolUse",
    "PostToolUseFailure", "PostToolBatch", "Notification", "MessageDisplay",
    "SubagentStart", "SubagentStop", "TaskCreated", "TaskCompleted",
    "Stop", "StopFailure", "TeammateIdle", "InstructionsLoaded",
    "ConfigChange", "CwdChanged", "DirectoryAdded", "FileChanged",
    "WorktreeCreate", "WorktreeRemove", "PreCompact", "PostCompact",
    "PreModelSwitch", "PostModelSwitch", "Elicitation", "ElicitationResult",
    "SessionEnd",
}

ROOT = Path(__file__).resolve().parent.parent

# The skills this repository authors and mirrors into .agents/skills/.
PROJECT_SKILLS = [
    "alembic-guard", "bedrock-eval", "frontend-module", "hunter-worker",
    "intent-planner", "kafka-stream", "security-audit", "testing", "review",
    "verify", "tier-trivial", "tier-small", "tier-complex", "systematic-debugging",
    "weekly-audit",
]

# ECC (github.com/affaan-m/ECC) is vendored deliberately narrowly: three skill
# directories installed project-local with
#   npx ecc-universal@<version> install --target claude-project --skills ...
# and no ECC rules, agents, commands, hooks or memory. docs/ECC.md records why each
# one is here and what was rejected.
#
# The boundary lives in this validator rather than in prose because the failure mode
# is silent drift. A later `--profile` install, or one hand-copied SKILL.md, adds
# always-loaded description lines and a second source of truth for testing, security
# or review - and nothing else in the repo would notice.
VENDORED_ECC_SKILLS = ["accessibility", "context-budget", "fastapi-patterns"]

def check_entrypoint(errors):
    claude_md = ROOT / ".claude" / "CLAUDE.md"
    if not claude_md.exists():
        errors.append(".claude/CLAUDE.md does not exist.")
        return

    content = claude_md.read_text(encoding="utf-8")
    if "@../AGENTS.md" not in content:
        errors.append(".claude/CLAUDE.md does not contain required import '@../AGENTS.md'.")

    # Resolve import relative to .claude/CLAUDE.md
    target = (claude_md.parent / "../AGENTS.md").resolve()
    if not target.exists():
        errors.append(f".claude/CLAUDE.md import target {target} does not exist.")

    # Ensure CLAUDE.md is not a bulk copy of AGENTS.md
    agents_md = ROOT / "AGENTS.md"
    if agents_md.exists():
        agents_len = len(agents_md.read_text(encoding="utf-8"))
        if len(content) > agents_len * 0.5:
            errors.append(".claude/CLAUDE.md appears to be a bulk copy of AGENTS.md rather than a minimal entrypoint.")


def parse_frontmatter(file_path):
    text = file_path.read_text(encoding="utf-8")
    if not text.startswith("---"):
        return {}, text

    parts = text.split("---", 2)
    if len(parts) < 3:
        return {}, text

    fm_text = parts[1]
    body = parts[2]

    # Simple YAML subset parser for frontmatter
    fm = {}
    current_key = None
    for line in fm_text.splitlines():
        line_str = line.strip()
        if not line_str or line_str.startswith("#"):
            continue
        if line_str.startswith("- ") and current_key:
            if not isinstance(fm[current_key], list):
                fm[current_key] = []
            fm[current_key].append(line_str[2:].strip())
        elif ":" in line:
            key, val = line.split(":", 1)
            key = key.strip()
            val = val.strip()
            current_key = key
            if val:
                fm[key] = val
            else:
                fm[key] = []
    return fm, body


def check_skills(errors):
    skills_dir = ROOT / ".claude" / "skills"
    if not skills_dir.is_dir():
        errors.append(".claude/skills directory missing.")
        return

    for name in PROJECT_SKILLS:
        skill_file = skills_dir / name / "SKILL.md"
        if not skill_file.exists():
            errors.append(f"Expected skill missing: {skill_file}")
            continue

        fm, body = parse_frontmatter(skill_file)
        if fm.get("name") != name:
            errors.append(f"Skill {skill_file} name in frontmatter '{fm.get('name')}' does not match directory name '{name}'.")

        # `paths` is a valid skill key, but it makes the skill load only when
        # Claude reaches a matching file through the Read tool. This repo's work
        # routes through Bash - that is the whole reason the hooks in
        # .claude/hooks/ exist (see _bash_targets.py) - so a path-gated skill
        # here never activates and never appears in the skill list. alembic-guard
        # and frontend-module were both invisible this way while this validator
        # reported green. Path-scoped prose belongs in .claude/rules/, which is
        # loaded by a different mechanism and is checked by check_rules below.
        if "paths" in fm:
            errors.append(
                f"Skill {skill_file} declares 'paths'. Skills here must stay "
                "unconditional: path-gated skills only load on a Read-tool touch, "
                "which this repo's Bash-first workflow does not produce. Move "
                "path-scoped guidance to .claude/rules/ instead."
            )


# AGENTS.md §2 sorts every agent into one of three roles, and the role is read
# from the name so it cannot be declared one way and named another:
#   `*-implementer` edits inside its area for a delegated step;
#   `*-reviewer`    is read-only and returns findings;
#   `verifier`      is read-only and returns the PASS/FAIL verdict.
# An agent outside the three has no contract with the orchestrator, which is how
# a second planner would arrive.
EXPECTED_AGENTS = [
    "verifier", "security-reviewer", "frontend-reviewer", "backend-reviewer",
    "docs-reviewer", "performance-reviewer", "backend-implementer",
    "frontend-implementer", "docs-implementer", "readme-implementer",
]


def agent_role(name):
    if name == "verifier":
        return "verifier"
    for suffix in ("reviewer", "implementer"):
        if name.endswith(f"-{suffix}"):
            return suffix
    return None


def check_agents(errors):
    agents_dir = ROOT / ".claude" / "agents"
    if not agents_dir.is_dir():
        errors.append(".claude/agents directory missing.")
        return

    expected_agents = EXPECTED_AGENTS
    for name in expected_agents:
        agent_file = agents_dir / f"{name}.md"
        if not agent_file.exists():
            errors.append(f"Expected agent missing: {agent_file}")
            continue

        fm, body = parse_frontmatter(agent_file)
        if fm.get("name") != name:
            errors.append(f"Agent {agent_file} name in frontmatter '{fm.get('name')}' does not match expected '{name}'.")

        skills = fm.get("skills", [])
        if isinstance(skills, str):
            skills = [skills]
        for s in skills:
            if not (ROOT / ".claude" / "skills" / s / "SKILL.md").exists():
                errors.append(f"Agent {name} references non-existent skill '{s}'.")

    for agent_file in sorted(agents_dir.glob("*.md")):
        fm, body = parse_frontmatter(agent_file)
        name = fm.get("name") or agent_file.stem
        role = agent_role(name)
        if role is None:
            errors.append(
                f"Agent {name} has no recognised role. Name it 'verifier', '*-reviewer' "
                "or '*-implementer' (AGENTS.md §2), so the orchestrator knows whether "
                "it may edit and what it returns."
            )
        if not re.search(r"^## Contract\b", body, re.MULTILINE):
            errors.append(
                f"Agent {name} has no '## Contract' section: purpose, invocation, scope, "
                "inputs, output, required verification, whether it may modify code, "
                "restrictions."
            )
        # Read-only by role, not by a pinned list: a new `*-reviewer` that kept
        # Write would otherwise pass, against the contract its name declares.
        if role in ("reviewer", "verifier"):
            tools = fm.get("tools", [])
            if isinstance(tools, str):
                tools = [tools]
            disallowed = fm.get("disallowedTools", [])
            if isinstance(disallowed, str):
                disallowed = [disallowed]
            if "Write" in tools or "Edit" in tools:
                errors.append(f"Reviewer/verifier agent {name} must not allow Write or Edit tools.")
            if "Write" not in disallowed or "Edit" not in disallowed:
                errors.append(f"Reviewer/verifier agent {name} must declare Write and Edit in disallowedTools.")
        # The verifier and workflow-gate.py judge the primary working tree. An
        # implementer in a worktree leaves its edits where neither can see them,
        # and a verifier in one judges a tree nobody is going to ship.
        if role in ("verifier", "implementer") and "isolation" in fm:
            errors.append(
                f"Agent {name} must not specify an 'isolation' key: the verifier and "
                "the workflow gate inspect the primary working tree."
            )


def _pattern_covers(pattern, rel):
    """Does a Read/Edit rule body cover `rel`, under gitignore semantics?

    Not a full gitignore engine - it resolves the shapes this settings file
    actually uses. fnmatch alone is wrong here: it reads `**/` as a literal
    path segment, so `Read(**/.env.*)` looked like it missed `.env.example`
    while Claude Code would have blocked the file. Bare filenames match at any
    depth, which is why `Read(.env)` and `Read(**/.env)` are equivalent.
    """
    pat = pattern.strip()
    if pat.startswith("./"):
        pat = pat[2:]
    if pat.startswith("**/"):
        pat = pat[3:]  # `**/x` matches at the root as well as any depth
    candidates = [rel]
    if "/" not in pat:
        candidates.append(rel.rsplit("/", 1)[-1])
    return any(fnmatch.fnmatch(c, pat) for c in candidates)


def check_settings(errors):
    settings_file = ROOT / ".claude" / "settings.json"
    if not settings_file.exists():
        errors.append(".claude/settings.json missing.")
        return

    try:
        data = json.loads(settings_file.read_text(encoding="utf-8"))
    except Exception as e:
        errors.append(f".claude/settings.json is invalid JSON: {e}")
        return

    # .env.example is tracked and is the documented variable reference, so no
    # deny rule may cover it. The old test looked for the literal string
    # ".env.example" in the rule, which a glob like "Read(./.env*)" never
    # contains - so the one rule that actually blocked the file passed this
    # check for as long as it existed. Resolve the glob instead.
    example = ROOT / ".env.example"
    perms = data.get("permissions", {}).get("deny", [])
    if example.exists():
        # Read and Edit are the only rule types file permissions are checked
        # against, and a `!` rule is a gitignore negation carving paths out of
        # the rules listed before it - so this has to be evaluated in order,
        # per tool, rather than rule by rule.
        covered: dict[str, str] = {}
        for deny_rule in perms:
            m = re.match(r"^(\w+)\((.*)\)$", deny_rule.strip())
            if not m:
                continue
            tool, body = m.group(1), m.group(2)
            if tool not in ("Read", "Edit"):
                continue
            if body.startswith("!"):
                if _pattern_covers(body[1:], ".env.example"):
                    covered.pop(tool, None)
            elif _pattern_covers(body, ".env.example"):
                covered[tool] = deny_rule
        for tool in sorted(covered):
            errors.append(
                f"permissions.deny rule '{covered[tool]}' matches tracked "
                f".env.example and nothing carves it back out. Add a "
                f"'{tool}(!**/.env.example)' negation after it."
            )

    # `includeCoAuthoredBy` is deprecated in favour of `attribution`, and `true`
    # was the default anyway, so the key was deleted rather than translated - the
    # docs give no mapping between the two, and attribution is still added.
    #
    # Its absence used to be load-bearing in the other direction: ECC's
    # scripts/lib/install/apply.js writes `"includeCoAuthoredBy": false` on any
    # install into a Claude target *unless an explicit preference is already
    # present*, and docs/ECC.md recorded the `true` as pre-empting that. An
    # assertion is a better guard than a placeholder value: if an ECC install (or
    # anything else) puts the deprecated key back, CI says so instead of the
    # Co-Authored-By trailer quietly switching off.
    if "includeCoAuthoredBy" in data:
        errors.append(
            "permissions: '.claude/settings.json' sets the deprecated "
            "'includeCoAuthoredBy' key. Attribution is on by default, so remove "
            "it; use 'attribution' only to hide or change the trailer. If an ECC "
            "install wrote it back, see docs/ECC.md 'Why there is no attribution key'."
        )

    hooks = data.get("hooks", {})
    for event_name, hook_list in hooks.items():
        # Restricting this to the two tool events rejected every other valid
        # Claude Code lifecycle event - SessionStart among them, which is the
        # documented way to prepare a repo for Claude Code on the web.
        if event_name not in VALID_HOOK_EVENTS:
            errors.append(
                f"Invalid hook event name: {event_name} "
                f"(expected one of {', '.join(sorted(VALID_HOOK_EVENTS))})"
            )
        for item in hook_list:
            matcher = item.get("matcher", "")
            tools = {t for t in re.split(r"[|,\s]+", matcher) if t}
            for h in item.get("hooks", []):
                # `if` filters a hook on a permission rule that names one tool,
                # and it holds exactly one rule - no lists. On a group matching
                # both Write and Edit that means an `if: "Edit(...)"` silently
                # stops the hook running for Write, which is how the CSP-hash
                # and migration-immutability gates would come to be enforced on
                # one write path and not the other. That asymmetry is the exact
                # bug .claude/hooks/_bash_targets.py was written to close.
                if "if" in h and {"Write", "Edit"} <= tools:
                    errors.append(
                        f"Hook under {event_name} sets 'if' on a group whose "
                        f"matcher '{matcher}' covers both Write and Edit. An "
                        "`if` rule names a single tool, so it would disable the "
                        "hook for the other one. Split the group by tool first, "
                        "or keep the script's own path test."
                    )
                cmd = h.get("command", "")
                if ".claude/hooks/" in cmd:
                    # Clean command token to find relative script path
                    clean_cmd = cmd.replace('"$CLAUDE_PROJECT_DIR"/', "").replace("$CLAUDE_PROJECT_DIR/", "")
                    script_rel = clean_cmd.strip('"\'')
                    script_path = ROOT / script_rel
                    if not script_path.exists():
                        errors.append(f"Settings references missing hook script: {script_path}")
                    elif not os.access(script_path, os.X_OK):
                        errors.append(f"Hook script is not executable: {script_path}")


READONLY_GUARD = ".claude/hooks/readonly-bash.py"


def read_only_agents():
    """Agents that remove both Write and Edit from themselves.

    The same criterion readonly-bash.py applies at runtime, and the one
    check_agents already demands of the reviewers and the verifier.
    """
    agents_dir = ROOT / ".claude" / "agents"
    names = []
    for agent_file in sorted(agents_dir.glob("*.md")) if agents_dir.is_dir() else []:
        fm, _body = parse_frontmatter(agent_file)
        disallowed = fm.get("disallowedTools", [])
        if isinstance(disallowed, str):
            disallowed = [t.strip() for t in disallowed.strip("[]").split(",")]
        if {"Write", "Edit"} <= set(disallowed):
            names.append(fm.get("name") or agent_file.stem)
    return names


def check_readonly_guard(errors):
    """A read-only agent's promise is enforced for Bash, not only stated.

    `disallowedTools` removes Write and Edit, but Bash can still `sed -i`,
    redirect into a file and `git commit`. A subagent inherits the main session's
    acceptEdits, auto or bypassPermissions mode and ignores its own
    `permissionMode`, so readonly-bash.py is what holds it to the promise. It has
    to be registered in settings.json: Claude Code skips a project subagent's
    frontmatter hooks until workspace trust is accepted, and never runs them
    under `-p`.
    """
    readonly = read_only_agents()
    if not readonly:
        return
    try:
        data = json.loads((ROOT / ".claude" / "settings.json").read_text(encoding="utf-8"))
    except Exception:
        return  # check_settings already reported the missing or invalid file.
    for item in data.get("hooks", {}).get("PreToolUse", []):
        matcher = item.get("matcher", "")
        tools = {t for t in re.split(r"[|,\s]+", matcher) if t}
        if matcher in ("", "*") or "Bash" in tools:
            if any(READONLY_GUARD in h.get("command", "") for h in item.get("hooks", [])):
                return
    errors.append(
        f"Agents {', '.join(readonly)} remove Write and Edit from themselves, but no "
        f"PreToolUse hook on Bash runs {READONLY_GUARD}, so Bash can still `sed -i`, "
        "redirect into a file and `git commit` for them. Register it in "
        ".claude/settings.json: frontmatter hooks on a project subagent are skipped "
        "until workspace trust is accepted, and never run under -p."
    )


WORKFLOW_GATE = ".claude/hooks/workflow-gate.py"
WORKFLOW_EVENTS = ("SessionStart", "SubagentStart", "SubagentStop", "Stop")
VERDICT_LINES = ("Final status: PASS", "Final status: FAIL")


SHELL_GUARDS = (".claude/hooks/protect-bash-writes.py", READONLY_GUARD)


def check_shell_guards_cover_powershell(errors):
    """The shell guards see the PowerShell tool as well as Bash.

    On Windows the PowerShell tool runs shell commands for claude.ai accounts,
    and a hook matched on `Bash` alone never sees them, so the migration,
    secret, egress and read-only rules would not apply (20260928-CS2).
    """
    try:
        data = json.loads((ROOT / ".claude" / "settings.json").read_text(encoding="utf-8"))
    except Exception:
        return  # check_settings already reported the missing or invalid file.
    for item in data.get("hooks", {}).get("PreToolUse", []):
        matcher = item.get("matcher", "")
        tools = {t for t in re.split(r"[|,\s]+", matcher) if t}
        guards = [g for g in SHELL_GUARDS if any(g in h.get("command", "") for h in item.get("hooks", []))]
        if guards and matcher not in ("", "*") and not {"Bash", "PowerShell"} <= tools:
            errors.append(
                f"PreToolUse matcher '{matcher}' runs {', '.join(guards)} but does not cover "
                "both Bash and PowerShell; match 'Bash|PowerShell' so commands run through "
                "the PowerShell tool are checked too."
            )


def check_workflow_gate(errors):
    """AGENTS.md §2's verification loop is enforced by a hook, not only stated.

    workflow-gate.py needs all four registrations to work: SessionStart records
    the base the session's changes are measured from, SubagentStart the tree
    the verifier starts on, SubagentStop the verifier's verdict for that tree,
    and Stop refuses to end an unverified turn once. Losing
    any one of them silently turns the loop back into prose. The verdict lines
    are what the hook parses, so they have to stay in verifier.md verbatim.
    """
    verifier = ROOT / ".claude" / "agents" / "verifier.md"
    if not verifier.exists():
        return  # check_agents already reported the missing agent.
    text = verifier.read_text(encoding="utf-8")
    for line in VERDICT_LINES:
        if line not in text:
            errors.append(
                f"verifier.md no longer contains the verdict line '{line}', which "
                f"{WORKFLOW_GATE} parses to record the verdict."
            )
    try:
        data = json.loads((ROOT / ".claude" / "settings.json").read_text(encoding="utf-8"))
    except Exception:
        return  # check_settings already reported the missing or invalid file.
    hooks = data.get("hooks", {})
    for event in WORKFLOW_EVENTS:
        registered = False
        for item in hooks.get(event, []):
            matcher = item.get("matcher", "")
            names = {t for t in re.split(r"[|,\s]+", matcher) if t}
            if event.startswith("Subagent") and matcher not in ("", "*") and "verifier" not in names:
                continue
            if any(WORKFLOW_GATE in h.get("command", "") for h in item.get("hooks", [])):
                registered = True
        if not registered:
            where = " with a matcher that covers 'verifier'" if event.startswith("Subagent") else ""
            errors.append(
                f"{WORKFLOW_GATE} is not registered under {event}{where}; the "
                "verification loop in AGENTS.md §2 is unenforced without it."
            )


# AGENTS.md §2: a task's tier sets the effort it runs at, and nothing switches the
# model. Each model keeps its own prompt cache, so a mid-turn switch re-reads the
# whole conversation uncached, while an effort change on Opus 5.5 keeps it. The
# session pins the model in settings.json, every agent pins the same one rather
# than `inherit`, and a tier skill carries `effort` and no `model` - a `model` key
# there would be exactly the switch this rules out. Moving to a new model is a
# deliberate edit of PINNED_MODEL, not drift in one file.
PINNED_MODEL = "claude-opus-5-5"
TIER_EFFORT = {"tier-trivial": "low", "tier-small": "medium", "tier-complex": "xhigh"}
VALID_EFFORTS = {"low", "medium", "high", "xhigh", "max"}
TIER_CARRY = ".claude/hooks/tier-carry.py"


def check_model_pin(errors):
    """The session and every agent run on PINNED_MODEL, at an explicit effort.

    An agent with no `effort` inherits the session's level for the turn, so a
    verifier briefed from a TRIVIAL turn would run at `low`.
    """
    try:
        data = json.loads((ROOT / ".claude" / "settings.json").read_text(encoding="utf-8"))
    except Exception:
        data = None  # check_settings already reported the missing or invalid file.
    if isinstance(data, dict) and data.get("model") != PINNED_MODEL:
        errors.append(
            f".claude/settings.json sets model {data.get('model')!r}, not {PINNED_MODEL!r}. "
            "AGENTS.md §2 pins the session so a tier changes effort, never the model."
        )

    agents_dir = ROOT / ".claude" / "agents"
    for agent_file in sorted(agents_dir.glob("*.md")) if agents_dir.is_dir() else []:
        fm, _body = parse_frontmatter(agent_file)
        name = fm.get("name") or agent_file.stem
        if fm.get("model") != PINNED_MODEL:
            errors.append(
                f"Agent {name} sets model {fm.get('model')!r}, not {PINNED_MODEL!r}. Pin it "
                "rather than `inherit`, so it never runs on whatever the session is on."
            )
        if fm.get("effort") not in VALID_EFFORTS:
            errors.append(
                f"Agent {name} sets effort {fm.get('effort')!r}; give it one of "
                f"{', '.join(sorted(VALID_EFFORTS))}, or it inherits the turn's tier level."
            )


def check_tier_skills(errors):
    """Each tier skill sets its effort and no model, and the tier carries over.

    A skill's `effort` lasts the turn that invoked it, so tier-carry.py has to run
    on every prompt to remind the orchestrator to invoke it again.
    """
    for name, effort in TIER_EFFORT.items():
        skill_file = ROOT / ".claude" / "skills" / name / "SKILL.md"
        if not skill_file.exists():
            continue  # check_skills already reported the missing skill.
        fm, _body = parse_frontmatter(skill_file)
        if fm.get("effort") != effort:
            errors.append(
                f"Skill {name} sets effort {fm.get('effort')!r}; AGENTS.md §2 gives "
                f"its tier {effort!r}."
            )
        if "model" in fm:
            errors.append(
                f"Skill {name} declares 'model'. A tier changes effort only: a model "
                "switch re-reads the whole conversation uncached, every turn."
            )

    agents_md = ROOT / "AGENTS.md"
    if agents_md.exists():
        text = agents_md.read_text(encoding="utf-8")
        for name in TIER_EFFORT:
            if f"`{name}`" not in text:
                errors.append(f"AGENTS.md does not name the tier skill `{name}`.")

    try:
        data = json.loads((ROOT / ".claude" / "settings.json").read_text(encoding="utf-8"))
    except Exception:
        return  # check_settings already reported the missing or invalid file.
    for item in data.get("hooks", {}).get("UserPromptSubmit", []):
        if any(TIER_CARRY in h.get("command", "") for h in item.get("hooks", [])):
            return
    errors.append(
        f"{TIER_CARRY} is not registered under UserPromptSubmit; a tier skill's effort "
        "lasts one turn, and nothing reminds the orchestrator to invoke it again."
    )


def check_mirror_drift(errors):
    claude_skills = ROOT / ".claude" / "skills"
    agents_skills = ROOT / ".agents" / "skills"

    # Derived, not hand-listed. The literal list named four of the seven
    # mirrored skills, so review/, testing/ and verify/ could drift apart
    # silently - the exact failure this check exists to prevent.
    mirrored_skills = sorted(
        d.name for d in agents_skills.iterdir()
        if d.is_dir() and (d / "SKILL.md").exists()
    ) if agents_skills.is_dir() else []
    if not mirrored_skills:
        errors.append(f"No mirrored skills found under {agents_skills}.")
    for name in mirrored_skills:
        c_file = claude_skills / name / "SKILL.md"
        a_file = agents_skills / name / "SKILL.md"

        if not c_file.exists():
            errors.append(f".claude skill missing for mirror check: {c_file}")
            continue
        if not a_file.exists():
            errors.append(f".agents skill missing for mirror check: {a_file}")
            continue

        if c_file.read_bytes() != a_file.read_bytes():
            errors.append(f"Mirror drift detected: {c_file} and {a_file} are not byte-identical.")

    claude_rules = ROOT / ".claude" / "rules"
    agents_rules = ROOT / ".agents" / "rules"
    if claude_rules.is_dir() and agents_rules.is_dir():
        c_rules = sorted(f.name for f in claude_rules.glob("*.md") if f.is_file())
        a_rules = sorted(f.name for f in agents_rules.glob("*.md") if f.is_file())
        for missing in sorted(set(c_rules) - set(a_rules)):
            errors.append(f".agents/rules missing mirrored rule file: {agents_rules / missing}")
        for extra in sorted(set(a_rules) - set(c_rules)):
            errors.append(f"Unrecognised rule file in .agents/rules not in .claude/rules: {agents_rules / extra}")
        for name in sorted(set(c_rules) & set(a_rules)):
            c_rule = claude_rules / name
            a_rule = agents_rules / name
            if c_rule.read_bytes() != a_rule.read_bytes():
                errors.append(f"Rule mirror drift detected: {c_rule} and {a_rule} are not byte-identical.")


def check_templates(errors):
    templates_dir = ROOT / ".claude" / "templates"
    for t_name in ["intent.md", "spec.md"]:
        t_file = templates_dir / t_name
        if not t_file.exists():
            errors.append(f"Template missing: {t_file}")
            continue

        text = t_file.read_text(encoding="utf-8")
        if "$env:" in text:
            errors.append(f"Template {t_file} contains PowerShell '$env:' syntax.")
        if "--fix" in text and "check_docs.py --fix" in text:
            errors.append(f"Template {t_file} contains mutating '--fix' in verification block.")


def check_rules(errors):
    """.claude/rules/ holds the path-scoped tables AGENTS.md delegates to.

    They are loaded only when Claude touches a matching file, so each one has to
    declare a 'paths' frontmatter list - without it the file either never loads
    or loads on every session, and the token budget AGENTS.md 'Navigating This
    Repo' relies on is gone either way.
    """
    rules_dir = ROOT / ".claude" / "rules"
    if not rules_dir.is_dir():
        errors.append(".claude/rules directory missing.")
        return

    expected_rules = [
        "navigation.md",
        "reference-docs.md",
        "database.md",
        "hunter-worker.md",
        "python-async.md",
        "design-system.md",
        "orchestration.md",
        "quant-worker.md",
    ]
    for name in expected_rules:
        rule_file = rules_dir / name
        if not rule_file.exists():
            errors.append(f"Expected rules file missing: {rule_file}")
            continue

        fm, body = parse_frontmatter(rule_file)
        paths = fm.get("paths", [])
        if isinstance(paths, str):
            paths = [paths]
        if not paths:
            errors.append(f"Rules file {rule_file} does not declare a non-empty 'paths' frontmatter list.")


def check_prohibited_config(errors):
    # .claude/rules is deliberately absent from this list: it is a supported
    # path-scoped config directory and is validated by check_rules above.
    prohibited = [
        ROOT / ".claudeignore",
        ROOT / ".claude" / "commands",
        ROOT / ".claude" / "adrs",
        ROOT / ".claude" / "memory",
    ]
    for path in prohibited:
        if path.exists():
            errors.append(f"Prohibited agent configuration path exists: {path}")


def check_vendored_ecc(errors):
    """ECC stays inside the three skills it was vendored for.

    .claude/skills/ is flat: ECC's claude-project adapter copies skill directories
    straight into it, alongside the project's own. Nothing in that layout records
    which side a directory belongs to, so this check does: the set of directories is
    closed, and every vendored one has to keep the `origin: ECC` frontmatter marker
    the installer wrote. Losing the marker means the file was hand-edited, which
    breaks ECC's content-digest upgrade path as surely as deleting it would.
    """
    skills_dir = ROOT / ".claude" / "skills"
    if not skills_dir.is_dir():
        return  # check_skills already reported the missing directory.

    present = {d.name for d in skills_dir.iterdir() if d.is_dir()}
    for name in sorted(present - set(PROJECT_SKILLS) - set(VENDORED_ECC_SKILLS)):
        errors.append(
            f"Unrecognised skill directory .claude/skills/{name}: it is neither a "
            "project skill nor one of the vendored ECC skills. Add it to "
            "PROJECT_SKILLS or VENDORED_ECC_SKILLS (and to docs/ECC.md) on purpose, "
            "or remove it - an unlisted skill costs always-loaded context silently."
        )

    installed = sorted(present & set(VENDORED_ECC_SKILLS))
    for name in installed:
        skill_file = skills_dir / name / "SKILL.md"
        if not skill_file.exists():
            errors.append(f"Vendored ECC skill missing its SKILL.md: {skill_file}")
            continue
        fm, _body = parse_frontmatter(skill_file)
        if fm.get("origin") != "ECC":
            errors.append(
                f"Vendored skill {skill_file} has lost its 'origin: ECC' marker. "
                "ECC-owned files are replaced by the installer, never hand-edited."
            )

    # The install-state is what makes the integration reversible: uninstall removes
    # only the paths recorded in it. Skills without it are an orphaned copy.
    state_file = ROOT / ".claude" / "ecc" / "install-state.json"
    if installed:
        if not state_file.exists():
            errors.append(
                f"Vendored ECC skills are present but {state_file} is missing; "
                "the install is no longer uninstallable."
            )
        else:
            try:
                state = json.loads(state_file.read_text(encoding="utf-8"))
            except Exception as e:
                errors.append(f"{state_file} is invalid JSON: {e}")
            else:
                check_ecc_digests(state, installed, errors)
    elif state_file.exists():
        errors.append(
            f"{state_file} exists but no vendored ECC skill does. Run "
            "`npx ecc-universal@<version> uninstall --target claude-project`."
        )

    # Hooks stay project-owned. ECC ships 24 of them and this repo runs none: two of
    # its events are not even in VALID_HOOK_EVENTS, and its GateGuard hook blocks the
    # first edit to every file. check_settings validates the events; this validates
    # the authorship, so a third-party hook cannot arrive under a valid event name.
    settings_file = ROOT / ".claude" / "settings.json"
    if settings_file.exists():
        try:
            data = json.loads(settings_file.read_text(encoding="utf-8"))
        except Exception:
            return  # check_settings already reported the parse failure.
        for event_name, hook_list in data.get("hooks", {}).items():
            for item in hook_list:
                for h in item.get("hooks", []):
                    cmd = h.get("command", "")
                    if ".claude/hooks/" not in cmd:
                        errors.append(
                            f"Hook under {event_name} does not run a script from "
                            f".claude/hooks/: {cmd[:60]!r}. Hooks in this repo are "
                            "project-owned; ECC hooks are deliberately not installed."
                        )


def _ecc_relative(destination):
    """The install-state's absolute destinationPath, as a path under .claude/.

    The installer recorded the machine it ran on (`/home/user/myPortfolio/.claude/...`),
    so only the part after the last `/.claude/` names the file in this checkout.
    """
    marker = "/.claude/"
    text = str(destination).replace("\\", "/")
    return text.rsplit(marker, 1)[1] if marker in text else None


def check_ecc_digests(state, installed, errors):
    """Each vendored file still has the bytes the installer wrote.

    The `origin: ECC` marker only catches an edit that removes it. ECC's upgrade
    path compares `contentSha256` to decide whether a file is still its own, so
    any hand edit, marker kept or not, strands the skill. A CRLF checkout is
    compared after normalising line endings, so a Windows clone does not fail.
    """
    recorded = {}
    for op in state.get("operations", []):
        if not isinstance(op, dict) or op.get("kind") != "copy-file":
            continue
        rel = _ecc_relative(op.get("destinationPath", ""))
        if rel:
            recorded[rel] = op.get("contentSha256")

    for name in installed:
        rel = f"skills/{name}/SKILL.md"
        expected = recorded.get(rel)
        if not expected:
            errors.append(
                f".claude/ecc/install-state.json records no copy-file operation for "
                f".claude/{rel}; reinstall it with ecc-universal rather than copying it."
            )
            continue
        path = ROOT / ".claude" / rel
        if not path.is_file():
            continue  # check_vendored_ecc already reported the missing file.
        data = path.read_bytes()
        digests = {hashlib.sha256(data).hexdigest(), hashlib.sha256(data.replace(b"\r\n", b"\n")).hexdigest()}
        if expected not in digests:
            errors.append(
                f"Vendored ECC skill .claude/{rel} no longer matches the contentSha256 in "
                ".claude/ecc/install-state.json: it was edited by hand. Revert it, or "
                "upgrade through the installer (docs/ECC.md)."
            )


PERMITTED_PROJECT_PLUGINS = {
    "playwright@claude-plugins-official",
    "pyright-lsp@claude-plugins-official",
    "code-simplifier@claude-plugins-official",
    "frontend-design@claude-plugins-official",
    "session-report@claude-plugins-official",
}
# The marketplace every clone knows without being told. Any other one a `true`
# entry names has to be declared in `extraKnownMarketplaces`, or the plugin loads
# nothing outside the machine that happens to have it: `frontend-design` was
# enabled from `anthropic-plugin-directory` and `rj-mods` from a local `rj-mods`
# marketplace, and a cloud session knew neither. A `false` entry needs no source:
# it switches off a plugin enabled at user scope, which project settings outrank.
BUILT_IN_MARKETPLACES = {"claude-plugins-official"}

VALID_ANTIGRAVITY_HOOK_EVENTS = {
    "SessionStart",
    "PreToolUse",
    "PostToolUse",
    "PreInvocation",
    "PostInvocation",
    "Stop",
}


def check_antigravity_config(errors):
    """Validate .agents/hooks.json and .antigravity/ stubs.

    Antigravity executes hooks defined in .agents/hooks.json with cwd set to
    .agents/. A command written as `python3 .agents/hooks/x.py` doubles the
    prefix to `.agents/.agents/hooks/x.py` and fails at runtime. Additionally,
    PreToolUse and PostToolUse matchers must cover Antigravity 2.0's `write_file`
    and `edit_file` tools.
    """
    hooks_file = ROOT / ".agents" / "hooks.json"
    if not hooks_file.exists():
        errors.append(".agents/hooks.json missing.")
    else:
        try:
            data = json.loads(hooks_file.read_text(encoding="utf-8"))
        except Exception as e:
            errors.append(f".agents/hooks.json is invalid JSON: {e}")
            data = {}
        agents_dir = hooks_file.parent
        for group_name, group_spec in data.items() if isinstance(data, dict) else []:
            if not isinstance(group_spec, dict):
                continue
            for event_name, entries in group_spec.items():
                if event_name == "enabled":
                    continue
                if event_name not in VALID_ANTIGRAVITY_HOOK_EVENTS:
                    errors.append(
                        f"Invalid Antigravity hook event in .agents/hooks.json ({group_name}): {event_name}"
                    )
                    continue
                if not isinstance(entries, list):
                    continue
                for entry in entries:
                    if not isinstance(entry, dict):
                        continue
                    if event_name in ("PreToolUse", "PostToolUse"):
                        matcher = entry.get("matcher", "")
                        tools = {t for t in re.split(r"[|,\s]+", matcher) if t}
                        if not {"write_file", "edit_file"} <= tools:
                            errors.append(
                                f".agents/hooks.json {event_name} matcher '{matcher}' must cover "
                                "both 'write_file' and 'edit_file' for Antigravity 2.0."
                            )
                        handlers = entry.get("hooks", [])
                    else:
                        handlers = [entry]
                    for h in handlers:
                        cmd = h.get("command", "") if isinstance(h, dict) else ""
                        for token in cmd.split():
                            if token.endswith(".py") or token.endswith(".sh"):
                                resolved = agents_dir / token
                                if not resolved.exists():
                                    errors.append(
                                        f".agents/hooks.json ({event_name}) command '{cmd}' "
                                        f"does not resolve relative to .agents/: missing {resolved}"
                                    )

    for stub, target_ref in (
        ("instructions.md", "AGENTS.md"),
        ("architecture.md", "docs/ARCHITECTURE.md"),
    ):
        stub_path = ROOT / ".antigravity" / stub
        if not stub_path.exists():
            errors.append(f".antigravity/{stub} missing.")
        elif target_ref not in stub_path.read_text(encoding="utf-8"):
            errors.append(f".antigravity/{stub} does not reference {target_ref}.")


def check_plugins(errors):
    """Plugins enabled in .claude/settings.json must stay within the budgeted set.

    Multi-skill plugins inject unbudgeted always-loaded context (e.g. streaming,
    hyperframes, figma). Any enabled plugin must be in PERMITTED_PROJECT_PLUGINS.
    """
    settings_file = ROOT / ".claude" / "settings.json"
    if not settings_file.exists():
        return
    try:
        data = json.loads(settings_file.read_text(encoding="utf-8"))
    except Exception:
        return
    plugins = data.get("enabledPlugins", {})
    declared = BUILT_IN_MARKETPLACES | set(data.get("extraKnownMarketplaces") or {})
    for plugin, enabled in plugins.items():
        if enabled and plugin not in PERMITTED_PROJECT_PLUGINS:
            errors.append(
                f"Plugin '{plugin}' is enabled in .claude/settings.json but not in "
                "PERMITTED_PROJECT_PLUGINS. Multi-skill plugins inject unbudgeted "
                "always-loaded context. Disable it or explicitly permit it in "
                "scripts/check_agent_config.py."
            )
        marketplace = plugin.rpartition("@")[2] if "@" in plugin else ""
        if enabled and marketplace not in declared:
            errors.append(
                f"Plugin '{plugin}' is enabled from marketplace '{marketplace}', which is "
                "neither claude-plugins-official nor declared in extraKnownMarketplaces, "
                "so a fresh clone cannot load it. Enable it in your user settings instead, "
                "or declare its marketplace's source."
            )


# `permissions.allow` pre-approves a command for every session on every clone, so
# each entry names one exact command (spec 2026-12-11 §9). A `*` lets arguments
# through that were never reviewed - pytest's `--basetemp` deletes a directory -
# and an environment assignment in front is matched only for variables Claude
# Code knows to be harmless. So an entry is a plain word list: letters, digits,
# spaces and `./_-`, which also keeps out `=`, `;`, `&`, `|`, `$`, quotes and
# backticks. Hooks still run first either way.
ALLOW_RULE = re.compile(r"Bash\([A-Za-z0-9 ./_-]+\)")


def check_permission_allow(errors):
    settings_file = ROOT / ".claude" / "settings.json"
    try:
        data = json.loads(settings_file.read_text(encoding="utf-8"))
    except Exception:
        return  # check_settings already reported it.
    for rule in (data.get("permissions") or {}).get("allow") or []:
        if not isinstance(rule, str) or not ALLOW_RULE.fullmatch(rule):
            errors.append(
                f"permissions.allow entry {rule!r} is not one exact Bash command: no '*', "
                "no 'VAR=' prefix, and no tool but Bash."
            )


# An MCP server is a tool an agent calls with whatever arguments it was talked
# into, so every one in committed configuration is a reviewed decision - the
# same shape as PERMITTED_PROJECT_PLUGINS above.
#
# A loopback URL needs no entry: it carries no credential and reaches only what
# the developer already runs locally (Supabase's CLI stack serves MCP at
# http://localhost:54321/mcp). Anything else - a `command`, an `npx -y` download,
# a remote URL - has to be named here, with the reason beside it.
#
# This replaced a launcher that read DATABASE_URL out of .env and ran `npx -y
# @modelcontextprotocol/server-postgres <url>`: an unpinned download of a
# deprecated server whose read-only transaction a stacked query escapes, holding
# the API's own credential on its command line. Nothing here would have noticed.
PERMITTED_MCP_SERVERS: set[str] = set()

LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}
# The keys MCP clients read a remote server's address from.
MCP_URL_KEYS = ("serverUrl", "url", "httpUrl")
# What else a loopback entry may carry. Not `headers`, `env` or `args`: each is
# somewhere a token or a connection string ends up committed.
MCP_HARMLESS_KEYS = {"type", "transport", "disabled", "description"}
# Where the tools this repository has been opened with keep project MCP servers.
MCP_CONFIG_FILES = [".mcp.json", ".vscode/mcp.json", ".cursor/mcp.json",
                    ".amazonq/mcp.json", ".gemini/settings.json"]


def mcp_config_files():
    files = []
    agents_dir = ROOT / ".agents"
    if agents_dir.is_dir():
        files.extend(sorted(agents_dir.rglob("mcp_config.json")))
    for rel in MCP_CONFIG_FILES:
        path = ROOT / rel
        if path.exists():
            files.append(path)
    return files


def check_mcp_servers(errors):
    for path in mcp_config_files():
        rel = path.relative_to(ROOT).as_posix()
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except Exception as e:
            errors.append(f"{rel} is invalid JSON: {e}")
            continue
        servers = data.get("mcpServers") if isinstance(data, dict) else None
        if not isinstance(servers, dict):
            # A settings file that happens to configure no server is not an error.
            if path.name != "settings.json":
                errors.append(f"{rel} has no 'mcpServers' object.")
            continue
        for name, spec in servers.items():
            if name in PERMITTED_MCP_SERVERS:
                continue
            spec = spec if isinstance(spec, dict) else {}
            # Every address the entry carries has to be loopback, not the first
            # one found: which key a client reads when two are present is the
            # client's business, and a remote `url` beside a local `serverUrl`
            # would otherwise ride through.
            urls = [spec[key] for key in MCP_URL_KEYS if key in spec]
            hosts = [urlparse(u).hostname if isinstance(u, str) else None for u in urls]
            extra = set(spec) - set(MCP_URL_KEYS) - MCP_HARMLESS_KEYS
            if urls and all(h in LOOPBACK_HOSTS for h in hosts) and not extra:
                continue
            errors.append(
                f"MCP server '{name}' in {rel} is neither a loopback URL nor in "
                "PERMITTED_MCP_SERVERS. A server that runs a command or reaches a "
                "remote host is a reviewed decision: add it to PERMITTED_MCP_SERVERS "
                "in scripts/check_agent_config.py with the reason, pinned and without "
                "a credential in its arguments."
            )


# `file://` and an absolute home directory name one machine. The ten Antigravity
# plugin agents linked their contracts as file:///Users/<account>/myPortfolio/...,
# which resolved for exactly one checkout and published a local account name.
MACHINE_PATH = re.compile(r"file://|(?<![\w.~-])/(?:Users|home)/[A-Za-z0-9._-]+/|[A-Za-z]:\\Users\\")

# Instructions and tool configuration an agent reads. .claude/intents, specs and
# ecc/install-state.json are records, not instructions, and are left alone.
AGENT_CONFIG_GLOBS = [
    "AGENTS.md",
    ".claude/CLAUDE.md",
    ".claude/REVIEW.md",
    ".claude/settings.json",
    ".claude/agents/*.md",
    ".claude/rules/*.md",
    ".claude/skills/*/SKILL.md",
    ".claude/templates/*.md",
    ".agents/**/*.md",
    ".agents/**/*.json",
    ".agents/**/*.py",
    ".antigravity/**/*.md",
    ".codex/**/*.md",
    ".amazonq/**/*.md",
]


def agent_config_files():
    seen = {}
    for pattern in AGENT_CONFIG_GLOBS:
        for path in ROOT.glob(pattern):
            if path.is_file():
                seen[path] = None
    return sorted(seen)


def check_machine_paths(errors):
    for path in agent_config_files():
        rel = path.relative_to(ROOT).as_posix()
        text = path.read_text(encoding="utf-8", errors="replace")
        for number, line in enumerate(text.splitlines(), 1):
            if MACHINE_PATH.search(line):
                errors.append(
                    f"{rel}:{number} names one machine (a file:// URL or an absolute "
                    "home-directory path). Use a path relative to the repository."
                )
                break

    # The links those agents carry instead have to land on a real contract.
    plugins_dir = ROOT / ".agents" / "plugins"
    if plugins_dir.is_dir():
        for agent_file in sorted(plugins_dir.glob("*/agents/*.md")):
            rel = agent_file.relative_to(ROOT).as_posix()
            text = agent_file.read_text(encoding="utf-8", errors="replace")
            for target in re.findall(r"\]\(([^)\s]+\.md)\)", text):
                if "://" in target:
                    continue
                if not (agent_file.parent / target).exists():
                    errors.append(f"{rel} links to '{target}', which does not exist.")


def check_antigravityignore(errors):
    """.antigravityignore must not hide what .agents/ is built on, and must hide secrets.

    `.claude/` was listed as "another AI tool's config", while .agents/rules links
    into it, the plugin agents read their contracts from it and the guards read
    .claude/hooks/. And only the exact name `.env` was ignored, so `.env.local` and
    `.env.production` were ordinary files to Antigravity.
    """
    path = ROOT / ".antigravityignore"
    if not path.exists():
        return
    entries = [
        line.strip() for line in path.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.strip().startswith("#")
    ]
    if any(e.strip("/") == ".claude" for e in entries):
        errors.append(
            ".antigravityignore ignores .claude/, which .agents/rules, the plugin "
            "agents' contracts and the guards all read. Remove the entry."
        )
    if ".env*" not in entries:
        errors.append(
            ".antigravityignore must ignore every .env variant: add '.env*' followed "
            "by '!.env.example'."
        )
    elif "!.env.example" not in entries or entries.index("!.env.example") < entries.index(".env*"):
        errors.append(
            ".antigravityignore ignores '.env*' and nothing carves the tracked "
            ".env.example back out. Add '!.env.example' after it."
        )


SECRET_PATTERNS = ".claude/hooks/_secret_patterns.py"
SHELL_RULES = ".claude/hooks/_shell_rules.py"
SECRET_GUARD = ".claude/hooks/protect-secrets.py"
# Which shared module each guard has to read. A guard that restates a rule
# instead of importing it is the second implementation the first one drifts from:
# Antigravity's own reading of `alembic upgrade` looked at the first word of the
# command, and passed `timeout 60 alembic upgrade head`.
SHARED_RULE_READERS = {
    SECRET_GUARD: ["_secret_patterns"],
    SHELL_RULES: ["_secret_patterns", "_bash_targets"],
    ".claude/hooks/protect-bash-writes.py": ["_shell_rules"],
    ".agents/hooks/pre_tool_guard.py": ["_secret_patterns", "_shell_rules"],
}


def check_verifier_context(errors):
    """The verifier starts without CLAUDE.md and the AGENTS.md it imports.

    It judges the tree against the request and the spec, not against the
    orchestrator's instructions, and the flag is what keeps those out.
    """
    verifier = ROOT / ".claude" / "agents" / "verifier.md"
    if verifier.exists() and parse_frontmatter(verifier)[0].get("omitClaudeMd") != "true":
        errors.append(
            ".claude/agents/verifier.md must set 'omitClaudeMd: true': the verifier judges "
            "the tree from the request and the spec, not from the orchestrator's instructions."
        )


# The Antigravity copies of the agents are pointers, not copies: the contracts
# name Claude Code's tools and preloaded skills, which Antigravity lacks. Each one
# used to restate gates and scope as well, and those lists drifted from the
# contracts they pointed at, so the body is now fixed text and says nothing a
# contract can contradict.
ANTIGRAVITY_AGENTS = ".agents/plugins/portfolio-agents/agents"
ANTIGRAVITY_WRITE_TOOLS = {"write_to_file", "replace_file_content", "multi_replace_file_content"}
ANTIGRAVITY_STUB_BODY = """
# {name}

Your contract is [.claude/agents/{name}.md](../../../../.claude/agents/{name}.md). Read it
with `view_file` before anything else. It is authoritative; this file only maps it onto
Antigravity's tools, and restates none of its scope, gates or rules.

Tool names in the contract map as: `Read` → `view_file`, `Grep` → `grep_search`,
`Glob` → `list_dir`, `Bash` → `run_command`, `Write` → `write_to_file`,
`Edit` → `replace_file_content` or `multi_replace_file_content`.
"""
# A read-only agent's stub adds this. Under Claude Code `readonly-bash.py` holds a
# read-only agent to reading; Antigravity runs no such guard, and its stubs keep
# `run_command`, so the stub itself has to say so.
ANTIGRAVITY_READ_ONLY_NOTE = """
You are read-only: never modify code. The contract's `readonly-bash.py` guard does not
run under Antigravity, so use `run_command` only to read.
"""


def _listed(fm, key):
    value = fm.get(key, [])
    return [value] if isinstance(value, str) else value


def check_antigravity_agents(errors):
    originals = {p.stem: p for p in (ROOT / ".claude" / "agents").glob("*.md")}
    stub_dir = ROOT / ANTIGRAVITY_AGENTS
    stubs = {p.stem: p for p in stub_dir.glob("*.md")} if stub_dir.is_dir() else {}
    for name in sorted(set(originals) - set(stubs)):
        errors.append(f"{ANTIGRAVITY_AGENTS}/{name}.md is missing; every .claude/agents file needs its Antigravity stub.")
    for name in sorted(set(stubs) - set(originals)):
        errors.append(f"{ANTIGRAVITY_AGENTS}/{name}.md has no .claude/agents/{name}.md to point at.")
    for name in sorted(set(originals) & set(stubs)):
        original, _ = parse_frontmatter(originals[name])
        stub, body = parse_frontmatter(stubs[name])
        rel = f"{ANTIGRAVITY_AGENTS}/{name}.md"
        for key in ("name", "description"):
            if stub.get(key, "").strip('"') != original.get(key, "").strip('"'):
                errors.append(f"{rel}: '{key}' differs from .claude/agents/{name}.md.")
        read_only = not {"Write", "Edit"} & set(_listed(original, "tools")) and {"Write", "Edit"} <= set(
            _listed(original, "disallowedTools"))
        if body != ANTIGRAVITY_STUB_BODY.format(name=name) + (ANTIGRAVITY_READ_ONLY_NOTE if read_only else ""):
            errors.append(
                f"{rel}: the body is not the stub template in scripts/check_agent_config.py "
                "(ANTIGRAVITY_STUB_BODY, plus ANTIGRAVITY_READ_ONLY_NOTE for a read-only agent); "
                "it must point at the contract and restate nothing."
            )
        if read_only and ANTIGRAVITY_WRITE_TOOLS & set(_listed(stub, "tools")):
            errors.append(f"{rel}: .claude/agents/{name}.md is read-only, so its stub may not list a write tool.")


# Every Claude Code tool that puts text into a file.
SECRET_GUARD_TOOLS = {"Write", "Edit", "NotebookEdit"}


def check_secret_guard(errors):
    """The credential guard holds on every write path, from one set of rules.

    Claude Code's file tools, its Bash path and Antigravity's file edits and
    shell are four call sites. That is the asymmetry
    .claude/hooks/_bash_targets.py exists to close: a rule enforced on one path
    and not the next is not enforced.
    """
    for shared in (SECRET_PATTERNS, SHELL_RULES):
        if not (ROOT / shared).exists():
            errors.append(f"{shared} is missing; the guards in both tools read their rules from it.")
    for reader, modules in SHARED_RULE_READERS.items():
        reader_path = ROOT / reader
        if not reader_path.exists():
            if reader != SHELL_RULES:
                errors.append(f"{reader} is missing; it enforces the credential rules on its write path.")
            continue
        text = reader_path.read_text(encoding="utf-8")
        for module in modules:
            if module not in text:
                errors.append(
                    f"{reader} does not read {module}.py; its write path is unguarded "
                    "or holds a second copy of the rule."
                )

    settings_file = ROOT / ".claude" / "settings.json"
    try:
        data = json.loads(settings_file.read_text(encoding="utf-8"))
    except Exception:
        return  # check_settings already reported it.
    covered = set()
    for item in data.get("hooks", {}).get("PreToolUse", []):
        tools = {t for t in re.split(r"[|,\s]+", item.get("matcher", "")) if t}
        if any(SECRET_GUARD in h.get("command", "") for h in item.get("hooks", [])):
            covered |= tools
    missing = sorted(SECRET_GUARD_TOOLS - covered)
    if missing:
        errors.append(
            f"{SECRET_GUARD} is not registered under PreToolUse for {', '.join(missing)}; "
            "a credential-shaped value can be written through "
            f"{'that tool' if len(missing) == 1 else 'those tools'} unchecked."
        )


def main():
    errors = []
    check_entrypoint(errors)
    check_skills(errors)
    check_agents(errors)
    check_settings(errors)
    check_readonly_guard(errors)
    check_shell_guards_cover_powershell(errors)
    check_workflow_gate(errors)
    check_model_pin(errors)
    check_tier_skills(errors)
    check_mirror_drift(errors)
    check_antigravity_config(errors)
    check_templates(errors)
    check_rules(errors)
    check_plugins(errors)
    check_permission_allow(errors)
    check_verifier_context(errors)
    check_antigravity_agents(errors)
    check_prohibited_config(errors)
    check_vendored_ecc(errors)
    check_mcp_servers(errors)
    check_machine_paths(errors)
    check_antigravityignore(errors)
    check_secret_guard(errors)

    if errors:
        print("Agent configuration check failed with errors:", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        sys.exit(1)

    print("Agent configuration check passed: all invariants satisfied.")


if __name__ == "__main__":
    main()
