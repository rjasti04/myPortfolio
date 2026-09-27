# Technical Specification: CI/CD Audit and Optimization

**Related Intent**: `.claude/intents/2026-09-27-cicd-audit-optimization.md`
**Target Audience**: Visitor (the `.htaccess` fix), Work Sample, Owner
**Status**: Implemented on `claude/cicd-audit-optimization-krcygu`

---

## 1. Architectural Impact

- [ ] Frontend SPA: no source change. `.htaccess` ships again because the deploy
  artifact now keeps dotfiles.
- [ ] Backend API: no change.
- [ ] Database Schema: no change. The migration gate gains one assertion.
- [x] CI/CD & Deploy: `.github/workflows/ci.yml` (new), `deploy.yml`
  (rewritten around it), `agent-evals.yml` (deleted), `weekly-audit.yml`
  (comments only).
- [x] Test tooling: `pytest-xdist` in `server/requirements-dev.{in,txt}`.
  Dev lock only; the runtime lock is untouched.

---

## 2. Evidence Base

| Source | What it established |
| :--- | :--- |
| Run 499 (push, `22e30e5`), job timings via the Actions API | Agent config 7 s · migrations 34 s (16 s of it container init) · frontend 38 s · backend py3.10 **2m53s** (pytest **2m32s**) · backend py3.12 2m54s (pytest 2m34s) · deploy 24 s. Push-to-live ≈ 3m24s. PR run 498: 3m00s |
| Local profile, same suite | 657 tests, 151 s serial, `user` ≈ `real`: CPU-bound on one core. The slowest tests are auth flows running bcrypt at production cost |
| `pytest -n 4` locally, four runs | `load` 81 s · `loadfile` 111 s · `worksteal` 46 s and 45 s. All 657 pass every time |
| `actions/upload-artifact@ea165f8…` (v4.6.2) `action.yml` | `include-hidden-files` defaults to `false` |
| `scripts/build.mjs:567` | `.htaccess` is copied into `dist/` explicitly. It is the only dotfile there |
| `git log -S "Upload the Built Frontend"` | The artifact hand-off, with this pin, landed in #260 on 2026-09-24 |
| #275 (2026-09-26) | Patched the extensionless-route rewrite into the vhost. That rule already lives in `.htaccess`, so this is the symptom of the file being absent |
| `github/docs` source (docs.github.com is blocked by the egress proxy) | `pull_request` `GITHUB_SHA` is "the SHA of the merge commit on the merge branch" (`refs/pull/N/merge`) · `workflow_run` `GITHUB_SHA` is "Last commit on default branch" · re-runs "use the same `GITHUB_SHA` … of the original event" · concurrency FIFO "ordering is not guaranteed" · default `queue` is `single` (one pending; a newer pending replaces it) · `./` reusable workflows run "from the same commit as the caller" · the called workflow's `github` context "is always associated with the caller" · merge queues exist only for organization-owned repositories · default `run:` shell is `bash -e` (no `pipefail` unless `shell: bash` is explicit) |
| GitHub API | `rjasti04` is a **User** account, the repository is **public**, and `main` is **protected** (required checks not readable here) |
| Local PostgreSQL 16 | `alembic heads` = 1, `upgrade head`, `check`, `downgrade base`, `upgrade head` and a second `check` all pass |
| actionlint 1.7.12 + shellcheck 0.11.0 on the old workflows | One finding: SC2034, the unused `attempt` in the rollback confirmation loop |

---

## 3. Phase 1 Audit

1. **Workflows and triggers.**
   - `deploy.yml` "CI/CD Pipeline": `push` to `main`, `pull_request` to `main`.
   - `agent-evals.yml`: `pull_request` (any base) and `push` to `main`, both
     path-filtered to the persona files and `tests/evals/**`.
   - `weekly-audit.yml`: Mondays 04:00 UTC, and `workflow_dispatch`.
   - Dependabot's two dynamic workflows (GitHub-managed).
2. **Jobs and dependencies.**
   - `deploy.yml` has `agent-config-check`, `frontend-check`, `backend-check`
     (matrix 3.10/3.12, `fail-fast: false`) and `migration-check` (`postgres:16`
     service). All are independent.
   - `deploy` needs `frontend-check`, `backend-check` and `migration-check`, but
     not `agent-config-check`.
   - The other two workflows have one job each.
