# Intent: Claude Code Automation Suite Implementation

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter (Priority: First paint, mobile responsiveness, accessibility, intuitive UX)
  - [x] 2. Portfolio as a Work Sample (Priority: Architectural discipline, vanilla ES modules, clean code)
  - [x] 3. Owner (Priority: Developer productivity, CI safety, Bedrock evaluation, Hunter worker testing)
- **Problem Statement**:
  Development workflows in Claude Code currently lack dedicated tooling for Bedrock prompt evaluation, Hunter worker least-privilege testing, automated lockfile protection against unpinned dependencies, post-edit automated linting, performance regression auditing, and direct PostgreSQL database MCP inspection.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - All hooks must be project-owned under `.claude/hooks/` and cover both `Bash` and `PowerShell` where applicable (`check_agent_config.py`).
  - All skills must declare unconditional frontmatter (no `paths:`) and be registered in `PROJECT_SKILLS` in `scripts/check_agent_config.py` and mirrored in `.agents/skills/` (`check_mirror_drift`).
  - Agents must follow `AGENTS.md §2` naming (`*-reviewer`, `*-implementer`, `verifier`) and include a `## Contract` section, with `Write` and `Edit` disallowed for reviewer agents.
  - Zero third-party runtime assets on the frontend (ADR-016).
  - Preserving CSP inline-script hashes and documented token figures.
- **Explicit Non-Goals**:
  - No changes to user-facing frontend layout or public API endpoints.
  - No introduction of external frameworks (ADR-001) or raw SQL migrations (ADR-014).
  - No modification of third-party vendored ECC skills (`check_vendored_ecc`).

## Goal
Implement the 7 tailored developer automations for Claude Code:
1. Verify and document Playwright MCP browser integration.
2. Configure project-level PostgreSQL MCP in `.mcp.json`.
3. Create `bedrock-eval` skill for prompt, streaming, and guardrail verification.
4. Create `hunter-worker` skill for least-privilege Unix broker and ATS worker workflows.
5. Create `protect-lockfiles.py` hook under `PreToolUse` for `Bash|PowerShell`.
6. Create `auto-lint.py` hook under `PostToolUse` for `Write|Edit`.
7. Create `performance-reviewer` read-only subagent for bundle budget and paint auditing.

## Scope
- **In Scope**:
  - `.claude/hooks/protect-lockfiles.py`
  - `.claude/hooks/auto-lint.py`
  - `.claude/skills/bedrock-eval/SKILL.md` and mirror `.agents/skills/bedrock-eval/SKILL.md`
  - `.claude/skills/hunter-worker/SKILL.md` and mirror `.agents/skills/hunter-worker/SKILL.md`
  - `.claude/agents/performance-reviewer.md`
  - `.claude/settings.json` hook and MCP configurations
  - `.mcp.json` project MCP definition
  - `scripts/check_agent_config.py` updates to register new skills and expected agents
- **Out of Scope**:
  - Modifications to production FastAPI endpoint routes or application frontend assets.

## Decisions
- **Decision 1: Dual Mirroring**: Register new skills in `PROJECT_SKILLS` in `scripts/check_agent_config.py` and mirror them into `.agents/skills/` to satisfy `check_mirror_drift()` and `tests/tooling/test_agent_config_check.py`.
- **Decision 2: Cross-Platform Python Hooks**: Write `protect-lockfiles.py` and `auto-lint.py` in Python to maintain consistency with existing hooks (`protect-bash-writes.py`, `readonly-bash.py`, `workflow-gate.py`).

## 3. Impacted Layer Matrix & Quality Gates
- [x] **Agent Tooling & CI Configuration**: `python3 scripts/check_agent_config.py`
- [x] **Tooling Test Suite**: `pytest tests/tooling/test_agent_config_check.py`
- [x] **Documentation & Token Tracking**: `python3 scripts/check_docs.py --fix --show-tokens`

## 4. Risks & Mitigations
- **Risk**: Adding skills or agents causes `scripts/check_agent_config.py` to fail in CI.
  *Mitigation*: Atomically update `PROJECT_SKILLS` and `EXPECTED_AGENTS` in `scripts/check_agent_config.py`, mirror files to `.agents/skills/`, and run full test suites before committing.
- **Risk**: Hook latency slow down file edits.
  *Mitigation*: Fast path exit in `auto-lint.py` and `protect-lockfiles.py` checking file extensions and command patterns before invoking linters.
