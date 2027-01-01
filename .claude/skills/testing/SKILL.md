---
name: testing
description: "Use after edits to pick and run the test gates for the layers changed: lint, format, pytest, npm test, the React apps, alembic check, check_docs and CSP-hash checks."
---

# Test Gates

The one list of gates, the same commands CI runs. To write a test rather than run one,
use `test-authoring`. Run each gate for the layers you changed once, after the last edit;
when one fails, fix it and re-run that gate alone.

## 1. Gates by Layer

| Changed | Gates |
| :--- | :--- |
| HTML, CSS, JS, TS, JSON or YAML, in any folder | `npm run format:check` (`npm run format` fixes it) |
| The SPA: `frontend/`, `scripts/tests/` | `npm run lint`, `npm test` (it runs `npm run build` and checks the size budget), `python3 scripts/check_ui_standards.py`, and the React Portfolio row in §2, which compares itself with `frontend/` |
| `frontend/index.html` | `python3 scripts/check_csp_hashes.py` |
| A React app in `apps/`, or `shared/` | §2 |
| Backend: `server/`, `tests/backend/` | `ruff check server tests`, `PYTHONPATH=. pytest -q --cov=server --cov-report=term-missing --cov-fail-under=55` (CI fails below it too), `python3 scripts/check_backdrop_traces.py` |
| Quant's worker and API: `server/quant_worker/`, `server/services/quant/`, `server/routes/quant_routes.py` | `PYTHONPATH=. pytest tests/backend/quant` first, then the backend row |
| Models and migrations: `server/models/`, `server/alembic/` | §3, then the backend row |
| Agent configuration, CI, Autopilot: `.claude/`, `.agents/`, `AGENTS.md`, `REVIEW.md`, `.github/`, `scripts/pr_autopilot/` | `python3 scripts/check_agent_config.py`, `ruff check server tests`, `PYTHONPATH=. pytest tests/tooling` |
| Any `.md` file, `frontend/styles.css`, a JS module, a test file | `python3 scripts/check_docs.py --fix --show-tokens` |
| `content/resume.json` or a generated copy of it | `python3 scripts/generate_resume.py --check`, and the React Portfolio row in §2 |

Before a pull request, run every row the whole branch touches.

## 2. React Apps

`npm --prefix apps/<app> run <script>`, in this order (`npm --prefix apps/<app> test` for
`test`). The scripts after `build` read the built page.

| App | Scripts |
| :--- | :--- |
| `apps/quant` | `typecheck`, `lint`, `test`, `build`, `check:budget`, `check:boundaries`, `test:e2e` |
| `apps/portfolio` | `typecheck`, `lint`, `test`, `build`, `test:dist`, `check:budget`, `check:boundaries`, `test:e2e`, `test:visual` |
| `apps/hunter` | `typecheck`, `lint`, `test`, `build`, `test:dist`, `check:budget`, `check:boundaries`, `test:e2e` |
| `apps/admin` | `typecheck`, `lint`, `test`, `build`, `test:dist`, `check:budget`, `check:boundaries`, `test:e2e`; also `test:visual` when a page's look changed |
| `apps/shelf` | `typecheck`, `lint`, `test`, `build`, `test:dist`, `check:budget`, `check:boundaries`, `test:e2e` |

- `shared/` has its own tests, `node --test shared/tests/*.test.ts`. A change there also
  runs the Portfolio, Hunter and Admin rows, which type-check and lint it.
- Run an app's tests with no other suite beside them: Quant's time out.
- `test:e2e` and `test:visual` are for a page or a flow that changed. On a cloud session
  prefix them with `CHROMIUM_PATH=/opt/pw-browsers/chromium`.
- `.claude/rules/apps-migration.md` names the contract tests that hold each app to the API.

## 3. Migrations

`PYTHONPATH=.. alembic check`, run in `server/`, needs a migrated PostgreSQL at
`DATABASE_URL`; the SQLite test URL will not do. So do
`python scripts/check_hunter_worker_grants.py` and
`python scripts/check_quant_worker_grants.py`. CI runs all three. Without a database, say
they were not run.

The full cycle is for the main session only: it migrates whatever database the root
`.env` names, so the hooks refuse it to read-only agents and ask the owner first.

```bash
cd server
PYTHONPATH=.. alembic upgrade head
PYTHONPATH=.. alembic check
PYTHONPATH=.. alembic downgrade -1
PYTHONPATH=.. alembic upgrade head
```

## 4. Environment

- The backend suite needs no `.env`: `tests/backend/conftest.py` sets `TESTING=true` and
  throwaway values. Running the API does need one (`docs/CONFIGURATION.md`).
- A missing-module error means missing packages, not broken code. Install them with
  `npm ci --no-audit --no-fund`, `npm --prefix apps/<app> ci`, and
  `python3 -m venv server/.venv && server/.venv/bin/pip install -r
  server/requirements.txt -r server/requirements-dev.txt`. Use the venv: the files are
  hash-pinned (ADR-021).
- On Windows PowerShell the backend command reads `$env:PYTHONPATH='.'; pytest`.
- Skipping a gate is a last resort. Name it, and why, in the report.