3. **On pull requests.** The four gate jobs run against `refs/pull/N/merge`, and
   `deploy` is skipped. `agent-evals` also runs when its paths match.
4. **On pushes to `main`.** The same four gate jobs run again, against the
   pushed commit, followed by `deploy`. `agent-evals` runs again when its paths
   match.
5. **As part of deployment.** One job:
   - checks out `github.sha` and downloads `dist`
   - writes the SSH key, snapshots, checks the sources are non-empty
   - rsyncs `server/` and `dist/`
   - `pip install --require-hashes`, `alembic upgrade head`
   - restarts the units, then runs the health probe and the smoke test
   - rolls back on `failure() || cancelled()`

   No test, build or install of repository dependencies runs in it.
6. **Duplicated work.**
   - PR and `main` runs repeat every gate, on *different commits* (see 16).
   - `agent-evals` re-runs six tests that `pytest.ini`'s `testpaths` already
     collects in `backend-check`, on both interpreters. Those copies gate the
     deploy; the `agent-evals` run never did.
   - `ruff` and the backdrop-trace check run on both matrix legs, which is
     version-independent work: `target-version = "py310"`, `ruff==0.16.5`,
     `pillow==12.3.0` unconditional. About 1 s in total.
   - `npm test` builds `dist/` six times internally, then `npm run build` builds
     it once more (0.8 s).
   - The weekly audit repeats lint, tests and audits on an unchanged `main`. That
     is deliberate, to catch newly published advisories.
7. **Repeated installs.**
   - Each run does one `npm ci`, the dev lock ×2 (one per interpreter) and the
     runtime lock ×1 (the migration job). All are needed.
   - `agent-evals` adds one more dev-lock install; that one is a duplicate.
   - The host install during deploy is a different machine, so it is needed.
8. **Parallelism.** All gate jobs already run in parallel, and only `deploy`
   waits. Nothing waits unnecessarily. The critical path is backend pytest,
   2 minutes longer than any other job.
9. **Caching.** npm (`~/.npm`, keyed on the lockfile) and pip (keyed on
   `server/requirements*.txt`) are already cached: `npm ci` takes 2 s, the pip
   installs 9–14 s. Caching the whole venv would skip `--require-hashes` on a
   hit (N6). The `postgres:16` pull (16 s) cannot be cached on hosted runners.
10. **Python matrix.**
    - The 3.12 leg runs in parallel, so it costs no wall time.
    - Its full pytest run *is* the compatibility proof for the universal lock:
      the host interpreter is not pinned here, and #281's CI caught a
      3.10-only failure (`fromisoformat("…Z")`) in ordinary test code, not in a
      "compatibility" test.
    - `pip-audit` is already 3.10-only.
    - Only `ruff`/traces duplicate (C4).
11. **Frontend.**
    - Dependencies install once per run, and the build is explicit and cheap.
    - The deploy has not rebuilt anything since #260.
    - The artifact hand-off is the defect: see F1.
12. **Security scans.**
    - Blocking on every PR and `main` run: the shipped-package `npm audit`,
      `pip-audit`, and now `actionlint`.
    - Advisory (1 s): the full `npm audit`.
    - Scheduled, with strict endpoint handling: the weekly audit.
    - The placement is right. CodeQL on a schedule is a possible future
      addition.
13. **Migrations.**
    - 34 s, of which 16 s is container start.
    - Nothing can be removed without weakening the gate.
    - Strengthened: `alembic check` again after `downgrade base → upgrade head`
      (C2).
14. **Artifact immutability.**
    - v4 artifacts are immutable and run-scoped, so implicitly bound to
      `github.sha`.
    - But the name was the generic `dist`, there was no manifest, and dotfiles
      were silently dropped (F1).
15. **Reusing a CI result for deployment.** Safe *within one workflow run*
    (`needs:`), which is where it already happened. Not safe across the
    PR → `main` boundary (16).
