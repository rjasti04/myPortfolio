# Technical Specification: Claude Setup Redesign & Token Overhead Optimization

**Related Intent**: [.claude/intents/2026-10-16-token-overhead-redesign.md](file:///Users/inbox_inm6dkz/myPortfolio/.claude/intents/2026-10-16-token-overhead-redesign.md)  
**Target Audience**: Portfolio as a Work Sample / Owner

---

## Requirements & Acceptance Criteria

- **R1: Plugin Pruning in Settings**:
  `.claude/settings.json` must enable only `playwright@claude-plugins-official`, `pyright-lsp@claude-plugins-official`, `code-simplifier@claude-plugins-official`, `frontend-design@anthropic-plugin-directory`, `session-report@claude-plugins-official`, and `rj-mods@rj-mods`. All others (`hyperframes`, `streaming-skills-plugin`, `figma`, `logfire`, `chrome-devtools-mcp`, `typescript-lsp`, `github`, `superdesign`, `playground`) must be explicitly `false`.
  *Verification*: `jq '.enabledPlugins' .claude/settings.json` matches approved allowlist.

- **R2: Local Kafka Streaming Skill**:
  A project-owned skill `.claude/skills/kafka-stream/SKILL.md` must be created with valid frontmatter (`name: kafka-stream`, no `paths:`), byte-identically mirrored to `.agents/skills/kafka-stream/SKILL.md`, and registered in `PROJECT_SKILLS` in `scripts/check_agent_config.py`.
  *Verification*: `python3 scripts/check_agent_config.py` passes `check_skills` and `check_mirror_drift`.

- **R3: Path-Scoped Rule Extraction**:
  `.claude/rules/database.md` (`paths: ["server/models/**", "server/alembic/**", "docs/DATABASE.md"]`) and `.claude/rules/hunter-worker.md` (`paths: ["server/hunter_worker/**", "server/services/hunter/**", "deploy/**"]`) must be created, registered in `expected_rules` in `scripts/check_agent_config.py`, and `AGENTS.md` streamlined to link to them.
  *Verification*: `python3 scripts/check_agent_config.py` passes `check_rules`.

- **R4: CI Plugin Governance Invariant**:
  `scripts/check_agent_config.py` must define `check_plugins()` to validate that no unpermitted plugins are enabled in `.claude/settings.json`.
  *Verification*: `python3 scripts/check_agent_config.py` passes with current configuration, and fails if a non-allowlisted plugin is enabled.

- **R5: Automated Tooling Test Suite Pass**:
  `tests/tooling/test_agent_config_check.py` must include unit tests for `check_plugins` and updated rule expectations, and pass 100% of test cases.
  *Verification*: `server/.venv/bin/pytest tests/tooling/test_agent_config_check.py` exits 0.

- **R6: Path-Scoped Python Async Rule**:
  `.claude/rules/python-async.md` must be created with non-empty `paths: ["server/**", "tests/backend/**"]`, added to `expected_rules` in `scripts/check_agent_config.py`, and referenced in `AGENTS.md`.
  *Verification*: `python3 scripts/check_agent_config.py` passes `check_rules`.

- **R7: PreCompact Hook Implementation**:
  `.claude/hooks/pre-compact.py` must be executable (`chmod +x`), registered under `PreCompact` in `.claude/settings.json`, output `hookSpecificOutput` with `additionalContext`, write `.claude/scratch/compact-state.md`, and pass validation.
  *Verification*: `echo '{"transcript_path": ""}' | python3 .claude/hooks/pre-compact.py` exits 0, and `python3 scripts/check_agent_config.py` passes `check_settings`.

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Agent Configuration (`.claude/settings.json`, `AGENTS.md`, `.claude/rules/`, `.claude/skills/`, `.agents/skills/`)
  - [x] CI/CD Validator (`scripts/check_agent_config.py`)
  - [x] Tooling Test Suite (`tests/tooling/test_agent_config_check.py`)

---

## 2. Delivery Plan

### Step 1: Update Plugin Configurations (R1)
- Modify `.claude/settings.json` to disable unneeded plugins and retain approved allowlist.
- Run `claude plugin disable --scope user` for duplicate entries.

### Step 2: Implement Project Skill `kafka-stream` (R2)
- Author `.claude/skills/kafka-stream/SKILL.md`.
- Mirror byte-identically to `.agents/skills/kafka-stream/SKILL.md`.

### Step 3: Extract Path-Scoped Rules & Streamline `AGENTS.md` (R3)
- Author `.claude/rules/database.md` and `.claude/rules/hunter-worker.md`.
- Update lines 11–13 of `AGENTS.md` to reference the extracted path-scoped rules.

### Step 4: Add Plugin Governance to CI Checker and Tests (R4, R5)
- Update `scripts/check_agent_config.py`: add `kafka-stream` to `PROJECT_SKILLS`, `database.md` and `hunter-worker.md` to `expected_rules`, and implement `check_plugins()`.
- Update `tests/tooling/test_agent_config_check.py` with tests for `check_plugins` and rule fixtures.

### Step 5: Verification Gates (R1–R5)
- Run `python3 scripts/check_agent_config.py`.
- Run `server/.venv/bin/pytest tests/tooling/test_agent_config_check.py`.
- Run `python3 scripts/check_docs.py --fix --show-tokens` and `python3 scripts/check_csp_hashes.py`.

---

## 3. Verification & Test Plan Mapping
- R1 -> `python3 scripts/check_agent_config.py` (via `check_plugins`)
- R2 -> `python3 scripts/check_agent_config.py` (via `check_skills` & `check_mirror_drift`)
- R3 -> `python3 scripts/check_agent_config.py` (via `check_rules`)
- R4 -> `server/.venv/bin/pytest tests/tooling/test_agent_config_check.py`
- R5 -> `server/.venv/bin/pytest tests/tooling/test_agent_config_check.py`
