# Technical Specification: Optimize `.claude`, `.agents`, and `.antigravity` Configuration

**Status**: Active (`2026-10-28`)
**Related Intent**: [`.claude/intents/2026-10-28-agent-config-optimization.md`](../intents/2026-10-28-agent-config-optimization.md)
**Target Audience**: Owner / Work Sample

---

## Requirements & Acceptance Criteria

- **R1 (Antigravity Hook Paths & Lifecycle)**: `.agents/hooks.json` uses commands relative to `.agents/` (`python3 hooks/<script>.py`), registers `pre_invocation.py` under `SessionStart` instead of `PreInvocation`, and `pre_invocation.py` injects a concise git branch + dirty-tree summary without duplicating `AGENTS.md` ADR prose.
- **R2 (Antigravity 2.0 Tool Matchers & Contract)**: `.agents/hooks.json`, `pre_tool_guard.py`, and `post_tool_lint.py` match and inspect Antigravity 2.0 tool names (`write_file`, `edit_file`) and argument keys (`Path`, `Content`, `Replacement`) in addition to legacy names, resolve `root` via `Path(__file__).resolve().parents[2]` when `workspacePaths` is omitted, and `post_tool_lint.py` outputs `{}` on stdout per the `PostToolUse` contract.
- **R3 (Unified `.agents/rules` Mirror Parity)**: `.agents/rules/` mirrors all 7 rules in `.claude/rules/` (including `orchestration.md`) byte-for-byte, enforced in CI by `check_mirror_drift` in `scripts/check_agent_config.py`.
- **R4 (Verifier Effort & Gate Optimization)**: `.claude/agents/verifier.md` sets `effort: medium` and `maxTurns: 45`, uses `PYTHONPATH=. pytest -q --cov=server --cov-report=term-missing --cov-fail-under=55` in `## Quality Gates`, removes redundant `npm run build` after `npm test`, and documents Round 2+ delta verification; `.claude/skills/testing/SKILL.md` aligns its full gate commands accordingly.
- **R5 (Delta Re-Verification in `verify` Skill)**: `.claude/skills/verify/SKILL.md` instructs Round 2+ re-verifications (after a `FAIL` or follow-up fix) to verify failed/touched requirements and run targeted tests for the modified files rather than re-auditing unaffected requirements from scratch.
- **R6 (Complete 10-Agent Roster Pinning)**: `EXPECTED_AGENTS` in `scripts/check_agent_config.py` includes all 10 agents (`verifier`, `security-reviewer`, `frontend-reviewer`, `backend-reviewer`, `docs-reviewer`, `performance-reviewer`, `backend-implementer`, `frontend-implementer`, `docs-implementer`, `readme-implementer`), and `.claude/skills/review/SKILL.md` lists `docs-reviewer` and `performance-reviewer`.
- **R7 (Design System Rule Deduplication)**: `.claude/rules/design-system.md` removes the duplicated `## Subagent Guidelines` and `## Independent Quality Gate` sections while preserving all token, component, placement, and trap rules.
- **R8 (CI Validation for `.agents/` & `.antigravity/`)**: `scripts/check_agent_config.py` validates `.agents/rules` mirror parity, `.agents/hooks.json` event names, script existence relative to `.agents/`, and `write_file`/`edit_file` matcher coverage, plus `.antigravity/{instructions,architecture}.md` existence; `tests/tooling/test_agent_config_check.py` and `tests/tooling/test_readonly_bash_guard.py` cover the new invariants.
- **R9 (README Synchronization)**: `README.md` accurately documents `.agents/` (`hooks.json`, `hooks/`, mirrored `rules/` and `skills/`; plus `orchestration.md` under `.claude/rules/`) and passes `scripts/check_docs.py --fix --show-tokens`.

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [ ] Frontend SPA (`frontend/js/`, `frontend/index.html`, `frontend/styles.css`)
  - [ ] Backend API (`server/routers/`, `server/services/`)
  - [ ] Database Schema (`server/models/`, `server/alembic/versions/`)
  - [x] AI Agent Tooling & Validation (`.claude/`, `.agents/`, `scripts/check_agent_config.py`, `tests/tooling/`, `README.md`)

---

## 2. API Contract & Schemas
None.

---

## 3. Database Schema & Migration Plan
None.

---

## 4. Frontend Implementation & DOM Contract
None.

---

## 5. Security & Rate Limiting Review
- [x] Restores `PreToolUse` enforcement on `write_file`, `edit_file`, and `run_command` in Antigravity (`.agents/hooks.json` + `.agents/hooks/pre_tool_guard.py`).
- [x] No secrets logged or returned in payload.
- [x] Read-only subagent Bash guard (`readonly-bash.py` and `test_readonly_bash_guard.py`) remains strictly enforced.

---

## 6. Verification & Test Plan

| Requirement | Verification Gate / Test |
| :--- | :--- |
| **R1, R2, R3, R6, R8** | `python3 scripts/check_agent_config.py` && `PYTHONPATH=. pytest -q tests/tooling/test_agent_config_check.py` |
| **R4, R5** | `PYTHONPATH=. pytest -q tests/tooling/test_readonly_bash_guard.py` |
| **R7, R9** | `python3 scripts/check_docs.py --show-tokens` |

```bash
# Agent config & tooling suite
python3 scripts/check_agent_config.py
ruff check server tests
PYTHONPATH=. pytest -q tests/tooling

# Docs / Hashes Verification (non-mutating)
python3 scripts/check_csp_hashes.py
python3 scripts/check_docs.py --show-tokens
```

---

## Delivery Plan
1. **Step 1 (Orchestrator)**: Update `.agents/hooks.json`, `.agents/hooks/*.py`, and symlink `.agents/rules -> ../.claude/rules` (`R1`, `R2`, `R3`).
2. **Step 2 (Orchestrator)**: Update `.claude/agents/verifier.md`, `.claude/skills/{verify,testing,review}/SKILL.md`, and `.claude/rules/design-system.md` (`R4`, `R5`, `R6`, `R7`).
3. **Step 3 (Orchestrator)**: Update `scripts/check_agent_config.py`, `tests/tooling/test_agent_config_check.py`, `tests/tooling/test_readonly_bash_guard.py`, and `README.md` (`R6`, `R8`, `R9`).
4. **Step 4 (Orchestrator + Verifier)**: Run `check_agent_config.py`, `ruff`, `pytest tests/tooling`, `check_docs.py --fix --show-tokens`, and invoke `verifier`.
