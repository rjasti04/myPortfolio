# Technical Specification: Harden Production Deploy Dependency Installation and Rollback

**Date**: 2026-12-09
**Status**: Implemented
**Related Intent**: `.claude/intents/2026-12-09-deploy-pip-timeout.md`
**Target Audience**: Visitor / Recruiter (site uptime), Owner (reliable deploys)

---

## Requirements & Acceptance Criteria
Each R-ID is one observable outcome with a deterministic check.

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R1 | `Install Dependencies and Run Migrations` and `Roll Back Failed Deployment` each have `timeout-minutes: 15`, and the `deploy` job `timeout-minutes` is `65` (at least the `62`-minute sum of all step timeouts), with the budget comment updated to match. | `test_deploy_workflow.py::test_pip_step_and_job_timeouts` asserts both step timeouts equal 15 and job timeout >= sum of step timeouts (65 >= 62). |
| R2 | Both `pip install` commands in `deploy.yml` (deploy and rollback) pass `--require-hashes` and `--only-binary=:all:` to prevent silent sdist compilation on EC2 while enforcing ADR-021 hash checks. | `test_deploy_workflow.py::test_pip_install_enforces_hashes_and_binary_wheels` asserts every `pip` install invocation carries both flags. |
| R3 | `Install Dependencies and Run Migrations` compares the SHA-256 of `$APP_DIR/server/requirements.txt` against `$APP_DIR/.venv/.requirements.sha256`, skips `pip install` when they match, removes the stamp before running `pip install` when they differ, and writes the new stamp only after `pip install` exits 0. | `test_deploy_workflow.py::test_install_step_uses_requirements_sha256_stamp` asserts the stamp compare, `rm -f` before install, and stamp write after install. |
| R4 | Both remote `pip install` commands are wrapped in `timeout --kill-after=30 14m` so a slow install terminates cleanly on EC2 before the 15-minute GitHub Actions step timeout kills `ssh`. | `test_deploy_workflow.py::test_remote_pip_install_has_bounded_timeout` asserts both `pip install` calls run under `timeout --kill-after=30 14m`. |
| R5 | `Roll Back Failed Deployment` terminates any lingering `"$APP_DIR/.venv/bin/pip"` process (`pkill -f`) before reconciling `.venv`, and skips `pip install` when the restored snapshot's `server/requirements.txt` SHA-256 already matches `$APP_DIR/.venv/.requirements.sha256` (clearing and rewriting the stamp around install when it does not). | `test_deploy_workflow.py::test_rollback_cleans_orphan_pip_and_uses_stamp` asserts orphan cleanup and stamp-guarded `pip install` in rollback. |
| R6 | All existing `deploy.yml` worker-guard tests and YAML validity remain green. | `PYTHONPATH=. server/.venv/bin/pytest tests/backend/unit/test_deploy_workflow.py` passes and YAML parses cleanly. |
| R7 | `docs/OPERATIONS.md` documents the SHA-256 stamp skip, `--only-binary=:all:`, remote timeout, rollback orphan cleanup, and 15-minute timeouts; `scripts/check_docs.py` passes. | `python3 scripts/check_docs.py` exits 0 and `docs/OPERATIONS.md` reflects the updated `deploy.yml` steps. |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [ ] Frontend SPA (`frontend/js/`, `frontend/index.html`, `frontend/styles.css`)
  - [x] Backend tests (`tests/backend/unit/test_deploy_workflow.py`)
  - [ ] Database Schema (`server/models/`, `server/alembic/versions/`)
  - [ ] Hunter worker (`server/hunter_worker/`) or extension (`extension/hunter/`)
  - [x] CI/CD & Deploy (`.github/workflows/deploy.yml`)
  - [x] Docs & README (`docs/OPERATIONS.md`, `docs/TESTING.md`)
  - [ ] Agent config (`.claude/`, `.agents/`, `AGENTS.md`)
