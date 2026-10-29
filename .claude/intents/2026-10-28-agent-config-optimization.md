# Intent: Optimize `.claude`, `.agents`, and `.antigravity` Configuration

**Status**: Active (`2026-10-28`)

## Goal
Repair broken Antigravity hook paths and legacy tool matchers in `.agents/hooks.json`, eliminate manual rule duplication between `.agents/rules/` and `.claude/rules/`, pin the complete 10-agent roster in `scripts/check_agent_config.py`, and significantly reduce `verifier` subagent token consumption without weakening any repository quality gate or ADR invariant.

## Scope
- **In Scope**:
  - `.agents/hooks.json` and `.agents/hooks/{pre_invocation,pre_tool_guard,post_tool_lint,stop_gate}.py`
  - `.agents/rules/` mirror parity with `.claude/rules/` (adding `orchestration.md` and validating in CI)
  - `.claude/agents/verifier.md`, `.claude/skills/verify/SKILL.md`, `.claude/skills/testing/SKILL.md`, `.claude/skills/review/SKILL.md`
  - `.claude/rules/design-system.md`
  - `scripts/check_agent_config.py`, `tests/tooling/test_agent_config_check.py`, `tests/tooling/test_readonly_bash_guard.py`
  - `README.md` (AI and agent tooling layout section)
- **Out of Scope**:
  - Application runtime code under `frontend/` or `server/`
  - Database models or Alembic migrations

## Decisions
1. **Antigravity Hook Execution & Rules Symlink**: Antigravity executes `hooks.json` commands with `cwd` set to `.agents/`, so commands must use `python3 hooks/<script>.py` instead of `python3 .agents/hooks/<script>.py`. Matchers and argument parsers are updated to cover Antigravity 2.0's `write_file` and `edit_file` tools (`Path`, `Content`, `Replacement`). `PreInvocation` is moved to `SessionStart` without repeating ADR bullets already loaded via `AGENTS.md`, and `.agents/rules` is symlinked to `../.claude/rules` (matching `.agents/skills`).
2. **Verifier Token Reduction**: Lower `verifier.md` from `effort: high` (`maxTurns: 80`) to `effort: medium` (`maxTurns: 45`), add `-q` to `pytest` gate recipes to suppress 3,200+ passing test lines, remove redundant `npm run build` after `npm test` (since `npm test` already runs `scripts/tests/build.test.js`), and scope Round 2+ re-verifications in `verify/SKILL.md` to failed/touched requirements and targeted tests.
3. **Agent Roster & Rule Deduplication**: Pin all 10 agents in `EXPECTED_AGENTS` (`scripts/check_agent_config.py`) and `.claude/skills/review/SKILL.md`, and remove duplicated subagent/gate sections from `.claude/rules/design-system.md`.

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter (Priority: First paint, mobile responsiveness, accessibility, intuitive UX)
  - [x] 2. Portfolio as a Work Sample (Priority: Architectural discipline, vanilla ES modules, clean code)
  - [x] 3. Owner (Priority: Analytics dashboard, Bedrock chat demo, personal utility)
- **Problem Statement**:
  1. `.agents/hooks.json` uses `.agents/hooks/...` paths that double-prefix to `.agents/.agents/hooks/...` when Antigravity runs hooks from `cwd=.agents/`, breaking `run_command` and every lifecycle hook. Additionally, its matchers only list Antigravity 1.0 tool names (`write_to_file`, `replace_file_content`), leaving `write_file` and `edit_file` unguarded.
  2. `.agents/rules/` holds 6 manually copied rule files (missing `orchestration.md`) that are not validated for drift against `.claude/rules/`.
  3. The `verifier` subagent consumed 33%–40% of 24-hour token limits due to `effort: high`, verbose 3,247-test `pytest` output, redundant `npm run build` calls, and full-suite re-verification on minor Round 2+ follow-ups.
  4. `scripts/check_agent_config.py` pins only 7 of the 10 agents in `.claude/agents/` and does not validate `.agents/hooks.json` or `.agents/rules/`.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001: Pure vanilla ES modules. No frameworks (React, Vue, etc.) or component abstractions.
  - ADR-016: Zero third-party asset requests. All scripts, fonts, and stylesheets must remain local/self-hosted.
  - ADR-023: Client cannot dictate model ID, system prompt, or token ceilings.
- **Explicit Non-Goals**:
  - Switching `PINNED_MODEL` (`claude-opus-5-5`) on any agent or tier skill (preserving prompt cache sharing per `AGENTS.md` §2).
  - Adding any fourth vendored ECC skill or third-party hook (`docs/ECC.md`).

## 3. Impacted Layer Matrix & Quality Gates
Determine impacted layers and execute matching quality gates:

- [ ] **Frontend**: None (`frontend/` untouched)
- [ ] **Backend**: `ruff check server tests` && `PYTHONPATH=. pytest -q tests/tooling`
- [ ] **Database**: None (`server/models/` and `server/alembic/` untouched)
- [x] **Docs / Hashes**: `python3 scripts/check_agent_config.py` && `python3 scripts/check_docs.py --fix --show-tokens`

## 4. Risks & Mitigations
- **Performance / Asset Size Impact**: None on frontend bundle; reduces LLM context overhead by ~450 tokens on frontend rules and significantly reduces `verifier` subagent token burn.
- **API Cost / Rate Limits**: Directly reduces Claude Code 24h token rate-limit consumption from verification and hook execution.
- **Security / Authentication**: Restores broken `PreToolUse` guards for Antigravity 2.0 (`write_file`, `edit_file`, `run_command`) and validates them in CI via `scripts/check_agent_config.py`.
