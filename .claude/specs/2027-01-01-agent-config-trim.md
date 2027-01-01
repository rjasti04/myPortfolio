# Technical Specification: Trim the Agent Configuration and Cover Every App

**Date**: 2027-01-01
**Status**: Implemented
**Related Intent**: `.claude/intents/2027-01-01-agent-config-trim.md`
**Target Audience**: Owner

---

## Requirements & Acceptance Criteria

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R1 | `AGENTS.md` and `.claude/CLAUDE.md` are under 200 lines together, and the validator's byte caps are lowered to hold the saving | `cat AGENTS.md .claude/CLAUDE.md \| wc -l` < 200; `check_entrypoint_budgets` caps below 21,000 and 25,000; `test_entrypoint_budget` at the new caps |
| R2 | The Non-Goals table and the §2 tier table survive whole, and each fact removed from `AGENTS.md` is in a rule, a skill or a doc | `git diff` shows the seven Non-Goals rows and three tier rows kept; for each removed fact, a `grep` finds it elsewhere |
| R3 | A `docs-sync` skill maps each kind of change to its document and names the drift checks; `docs-implementer` preloads it, covers `README.md`, and is for large rewrites only; `readme-implementer` is gone from both tools; nothing says a docs agent "must be dispatched" | `check_agent_config.py` passes with the new lists; `grep -rn readme-implementer` outside history finds only `.claude/templates/spec.md` |
| R4 | `backend-implementer` no longer preloads `fastapi-patterns` and keeps `security-audit`; no agent preloads `context-budget` | `grep` over `.claude/agents/` |
| R5 | `docs-reviewer` sets `omitClaudeMd: true` and holds the findings table itself | `grep`; the table is in the file |
| R6 | `reference-docs.md` loads for `docs/**` only, with equal `paths` and `globs` | `check_rules` passes; frontmatter |
| R7 | The `testing` skill lists every gate CI runs, for every app; `verifier` and `apps-migration.md` point to it instead of repeating it, and `verifier` preloads it | `test_testing_skill_lists_every_gate_ci_runs`, which fails if a gate or an app's script is taken out |
| R8 | `test-authoring`, `frontend-implementer` and `frontend-reviewer` cover `apps/hunter/`, `apps/admin/` and `apps/shelf/`, and `performance-reviewer` the budget of every app | `AGENT_SCOPES` names the apps for the frontend agents; `test_agent_scope_missing_a_name_is_rejected` |
| R9 | The three tier skills keep their effort and say only what the turn needs | `check_tier_skills`; each body at most 8 lines |
| R10 | The three vendored skills are `name-only` in `skillOverrides`, and their files are unchanged | `settings.json`; `git diff --stat` shows no vendored file |
| R11 | `frontend-design` is gone from `enabledPlugins` and the permitted list, and `playwright` is off | `settings.json`; `check_plugins` |
| R12 | A cloud session installs `apps/shelf` | `test_each_app_is_installed_once` with `shelf` |
| R13 | `orchestration.md`, `intent-planner` and `AGENTS.md` call a session non-interactive only when nobody is there: a scheduled run, CI, PR Autopilot. Claude Code on the web is not named as one | `grep -n 'on the web'` in those files |
| R14 | Every project skill's frontmatter is strict YAML | A test parses each with `yaml.safe_load` |
| R15 | `scripts/pr_status.py` reports one pull request's state and checks, read-only, and its exit code says whether they passed (0), failed (1), could not be read (2) or are not finished (3) | `tests/tooling/test_pr_status.py` with a stand-in `gh` |
| R17 | `skillOverrides` can only shorten a vendored skill's listing: an override of a project skill, or another value, fails the validator | `test_a_skill_override_may_only_shorten_a_vendored_skill` |
| R16 | `README.md`, `docs/OPERATIONS.md`, `docs/TESTING.md` and `docs/ECC.md` match the result | `check_docs.py`; `grep` for the old names and figures |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Docs & README (`docs/`, `README.md`)
  - [x] Agent config (`.claude/`, `.agents/`, `AGENTS.md`)
- **Components**: the `testing` skill becomes the one list of gates; `docs-sync` the one
  map from a change to its document; `scripts/pr_status.py` is a new helper.

## 2. API Contract & Schemas
None.

## 3. Database Schema & Migration Plan
None.

## 4. Frontend Implementation & DOM Contract
None.

## 5. Security & Rate Limiting Review
- [ ] Rate limits configured on endpoints: not applicable.
- [x] No secrets logged or returned: `pr_status.py` prints PR state and check names, strips
  control characters, and never prints a token, a body or a comment.
- [ ] CSP hashes: no inline script changes.
- [x] `security-reviewer` runs: `settings.json`, `session-start.sh`, the agents and the
  validator are on the security-sensitive list.

## 6. Verification Map

| ID | Test / gate | Command |
| :--- | :--- | :--- |
| R1 | `test_entrypoint_budget` and the line count | `PYTHONPATH=. pytest tests/tooling/test_agent_config_check.py`; `cat AGENTS.md .claude/CLAUDE.md \| wc -l` |
| R2 | Diff and `grep` | `git diff origin/main -- AGENTS.md .claude/CLAUDE.md` |
| R3, R8, R11, R17 | Validator and its tests | `python3 scripts/check_agent_config.py`; `PYTHONPATH=. pytest tests/tooling/test_agent_config_check.py` |
| R4, R5, R6, R9, R10, R13 | Validator and `grep` | `python3 scripts/check_agent_config.py` |
| R7, R14 | `test_testing_skill_lists_every_gate_ci_runs`, `test_skill_frontmatter_is_strict_yaml` | `PYTHONPATH=. pytest tests/tooling/test_agent_config_check.py` |
| R12 | `test_each_app_is_installed_once` | `PYTHONPATH=. pytest tests/tooling/test_session_start.py` |
| R15 | `tests/tooling/test_pr_status.py` | `PYTHONPATH=. pytest tests/tooling/test_pr_status.py` |
| R16 | `check_docs.py` | `python3 scripts/check_docs.py` |

Layer gates (run once, after the last edit):

```bash
ruff check server tests
PYTHONPATH=. pytest tests/tooling
npm run format:check
python3 scripts/check_agent_config.py
python3 scripts/check_csp_hashes.py
python3 scripts/check_docs.py
```

## 7. Delivery Plan

| Step | Files | Owner | Closes |
| :--- | :--- | :--- | :--- |
| 1 | `.claude/skills/testing/`, `test-authoring/`, `docs-sync/`, `tier-*/`, `intent-planner/`, `ci-cd/`, the quoted descriptions | orchestrator | R3, R7, R8, R9, R13, R14 |
| 2 | `.claude/agents/`, `.agents/plugins/portfolio-agents/agents/` | orchestrator | R3, R4, R5, R7, R8 |
| 3 | `AGENTS.md`, `.claude/CLAUDE.md`, `.claude/rules/` | orchestrator | R1, R2, R3, R6, R7, R13 |
| 4 | `.claude/settings.json`, `.claude/hooks/session-start.sh` | orchestrator | R10, R11, R12 |
| 5 | `scripts/check_agent_config.py`, `scripts/pr_status.py`, `tests/tooling/` | orchestrator | R1, R3, R7, R8, R11, R12, R14, R15, R17 |
| 6 | `README.md`, `docs/OPERATIONS.md`, `docs/TESTING.md`, `docs/ECC.md` | orchestrator | R16 |
| 7 | — | `security-reviewer`, then `verifier` | — |
