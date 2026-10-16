# Technical Specification: Claude Code Automation Suite

**Related Intent**: [.claude/intents/2026-10-15-claude-automation-suite.md](file:///Users/inbox_inm6dkz/myPortfolio/.claude/intents/2026-10-15-claude-automation-suite.md)
**Target Audience**: Work Sample / Owner

---

## Requirements & Acceptance Criteria

- **R1 (PostgreSQL MCP)**: `.mcp.json` at repository root defines the `postgresql` MCP server using `npx -y @modelcontextprotocol/server-postgres` connecting via `DATABASE_URL` or localhost fallback.
- **R2 (Lockfile Pre-Tool Guard)**: `.claude/hooks/protect-lockfiles.py` intercepts shell commands that would unpin or unsafely overwrite `package-lock.json` or `server/requirements.txt` (e.g. bare `npm install` without `ci`, bare `pip install` without hash compilation). Registered under `PreToolUse` for `Bash|PowerShell` in `.claude/settings.json`.
- **R3 (Auto-Lint Post-Tool Hook)**: `.claude/hooks/auto-lint.py` inspects file paths passed on tool edits. For `.py` files under `server/` or `tests/`, runs `ruff check`. For `.js` files under `frontend/` or `scripts/`, runs `eslint`. Registered under `PostToolUse` for `Write|Edit` in `.claude/settings.json`.
- **R4 (`bedrock-eval` Skill)**: `.claude/skills/bedrock-eval/SKILL.md` (and mirror at `.agents/skills/bedrock-eval/SKILL.md`) provides prompt, streaming chunk verification, and guardrail test workflows for `POST /chat`. Registered in `PROJECT_SKILLS`.
- **R5 (`hunter-worker` Skill)**: `.claude/skills/hunter-worker/SKILL.md` (and mirror at `.agents/skills/hunter-worker/SKILL.md`) documents the Unix-socket broker verification protocol, environment scrubbing check (exit code 78), and ATS form scraping procedures. Registered in `PROJECT_SKILLS`.
- **R6 (`performance-reviewer` Subagent)**: `.claude/agents/performance-reviewer.md` defines a read-only auditor for bundle budgets (`scripts/tests/build.test.js`), CSS paint costs, and query overhead. Declares `disallowedTools: [Write, Edit]` and `tools: [Read, Grep, Glob, Bash]` with a complete `## Contract` section. Registered in `EXPECTED_AGENTS`.
- **R7 (Tooling Invariants & CI Cleanliness)**: `scripts/check_agent_config.py` updated with new skills and agents. Full validation passes: `python3 scripts/check_agent_config.py` exits 0, `pytest tests/tooling/test_agent_config_check.py` passes, and `python3 scripts/check_docs.py --fix --show-tokens` passes.

---

## 1. Architectural Impact & Component Overview
- **Impacted Files**:
  - Configuration: `.mcp.json`, `.claude/settings.json`
  - Hooks: `.claude/hooks/protect-lockfiles.py`, `.claude/hooks/auto-lint.py`
  - Skills: `.claude/skills/bedrock-eval/SKILL.md`, `.agents/skills/bedrock-eval/SKILL.md`, `.claude/skills/hunter-worker/SKILL.md`, `.agents/skills/hunter-worker/SKILL.md`
  - Agents: `.claude/agents/performance-reviewer.md`
  - Validators & Tests: `scripts/check_agent_config.py`, `tests/tooling/test_agent_config_check.py`

---

## 2. API Contract & Schemas
None (developer automation only; no public or internal API changes).

---

## 3. Database Schema & Migration Plan
None (no database schema changes).

---

## 4. Frontend Implementation & DOM Contract
None (no runtime frontend changes).

---

## 5. Security & Rate Limiting Review
- Hook scripts follow the project security pattern: read-only analysis of tool arguments, non-zero exit on policy violations, and fast-path execution.
- Reviewer subagent `performance-reviewer` strictly excludes `Write` and `Edit` tools to enforce read-only operation per AGENTS.md §2.
- The PostgreSQL MCP server is scoped project-locally in `.mcp.json` without hardcoding cleartext credentials.

---

## 6. Verification & Test Plan

| Requirement ID | Verification Gate / Test |
| :--- | :--- |
| **R1** | `cat .mcp.json` asserts valid JSON and `postgresql` server definition. |
| **R2** | Test `protect-lockfiles.py` against sample commands (`npm i`, `npm ci`, `pip install`). |
| **R3** | Test `auto-lint.py` against `.py` and `.js` file paths. |
| **R4, R5** | Verify skill YAML frontmatter (`name`, `description`), unconditional loading (no `paths:`), and mirror equality in `.agents/skills/`. |
| **R6** | Verify agent frontmatter (`model: claude-opus-5-5`, `effort: high`, `disallowedTools: [Write, Edit]`) and `## Contract`. |
| **R7** | `python3 scripts/check_agent_config.py` && `pytest tests/tooling/test_agent_config_check.py` && `python3 scripts/check_docs.py --fix --show-tokens`. |

---

## Delivery Plan

1. **Step 1 (MCP & Hooks Implementation - R1, R2, R3)**:
   - Create `.mcp.json` with PostgreSQL MCP server.
   - Implement `.claude/hooks/protect-lockfiles.py` and `.claude/hooks/auto-lint.py`.
   - Register both hooks in `.claude/settings.json`.
2. **Step 2 (Skills & Mirror Parity - R4, R5)**:
   - Create `.claude/skills/bedrock-eval/SKILL.md` and `.agents/skills/bedrock-eval/SKILL.md`.
   - Create `.claude/skills/hunter-worker/SKILL.md` and `.agents/skills/hunter-worker/SKILL.md`.
3. **Step 3 (Subagent Creation - R6)**:
   - Create `.claude/agents/performance-reviewer.md` with read-only tools and `## Contract`.
4. **Step 4 (Validator & Test Updates - R7)**:
   - Update `PROJECT_SKILLS` and `EXPECTED_AGENTS` in `scripts/check_agent_config.py`.
   - Run `python3 scripts/check_agent_config.py` and `pytest tests/tooling/test_agent_config_check.py`.
   - Run `python3 scripts/check_docs.py --fix --show-tokens`.
