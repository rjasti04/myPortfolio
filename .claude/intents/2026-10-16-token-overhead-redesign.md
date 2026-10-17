# Intent: Claude Setup Redesign & Token Overhead Optimization

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter (Priority: First paint, mobile responsiveness, accessibility, intuitive UX)
  - [x] 2. Portfolio as a Work Sample (Priority: Architectural discipline, vanilla ES modules, clean code)
  - [x] 3. Owner (Priority: Developer productivity, CI safety, context efficiency)
- **Problem Statement**:
  Active Claude Code plugins and unauthenticated MCP servers inject ~46,200 tokens (~23% of the 200k context window) into the model context on every prompt turn before any work begins. This wastes token budget, degrades attention precision, and inflates cache re-evaluation costs.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - `check_agent_config.py` invariants: all project skills must be in `PROJECT_SKILLS` and mirrored in `.agents/skills/`; rules must have non-empty `paths:` frontmatter; hooks must be project-owned under `.claude/hooks/`.
  - Zero third-party runtime assets on the frontend (ADR-016).
  - Pinned Opus 5.5 model in `.claude/settings.json` (ADR-023).
  - `frontend-design` must remain active per user requirement.
- **Explicit Non-Goals**:
  - No changes to public API routes or frontend application bundles.
  - No alteration of vendored ECC skills (`accessibility`, `context-budget`, `fastapi-patterns`).
  - No removal of core development plugins (`playwright`, `pyright-lsp`, `code-simplifier`, `session-report`, `rj-mods`).

## Goal
Eliminate ~38,000 tokens of always-on context overhead per session turn across plugins, MCP definitions, and monolithic entrypoints by:
1. Pruning 10 non-essential/unauthenticated plugins in `.claude/settings.json`.
2. Authoring a lean, project-owned `kafka-stream` skill.
3. Extracting database and hunter worker details from `AGENTS.md` into path-scoped rules.
4. Adding automated plugin allowlist governance to `scripts/check_agent_config.py`.
5. Authoring a path-scoped `.claude/rules/python-async.md` rule for `server/**` and `tests/backend/**`.
6. Implementing `.claude/hooks/pre-compact.py` under the `PreCompact` event to snapshot session state.

## Scope
- **In Scope**:
  - `.claude/settings.json`
  - `.claude/skills/kafka-stream/SKILL.md` & `.agents/skills/kafka-stream/SKILL.md`
  - `.claude/rules/database.md`, `.claude/rules/hunter-worker.md`, & `.claude/rules/python-async.md`
  - `.claude/hooks/pre-compact.py`
  - `AGENTS.md`
  - `scripts/check_agent_config.py` & `tests/tooling/test_agent_config_check.py`
- **Out of Scope**:
  - Modifications to application code in `server/` or `frontend/`.

## Decisions
- **Decision 1: Preserve `frontend-design`**: Retain `frontend-design` (~80 tokens) because it guides intentional typography and distinct layout choices tailored to the portfolio's work-sample standard, while disabling `superdesign` and `playground`.
- **Decision 2: Local `kafka-stream` Skill**: Instead of loading `streaming-skills-plugin` (11 skills, ~3,129 tokens), author a 35-line project skill for `aiokafka`.
- **Decision 3: Path-Scoped Rule Extraction**: Move database and Hunter worker reference tables from `AGENTS.md` into `.claude/rules/` with `paths:` frontmatter so they load on-demand.
- **Decision 4: CI Governance**: Enforce an allowlist of permitted plugins in `scripts/check_agent_config.py` to prevent future token bloat.
- **Decision 5: Scoped Async Rule**: Restrict `python-async.md` strictly to `server/**` and `tests/backend/**` to preserve 0 token overhead on frontend tasks.
- **Decision 6: PreCompact Dual Delivery**: `pre-compact.py` persists to `.claude/scratch/compact-state.md` and passes `additionalContext` via stdout.

## 3. Impacted Layer Matrix & Quality Gates
- [x] **Agent Tooling & CI Configuration**: `python3 scripts/check_agent_config.py`
- [x] **Tooling Test Suite**: `server/.venv/bin/pytest tests/tooling/test_agent_config_check.py`
- [x] **Documentation & Token Tracking**: `python3 scripts/check_docs.py --fix --show-tokens`
- [x] **CSP Hashes**: `python3 scripts/check_csp_hashes.py`

## 4. Risks & Mitigations
- **Risk**: Disabling plugins breaks Hunter worker testing or Python linting.
  *Mitigation*: Kept `playwright` and `pyright-lsp` enabled.
- **Risk**: Adding skills or rules causes `check_agent_config.py` to fail in CI.
  *Mitigation*: Atomically update `PROJECT_SKILLS` and `expected_rules`, mirror skills to `.agents/skills/`, and test against `test_agent_config_check.py`.
