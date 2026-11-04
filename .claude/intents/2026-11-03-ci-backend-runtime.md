# Intent: Cut the CI Backend Job's Wall Time

**Status:** Approved 2026-11-03 ("go ahead"); implemented

## Goal
Make the `backend-check` job in `.github/workflows/ci.yml` materially faster on the
2-vCPU hosted runner. Every guarantee it gives now must still hold: the 55% coverage floor,
browser tests that must run, hash-pinned installs, SHA-pinned actions, and bcrypt at
production cost in production.

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter
  - [x] 2. Portfolio as a Work Sample (a 15-minute gate on every PR and every deploy of `main`)
  - [x] 3. Owner (release latency: `deploy.yml` waits on this job)
- **Problem Statement**: the backend job reportedly takes ~15 min, with roughly 3,930
  tests over `-n auto` (2 workers). Three causes are confirmed in the repo:
  1. **bcrypt at production cost in tests.** `server/auth/security.py:19` fixes
     `BCRYPT_ROUNDS = 12`. `tests/backend/conftest.py` never lowers it, so every
     registration, login, password change, reuse check (up to 12 verifications) and
     timing-equalisation round (`spend_verification_time`, `:65`) pays ~250 ms of CPU.
     On 2 vCPUs that cost is the bottleneck.
  2. **The Chromium install is not cached.** `python -m playwright install --with-deps chromium`
     (`ci.yml:293-303`) downloads the browser on every run.
  3. **Coverage tracing.** It runs on Python 3.11, which is pinned to production, so
     coverage's low-overhead `sys.monitoring` core (3.12+) is not available.

## Scope
- **In:** lowering the bcrypt cost from the test harness only; caching Playwright's
  browser directory in CI; printing the slowest tests so the remaining time can be
  attributed; correcting the CI comment that describes the cost.
- **Out:** see Non-Goals.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - `server/auth/security.py` is not edited. Production cost stays 12.
  - `--cov-fail-under=55`, `HUNTER_REQUIRE_BROWSER=1` and `pip install --require-hashes` remain in place.
  - Every `uses:` is pinned to a full commit SHA with a release comment.
  - CI stays on Python 3.11 (it matches the production host).
- **Explicit Non-Goals**:
  - A larger or paid runner.
  - Dropping coverage from PR runs, or moving to Python 3.12 for `sys.monitoring`.
  - Splitting the browser tests into their own job. Revisit once `--durations` shows what they cost.
  - Any change to `deploy.yml`, `weekly-audit.yml` or the migrations job.

## Decisions
| Decision | Rejected alternative | Why |
| :--- | :--- | :--- |
| Override `security.BCRYPT_ROUNDS = 4` in `tests/backend/conftest.py` | `BCRYPT_ROUNDS = 4 if TESTING else 12` in `security.py` | Test logic in production code means a stray `TESTING=true` weakens real hashes. The override lives only where tests load it. |
| Cost 4 (bcrypt's minimum) | Cost 10 | The tests check behaviour, not strength. Cost 4 is ~256× cheaper than 12. |
| Cache `~/.cache/ms-playwright` with `actions/cache` v4.3.0 | Pre-built container image | One step, no new registry. The key changes whenever the hash-pinned lock changes, which includes the Playwright pin. |
| Add `--durations=25` | Guess what the residual cost is | `gh` is unauthenticated here, so per-step timings are unverified. The next run attributes the rest. |

## Assumptions
- Most of the reported ~15 min is bcrypt, but that is **unverified** (no run logs
  available). The CI comment records a 2m32s serial pytest at an earlier, smaller suite size.
- `_dummy_hash` and the reuse checks derive their cost from hashes made through
  `get_password_hash`, so they get cheaper automatically. The two hard-coded `$2b$12$`
  fixtures in `test_auth.py:2087-2088` keep cost 12 (checkpw reads the cost from the hash),
  which costs two tests a fraction of a second.
- `apt` system dependencies (`--with-deps`) still install on every run. Caching only
  removes the browser download.

## 3. Impacted Layer Matrix & Quality Gates
- [ ] **Frontend**: not touched
- [x] **Backend (tests only)**: `ruff check server tests` && `PYTHONPATH=. pytest --cov=server --cov-report=term-missing --cov-fail-under=55`
- [ ] **Database**: not touched
- [x] **CI**: `actionlint` if it is available locally (CI runs it in `workflow-lint`)
- [x] **Docs / Hashes**: `python3 scripts/check_docs.py`

## 4. Risks & Mitigations
- **Performance**: the intended effect. No runtime change.
- **API Cost / Rate Limits**: none.
- **Security**: production hashing is unchanged, and R2 proves it. A Playwright cache is
  scoped to the branch and to `main`. It can only be written by runs of this repository's
  own workflows, which hold `contents: read` and no secrets.
