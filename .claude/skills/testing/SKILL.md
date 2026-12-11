---
name: testing
description: Use after edits to pick and run the test gates for the layers changed: lint, pytest, npm test, alembic check, check_docs and CSP-hash checks.
---

# Testing Strategy & Decision Procedure

Use this protocol to select and execute the appropriate quality gates for changes in `rjWebApp`.
Every command here is one `.github/workflows/ci.yml` runs, so a green local run means a green
pipeline (`tests/tooling/test_gate_parity.py` holds this file and `verifier.md` to CI's list).

## 1. Impacted Layer Selection Matrix

Identify modified files and run the corresponding targeted tests first:

| Impacted Area | Trigger Files | Targeted Command |
| :--- | :--- | :--- |
| **Frontend** | `frontend/**` (JS, HTML, every `*.css`, `sw.js`, `frontend/tests/**`), `scripts/build.mjs`, `scripts/tests/**`, `package.json` | `npm run lint` && `npm test` && `python3 scripts/check_ui_standards.py` |
| **Backend** | `server/**/*.py`, `tests/backend/**` | `ruff check server tests` && `PYTHONPATH=. pytest` |
| **Database** | `server/models/**`, `server/alembic/**`, `server/db/*grants.py` | `cd server && PYTHONPATH=.. alembic check`, then `python3 scripts/check_hunter_worker_grants.py` and `python3 scripts/check_quant_worker_grants.py` (all three need a live Postgres with migrations applied and both worker roles created - see §2.3; none runs against the SQLite test URL) |
| **CSP / Docs** | `docs/*.md`, `frontend/*.html` | `python3 scripts/check_csp_hashes.py` && `python3 scripts/check_docs.py` |
| **Resume** | `content/resume.json` and the regions `scripts/generate_resume.py` writes | `python3 scripts/generate_resume.py --check` |
| **Backdrop** | `frontend/index.html`'s flow paths, `frontend/site-backdrop.webp` | `python3 scripts/check_backdrop_traces.py` (needs Pillow from `server/requirements-dev.txt`) |
| **Agent config** | `.claude/**`, `.agents/**`, `AGENTS.md`, `scripts/check_agent_config.py` | `python3 scripts/check_agent_config.py` && `PYTHONPATH=. pytest tests/tooling` |

## 2. Escalation & Full Gate Protocol

Run the full suite before submitting PRs or completing significant features:

1. **Frontend Full Gate** (`npm test` already builds `dist/` and checks bundle budgets via `scripts/tests/build.test.js`):
   ```bash
   npm run lint
   npm test
   python3 scripts/check_ui_standards.py
   ```
2. **Backend Full Gate** (CI adds `-n auto --dist worksteal` for parallel workers; a change that drops coverage under 55% fails the build):
   ```bash
   ruff check server tests
   PYTHONPATH=. pytest -q --cov=server --cov-report=term-missing --cov-fail-under=55
   ```
   On Windows PowerShell the same thing reads `$env:PYTHONPATH='.'; pytest`.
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
   python3 scripts/check_hunter_worker_grants.py
   python3 scripts/check_quant_worker_grants.py
   ```
   With no Postgres in the environment, report these as not run and say why.
4. **Repository Script Gates** (non-mutating):
   ```bash
   python3 scripts/check_agent_config.py
   python3 scripts/check_csp_hashes.py
   python3 scripts/generate_resume.py --check
   python3 scripts/check_backdrop_traces.py
   ```
5. **Documentation & Hash Invariants** - the one mutating step, and it belongs here,
   in the tests step, **before** `verify`: any edit after a verifier PASS voids it,
   `--fix` included (`.claude/rules/orchestration.md`).
   ```bash
   python3 scripts/check_docs.py --fix --show-tokens
   ```
   The verifier re-runs it as `--show-tokens` only; quote that token table in the final response.

## 3. Before You Judge a Failure

- **Install the dependencies first.** A fresh clone has no `node_modules` and no installed
  backend packages, and both suites fail loudly and misleadingly without them -
  missing-module errors that read like broken code. On Claude Code web sessions the
  `SessionStart` hook (`.claude/hooks/session-start.sh`) has already done this before the
  first turn, so a missing-module error there is a real failure: read the hook's stderr
  before re-running anything. Anywhere else, run `npm ci --no-audit --no-fund`, and for the
  backend create the virtualenv and install into it (`python3 -m venv server/.venv &&
  server/.venv/bin/pip install -r server/requirements.txt -r server/requirements-dev.txt`).
  The requirement files are hash-pinned (ADR-021), so installing them over a
  distro-managed package can fail; the venv is what avoids that.
- **Resolve the toolchain; do not assume it is missing.** `node`, `npm`, `pytest` and `ruff`
  are on PATH in CI and in Claude Code web sessions. Some local shells differ, so run
  `command -v node npm pytest ruff` first and, if something really is absent, look in
  `/opt/node*/bin`, `server/.venv/bin` and `~/.local/bin` before concluding you cannot run a
  gate. Skipping a gate is a last resort and must be stated explicitly in the report.
- **The test suite needs no `.env`.** `tests/backend/conftest.py` sets `TESTING=true` and
  throwaway values that satisfy the import-time validation (`docs/TESTING.md`). `PYTHONPATH`
  must include the repo root.

## 4. Generated Counts and Hashes

Two CI gates recompute things a hand edit can invalidate. Both run as `PostToolUse` hooks
in `.claude/settings.json`, for `Write`/`Edit` and for the `Bash` commands that write the
same files. The hooks run the *check*, not the repair, and they do not block: the drifted
file is already on disk, and the hook only puts the drifted figures in front of you.
Repairing them is yours.

- `python3 scripts/check_docs.py --fix` - line counts, grep yields and token estimates in
  `.claude/rules/navigation.md` and `.claude/rules/reference-docs.md`, plus per-module
  counts in `docs/JAVASCRIPT.md` and `docs/TESTING.md`. `--show-tokens` displays the
  document token table.
- `python3 scripts/check_csp_hashes.py` - the three pinned `sha256-` hashes in
  `frontend/index.html`'s CSP. **Editing any inline `<script>` in `index.html` invalidates
  one of them and fails CI.** There is no `--fix`: on failure it prints the exact `sha256-`
  value to paste into `script-src`. `npm run format` reformats inline scripts and breaks the
  hashes, which is why `index.html` is in `.prettierignore`.
