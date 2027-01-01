#!/usr/bin/env python3
"""
scripts/check_agent_config.py

Validator for AI agent configuration across .claude/, .agents/, and related CI workflows.
Ensures entrypoints, skills, agents, settings, permissions, templates, the rules and
skills both tools share, and the vendored-ECC boundary comply with repository standards.
"""

import fnmatch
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

# The skills this repository authors. Antigravity reads the same folder through
# .agents/skills.json (check_skills_manifest).
PROJECT_SKILLS = [
    "alembic-guard", "bedrock-eval", "frontend-module", "hunter-worker",
    "intent-planner", "kafka-stream", "security-audit", "testing", "review",
    "verify", "tier-trivial", "tier-small", "tier-complex", "systematic-debugging",
    "pr-autopilot", "quant-worker", "test-authoring", "ci-cd", "docs-sync",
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


# Both files are in context on every turn. Claude Code loads the pair (CLAUDE.md
# imports AGENTS.md), so one cap covers the pair: capping AGENTS.md alone would let
# text move across and save nothing. Over the cap, move detail into a path-scoped
# rule, a skill or a doc rather than raising the number. The caps sit about a tenth
# above the files, so the text a trim removed cannot grow back unseen.
AGENTS_MD_MAX_BYTES = 14_500
ENTRYPOINT_MAX_BYTES = 16_500


def check_entrypoint_budgets(errors):
    agents_md = ROOT / "AGENTS.md"
    claude_md = ROOT / ".claude" / "CLAUDE.md"
    agents_size = agents_md.stat().st_size if agents_md.exists() else 0
    claude_size = claude_md.stat().st_size if claude_md.exists() else 0
    if agents_size > AGENTS_MD_MAX_BYTES:
        errors.append(
            f"AGENTS.md is {agents_size:,} bytes, over its {AGENTS_MD_MAX_BYTES:,}-byte cap. "
            "Move detail into .claude/rules/ or docs/, not into .claude/CLAUDE.md."
        )
    if agents_size + claude_size > ENTRYPOINT_MAX_BYTES:
        errors.append(
            f"AGENTS.md and .claude/CLAUDE.md are {agents_size + claude_size:,} bytes together, "
            f"over the {ENTRYPOINT_MAX_BYTES:,}-byte cap. Claude Code loads both on every turn."
        )


# What only Claude Code has. Antigravity reads AGENTS.md too, where an instruction
# to invoke a skill it cannot see, or a hook it does not run, is at best noise.
CLAUDE_ONLY_TEXT = re.compile(r"\btier-(?:trivial|small|complex|carry)\b|\.claude/hooks/")


def check_claude_only_text(errors):
    agents_md = ROOT / "AGENTS.md"
    if not agents_md.exists():
        return  # check_entrypoint already reported it.
    for number, line in enumerate(agents_md.read_text(encoding="utf-8").splitlines(), 1):
        match = CLAUDE_ONLY_TEXT.search(line)
        if match:
            errors.append(
                f"AGENTS.md:{number} names '{match.group()}', which only Claude Code has. "
                "Put it in .claude/CLAUDE.md."
            )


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
    "docs-reviewer", "performance-reviewer", "impact-reviewer", "backend-implementer",
    "frontend-implementer", "docs-implementer",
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
# The agents whose runs the gate records: a verdict from one, a review from the other.
WORKFLOW_AGENTS = {"verifier", "security-reviewer"}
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
    the base the session's changes are measured from, SubagentStart the code the
    verifier or the security reviewer starts on, SubagentStop the verdict or the
    review of it, and Stop refuses to end an unverified turn once. Losing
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
            if event.startswith("Subagent") and matcher not in ("", "*") and not WORKFLOW_AGENTS <= names:
                continue
            if any(WORKFLOW_GATE in h.get("command", "") for h in item.get("hooks", [])):
                registered = True
        if not registered:
            agents = " and ".join(f"'{name}'" for name in sorted(WORKFLOW_AGENTS))
            where = f" with a matcher that covers {agents}" if event.startswith("Subagent") else ""
            errors.append(
                f"{WORKFLOW_GATE} is not registered under {event}{where}; the "
                "verification loop in AGENTS.md §2 is unenforced without it."
            )


# .claude/CLAUDE.md: a task's tier sets the effort it runs at, and nothing switches the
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
            ".claude/CLAUDE.md pins the session so a tier changes effort, never the model."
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
                f"Skill {name} sets effort {fm.get('effort')!r}; .claude/CLAUDE.md gives "
                f"its tier {effort!r}."
            )
        if "model" in fm:
            errors.append(
                f"Skill {name} declares 'model'. A tier changes effort only: a model "
                "switch re-reads the whole conversation uncached, every turn."
            )

    claude_md = ROOT / ".claude" / "CLAUDE.md"
    if claude_md.exists():
        text = claude_md.read_text(encoding="utf-8")
        for name in TIER_EFFORT:
            if f"`{name}`" not in text:
                errors.append(f".claude/CLAUDE.md does not name the tier skill `{name}`.")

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