16. **PR SHA vs deployed SHA.**
    - They never match. A PR tests GitHub's trial merge commit. `main` receives
      a new squash commit (this repository squash-merges), possibly on top of
      other merges.
    - Only strict up-to-date branch protection *plus* tree comparison could
      relate them. That is unverifiable here and fragile (N1).
17. **Races.**
    - (a) Two PRs green against an old `main`, merged back to back: the
      combination is first tested by the `main` run. That is why it stays.
    - (b) Rapid pushes: gate jobs keyed on `refs/heads/main` cancel the older
      run's in-flight gates, so that run is cancelled and never deploys.
    - (c) Deploy queue: one running and one pending; a newer pending deploy
      replaces an older pending one.
    - (d) **Hole**: a re-run of an old run keeps its old `GITHUB_SHA`, so
      re-running it rebuilds and redeploys that old commit. The queue's order is
      also "not guaranteed". An older commit could land over a newer one (F2).
      Whether a "Re-run failed jobs" attempt can still download the first
      attempt's artifact is not documented. The guard makes that question moot.
18. **Concurrency.**
    - Gate jobs use job-level groups, `cancel-in-progress: true`, per ref.
    - `deploy` uses `production-deploy`, `cancel-in-progress: false`, default
      `queue: single`.
    - There is no workflow-level group, which is correct: one on `main` would
      cancel a running deploy (N7).
19. **Simplification.**
    - Split "the checks" into a reusable `ci.yml`, used by PRs directly and by
      `deploy.yml` on `main`.
    - Delete `agent-evals.yml`.
    - Replace the bare `dist` hand-off with a verified release bundle.
20. **Risks.** See §4.

---

## 4. Findings (AGENTS.md §5)

