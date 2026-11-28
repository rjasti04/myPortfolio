<!--
IMPORTANT INSTRUCTION FOR AI AGENTS:
DO NOT overwrite this template file (.claude/templates/intent.md).
When drafting or preparing an intent document for a feature, create a new distinct file at:
  .claude/intents/YYYY-MM-DD-<feature-slug>.md
Create the .claude/intents/ directory if it does not already exist.
Fill every section; write "None" where one does not apply. Acceptance criteria
belong in the spec, not here.
-->

# Intent: [Initiative or Feature Title]

**Date**: YYYY-MM-DD
**Status**: Draft | Approved | Implemented | Superseded by `<path>`
**Companion spec**: `.claude/specs/YYYY-MM-DD-<feature-slug>.md`

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter (Priority: First paint, mobile responsiveness, accessibility, intuitive UX)
  - [ ] 2. Portfolio as a Work Sample (Priority: Architectural discipline, vanilla ES modules, clean code)
  - [ ] 3. Owner (Priority: Analytics dashboard, Bedrock chat demo, personal utility)
- **Problem Statement**:
  [Describe what user pain point or functional gap this change solves.]

## 2. Goal
[One paragraph: the outcome once this ships.]

## 3. Scope
- **In scope**: [What this delivers.]
- **Explicit Non-Goals**: [What this will NOT do or solve, to prevent scope creep.]

## 4. Constraints
- **Standing decisions**: the `AGENTS.md` "Non-Goals" table is the authoritative
  list (ADR-001 no framework, ADR-016 no third-party asset origin, ADR-014
  Alembic only, ADR-023/030 server-owned model and prompts, the four deliberately
  anonymous endpoints, and the rest). List each one this work comes near:
  - [ADR-xxx: how this work stays inside it]
- **Other constraints**: [Hunter worker secret isolation (ADR-028), budgets, deadlines, or "None".]

## 5. Decisions
| Decision | Alternative rejected | Reason / ADR weighed |
| :--- | :--- | :--- |
| [Choice made] | [Option not taken] | [Why; ADR-xxx if one applies] |

## 6. Assumptions
[Always present in a non-interactive run: what was inferred instead of asked, and why. Otherwise "None".]

## 7. Impacted Layer Matrix & Quality Gates
Tick the impacted layers; each one's gates run once, after the last edit:

- [ ] **Frontend SPA** (`frontend/`): `npm run lint` && `npm test` (builds `dist/` and enforces the size budget)
- [ ] **Backend API** (`server/`): `ruff check server tests` && `PYTHONPATH=. pytest --cov=server --cov-report=term-missing --cov-fail-under=55`
- [ ] **Database** (`server/models/`, `server/alembic/`): `PYTHONPATH=. alembic check` (from `server/`)
- [ ] **Hunter worker / extension** (`server/hunter_worker/`, `extension/hunter/`): backend gates above
- [ ] **CI/CD** (`.github/workflows/`): always COMPLEX; the orchestrator owns it
- [ ] **Agent config** (`.claude/`, `.agents/`, `AGENTS.md`): `python3 scripts/check_agent_config.py`
- [ ] **Docs / Hashes** (`docs/`, `README.md`, `frontend/index.html`): `python3 scripts/check_csp_hashes.py` && `python3 scripts/check_docs.py`

## 8. Risks & Mitigations
- **Performance / Asset Size Impact**: [Evaluate bundle size or paint latency impact]
- **API Cost / Rate Limits**: [Evaluate impact on Amazon Bedrock, paid APIs or database queries]
- **Security / Authentication**: [Evaluate auth dependencies and data access control]
- **Data / Rollback**: [Schema backward compatibility, data loss, irreversible steps]