def check_rule_links(errors):
    """Each rule is one file that both tools load.

    Antigravity looks in .agents/rules/, so every rule has a symlink there. Two of
    them were regular files, byte-identical on the day they were made: a copy is
    drift that has not happened yet, so a copy is an error even while it matches.
    """
    claude_rules = ROOT / ".claude" / "rules"
    agents_rules = ROOT / ".agents" / "rules"
    if not claude_rules.is_dir():
        return  # check_rules already reported it.
    names = {f.name for f in claude_rules.glob("*.md")}
    linked = {f.name for f in agents_rules.glob("*.md")} if agents_rules.is_dir() else set()
    for name in sorted(names - linked):
        errors.append(f".agents/rules/{name} is missing. Link it: ln -s ../../.claude/rules/{name}")
    for name in sorted(linked - names):
        errors.append(f".agents/rules/{name} has no rule of that name in .claude/rules/.")
    for name in sorted(names):
        # A linked rule could load a file from outside the repository, unreviewed.
        if (claude_rules / name).is_symlink():
            errors.append(f".claude/rules/{name} is a symlink. The rule itself has to be the file.")
    for name in sorted(names & linked):
        link = agents_rules / name
        if not link.is_symlink() or link.resolve() != (claude_rules / name).resolve():
            errors.append(f".agents/rules/{name} is not a symlink to .claude/rules/{name}.")


# Antigravity finds skills through this manifest. The tier skills are left out
# because the effort they set exists only in Claude Code.
SKILLS_MANIFEST = ".agents/skills.json"


def check_skills_manifest(errors):
    """Skills exist once, in .claude/skills/. Eighteen of them used to exist twice."""
    if (ROOT / ".agents" / "skills").exists():
        errors.append(
            f".agents/skills/ exists: a second copy of .claude/skills/. {SKILLS_MANIFEST} "
            "already points Antigravity at the originals. Delete the copy."
        )
    manifest = ROOT / SKILLS_MANIFEST
    if not manifest.exists():
        errors.append(f"{SKILLS_MANIFEST} is missing; Antigravity finds no skill without it.")
        return
    try:
        data = json.loads(manifest.read_text(encoding="utf-8"))
    except Exception as e:
        errors.append(f"{SKILLS_MANIFEST} is invalid JSON: {e}")
        return
    entries = data.get("entries") if isinstance(data, dict) else None
    entry = entries[0] if isinstance(entries, list) and len(entries) == 1 else None
    if not isinstance(entry, dict) or entry.get("path") != ".claude/skills":
        errors.append(f"{SKILLS_MANIFEST} must hold one entry, with the path '.claude/skills'.")
        return
    exclude = entry.get("exclude")
    if not isinstance(exclude, list) or sorted(map(str, exclude)) != sorted(TIER_EFFORT):
        errors.append(f"{SKILLS_MANIFEST} must exclude exactly {', '.join(sorted(TIER_EFFORT))}.")


