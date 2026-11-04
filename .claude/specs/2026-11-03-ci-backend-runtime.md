# Technical Specification: Cut the CI Backend Job's Wall Time

**Related Intent**: `.claude/intents/2026-11-03-ci-backend-runtime.md`
**Target Audience**: Work Sample / Owner
**Status:** Approved 2026-11-03 ("go ahead"); implemented

## Requirements & Acceptance Criteria
- **R1** In the backend test session, newly made hashes use cost 4. A new test,
  `tests/backend/unit/test_bcrypt_test_cost.py`, asserts that
  `security.get_password_hash("x")` starts with `$2b$04$`, and that
  `security.verify_password("x", <that hash>)` is `True`.
- **R2** Production cost is unchanged. `git diff main -- server/auth/security.py` is
  empty, and the same new test parses `server/auth/security.py` with `ast` and asserts that
  the module-level assignment `BCRYPT_ROUNDS = 12` is present.
- **R3** Cost-12 hashes stored before this change still verify. The existing tests that
  use `PASSLIB_CURRENT_SCHEME` / `PASSLIB_LEGACY_SCHEME` (`test_auth.py:2087-2088`) pass
  unmodified.
- **R3a** *(amended during implementation)* The one test whose meaning depends on real
  cost still runs at it. `test_a_wrong_login_does_not_stall_the_event_loop` sets
  `security.BCRYPT_ROUNDS = 12` through `monkeypatch` before it registers, and it passes
  with its `ticks >= 15` threshold unchanged. No other backend test asserts timing that
  bcrypt drives: a grep for `perf_counter`, `monotonic`, `elapsed` and `ticks >=` finds
  only admin-logs, the Kafka simulator and chat streaming.
- **R4** `ci.yml` `backend-check` restores and saves `~/.cache/ms-playwright` through
  `actions/cache@0057852bfaa89a56745cba8c7296529d2fc39830 # v4.3.0`, with key
  `playwright-${{ runner.os }}-${{ hashFiles('server/requirements-dev.txt') }}`. It sits
  before "Install Chromium for the Browser Tests". That step still runs
  `install --with-deps chromium`, so the system libraries install on every run and an
  already-present browser is skipped. `HUNTER_REQUIRE_BROWSER=1` and the `test -x` check are unchanged.
- **R5** The pytest step's command is unchanged except for `--durations=25` appended.
  `-n auto --dist worksteal --cov=server --cov-report=term-missing --cov-fail-under=55`
  all stay.
- **R6** No other gate is weakened. Every `uses:` in `ci.yml` stays SHA-pinned with a
  `# vX.Y.Z` comment, `--require-hashes` is still on both installs, and `deploy.yml` /
  `weekly-audit.yml` are not in the diff.
- **R7** The comment above "Run Backend Pytest Suite" no longer says the tests run bcrypt
  at production cost. It says where the test cost is set. Any statement in `docs/TESTING.md`
  that the change makes false is corrected.
- **R8** Full backend gate is green locally: `ruff check server tests` and
  `PYTHONPATH=. pytest -n auto --cov=server --cov-fail-under=55`. `check_docs.py` passes.

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [ ] Frontend SPA
  - [ ] Backend API — **tests only** (`tests/backend/conftest.py`, one new unit test)
  - [ ] Database Schema
  - [x] CI/CD (`.github/workflows/ci.yml`, `backend-check` job only)

## 2. API Contract & Schemas
None.

## 3. Database Schema & Migration Plan
None.

## 4. Frontend Implementation & DOM Contract
None.

## 5. Security & Rate Limiting Review
- Production bcrypt cost is untouched (R2). The override is a module-attribute
  assignment in `conftest.py`. Only pytest loads that file. It applies to `tests/backend`;
  `tests/evals` and `tests/tooling` do not hash.
- Cache trust: GitHub scopes `actions/cache` entries to the ref and the default branch.
  The job has `contents: read` and no secrets. No auth, session-token, rate-limit, CSP or
  user-output code changes, so `security-reviewer` is **not** required under §2.

## 6. Verification & Test Plan
| R-ID | Proof |
| :--- | :--- |
| R1 | `tests/backend/unit/test_bcrypt_test_cost.py::test_test_harness_uses_cost_4` |
| R2 | `git diff main --stat -- server/auth/security.py` empty, plus `test_bcrypt_test_cost.py::test_production_cost_is_12` |
| R3 | `PYTHONPATH=. pytest tests/backend/integration/test_auth.py` green |
| R4, R5, R6 | Read `ci.yml` `backend-check`. `git diff main --stat` lists no other workflow. `actionlint` if installed |
| R7 | Read the comment, and `grep -n "bcrypt" docs/TESTING.md` |
| R8 | `ruff check server tests`; `PYTHONPATH=. pytest -n auto --cov=server --cov-report=term-missing --cov-fail-under=55`; `python3 scripts/check_docs.py` |

## Delivery plan
1. **Orchestrator.** `tests/backend/conftest.py`: after the existing imports, import
   `server.auth.security` and set `BCRYPT_ROUNDS = 4`, with a comment pointing at this spec
   and R2. Add `tests/backend/unit/test_bcrypt_test_cost.py`. Closes R1 and R2, and R3 by running.
2. **Orchestrator.** `ci.yml`: add the cache step (R4), append `--durations=25` (R5),
   rewrite the comment (R7). Closes R4–R7.
3. **Orchestrator.** `docs/TESTING.md` only where R7 requires it. Run `check_docs.py --fix --show-tokens`.
4. **Orchestrator.** Gates (R8), then `verify` until PASS.

No step runs in parallel. Each file has one owner.