- **Components**:
  - `.github/workflows/deploy.yml`:
    - `jobs.deploy.timeout-minutes`: raised from `50` to `65` (`1+3+2+5+3+3+15+3+6+3 = 44`, plus rollback `15+3 = 62`, budget `65`).
    - `Install Dependencies and Run Migrations` (`timeout-minutes: 15`): SHA-256 stamp check against `$APP_DIR/.venv/.requirements.sha256`, `rm -f` before install, `timeout --kill-after=30 14m "$APP_DIR/.venv/bin/pip" install --require-hashes --only-binary=:all: -r "$APP_DIR/server/requirements.txt"`, stamp write after exit 0.
    - `Roll Back Failed Deployment` (`timeout-minutes: 15`): `pkill -f "$APP_DIR/.venv/bin/pip"` + `pgrep` wait + `pkill -9` cleanup of any orphaned `pip` process before restoring snapshot, followed by the same SHA-256 stamp check and bounded `pip install` before restarting `fastapi.service`, `httpd`, and installed workers.
  - `tests/backend/unit/test_deploy_workflow.py`: unit tests asserting R1–R5 directly against `.github/workflows/deploy.yml`.
  - `docs/OPERATIONS.md` & `docs/TESTING.md`: updated deploy step table, rollback behaviour description, and unit test counts.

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
- [ ] Rate limits configured on endpoints — N/A.
- [x] No secrets logged or returned in payload — SSH secret handling in `deploy.yml` is untouched.
- [ ] Inline script modifications — N/A.
- [ ] `security-reviewer` — not triggered (`--require-hashes` preserved; `--only-binary=:all:` blocks sdist execution on EC2).

---

## 6. Verification Map
Every R-ID maps to the test or gate that proves it. The `verifier` checks against this table.

| ID | Test / gate | Command |
| :--- | :--- | :--- |
| R1 | `tests/backend/unit/test_deploy_workflow.py::test_pip_step_and_job_timeouts` | `PYTHONPATH=. server/.venv/bin/pytest tests/backend/unit/test_deploy_workflow.py::test_pip_step_and_job_timeouts` |
| R2 | `tests/backend/unit/test_deploy_workflow.py::test_pip_install_enforces_hashes_and_binary_wheels` | `PYTHONPATH=. server/.venv/bin/pytest tests/backend/unit/test_deploy_workflow.py::test_pip_install_enforces_hashes_and_binary_wheels` |
| R3 | `tests/backend/unit/test_deploy_workflow.py::test_install_step_uses_requirements_sha256_stamp` | `PYTHONPATH=. server/.venv/bin/pytest tests/backend/unit/test_deploy_workflow.py::test_install_step_uses_requirements_sha256_stamp` |
| R4 | `tests/backend/unit/test_deploy_workflow.py::test_remote_pip_install_has_bounded_timeout` | `PYTHONPATH=. server/.venv/bin/pytest tests/backend/unit/test_deploy_workflow.py::test_remote_pip_install_has_bounded_timeout` |
| R5 | `tests/backend/unit/test_deploy_workflow.py::test_rollback_cleans_orphan_pip_and_uses_stamp` | `PYTHONPATH=. server/.venv/bin/pytest tests/backend/unit/test_deploy_workflow.py::test_rollback_cleans_orphan_pip_and_uses_stamp` |
| R6 | Full `test_deploy_workflow.py` + backend lint/test | `server/.venv/bin/ruff check server tests && PYTHONPATH=. server/.venv/bin/pytest tests/backend/unit/test_deploy_workflow.py` |
| R7 | Docs invariant check | `python3 scripts/check_docs.py` |

Layer gates (run once, after the last edit):

```bash
server/.venv/bin/ruff check server tests
PYTHONPATH=. server/.venv/bin/pytest tests/backend/unit/test_deploy_workflow.py
python3 scripts/check_docs.py
```

---

## 7. Delivery Plan
Ordered steps. Parallel steps need disjoint files and an interface this spec already fixes.

| Step | Files | Owner | Closes |
| :--- | :--- | :--- | :--- |
| 1 | `.github/workflows/deploy.yml` | orchestrator | R1, R2, R3, R4, R5 |
| 2 | `tests/backend/unit/test_deploy_workflow.py` | orchestrator | R1, R2, R3, R4, R5, R6 |
| 3 | `docs/OPERATIONS.md`, `docs/TESTING.md` | `docs-implementer` | R7 |
| 4 | — | orchestrator (`testing` gates + `check_docs.py`) | R6, R7 |
| 5 | — | `verifier` | R1–R7 |