# Pointers to AGENTS.md or docs/ARCHITECTURE.md that nothing kept current.
# Files, not folders: the Antigravity IDE still writes into .antigravity/.
DEPRECATED_STUBS = (
    "AI_CONTEXT.md",
    ".antigravity/instructions.md",
    ".antigravity/architecture.md",
    ".antigravity/rules/webgl_standards.md",
    ".amazonq/rules/AMAZONQ.md",
    ".codex/AGENTS.md",
)


def check_no_deprecated_stubs(errors):
    for rel in DEPRECATED_STUBS:
        if (ROOT / rel).exists():
            errors.append(f"{rel} is a deprecated pointer file. AGENTS.md is the one entry point; delete it.")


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

    They are loaded only when the agent touches a matching file, so each one has to
    declare which. Claude Code reads the 'paths' list, and Antigravity reads
    'trigger: glob' with the same patterns in 'globs', one comma-separated string.
    Without them the file either never loads or loads on every session, and the
    token budget AGENTS.md 'Navigating This Repo' relies on is gone either way.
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
        "frontend-js-ui.md",
        "quant-frontend.md",
        "quant-worker.md",
        "orchestration.md",
    ]
    for name in expected_rules:
        if not (rules_dir / name).exists():
            errors.append(f"Expected rules file missing: {rules_dir / name}")

    for rule_file in sorted(rules_dir.glob("*.md")):
        fm, body = parse_frontmatter(rule_file)
        paths = fm.get("paths", [])
        if isinstance(paths, str):
            paths = [paths]
        if not paths:
            errors.append(f"Rules file {rule_file} does not declare a non-empty 'paths' frontmatter list.")
            continue
        if fm.get("trigger") != "glob":
            errors.append(f"Rules file {rule_file} needs 'trigger: glob', or Antigravity does not load it by path.")
        globs = str(fm.get("globs") or "").strip("\"'")
        if [g.strip() for g in globs.split(",")] != paths:
            errors.append(
                f"Rules file {rule_file}: 'globs' and 'paths' differ, so the two tools load it "
                f"for different files. Set globs: \"{', '.join(paths)}\""
            )
        if not str(fm.get("description") or "").strip("\"'"):
            errors.append(f"Rules file {rule_file} has no 'description'.")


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
                json.loads(state_file.read_text(encoding="utf-8"))
            except Exception as e:
                errors.append(f"{state_file} is invalid JSON: {e}")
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


PERMITTED_PROJECT_PLUGINS = {
    "playwright@claude-plugins-official",
    "pyright-lsp@claude-plugins-official",
    "typescript-lsp@claude-plugins-official",
    "code-simplifier@claude-plugins-official",
    "session-report@claude-plugins-official",
    "rj-mods@rj-mods",
}

VALID_ANTIGRAVITY_HOOK_EVENTS = {
    "SessionStart",
    "PreToolUse",
    "PostToolUse",
    "PreInvocation",
    "PostInvocation",
    "Stop",
}


