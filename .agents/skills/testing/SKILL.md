---
name: testing
description: Use after edits to pick and run the test gates for the layers changed: lint, pytest, npm test, alembic check, check_docs and CSP-hash checks.
---

# Testing Strategy & Decision Procedure

Use this protocol to select and execute the appropriate quality gates for changes in `rjWebApp`.

## 1. Impacted Layer Selection Matrix

Identify modified files and run the corresponding targeted tests first:

| Impacted Area | Trigger Files | Targeted Command |
| :--- | :--- | :--- |
| **Frontend** | `frontend/js/**`, `frontend/*.html`, `frontend/*.css` | `npm run format:check` && `npm run lint` && `npm test` |
| **Backend** | `server/**/*.py`, `tests/backend/**` | `ruff check server tests` && `PYTHONPATH=. pytest` |
| **Database** | `server/models/**`, `server/alembic/**` | `cd server && PYTHONPATH=.. alembic check` (needs a live Postgres at `DATABASE_URL` with migrations already applied - see §2.3; it is not runnable against the SQLite test URL) |
| **CSP / Docs** | `docs/*.md`, `frontend/index.html` | `python3 scripts/check_csp_hashes.py` && `python3 scripts/check_docs.py` |

## 2. Escalation & Full Gate Protocol

Run the full suite before submitting PRs or completing significant features:

1. **Frontend Full Gate** (`npm test` already builds `dist/` and checks bundle budgets via `scripts/tests/build.test.js`; `format:check` also covers `quant/`, `scripts/`, YAML and JSON, and `npm run format` fixes what it reports):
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
4. **Documentation & Hash Invariants**:
   ```bash
   python3 scripts/check_csp_hashes.py
   python3 scripts/check_docs.py --fix --show-tokens
   ```
