<!--
IMPORTANT INSTRUCTION FOR AI AGENTS:
DO NOT overwrite this template file (.claude/templates/spec.md).
When drafting or preparing a technical specification for a feature, create a new distinct file at:
  .claude/specs/YYYY-MM-DD-<feature-slug>.md
Create the .claude/specs/ directory if it does not already exist.
Fill every section; write "None" where one does not apply. Do not restate the
intent's problem, goal or constraints - link it.
-->

# Technical Specification: [Feature Name]

**Date**: YYYY-MM-DD
**Status**: Draft | Approved | Implemented | Superseded by `<path>`
**Related Intent**: `.claude/intents/YYYY-MM-DD-<feature-slug>.md`
**Target Audience**: [Visitor / Recruiter / Work Sample / Owner]

---

## Requirements & Acceptance Criteria
Each R-ID is one observable outcome with a deterministic check.

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R1 | [Observable outcome] | [e.g. "`GET /x` as a non-owner → 403" or "`test_y` asserts …"] |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [ ] Frontend SPA (`frontend/js/`, `frontend/index.html`, `frontend/styles.css`)
  - [ ] Backend API (`server/routers/`, `server/services/`, `server/auth/`)
  - [ ] Database Schema (`server/models/`, `server/alembic/versions/`)
  - [ ] Hunter worker (`server/hunter_worker/`) or extension (`extension/hunter/`)
  - [ ] CI/CD & Deploy (`.github/workflows/ci.yml`, `.github/workflows/deploy.yml`)
  - [ ] Docs & README (`docs/`, `README.md`)
  - [ ] Agent config (`.claude/`, `.agents/`, `AGENTS.md`)
- **Components**: [Modules, routes, services and their responsibilities.]

---

## 2. API Contract & Schemas
- **Route**: `[METHOD] /api/[path]`
- **Authentication / guard tier**: `get_current_user` (Bearer JWT) | staff/admin role | Deliberately Anonymous (justify against `docs/SECURITY.md`; see `security-audit`)
- **Request Model**:
  ```python
  # Pydantic v2 Schema
  ```
- **Response Model**:
  ```python
  # Pydantic v2 Schema
  ```
- **Error Responses**:
  - `401 Unauthorized`: Missing or invalid token
  - `422 Unprocessable Entity`: Schema validation failure
  - `429 Too Many Requests`: Rate limit hit

---

## 3. Database Schema & Migration Plan
- **Model Modifications**:
  - Table: `[table_name]` in `server/models/[file].py` (schema `public` | `hunter`)
  - Columns / Constraints: [New columns are nullable or carry a server default.]
- **Migration Strategy** (`alembic-guard`):
  - Local creation: `PYTHONPATH=. alembic revision --autogenerate -m "..."`
  - Single head: `alembic heads` shows exactly one revision afterwards.
  - Reversibility test: `alembic upgrade head -> alembic downgrade -1 -> alembic upgrade head` (CI full-chain validation).
  - Production deployment & rollback policy: Production rollbacks restore previous code but do not downgrade schema. Migrations must maintain backward compatibility with previous code.
  - Docs: `docs/DATABASE.md` updated in the same change.

---

## 4. Frontend Implementation & DOM Contract
- **Module Structure**: Pure ES module under `frontend/js/[module].js` exported functions.
- **State Management**: Scoped module state or session storage; no external state management libraries.
- **DOM Sanitization**: Any user-controlled strings injected into innerHTML must pass through `DOMPurify.sanitize()`.
- **Styling**: Vanilla CSS tokens in `frontend/styles.css` matching `docs/DESIGN.md`.
- **Accessibility**: Keyboard path, focus handling and contrast (WCAG 2.2 AA).

---

## 5. Security & Rate Limiting Review
- [ ] Rate limits configured on endpoints.
- [ ] No secrets logged or returned in payload.
- [ ] Inline script modifications accounted for in CSP hashes (`scripts/check_csp_hashes.py`).
- [ ] `security-reviewer` scheduled if auth, session tokens, rate limits, the CSP, secrets or user-controlled output change.

---

## 6. Verification Map
Every R-ID maps to the test or gate that proves it. The `verifier` checks against this table.

| ID | Test / gate | Command |
| :--- | :--- | :--- |
| R1 | `tests/...::test_x` | `PYTHONPATH=. pytest tests/...::test_x` |

Layer gates (run once, after the last edit):

```bash
# Frontend (npm test also builds dist/ and enforces the size budget)
npm run lint
npm test

# Backend
ruff check server tests
PYTHONPATH=. pytest

# Agent config / Docs / Hashes (non-mutating)
python3 scripts/check_agent_config.py
python3 scripts/check_csp_hashes.py
python3 scripts/check_docs.py
```

---

## 7. Delivery Plan
Ordered steps. Parallel steps need disjoint files and an interface this spec already fixes.

| Step | Files | Owner | Closes |
| :--- | :--- | :--- | :--- |
| 1 | [paths] | orchestrator / `backend-implementer` / `frontend-implementer` / `docs-implementer` / `readme-implementer` | R1 |
| 2 | — | `security-reviewer` / `performance-reviewer` (if triggered) | — |