def check_antigravity_config(errors):
    """Validate .agents/hooks.json.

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


# Antigravity 2.0's tool names. A plugin agent that lists a 1.x name (`view_file`,
# `replace_file_content`) is started without that tool.
READER_TOOLS = {"read_file", "run_command"}
IMPLEMENTER_TOOLS = READER_TOOLS | {"write_file", "edit_file"}
RETIRED_TOOLS = re.compile(
    r"`(view_file|write_to_file|replace_file_content|multi_replace_file_content|grep_search|list_dir)`"
)


def check_plugin_agent_tools(errors):
    """Each plugin agent holds exactly the tools of its role: only an implementer writes."""
    plugins_dir = ROOT / ".agents" / "plugins"
    if not plugins_dir.is_dir():
        return
    for agent_file in sorted(plugins_dir.glob("*/agents/*.md")):
        rel = agent_file.relative_to(ROOT).as_posix()
        fm, body = parse_frontmatter(agent_file)
        tools = fm.get("tools") or []
        tools = {tools} if isinstance(tools, str) else set(tools)
        expected = IMPLEMENTER_TOOLS if agent_file.stem.endswith("-implementer") else READER_TOOLS
        if tools != expected:
            errors.append(
                f"{rel} lists the tools {', '.join(sorted(tools)) or 'none'}; its role takes "
                f"exactly {', '.join(sorted(expected))}."
            )
        retired = RETIRED_TOOLS.search(body)
        if retired:
            errors.append(f"{rel} tells the agent to use `{retired.group(1)}`, which Antigravity 2.0 does not have.")


PLUGIN_AGENTS = ".agents/plugins/portfolio-agents/agents"


def check_agent_counterparts(errors):
    """Every agent exists in both tools: the contract in .claude/agents/, and the
    Antigravity agent that links to it. One missing is a role only one tool has."""
    contracts = {f.stem for f in (ROOT / ".claude" / "agents").glob("*.md")}
    plugins = {f.stem for f in (ROOT / PLUGIN_AGENTS).glob("*.md")}
    for name in sorted(contracts - plugins):
        errors.append(f"{PLUGIN_AGENTS}/{name}.md is missing; Antigravity has no {name}.")
    for name in sorted(plugins - contracts):
        errors.append(f"{PLUGIN_AGENTS}/{name}.md has no contract in .claude/agents/.")


# What each agent has to name, in both tools. Quant, its worker and Autopilot arrived
# after most of these agents were written, so a review of `apps/quant/` went to an agent whose
# scope said `frontend/`. A name is all this can check: whether the text around it is
# right is a reader's to judge.
# The verifier names the one list of gates instead of repeating it, and
# test_testing_skill_lists_every_gate_ci_runs holds that list to ci.yml.
GATE_LIST = ".claude/skills/testing/SKILL.md"
REACT_APPS = ("apps/quant/", "apps/hunter/", "apps/admin/", "apps/shelf/")
AGENT_SCOPES = {
    "frontend-implementer": (*REACT_APPS, "ADR-038"),
    "frontend-reviewer": (*REACT_APPS, "ADR-038"),
    "backend-implementer": ("server/quant_worker/", "ADR-035", "scripts/pr_autopilot/"),
    "backend-reviewer": ("server/quant_worker/", "scripts/pr_autopilot/"),
    "security-reviewer": ("apps/quant/", "server/quant_worker/", "server/hunter_worker/", "scripts/pr_autopilot/"),
    "performance-reviewer": ("apps/quant/", "npm --prefix apps/quant run check:budget"),
    "docs-implementer": ("README.md", "docs/QUANT.md", "docs/QUANT_FRONTEND.md", "docs/AUTOPILOT.md", "REVIEW.md"),
    "docs-reviewer": ("docs/QUANT.md", "docs/AUTOPILOT.md", "REVIEW.md"),
    "verifier": (GATE_LIST,),
}


def check_agent_scopes(errors):
    for name, needed in AGENT_SCOPES.items():
        for folder in (".claude/agents", PLUGIN_AGENTS):
            path = ROOT / folder / f"{name}.md"
            if not path.is_file():
                continue  # check_agents and check_agent_counterparts report it.
            text = path.read_text(encoding="utf-8")
            missing = [word for word in needed if not re.search(rf"(?<![\w/-]){re.escape(word)}", text)]
            if missing:
                errors.append(f"{folder}/{name}.md does not name {', '.join(missing)} (AGENT_SCOPES).")


REVIEW_POLICY = "REVIEW.md"
OLD_REVIEW_POLICY = ".claude/REVIEW.md"
REVIEW_POLICY_NAMES = ("ADR-001", "ADR-037", "ADR-038", "ADR-039", "ADR-041", *(f"`{app}`" for app in REACT_APPS))
# Files that send a reader to the policy, beside the ones agent_config_files() finds.
REVIEW_POLICY_READERS = ("README.md", "docs/*.md", "ai_prompts/*.txt")


def check_review_policy(errors):
    """One review policy, at the root, where every tool and person looks for it."""
    if (ROOT / OLD_REVIEW_POLICY).exists():
        errors.append(f"{OLD_REVIEW_POLICY} exists: a second review policy. The one policy is {REVIEW_POLICY}.")
    policy = ROOT / REVIEW_POLICY
    if not policy.is_file():
        errors.append(f"{REVIEW_POLICY} is missing: the `review` skill and the reviewers read it.")
    else:
        text = policy.read_text(encoding="utf-8")
        missing = [name for name in REVIEW_POLICY_NAMES if name not in text]
        if missing:
            errors.append(f"{REVIEW_POLICY} does not name {', '.join(missing)}. React is allowed in `apps/` "
                          "alone (ADR-039, ADR-041), and access goes by permission (ADR-037).")
    readers = [*agent_config_files(), *(f for pattern in REVIEW_POLICY_READERS for f in sorted(ROOT.glob(pattern)))]
    for path in readers:
        if OLD_REVIEW_POLICY in path.read_text(encoding="utf-8", errors="replace"):
            errors.append(f"{path.relative_to(ROOT).as_posix()} names {OLD_REVIEW_POLICY}; "
                          f"the policy is {REVIEW_POLICY}, at the root.")


# A path in backticks that starts in one of these folders is a claim that it exists.
# `quant` stays although the folder moved to `apps/quant/` (Phase 6): a reference left
# at the old path names a folder that no longer exists, and is reported for it.
PATH_ROOTS = ("server", "tests", "frontend", "apps", "shared", "quant", "extension", "scripts", "docs", "deploy",
              "content", "ai_prompts", ".claude", ".agents", ".github")
BACKTICKED = re.compile(r"`([^`\s]+)`")
# A glob, a placeholder, an assignment or a call names no one file.
NOT_ONE_PATH = re.compile(r"[*<>{}$()|=:]|YYYY|\.\.\.")
# Made by a build, an install or a task, so absent from a fresh checkout.
MADE_LATER = {".venv", "node_modules", "dist", "playwright-report", "test-results"}


def check_instruction_paths(errors):
    """A path an instruction gives is real. An agent told to read a file that moved
    reports that it is missing, or carries on without what it says."""
    for path in agent_config_files():
        rel = path.relative_to(ROOT).as_posix()
        # Not the vendored skills, which describe other repositories, nor the templates,
        # which hold examples.
        if path.suffix != ".md" or rel.startswith(".claude/templates/") or any(
                rel.startswith(f".claude/skills/{name}/") for name in VENDORED_ECC_SKILLS):
            continue
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            for token in BACKTICKED.findall(line):
                target = token.split("#")[0].rstrip(".,;/")
                parts = target.split("/")
                if len(parts) < 2 or parts[0] not in PATH_ROOTS or NOT_ONE_PATH.search(token):
                    continue
                if MADE_LATER & set(parts) or target.startswith((".claude/intents/", ".claude/specs/")):
                    continue
                if not (ROOT / target).exists():
                    errors.append(f"{rel}:{number} names `{token}`, which does not exist.")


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
    for plugin, enabled in plugins.items():
        if enabled and plugin not in PERMITTED_PROJECT_PLUGINS:
            errors.append(
                f"Plugin '{plugin}' is enabled in .claude/settings.json but not in "
                "PERMITTED_PROJECT_PLUGINS. Multi-skill plugins inject unbudgeted "
                "always-loaded context. Disable it or explicitly permit it in "
                "scripts/check_agent_config.py."
            )


def check_skill_overrides(errors):
    """`skillOverrides` in .claude/settings.json can hide a skill, so it may only shorten the
    listing of the vendored ones. Hiding `security-audit` or `verify` would remove a step
    of the workflow and leave its file in place."""
    settings_file = ROOT / ".claude" / "settings.json"
    if not settings_file.exists():
        return
    try:
        overrides = json.loads(settings_file.read_text(encoding="utf-8")).get("skillOverrides", {})
    except Exception:
        return
    for skill, value in overrides.items():
        if skill not in VENDORED_ECC_SKILLS or value != "name-only":
            errors.append(
                f"skillOverrides sets '{skill}' to {value!r} in .claude/settings.json. Only the "
                "vendored skills may be there, as 'name-only'."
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
# plugin agents of the time linked their contracts as file:///Users/<account>/myPortfolio/...,
# which resolved for exactly one checkout and published a local account name.
MACHINE_PATH = re.compile(r"file://|(?<![\w.~-])/(?:Users|home)/[A-Za-z0-9._-]+/|[A-Za-z]:\\Users\\")

# Instructions and tool configuration an agent reads. .claude/intents, specs and
# ecc/install-state.json are records, not instructions, and are left alone.
AGENT_CONFIG_GLOBS = [
    "AGENTS.md",
    ".claude/CLAUDE.md",
    "REVIEW.md",
    ".claude/settings.json",
    ".claude/agents/*.md",
    ".claude/rules/*.md",
    ".claude/skills/*/SKILL.md",
    ".claude/templates/*.md",
    ".agents/**/*.md",
    ".agents/**/*.json",
    ".agents/**/*.py",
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
        errors.append(".antigravityignore is missing; every .env file is open to Antigravity's `read_file`.")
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


# History, and vendored code: a repo-wide search over them returns answers that are
# out of date or not ours. Folder patterns, not file patterns: ripgrep still searches
# an ignored folder that is named on the command line, but not a file matched inside
# it. Exactly these, because an agent cannot see what a search silently left out.
SEARCH_IGNORE = {"/.claude/intents/", "/.claude/specs/", "/docs/review/", "/frontend/vendor/"}
# ripgrep obeys both names in every folder, so `server/.rgignore` hides code too.
SEARCH_IGNORE_FILES = {".ignore", ".rgignore"}
# Dependencies and build output, and worktrees, which carry a root .ignore of their own.
UNTRACKED_DIRS = {".git", ".venv", "node_modules", "dist", "__pycache__", "worktrees"}


def check_search_ignore(errors):
    for folder, dirs, files in os.walk(ROOT):
        dirs[:] = sorted(d for d in dirs if d not in UNTRACKED_DIRS)
        for name in sorted(SEARCH_IGNORE_FILES.intersection(files)):
            rel = (Path(folder) / name).relative_to(ROOT).as_posix()
            if rel != ".ignore":
                errors.append(f"{rel} hides files from every search an agent runs. Only the root .ignore may.")

    path = ROOT / ".ignore"
    if not path.exists():
        errors.append(".ignore is missing; repo-wide searches return finished intents, specs and reviews.")
        return
    entries = {
        line.strip() for line in path.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.strip().startswith("#")
    }
    for entry in sorted(SEARCH_IGNORE - entries):
        errors.append(f".ignore does not list '{entry}'.")
    for entry in sorted(entries - SEARCH_IGNORE):
        errors.append(
            f".ignore hides '{entry}' from every search an agent runs. Add it to SEARCH_IGNORE "
            "in scripts/check_agent_config.py on purpose, or remove it."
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
    ".agents/hooks/pre_tool_guard.py": ["_secret_patterns", "_shell_rules", "readonly-bash"],
}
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


RISK_PATHS = "_risk_paths"
WORKFLOW_STATE = "_workflow_state"
EDIT_CHECKS = "_edit_checks"
PLAN_REMINDER = ".claude/hooks/plan-before-edit.py"
# The hooks that ask what is high-risk, security-sensitive, code or a test, and the
# hooks that decide what to lint. Two tools and one answer, so each imports it.
RISK_PATH_READERS = (WORKFLOW_GATE, PLAN_REMINDER, ".agents/hooks/stop_gate.py")
EDIT_CHECK_READERS = (".claude/hooks/auto-lint.py", ".claude/hooks/verify-bash-edits.py",
                      ".agents/hooks/post_tool_lint.py")
# An assignment to one of the shared names is a second copy of the list.
OWN_RISK_LIST = re.compile(
    r"^\s*((?:HIGH_RISK|SECURITY_SENSITIVE)\w*|CODE_SUFFIXES|TEST_DIRS)\s*(?::[^=\n]+)?=(?!=)", re.M)


def _check_imports(errors, module, readers):
    """Each reader imports the shared module; naming it in a comment is not enough."""
    if not (ROOT / ".claude" / "hooks" / f"{module}.py").exists():
        errors.append(f".claude/hooks/{module}.py is missing; {', '.join(readers)} read their lists from it.")
    for reader in readers:
        path = ROOT / reader
        if not path.exists():
            errors.append(f"{reader} is missing; it is one of the hooks that act on {module}.py.")
        elif not re.search(rf"^\s*from {module} import\b", path.read_text(encoding="utf-8"), re.M):
            errors.append(f"{reader} does not import {module}.py, so the tools can give different answers.")


def check_risk_paths(errors):
    """One list of high-risk and security-sensitive paths, read by every hook that needs it.

    Claude Code's gate and Antigravity's each had their own, and they had drifted.
    A hook that stops importing the list, or starts another one, fails here.
    """
    _check_imports(errors, RISK_PATHS, RISK_PATH_READERS)
    _check_imports(errors, WORKFLOW_STATE, RISK_PATH_READERS)
    for folder in (".claude/hooks", ".agents/hooks"):
        for path in sorted((ROOT / folder).glob("*.py")):
            if path.stem == RISK_PATHS:
                continue
            for name in OWN_RISK_LIST.findall(path.read_text(encoding="utf-8")):
                errors.append(f"{folder}/{path.name} defines {name}; the one list is .claude/hooks/{RISK_PATHS}.py.")

    try:
        data = json.loads((ROOT / ".claude" / "settings.json").read_text(encoding="utf-8"))
    except Exception:
        return  # check_settings already reported it.
    covered = set()
    for item in data.get("hooks", {}).get("PreToolUse", []):
        if any(PLAN_REMINDER in h.get("command", "") for h in item.get("hooks", [])):
            covered |= {t for t in re.split(r"[|,\s]+", item.get("matcher", "")) if t}
    missing = sorted({"Write", "Edit"} - covered)
    if missing:
        errors.append(f"{PLAN_REMINDER} is not registered under PreToolUse for {', '.join(missing)}; "
                      "a high-risk edit with no plan would go unremarked.")


def check_edit_checks(errors):
    """Both tools lint the same files after an edit, from one module."""
    _check_imports(errors, EDIT_CHECKS, EDIT_CHECK_READERS)


def main():
    errors = []
    check_entrypoint(errors)
    check_entrypoint_budgets(errors)
    check_claude_only_text(errors)
    check_skills(errors)
    check_agents(errors)
    check_settings(errors)
    check_readonly_guard(errors)
    check_shell_guards_cover_powershell(errors)
    check_workflow_gate(errors)
    check_model_pin(errors)
    check_tier_skills(errors)
    check_rule_links(errors)
    check_skills_manifest(errors)
    check_no_deprecated_stubs(errors)
    check_antigravity_config(errors)
    check_plugin_agent_tools(errors)
    check_agent_counterparts(errors)
    check_agent_scopes(errors)
    check_templates(errors)
    check_rules(errors)
    check_plugins(errors)
    check_skill_overrides(errors)
    check_prohibited_config(errors)
    check_vendored_ecc(errors)
    check_mcp_servers(errors)
    check_machine_paths(errors)
    check_antigravityignore(errors)
    check_search_ignore(errors)
    check_secret_guard(errors)
    check_risk_paths(errors)
    check_edit_checks(errors)
    check_review_policy(errors)
    check_instruction_paths(errors)

    if errors:
        print("Agent configuration check failed with errors:", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        sys.exit(1)

    print("Agent configuration check passed: all invariants satisfied.")


if __name__ == "__main__":
    main()
