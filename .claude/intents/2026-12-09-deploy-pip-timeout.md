# Intent: Harden Production Deploy Dependency Installation and Rollback

**Date**: 2026-12-09
**Status**: Implemented
**Companion spec**: `.claude/specs/2026-12-09-deploy-pip-timeout.md`

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [x] 1. Visitor / Recruiter (Priority: Site uptime during deploys and fast recovery on failed deploys)
  - [ ] 2. Portfolio as a Work Sample
  - [x] 3. Owner (Priority: Reliable automated deploys to EC2 without manual SSH recovery)
- **Problem Statement**:
  After Quant PR 1 (`f687813`, ADR-035) added `polars`, `duckdb`, and `numpy` (~91 MB of prebuilt wheels, ~250–300 MB unpacked) to `server/requirements.txt`, the production deploy's `Install Dependencies and Run Migrations` step exceeded its 8-minute timeout while unpacking `polars-runtime-32`, `numpy`, `duckdb`, and `polars` on the EC2 host (glibc 2.34). Because the remote `pip install` had no remote `timeout`, GitHub Actions killed the local `ssh` client while `pip` kept running on EC2. `Roll Back Failed Deployment` then immediately started a second `pip install` on the same host before restarting `fastapi.service` and `httpd`, hit its own 8-minute timeout, and left six consecutive `/api/health` rollback probes timing out until the host recovered.

## 2. Goal
Make production dependency installation and rollback in `.github/workflows/deploy.yml` resilient to large wheel installs: skip `pip install` when `server/requirements.txt` has not changed, forbid accidental source builds, enforce a remote `timeout` so failed installs never leave orphaned `pip` processes on EC2, give genuine lockfile changes enough time to finish (15 minutes), and ensure rollback cleans up any stray `pip` process and skips redundant installs when `.venv` already matches the restored snapshot.

## 3. Scope
- **In scope**:
  - Update `.github/workflows/deploy.yml` (`Install Dependencies and Run Migrations`, `Roll Back Failed Deployment`, and the `deploy` job timeout budget).
  - Add unit tests in `tests/backend/unit/test_deploy_workflow.py` covering the new deploy and rollback invariants.
  - Synchronize `docs/OPERATIONS.md` with the updated deploy/rollback behaviour.
- **Explicit Non-Goals**:
  - Splitting `polars`/`duckdb`/`numpy` into a separate lockfile (contradicts ADR-035 and `.claude/hooks/protect-lockfiles.py`).
  - Changing Python package versions in `server/requirements.in` or `server/requirements.txt` (EC2 runs glibc 2.34, which already matches all published wheels).
  - Installing `uv` on the EC2 host via `deploy.yml` (host provisioning stays an operator step).
  - Modifying database migration rollback policy (schemas are still never downgraded on rollback).

## 4. Constraints
- **Standing decisions**:
  - **ADR-021 (Hash-pinned, universally-resolved dependency locks):** Both deploy and rollback `pip install` calls must keep `--require-hashes -r "$APP_DIR/server/requirements.txt"`.
  - **ADR-035 (Quant worker numerics in the shared runtime lock):** Keep `polars`, `duckdb`, and `numpy` in `server/requirements.txt` rather than introducing a second lockfile.
  - **ADR-014 (Alembic only):** `alembic upgrade head` remains the sole schema migration path and is not run in reverse on rollback.
- **Other constraints**:
  - Keep `deploy.yml` compatible with `actionlint` and existing `tests/backend/unit/test_deploy_workflow.py` worker-guard assertions.
  - Do not alter SSH key handling or `env:` secret-passing rules.

## 5. Decisions
| Decision | Alternative rejected | Reason / ADR weighed |
| :--- | :--- | :--- |
| Keep single `server/requirements.txt` lock and harden `deploy.yml` | Split Quant numerics into `requirements-quant.txt` | Preserves ADR-021 and ADR-035 without amending `protect-lockfiles.py`; EC2 glibc 2.34 uses prebuilt wheels natively. |
| Track installed lockfile via SHA-256 stamp at `$APP_DIR/.venv/.requirements.sha256` (cleared before install, written after exit 0) | Always run `pip install` on every deploy and rollback | Eliminates unnecessary `pip` overhead on code-only deploys and rollbacks while guaranteeing a partial/failed install never looks up-to-date. |
| Pass `--only-binary=:all:` to `pip install` | Rely on pip's default wheel-then-sdist fallback | Verified all 65 pinned packages publish wheels on PyPI; fails fast instead of silently compiling C++/Rust on EC2 if a future pin lacks a wheel. |
| Wrap remote `pip install` in `timeout --kill-after=30 14m` inside a 15-minute step, plus `pkill` in rollback | Raise step timeout only | Ensures a timed-out install terminates on EC2 before GitHub Actions kills `ssh`, preventing orphaned `pip` processes from blocking rollback. |

## 6. Assumptions
None — root cause confirmed by user (`ldd --version` 2.34; timeout occurred during `Installing collected packages: polars-runtime-32, numpy, duckdb, polars`).

## 7. Impacted Layer Matrix & Quality Gates
- [ ] **Frontend SPA** (`frontend/`): not touched
- [x] **Backend API** (`tests/backend/unit/test_deploy_workflow.py`): `ruff check server tests` && `PYTHONPATH=. pytest`
- [ ] **Database** (`server/models/`, `server/alembic/`): not touched
- [ ] **Hunter worker / extension**: not touched
- [x] **CI/CD** (`.github/workflows/deploy.yml`): always COMPLEX; the orchestrator owns it
- [ ] **Agent config** (`.claude/`, `.agents/`, `AGENTS.md`): not touched (new intent/spec only)
- [x] **Docs / Hashes** (`docs/OPERATIONS.md`): `python3 scripts/check_docs.py`

## 8. Risks & Mitigations
- **Performance / Asset Size Impact**: None on frontend bundle or API runtime. Code-only deploys become faster by skipping unchanged `pip install`.
- **API Cost / Rate Limits**: None.
- **Security / Authentication**: Preserves `--require-hashes` (ADR-021) and `env:`-only SSH secret passing. `--only-binary=:all:` additionally blocks arbitrary `setup.py` execution from sdists on the production host.
- **Data / Rollback**: Clearing `.requirements.sha256` immediately before `pip install` guarantees that if an install is interrupted, rollback will reconcile `.venv` against the restored snapshot's `requirements.txt` rather than falsely skipping `pip`. Killing any lingering `pip` before rollback avoids lock/CPU contention so `fastapi.service` and `httpd` restart promptly.