| Category | Severity | Location | The "Why" | The Fix |
| :--- | :--- | :--- | :--- | :--- |
| Bug / Security | **High** | `.github/workflows/deploy.yml:191-198` (old) | `upload-artifact` v4.6.2 excludes dotfiles by default. `dist/.htaccess` never reached the deploy, and `rsync --delete` removed the live one on every release since 2026-09-24. Lost with it: security headers (`X-Frame-Options`, `frame-ancestors`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`), immutable caching of hashed assets, no-store HTML/`sw.js`, compression, and the canonical and alias redirects | `include-hidden-files: true`. The release manifest (all files, dotfiles included) is verified before the host is touched, and `.htaccess` presence is asserted before `rsync --delete` |
| Bug | Medium | `deploy.yml` deploy job (old) | Re-runs keep their original commit, and FIFO in a concurrency group is not guaranteed. An old run's re-run could deploy an older commit over a newer one, and the smoke test would pass, since it compares against the run's own build | First deploy step: refuse unless `github.sha` is the current tip of `main` |
| Performance | Medium | `deploy.yml:253` (old) | Serial pytest: 2m32s of a ~3-minute run, CPU-bound on one of four vCPUs | `pytest -n auto --dist worksteal` (46 s locally, 3.3×) |
| Architecture | Low | `.github/workflows/agent-evals.yml` | Re-runs six tests the backend suite already runs on both interpreters. An extra runner and a full dev-lock install, and it never gated anything | Delete; the evals stay in the gating suite |
| Reliability | Low | `deploy.yml:716-729` (old) | Deploy logic was never linted before merge; shellcheck SC2034 in the rollback confirmation. Once `deploy.yml` stops running on PRs, even a YAML error would surface only after merge | `actionlint` job (pinned, sha256-checked binary) over every workflow; SC2034 fixed |
| Security | Low | `deploy.yml` (old, single file) | Gate jobs that execute third-party package code shared a workflow with the deploy secrets. Only convention kept a gate from referencing them | Gates live in `ci.yml`, called with no secrets passed |
| Reliability | Low | artifact `dist` (old) | Binding to the commit was implicit; nothing checked that the files deployed were the files built | Artifact `release-<sha>` with `COMMIT` + `dist.sha256`, verified in the deploy |
| Security | Medium (config) | `deploy.yml` Configure SSH Key | `EC2_HOST_KEY` unset → trust-on-first-use `ssh-keyscan` on every run | Recommendation: set the secret, then make it mandatory (C8) |
| Supply chain | Low | `python -m pip install --upgrade pip` (3 jobs + weekly) | The one unpinned, unhashed download in otherwise hash-locked installs | Recommendation: C5, after checking the runner's bundled pip against the lock |
| Reproducibility | Low | `migration-check` `postgres:16` | Floating minor version | Recommendation: C7 |

---

## 5. Classification

| ID | Optimization | Class | Done | Reason |
| :--- | :--- | :--- | :--- | :--- |
| S1 | `include-hidden-files: true` on the release upload | SAFE | ✅ | Restores intended behaviour |
| S2 | Release named `release-<sha>`, with `COMMIT` + per-file sha256 manifest, verified before the host is touched | SAFE | ✅ | Makes artifact↔commit binding explicit; catches a dropped or altered file |
| S3 | Refuse a commit that is not the tip of `main` | SAFE | ✅ | Only narrows when a deploy may run |
| S4 | Delete `agent-evals.yml` | SAFE | ✅ | Exact duplicate of gating tests |
| S5 | Gates in reusable `ci.yml`; `deploy.yml` calls it, then deploys | SAFE (with S6) | ✅ | Same run, same commit, run-scoped artifact; no secrets passed to gates; PRs stop listing a skipped deploy |
| S6 | `actionlint` job | SAFE | ✅ | Adds validation; replaces the pre-merge parse `deploy.yml` loses under S5 |
| S7 | SC2034 fix | SAFE | ✅ | — |
| C1 | `pytest -n auto --dist worksteal` | CONDITIONAL: suite parallel-safe | ✅ verified | Per-process in-memory DB, no fixed ports, no wall-clock asserts; four parallel runs green |
| C2 | `alembic check` after the round trip | CONDITIONAL: chain round-trips cleanly | ✅ verified on PG 16 | Catches downgrade residue that does not collide on re-upgrade |
| C3 | Smoke line: `/regex` answers 301 (only `.htaccess` defines it) | CONDITIONAL: host honours `.htaccess` | ✅ as a **warning** | Production not observable here. Rolling back could not fix a host that ignores `.htaccess`, so a hard failure would only block releases |
| C4 | `ruff`/traces on the 3.10 leg only | SAFE, negligible | ❌ | ≈1 s compute, 0 s wall. The possibly-required `… (py3.12)` check name would then misdescribe the leg |
| C5 | Drop `pip install --upgrade pip` | CONDITIONAL: runner's bundled pip handles the lock | ❌ | Runner pip not reproducible here |
| C6 | In-job `background:` steps | CONDITIONAL: new platform feature | ❌ | Cannot be exercised locally |
| C7 | Pin `postgres` by digest | CONDITIONAL | ❌ | Dependabot does not track service images |
| C8 | Make `EC2_HOST_KEY` mandatory | CONDITIONAL: secret is set | ❌ | Owner's setting |
| C9 | `environment: production` with scoped secrets or reviewers | CONDITIONAL: repository settings | ❌ | Owner's setting |
| N1 | Reuse the PR's CI result/artifact for `main` | NOT RECOMMENDED | ❌ | No merge queue for user repos; trial merge ≠ landed commit; tree-equality needs unverifiable strict protection and a fallback path anyway |
| N2 | `workflow_run` CD | NOT RECOMMENDED | ❌ | `GITHUB_SHA` is main's tip, not the CI commit; cross-run artifact token; `head_branch` alone is spoofable by fork PRs; slower than `needs:` |
| N3 | Path-filtered skipping | NOT RECOMMENDED | ❌ | Backend tests read frontend files (`test_frontend_api_contract.py`, `test_privacy_note.py`, `test_resume_context.py`); jobs are parallel, so no wall time saved |
| N4 | Drop or subset the 3.12 leg | NOT RECOMMENDED | ❌ | Host interpreter unpinned; 0 wall time saved |
| N5 | Deploy `npm test`'s leftover `dist/` instead of an explicit build | NOT RECOMMENDED | ❌ | Saves 0.8 s; provenance would depend on test ordering |
| N6 | Cache the venv | NOT RECOMMENDED | ❌ | Skips hash verification on a hit (ADR-021) |
| N7 | Workflow-level `cancel-in-progress` on `main` | NOT RECOMMENDED | ❌ | Would cancel a running deploy mid-`rsync` |
| N8 | Audits in their own jobs | NOT RECOMMENDED | ❌ | ~1 s each, on a job 2 minutes off the critical path |
| N9 | `queue: max` for `production-deploy` | NOT RECOMMENDED | ❌ | Would deploy every intermediate commit; "latest wins" is the policy |
| N10 | Shard pytest across jobs | NOT RECOMMENDED vs C1 | ❌ | Extra installs and a coverage-combine job for what xdist does in-process |

---

## 6. Target Architecture

```
 pull_request → main                          push → main
        │                                            │
        ▼                                            ▼
   ci.yml (direct)                          deploy.yml  "CI/CD Pipeline"
   commit: refs/pull/N/merge                  │
   (trial merge, never deployed)              ├─ ci: uses ./.github/workflows/ci.yml
        │                                     │   same commit, same run, no secrets
   ┌────┴─────┬───────────┬──────────┬────────┴──┐
   │          │           │          │           │
 agent-   workflow-   frontend-   backend-   migration-
 config   lint        check       check      check
          actionlint  lint·test   3.10+3.12  PG16: head·upgrade·check
                      build·CSP   pytest -n  downgrade·upgrade·check
                      audits      ruff·audit
                        │
                        └─ main only: release-<sha> = dist/ + COMMIT + dist.sha256
                                              │
                                   needs: ci  (every gate green, this run)
                                              ▼
                                   deploy  (production-deploy, never cancelled)
                                   checkout <sha> → tip-of-main guard
                                   → download release-<sha> → verify manifest
                                   → SSH → snapshot → verify sources (+ .htaccess)
                                   → rsync server/ · release/dist/
                                   → pip --require-hashes → alembic upgrade head
                                   → restart → health → smoke
                                   on failure/cancel after snapshot: rollback → confirm
```

**Why the gates run twice.** The PR run is the review signal for a commit that
never exists on `main`. The `main` run is the only validation of the commit
that ships, and its release is the one deployed. What no longer runs twice:
the persona evals (three times on a matching PR, now once), and anything in the
deploy job, where nothing was repeated already.

**What stays in CD, and why it is not CI.**

| Check | Why CI cannot do it |
| :--- | :--- |
| Tip-of-`main` guard | Only meaningful when the deploy starts; `main` moves between the gates finishing and the deploy starting |
| Release verification | Proves the bytes that arrived are the bytes CI hashed, after the upload/download hop |
| Snapshot | State of the host, not the repository |
| `alembic upgrade head` | Changes the production schema, where CI only proves the chain applies to an empty database |
| Unit active + health probe | Import-time configuration (`JWT_SECRET`, `DATABASE_URL`) exists only on the host |
| Smoke test | Apache routing, the `/api` prefix, the landed `sw.js` version: properties of the deployed site |
| Rollback + confirmation | Recovery of the host |

---

## 7. Failure Behaviour

| # | Situation | Outcome |
| ---: | :--- | :--- |
| 1 | CI succeeds | `ci` succeeds → `deploy` starts, then its guard and verification |
| 2 | CI fails | `ci` fails → `deploy` is skipped. Production is untouched |
| 3 | CI cancelled (for example, superseded by a newer push) | `ci` cancelled → `deploy` skipped. The newer run deploys |
| 4 | CI pending | `deploy` has not started. `needs:` waits |
| 5 | No CI result (no run, invalid workflow, `[skip ci]`) | No run → no deploy. The next push to `main` carries the change |
| 6 | Artifact missing or expired | Download fails before the SSH key is written. Nothing on the host changes |
| 7 | Artifact does not match the SHA | Verification fails before the SSH key is written |
| 8 | Two commits merged close together | Older in-flight gates cancelled → older run never deploys. If its gates had finished, its deploy is replaced while pending, or refused by the guard once `main` has moved |
| 9 | Two deployments triggered close together | Serialized: one running, one pending; a newer pending deploy replaces an older one. A running deploy is never cancelled by another |
| 10 | Deploy fails after files are copied | Rollback restores `server/` and the web root from the snapshot, reinstalls the snapshot's lock, restarts, and confirms health |
| 11 | Migration succeeds, deploy then fails | Code is rolled back, the schema is **not** (expand/contract rule). The snapshot records the pre-deploy revision |
| 12 | A deployment is cancelled while another runs | Concurrency never cancels a running deploy. A pending one cancelled before it starts has changed nothing. A running one cancelled by hand rolls back (`cancelled()`) |

---

## 8. Implementation

- **`.github/workflows/ci.yml`** (new, `pull_request` + `workflow_call`).
  - The four gate jobs, moved verbatim with their `name:`s kept.
  - Plus `workflow-lint`: actionlint 1.7.12, sha256 `8aca8db9…a3d8`.
  - `backend-check` runs `pytest -n auto --dist worksteal --cov=…`.
  - `migration-check` ends with a second `alembic check`.
  - `frontend-check`, on `main` only, stages `release/` (a copy of `dist/`,
    plus `COMMIT` and `dist.sha256`) and uploads it as `release-${{ github.sha }}`
    with `include-hidden-files: true`.
- **`.github/workflows/deploy.yml`** (`push` to `main` only).
  - A `ci` job calling `./.github/workflows/ci.yml` with no secrets.
  - A `deploy` job that `needs: ci`, with concurrency unchanged and two new
    steps: *Refuse a Superseded Commit* and *Verify the Release Belongs to This
    Commit*.
  - It reads from `release/dist`; `.htaccess` is asserted before `rsync
    --delete`; the smoke test gains the non-blocking `/regex` line; SC2034 is
    fixed.
  - The timeout budget becomes 36 + 11 = 47 minutes, within the 50-minute job
    timeout.
- **Deleted**: `.github/workflows/agent-evals.yml`.
- **`.github/workflows/weekly-audit.yml`**: comments now point at `ci.yml`. It
  still runs pytest serially, which is useful as an order-independence
  cross-check.
- **`server/requirements-dev.in/.txt`**: `pytest-xdist>=3.6.0`, resolved by the
  documented `uv pip compile` command. The diff is additive: `pytest-xdist==3.8.0`
  and `execnet==2.1.2`, with hashes.
- **Docs**: `docs/OPERATIONS.md` (CI/CD, gates, deployment, failure behaviour,
  rollback, runbook). The workflow references in `README.md`,
  `docs/ARCHITECTURE.md`, `docs/TESTING.md` and `AGENTS.md`. Both mirrored
  `verify` skills. The comment in `.claude/hooks/session-start.sh`.

---

## 9. Verification Plan

1. **Workflow static checks.**
   - `actionlint` (with shellcheck) over all workflows: zero findings.
   - `yamllint` (relaxed).
   - A script over the parsed YAML asserting: triggers; the `needs` graph;
     `deploy`'s `if:`; concurrency (`production-deploy`,
     `cancel-in-progress: false`, no workflow-level group); every `uses:` pinned
     to a SHA; job names unchanged; artifact name and path agree between upload
     and download; `include-hidden-files: true`.
2. **Release simulation.**
   - Run the staging script and the deploy's verification script locally
     against a real `npm run build`: the happy path passes.
   - Tamper cases fail: wrong `COMMIT`, altered byte, missing `.htaccess`,
     extra file.
   - Tip guard: passes on the tip, refuses a non-tip SHA, fails closed when
     `ls-remote` fails.
3. **Gates.** `npm run lint`; `npm test`; `ruff check server tests`;
   `PYTHONPATH=. pytest` (serial) and the CI command (`-n auto --dist worksteal
   --cov… --cov-fail-under=55`); `python3 scripts/check_csp_hashes.py`;
   `python3 scripts/check_agent_config.py`;
   `python3 scripts/check_docs.py --fix --show-tokens`.
4. **Migrations**: the `migration-check` sequence against local PostgreSQL 16,
   including the new second `alembic check`.
5. **Not verifiable here**:
   - A real GitHub Actions run of the new graph.
   - The production host (egress blocked).
   - Which checks branch protection requires.

   The first push to `main` after merge is the first end-to-end run. Watch the
   `/regex` smoke line in that deploy's log.
