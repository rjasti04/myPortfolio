---
name: testing
description: Use after edits to pick and run the test gates for the layers changed: lint, format, pytest, npm test, Quant, alembic check, check_docs and CSP-hash checks.
---

# Testing Strategy & Decision Procedure

Use this protocol to select and execute the appropriate quality gates for changes in `rjWebApp`.
To write a test rather than run one, use `test-authoring`.

## 1. Impacted Layer Selection Matrix

Identify modified files and run the corresponding targeted tests first:

| Impacted Area | Trigger Files | Targeted Command |
| :--- | :--- | :--- |
| **Formatting** | Any HTML, CSS, JS, TS, JSON or YAML, in any folder | `npm run format:check`; `npm run format` fixes it |
| **Frontend (SPA)** | `frontend/js/**`, `frontend/*.html`, `frontend/*.css` | `npm run lint` && `npm test` |
| **UI standards** | Markup, CSS, or UI built in `frontend/js/**` | `python3 scripts/check_ui_standards.py` |
| **Quant frontend** | `apps/quant/**` | `npm --prefix apps/quant run typecheck` && `npm --prefix apps/quant run lint` && `npm --prefix apps/quant test`, with no other suite running. After a dependency or build change, or before a pull request, also `run build`, `run check:budget` and `run check:boundaries`; `run test:e2e` after the build when a page or flow changed |
| **Backend** | `server/**/*.py`, `tests/backend/**` | `ruff check server tests` && `PYTHONPATH=. pytest` |
| **Quant worker and API** | `server/quant_worker/**`, `server/services/quant/**`, `server/routes/quant_routes.py` | `PYTHONPATH=. pytest tests/backend/quant` first, then the backend row |
| **Agent configuration, CI, Autopilot** | `.claude/**`, `.agents/**`, `AGENTS.md`, `REVIEW.md`, `.github/**`, `scripts/pr_autopilot/**` | `python3 scripts/check_agent_config.py` && `PYTHONPATH=. pytest tests/tooling` |
| **Database** | `server/models/**`, `server/alembic/**` | `cd server && PYTHONPATH=.. alembic check` (needs a live Postgres at `DATABASE_URL` with migrations already applied - see §2.3; it is not runnable against the SQLite test URL) |
| **CSP / Docs** | `docs/*.md`, `frontend/index.html` | `python3 scripts/check_csp_hashes.py` && `python3 scripts/check_docs.py` |
| **Biography** | `content/resume.json` or a generated copy of it | `npm run check:resume` |

## 2. Escalation & Full Gate Protocol

Run the full suite before submitting PRs or completing significant features:

1. **Frontend Full Gate** (`npm test` already builds `dist/` and checks bundle budgets via `scripts/tests/build.test.js`; `format:check` also covers `apps/quant/`, `scripts/`, YAML and JSON, and `npm run format` fixes what it reports):
   ```bash
   npm run format:check
   npm run lint
   npm test
   ```
2. **Backend Full Gate**:
   ```bash
   ruff check server tests
   PYTHONPATH=. pytest -q --cov=server --cov-report=term-missing --cov-fail-under=55
   ```
3. **Database Migration Full Verification (CI Equivalent)**:
   Main session or CI only: `upgrade` and `downgrade` migrate whatever database
   the repo-root `.env` names, so `readonly-bash.py` refuses them to read-only
   agents except in their offline `--sql` form. Elsewhere `protect-bash-writes.py`
   holds each one for the owner's confirmation; expect the prompt.
   ```bash
   cd server
   PYTHONPATH=.. alembic upgrade head
   PYTHONPATH=.. alembic check
   PYTHONPATH=.. alembic downgrade -1
   PYTHONPATH=.. alembic upgrade head
   cd ..
   ```
4. **Quant Frontend Full Gate**, on its own:
   ```bash
   npm --prefix apps/quant run typecheck
   npm --prefix apps/quant run lint
   npm --prefix apps/quant test
   npm --prefix apps/quant run build
   npm --prefix apps/quant run check:budget
   npm --prefix apps/quant run check:boundaries
   ```
5. **Documentation & Hash Invariants**:
   ```bash
   python3 scripts/check_csp_hashes.py
   python3 scripts/check_docs.py --fix --show-tokens
   ```
