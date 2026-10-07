# Operations

Build, continuous integration, deployment, rollback and day-two operations.

- [The build](#the-build)
- [CI/CD pipeline](#cicd-pipeline)
- [Quality gates](#quality-gates)
- [Deployment](#deployment)
- [Failure behaviour](#failure-behaviour)
- [Rollback](#rollback)
- [Production layout](#production-layout)
- [Monitoring](#monitoring)
- [Runbook](#runbook)
- [Manual procedures](#manual-procedures)

---

## The build

```bash
npm run build      # scripts/build.mjs → dist/
```

Two invariants shape the script:

1. **`frontend/` stays the source of truth and stays runnable on its own.**
   `python -m http.server --directory frontend` must keep working, so the build
   only ever reads from it. Nothing writes back.
2. **Inline `<script>` bodies are never touched.** `index.html` pins them by
   `sha256` in its CSP, so reformatting one silently stops it running. The build
   rewrites `src`/`href` attributes only, and CI verifies the hashes afterwards
   on both the source and the built page.

What it produces:

| Output | Detail |
| :--- | :--- |
| `dist/assets/main-<hash>.js` | Bundled `js/main.js` and its static imports |
| `dist/assets/auth-ui-<hash>.js` | Bundled `js/auth-ui.js` |
| `dist/assets/chunk-<hash>.js` | Split chunks — chat and activity stay lazily loaded |
| `dist/assets/app-logic-<hash>.js` | IIFE build of the classic script |
| `dist/assets/theme-bootstrap-<hash>.js` | IIFE build of the pre-paint script |
| `dist/assets/styles-<hash>.css` etc. | Minified CSS with hashed font assets and rewritten `url()` |
| `dist/index.html` | Asset references rewritten to hashed paths |
| `dist/assets/hunter-<hash>.js`, `hunter-<hash>.css` | `/hunter.html`'s entry, built on its own with no shared chunk, and its stylesheet. Measured against their own budget, so the staff page never spends the SPA's headroom |
| `dist/sw.js` | `CACHE_NAME` and `PRECACHE_URLS` regenerated from what was built |
| `dist/**` | Static files copied by extension allowlist, plus vendor scripts, `.htaccess`, `worldcup.html`, `ucl.html`, `arcade.html` |

The precache list is **generated**, not hand-maintained. The old 40-entry manual
list both defeated the lazy loading in `main.js` and let a single renamed file
fail `cache.addAll` and stop the worker installing at all. It now covers the app
shell only — the two entries, everything they reach through **static** imports,
the stylesheets and the two classic scripts.

The build **throws** if `index.html` had no asset reference rewritten, or if
`sw.js` had neither substitution applied — a silent no-op there would ship a
broken deploy.

`dist/` is gitignored and rebuilt in CI on every run.

---

## CI/CD pipeline

Two workflow files share one definition of the checks:

| File | Runs on | Does |
| :--- | :--- | :--- |
| `.github/workflows/ci.yml` | Pull requests to `main`, and when called | Every check (see [Quality gates](#quality-gates)) |
| `.github/workflows/deploy.yml` | Push to `main` | Skips the checks if the pull request's run already covered this exact tree, otherwise calls `ci.yml` on the pushed commit; builds the release; deploys it |
| `.github/workflows/weekly-audit.yml` | Mondays 04:00 UTC, or by hand | Re-scans an unchanged `main` for newly published advisories |

```
 pull request ──► ci.yml            the review signal; never deploys

 push to main ──► deploy.yml
                    │
                    ├─ pr-check  did the merged PR's ci.yml run pass on a
                    │            branch that already held main's previous tip?
                    │   yes ──► ci skipped
                    │   no  ──► ci  uses ./.github/workflows/ci.yml - same
                    │               commit, same run, no secrets
                    │     agent config · workflow lint · frontend · backend
                    │     3.11 · migrations  (parallel)
                    │
                    ├─ build     npm ci → npm run build, no secrets (parallel
                    │            with pr-check)
                    │   └─► release-<sha> = dist/ + COMMIT + dist.sha256
                    │
                    └─ deploy  needs build, and ci green or proven by pr-check;
                        one at a time
                        tip-of-main check → download + verify the release
                        → SSH key → snapshot → verify sources
                        → rsync server/ and dist/ → pip install --require-hashes
                        → alembic upgrade head → restart → health → smoke
                               │ failure or cancellation after the snapshot
                               ▼
                        roll back → confirm health
```

### When `main` runs the checks again

A pull request's run tests `refs/pull/N/merge`, GitHub's trial merge of the
branch into `main` as `main` stood when the run started. That commit never
exists on `main`: merging makes a new squash commit. If anything else merged in
between, its tree is a combination nobody has tested, and a merge queue (which
would test the exact commit) is only available to organization-owned
repositories.

So `pr-check` proves, from the API, that the pull request's run covered the
tree being pushed. It skips `ci` only if all four hold:

1. A pull request merged into `main` has this commit as its `merge_commit_sha`.
2. The latest `ci.yml` run on that pull request's head concluded `success`.
3. `compare/<before>...<head>` is `ahead` or `identical`: the branch already
   contained `main`'s previous tip, so the trial merge CI tested was the branch
   head itself.
4. The pushed commit's tree is the head's tree.

Anything else runs `ci.yml` on the pushed commit, as every push used to: a
direct push, a branch that was behind `main`, a red or missing run, an API
error. `pr-check` never fails the run itself; it only decides.

Turn on **Require branches to be up to date before merging** in the branch
protection for `main` and condition 3 holds for every merge, so every merge
skips the second run.

Nothing is repeated inside the deploy. It installs no npm package, builds
nothing and runs no test. It ships the release the `build` job made a minute
earlier in the same workflow run.

### How the release is bound to its commit

- `build` checks out `github.sha`, runs `npm ci` and `npm run build`, and
  stages `release/`:
  - a copy of `dist/`
  - `COMMIT`, holding the SHA
  - `dist.sha256`, a digest per file

  It uploads this as `release-<sha>` with `include-hidden-files: true`. It holds
  no secrets, which is the point: building runs package code.
- `deploy` downloads `release-<sha>` from the current run only (no `run-id`).
  Before the SSH key is written, it stops unless three things hold: `COMMIT` is
  this run's SHA, every listed file verifies, and nothing unlisted is present.

`include-hidden-files` is load-bearing. `upload-artifact` drops dotfiles by
default, and `dist/.htaccess` is one. From #260 (2026-09-24) until the option was
set, every deploy shipped `dist/` without it, and `rsync --delete` removed the
live copy. The security headers, the cache policy, compression and the
redirects went with it.

### Concurrency

- **Checks**: job-level groups per ref, `cancel-in-progress: true`. A newer push
  to the same pull request, or to `main` when `ci` runs there, cancels the older
  run's checks. A run whose `ci` was cancelled never deploys; the newer run
  does. When `ci` is skipped, the deploy queue and the tip-of-`main` check below
  do the same job.
- **Deploy**: group `production-deploy`, `cancel-in-progress: false`. One
  deploy runs and at most one waits. A newer waiting deploy replaces an older
  one, so a burst of merges ships only the newest. Nothing interrupts a running
  deploy.
- **No workflow-level group**, on purpose: on `main` it would cancel a deploy
  part-way through `rsync --delete`.

Every workflow runs with `permissions: contents: read`. Every action is pinned
to a commit SHA, with Dependabot keeping the pins current, and the `actionlint`
binary is pinned by version and sha256.

---

## Quality gates

All five jobs in `ci.yml` run on every pull request, in parallel, and again on
a push to `main` unless [`pr-check`](#when-main-runs-the-checks-again) shows the
pull request's run already covered that tree. The deploy needs every one of them
green, in one run or the other. Their job names are what branch protection
matches, so they stay stable.

### `agent-config-check` (5 min)

`python3 scripts/check_agent_config.py`: the agent configuration under
`.claude/` and `.agents/` (skills and their mirrors, agents, hooks, rules).

### `workflow-lint` (5 min)

`actionlint` 1.7.12 over every file in `.github/workflows/`. The binary comes
from the actionlint release and is checked against its published sha256. It
checks syntax, expressions, the `needs` graph and the call into `ci.yml`, and
runs `shellcheck` over every `run:` block.

`deploy.yml` does not run on pull requests. Without this job, a mistake in it
would surface only after merge, as a push that runs nothing. Dependabot does not
track the pin, so bump the version and checksum together.

### `frontend-check` (20 min, Node 22)

1. `npm ci`
2. `npm run lint` — ESLint + Stylelint
3. `npm test` — Node test runner + jsdom
4. `npm run build` — a build failure is caught here rather than mid-deploy
5. `python3 scripts/check_csp_hashes.py` — sees both the source and the built page
6. `python3 scripts/check_docs.py` — the counts the docs quote still match the
   repository; `--fix` applies the corrections locally
7. `npm run audit` — `continue-on-error`, so transitive dev advisories are
   visible without blocking a portfolio deploy
8. `npm audit --omit=dev --audit-level=high` — **blocking**, over the three
   packages whose bytes ship (`dompurify`, `marked`, Font Awesome, now
   `dependencies`). An unreachable advisory endpoint is a warning, not a failure

The release the deploy ships is not this job's `dist/`: `deploy.yml`'s `build`
job makes it, so it exists whether or not `ci.yml` ran on `main`. See
[How the release is bound to its commit](#how-the-release-is-bound-to-its-commit).

### `backend-check` (15 min, Python 3.11)

Python 3.11 because the production host runs 3.11.14: the suite tests the
interpreter that ships. It used to run 3.10 and 3.12, the declared floor and a
newer release, and neither was the host's. The job is a one-entry matrix, so
the version appears once and in the check name — change it with the host, and
update the branch protection's required check to match. The 3.10 floor is still
declared (`ruff.toml`'s `py310`, the locks' `--python-version 3.10`), but only
ruff's syntax target enforces it now.

1. `pip install --require-hashes -r server/requirements-dev.txt` (a superset of
   the runtime lock resolved in one pass, so CI can never test against a
   different version of a shared package than production installs)
2. `pip-audit -r server/requirements.txt --require-hashes --disable-pip` —
   **blocking**
3. `ruff check server tests`
4. `pytest -n auto --dist worksteal --cov=server --cov-report=term-missing --cov-fail-under=55`.
   The suite is CPU-bound (bcrypt at production cost in the auth tests), and
   run serially it was 2m32s of a roughly 3-minute pipeline.
   - `-n auto` runs one `pytest-xdist` worker per vCPU. Each is its own process
     with its own in-memory database.
   - `worksteal` keeps the slow auth tests from piling onto one worker.
   - Locally, four workers take 46 s. `pytest-cov` merges the workers' data
     before the floor is checked.
   - A plain `pytest` still runs serially, and the weekly audit runs it that
     way. Between them the two catch order dependence in either direction.
5. `python3 scripts/check_backdrop_traces.py`. It needs Pillow, which is why it
   runs here rather than in the frontend job.

Environment: `TESTING=true`, `DATABASE_URL=sqlite+aiosqlite:///:memory:`,
`AWS_REGION=us-east-1`, `DEFAULT_MODEL_ID=google.gemma-3-4b-it`, and a
test-only `JWT_SECRET`.

The chat persona evals in `tests/evals/` are part of this suite, because
`pytest.ini`'s `testpaths` collects them, and they gate the deploy. A separate `agent-evals.yml` used to run the same six tests a
second time, and it gated nothing.

### `migration-check` (15 min, Python 3.11, `postgres:16` service)

The pytest suite builds its schema with `Base.metadata.create_all` against
SQLite, so **migrations are never executed by any test** and a model that had
drifted from its migration was only discovered by `alembic upgrade head` running
against production. This job closes that gap:

1. Assert exactly one migration head
2. `alembic upgrade head` against real PostgreSQL
3. **`alembic check`** — compares the models against the schema the migrations
   just built and fails if they disagree
4. **Assert the Hunter schema** — exactly 17 tables in `hunter`, and no
   `public` table sharing a name with one. `alembic check` cannot see where a
   table landed: a model and a migration that both lost `schema="hunter"`
   would still agree
5. `alembic downgrade base && alembic upgrade head && alembic check`, which
   proves reversibility.
   - The second `check` is what makes the round trip a comparison. A downgrade
     that leaves something behind (a table, an index, a column no later upgrade
     recreates) does not make the re-upgrade fail; it shows up only as drift.

---

## Deployment

Runs only on a push to `main`, and only once `build` has succeeded and the
checks are green for this commit: either every job in the same run's `ci`
succeeded, or `ci` was skipped because `pr-check` proved the pull request's run
covered this exact tree. The workflow engine enforces both through `needs:` and
the job's `if:`; a failed, cancelled or still-running `ci`, `build` or
`pr-check` never starts it.

| Step | What it does | Why it exists |
| :--- | :--- | :--- |
| Checkout `github.sha` | Pins to the commit that triggered the run | Checking out the branch would deploy whatever `main` points at when the job starts, not what the gates passed |
| **Refuse a superseded commit** | `git ls-remote` must report `github.sha` as the tip of `main`; a failed lookup also stops the job | A re-run keeps its original commit, so re-running an old run rebuilds and ships that old commit. GitHub also does not guarantee a concurrency queue's order. Without this check, an older commit could land over a newer one, and the smoke test would pass, because it compares against the run's own build. The newer commit's run deploys it |
| Download the release | `release-<sha>`, which the `build` job made in this run; no `run-id`, so no other run's artifact | This job used to run `npm ci` and `npm run build` itself, *after* writing a root-equivalent SSH key to disk. One compromised package's install script would have been root on the host. It now runs no package code at all |
| **Verify the release** | `COMMIT` equals `github.sha`; `sha256sum -c` over every listed file; the file count equals the manifest's | Runs before the SSH key exists. A file lost or altered between build and deploy fails here instead of on the site. The dotfile loss described [above](#how-the-release-is-bound-to-its-commit) is exactly what it catches |
| Configure SSH | Writes the key from `env:` (never `${{ }}` inside `run:`); uses `EC2_HOST_KEY` if set, else `ssh-keyscan` with a warning | Pinned host key means the deploy refuses to talk to anything else |
| **Snapshot** | `rsync` of `server/` and the web root into `deploy-backups/<UTC stamp>/`, records `alembic current`, repoints `current`, prunes to 10 | Everything after this is recoverable. A single `.prev` pair reached exactly one release back — two bad deploys and the last good one was gone |
| Verify sources | Refuses if `server/` or `release/dist/` has fewer than 5 files, or if `index.html`, `assets/` or `.htaccess` is missing from the release | `rsync --delete` mirrors the source: an empty source doesn't fail, it **deletes the destination** — and one of them is Apache's document root |
| rsync `server/` | Excludes `.venv`, `venv`, `__pycache__`, `.env*`, `.git` | `.env*` exclusion is why a deploy can never clobber host configuration |
| rsync `release/dist/` → web root | `--rsync-path="sudo rsync"` | Ships the verified build output, not the source tree |
| Install + migrate | `pip install --require-hashes` then `alembic upgrade head` | Same hash-checked lock CI tested. `alembic/env.py` loads `.env` itself, since an SSH command does not inherit systemd's environment |
| Configure & restart | Write Apache `AllowOverride All` config, test syntax (`httpd -t`), restart `fastapi.service` and `httpd` | |
| **Health probe** | Units active, then up to 12 × 5 s polls of `HEALTH_CHECK_URL` for `"status":"ok"` | A restart returning 0 only means systemd accepted the unit. An import-time failure — a missing `JWT_SECRET`, say — exits after systemd has reported success, leaving the site down behind a green checkmark |
| **Smoke test** | `GET /` is 200 · the served `sw.js` cache version matches what this run built · `GET /api/health` is 200 · extensionless app routes resolve · `GET /regex` is 301 (**warning only**) | `/health` only runs `SELECT 1`. It cannot tell you whether Apache is serving the new frontend, or whether the `/api` prefix still routes — the two things a deploy is most likely to break. `/regex` is defined only by `.htaccess`, so a 301 there shows its headers and redirects are live. That check is a warning because rolling back cannot fix a host that ignores `.htaccess`; promote it once a deploy shows 301. Read-only; nothing writes to production data |

### What stays in the deploy, and why CI cannot do it

| Check | Why it belongs here |
| :--- | :--- |
| Tip-of-`main` check | `main` can move between the checks finishing and the deploy starting |
| Release verification | Proves the bytes that arrived are the bytes the `build` job hashed, across the upload/download hop |
| Snapshot | Captures the state of the host, not of the repository |
| `alembic upgrade head` | Changes the production schema. CI proves only that the chain applies to an empty database |
| Units active + health probe | Import-time configuration (`JWT_SECRET`, `DATABASE_URL`) exists only on the host |
| Smoke test | Apache routing, the `/api` prefix and the landed `sw.js` are properties of the deployed site |
| Rollback + confirmation | Recovers the host |

---

## Failure behaviour

| Situation | What happens |
| :--- | :--- |
| The pull request's run already covered this tree | `ci` is skipped; `deploy` starts once `build` succeeds |
| Every check passes | `deploy` starts, then runs its tip check and release verification |
| A check fails | `ci` fails, `deploy` never starts, and the host is untouched |
| The build fails | `deploy` never starts, and the host is untouched |
| The checks are cancelled (a newer push superseded them) | `deploy` never starts; the newer run deploys |
| The checks or the build are still running | `deploy` waits on `needs:` |
| No run at all (an invalid workflow, `[skip ci]`) | Nothing deploys; the next push to `main` carries the change |
| The release is missing or expired | The download fails before the SSH key is written, so nothing on the host changes |
| The release does not match the commit | Verification fails before the SSH key is written |
| Two commits merge close together | If `ci` runs, the older run's checks are cancelled, so it never deploys. If they had already finished, or `ci` was skipped, its deploy is replaced while waiting, or refused once `main` has moved |
| Two deploys are triggered close together | They run one at a time, and a newer waiting deploy replaces an older one. A running deploy is never cancelled by another |
| The deploy fails after files are copied | Automatic [rollback](#rollback), then a health confirmation |
| A migration succeeds, then the deploy fails | Code rolls back, the schema does not. Migrations must be backward-compatible (below), and the snapshot records the pre-deploy revision |
| A running deploy is cancelled by hand | It rolls back: `cancelled()` triggers the same steps as `failure()` |

---

## Rollback

Automatic on any failure, or cancellation, after the snapshot succeeded
(`if: (failure() || cancelled()) && env.DEPLOY_SNAPSHOT == 'ok'`). A deploy
that stops before the snapshot has changed nothing on the host, so there is
nothing to roll back. That covers a superseded commit and a missing or
mismatched release.

A hang counts as a failure. Every deploy step that can take more than seconds
carries its own `timeout-minutes`, sized to its worst case, and a step timeout
fails the step. A hang in `rsync` or `alembic upgrade` used to be bounded only
by the job timeout, which cancels the job instead, so `failure()` stayed false
and the half-deployed release was left in place. The budgets, and the sum that has
to fit inside the job timeout with the rollback's own, are in a comment above
the job's `timeout-minutes`. A deploy cancelled by hand part-way through rolls
back for the same reason.

1. Resolve `deploy-backups/current` → the newest snapshot.
2. `rsync -a --delete` the snapshot's `server/` and `html/` back.
3. Reinstall the snapshot's pinned dependencies.
4. Restart `fastapi.service` and `httpd`.
5. Print the recorded pre-deploy Alembic revision and the remaining rollback
   points.
6. A follow-up step polls the health URL up to 6 × 5 s and fails loudly if
   service is not restored.

**The database is deliberately NOT downgraded.** `alembic downgrade` can drop
columns and lose rows. The consequence is a rule: **migrations must stay
backward-compatible with the release before them** — expand now, contract in a
later deploy.

Ten timestamped snapshots are retained.

---

## Production layout

| Path | Contents |
| :--- | :--- |
| `/var/www/html/` | The deployed `dist/`, served by Apache |
| `/home/<EC2_USERNAME>/fastapi/server/` | The API source |
| `/home/<EC2_USERNAME>/fastapi/.venv/` | Python virtualenv (`pip`, `alembic`) |
| `/home/<EC2_USERNAME>/fastapi/.env` | Service configuration — **never touched by a deploy** |
| `/home/<EC2_USERNAME>/deploy-backups/` | Timestamped snapshots, `current` symlink |

Units: `fastapi.service` (Uvicorn) and `httpd` (Apache). Apache serves the
static site and proxies `/api`.

---

## Monitoring

| Signal | Where |
| :--- | :--- |
| `GET /health` | Liveness plus a real database round trip |
| `GET /system/pipeline` | Per-stage ingest health, no database cost — safe to poll |
| `X-Request-ID` | On every response; correlates to structured log lines |
| `Server-Timing: app;dur=` | Handler time, separable from network time |
| `journalctl -u fastapi.service` | Structured JSON application logs |
| `client_error` events | Client-side exceptions, forwarded through the analytics pipeline into `user_activity_events` |

**Pipeline health rules of thumb**

- `postgres.health == "error"` — check `last_error`, `dropped_overflow`,
  `dropped_rejected`. Overflow means the database was unavailable long enough to
  fill `MAX_BUFFERED_EVENTS`; rejected means writes were refused outright.
- `fastapi.dropped_frames` climbing — SSE consumers are slower than the event
  rate, or `SSE_QUEUE_MAXSIZE` is too small.
- `ingress.flush_reasons.unload` a large share — the client's timed flush is not
  keeping up and data is riding the unreliable unload path.
- `kafka.simulated == true` — the figures are modelled from real throughput, not
  broker-reported. Expected without a broker.

There is no external uptime monitor, alerting, or error-tracking service
configured in this repository.

---

## Runbook

### The site is down but `/api/health` is fine

Apache or the document root. Check `systemctl status httpd`, then confirm the
web root is populated. Compare the served `sw.js` cache version with the one the
last successful run built — a mismatch means a half-landed frontend sync.

### `/api/health` returns 503

Database unreachable. Check PostgreSQL, then `DATABASE_URL` on the host. Events
buffer in memory meanwhile (capped at `MAX_BUFFERED_EVENTS`) and flush when the
database returns; the overflow counter in `/system/pipeline` says how much was
lost.

### The API will not start after a deploy

Almost always import-time configuration. `journalctl -u fastapi.service -n 60`.
Look for a `RuntimeError` naming a missing variable, or `JWT_SECRET` being unset,
too short, or the placeholder. The automatic rollback should already have
restored the previous release.

### A Hunter feature answers 503

Its key or provider is not configured, and the `detail` code says which:
`vault_not_configured`, `mail_vault_not_configured` and
`answers_vault_not_configured` are the three KMS keys; `gmail_not_configured`
the Google client; `forwarding_not_configured` the inbound domain. See
[Set up Hunter](#set-up-hunter). A KMS key that is set but unusable - a wrong
ARN, a policy that refuses the encryption context - is a 500 instead, and the
traceback in `journalctl -u fastapi.service` names the AWS error or a
`SealError`.

### Visitors are signed out, or the API returns 429 after a few refreshes

Both causes are fixed in the code now; check that the deploy carrying them is
actually live before digging further.

The budget was a hardcoded 60/min and is now `RATE_LIMIT_PER_MINUTE`, default
**1000**, per client IP. "Per client" depends on `TRUSTED_PROXY_IPS`, which was
empty — and with it empty `client_ip_from_request` falls back to the direct
peer, the loopback address for **every** visitor behind Apache, so the budget
was one bucket for the whole site. It now defaults to `127.0.0.1,::1`. If a
`TRUSTED_PROXY_IPS=` line in the host's `.env` sets it back to empty, delete
that line — an explicit empty value still wins over the default. The same
setting decides the `ip_address` recorded on a session row, so a site whose
`user_sessions` rows all show one IP has the same cause and is the quickest way
to confirm it.

The activity dashboard is the chattiest page in the app — a single load fires
the session create or heartbeat, a bulk event flush, three `/sessions/{id}/…`
reads and the SSE stream, then a flush and an end call on unload — so it is
where a mis-scoped budget shows up first.

A 429 no longer signs anyone out: `auth.js` clears tokens only on a 401 or 403
from `/auth/refresh`. If visitors still report being logged out, look for a
genuine `401` — an expired or revoked refresh token, or `JWT_SECRET` having
been rotated out from under existing sessions.

### Chat returns 429 constantly

Either the per-IP chat budget (`CHAT_RATE_LIMIT_PER_MINUTE`) or Bedrock
concurrency. If the concurrency slots appear stuck with no traffic, restart the
service and check for a leaked slot — `BedrockSlot.release` is idempotent and
driven from two paths precisely to prevent that, and
`test_an_abandoned_streaming_response_does_not_leak_its_slot` guards it.

### The activity dashboard shows no live events

Check in order: is a session token present (`sessionStorage.rj_session_id` and
the `rj_session_token_<session_id>` cookie for that id)? Does `GET /sessions/{id}/stream` return 429
(stream cap reached)? Does `/system/pipeline` show `fastapi.listeners > 0`? With
more than one API process, `ENABLE_PG_FANOUT` must be on or an event ingested by
one worker never reaches a listener on another.

### A migration failed mid-deploy

The rollback restores code but **not** schema. Read `alembic-revision` in the
snapshot directory for the pre-deploy revision, then decide manually whether to
downgrade. If the migration was written to be backward-compatible — as required
— the restored release runs correctly against the newer schema and there is
nothing urgent to do.

### CSP hash check fails

Someone edited an inline script in `index.html`, or Prettier reformatted it. Run
`python scripts/check_csp_hashes.py`; it prints the required
`'sha256-…'` value. Paste it into the `script-src` directive and re-run. If the
edit was accidental, revert instead.

### A deploy failed with "Refusing to deploy a superseded commit"

Expected when an old run is re-run, or when a deploy starts after `main` has
moved on. Nothing reached the host, and the run for the newer commit deploys
it. To redeploy `main` as it stands, re-run **all jobs** of the newest run on
`main`. That rebuilds its release, so the one-day retention cannot get in the
way.

### A deploy failed verifying the release

The release that arrived is not what the `build` job made for this commit, and
nothing reached the host. The error names the file:

| Error | Meaning |
| :--- | :--- |
| `No such file or directory` | A file is missing |
| `checksum did NOT match` | A file changed |
| A count mismatch | A file is present that the manifest does not list |
| A `COMMIT` for another SHA | The release was built for a different commit |

Re-run all jobs to rebuild it. If a dotfile is the one missing, check that the
upload step still sets `include-hidden-files: true`.

### The smoke test warns that `/regex` did not return 301

The document root's `.htaccess` is not in effect, and neither are its security
headers, cache policy or redirects.

1. Check that `/var/www/html/.htaccess` exists.
2. Check that the vhost grants `AllowOverride` on the document root. The deploy
   writes `AllowOverride All` into `/etc/httpd/conf.d/rjasti.conf`.
3. Check that `mod_headers` is loaded.

`curl -sI https://rjasti.com/` should show `X-Frame-Options: SAMEORIGIN`.

---

### Someone is locked out of their account by 2FA

Their authenticator is gone and there is no way back in through the site: there
are no recovery codes, `disable` demands a live TOTP code, `/2fa/setup` refuses
to reissue a secret while one is enrolled, password reset does not touch the 2FA
columns, and the magic-link path re-challenges. `docs/review/2fa.md` finding 9
has the detail. Clear the factor for them — see
[Clear a lost second factor](#clear-a-lost-second-factor) below.

---

## Manual procedures

### Service management cheatsheet (Local & EC2)

Quick command reference for manually launching, stopping, restarting, inspecting, and migrating services.

#### 1. Local Environment (macOS / Linux)

| Action | Component | Command |
| :--- | :--- | :--- |
| **Launch API** | FastAPI / Uvicorn | `server/.venv/bin/uvicorn server.main:app --reload --env-file .env --port 8000` |
| **Inspect port 8000** | FastAPI / Uvicorn | `lsof -i :8000` |
| **Kill / Free port 8000** | FastAPI / Uvicorn | `lsof -ti:8000 \| xargs kill -9` |
| **Launch frontend** | Web application | `python3 scripts/serve.py 8888` *(routes clean extensionless paths)* |
| **Kill frontend** | Web application | `lsof -ti:8888 \| xargs kill -9` |
| **Alembic current** | Database migrations | `server/.venv/bin/alembic -c server/alembic.ini current` |
| **Alembic upgrade** | Database migrations | `server/.venv/bin/alembic -c server/alembic.ini upgrade head` |
| **Alembic downgrade** | Database migrations | `server/.venv/bin/alembic -c server/alembic.ini downgrade -1` |
| **Check health** | Local API probe | `curl http://localhost:8000/health` |
| **API documentation** | Swagger UI | `http://localhost:8000/docs` |

#### 2. Production EC2 Environment (Amazon Linux / CentOS / RHEL)

| Action | Service / Component | Command |
| :--- | :--- | :--- |
| **Status** | FastAPI (`systemd`) | `sudo systemctl status fastapi` |
| **Start** | FastAPI (`systemd`) | `sudo systemctl start fastapi` |
| **Stop** | FastAPI (`systemd`) | `sudo systemctl stop fastapi` |
| **Restart** | FastAPI (`systemd`) | `sudo systemctl restart fastapi` |
| **Live logs** | FastAPI (`systemd`) | `sudo journalctl -u fastapi.service -f` |
| **Recent logs** | FastAPI (`systemd`) | `sudo journalctl -u fastapi.service -n 100 --no-pager` |
| **Kill if hung** | FastAPI (port 8000) | `sudo fuser -k 8000/tcp` *(or `sudo systemctl kill -s SIGKILL fastapi`)* |
| **Status** | Apache (`httpd`) | `sudo systemctl status httpd` |
| **Start / Stop** | Apache (`httpd`) | `sudo systemctl start httpd` / `sudo systemctl stop httpd` |
| **Restart** | Apache (`httpd`) | `sudo systemctl restart httpd` |
| **Test config syntax**| Apache (`httpd`) | `sudo httpd -t` |
| **Apache error log** | Apache (`httpd`) | `sudo tail -f /var/log/httpd/error_log` |
| **Apache access log**| Apache (`httpd`) | `sudo tail -f /var/log/httpd/access_log` |
| **Alembic current** | Database migrations | `cd ~/fastapi && .venv/bin/alembic -c server/alembic.ini current` |
| **Alembic upgrade** | Database migrations | `cd ~/fastapi && .venv/bin/alembic -c server/alembic.ini upgrade head` |
| **Probe local API** | Local EC2 curl | `curl http://127.0.0.1:8000/health` |
| **Probe public API**| Public HTTPS | `curl https://rjasti.com/api/health` |
| **Probe web root** | Public HTTPS | `curl -sI https://rjasti.com/` |

---

### Deploy without CI

Not recommended — it skips every gate. If unavoidable, follow the same order:
snapshot, build, verify sources are non-empty, rsync, install with
`--require-hashes`, `alembic upgrade head`, restart, probe health.

### Roll back further than one release

```bash
ls -1d ~/deploy-backups/20*/ | sort -r      # available snapshots
SNAP=~/deploy-backups/<stamp>
rsync -a --delete "$SNAP/server/" ~/fastapi/server/
sudo rsync -a --delete "$SNAP/html/" /var/www/html/
~/fastapi/.venv/bin/pip install --require-hashes -r ~/fastapi/server/requirements.txt
sudo systemctl restart fastapi.service httpd
cat "$SNAP/alembic-revision"                # schema revision at that point
```

### Rotate `JWT_SECRET`

Generate with `openssl rand -hex 32`, update the host `.env`, restart
`fastapi.service`. **Every** outstanding token becomes invalid: all users are
logged out, pending reset and magic links stop working, and every live analytics
session token is refused (browsers create fresh sessions automatically).

### Clear a lost second factor

For an account whose authenticator is gone. Runs on the host, against the
database — there is no self-service path (`docs/SECURITY.md`, "Known
limitations").

```bash
cd ~/fastapi
python scripts/clear_2fa.py --email someone@example.com
```

It prints the account's 2FA and lockout state, asks you to type the address back
to confirm, then clears `totp_secret`, `is_totp_enabled` and `totp_last_step` —
and with them both lockout tallies: `totp_failed_attempts` / `totp_locked_until`,
which the wrong codes that led here will normally have set, and
`failed_login_attempts` / `locked_until`, since an owner in this position has
usually been trying their password too. That is the state `disable_2fa` leaves
behind, so nothing downstream can tell an emergency unlock from an ordinary one.

| Flag | Effect |
| :--- | :--- |
| `--yes` | Skip the confirmation prompt. Also required for a soft-deleted account. |
| `--keep-sessions` | Leave existing logins and pending links alive. Off by default: the usual cause is a phone that is lost or wiped, and anything still authenticated on it should go with it. |

Needs `DATABASE_URL` and nothing else — it reads the ORM through
`server/config/env.py`, not `config/settings.py`, so it runs over SSH without
the service's `JWT_SECRET` or Bedrock configuration, the same way `alembic` does.

Two things it does not do. It **sends no security email** — the notification is
scheduled through `BackgroundTasks` inside the running service, so tell the
account holder yourself. And it leaves **no audit trail** beyond the timestamped
line it prints; there is no account-level audit log.

Afterwards the account signs in with email and password alone, and **Manage 2FA**
will hand out a fresh QR code and secret key for the new authenticator.

### Set up Hunter

Hunter (ADR-027) ships with the API, and nothing in it needs to exist before
a deploy: each feature answers 503 with a stable code until its piece below is
in place. Do them in this order. The variables are in `docs/CONFIGURATION.md`,
and the reasons in `docs/SECURITY.md`, "Hunter".

**1. The `hunter` schema.** The migration runs `CREATE SCHEMA IF NOT EXISTS
hunter`, which needs `CREATE` on the database. If the app's database user lacks
it, a DBA runs this once, before the deploy that brings the migration:

```sql
CREATE SCHEMA IF NOT EXISTS hunter AUTHORIZATION <app_user>;
```

The migration then finds the schema in place and creates the 17 tables in it.
Downgrading drops the tables and then the schema, without `CASCADE`, so an
object someone added by hand makes the downgrade fail instead of vanishing.

**2. Three KMS keys.** Create three symmetric customer-managed keys, one per
purpose - for example `alias/rjwebapp-hunter-portal`, `-mail` and `-answers` -
and set `HUNTER_PORTAL_KMS_KEY_ID`, `HUNTER_MAIL_KMS_KEY_ID` and
`HUNTER_ANSWERS_KMS_KEY_ID` to their ARNs. Grant the instance role only the two
operations the API performs, one statement per key, each held to its own
purpose by the encryption context:

```json
{
  "Effect": "Allow",
  "Action": ["kms:GenerateDataKey", "kms:Decrypt"],
  "Resource": "arn:aws:kms:<region>:<account>:key/<portal-key-id>",
  "Condition": {
    "StringEquals": {
      "kms:EncryptionContext:app": "rjwebapp-hunter",
      "kms:EncryptionContext:purpose": "portal"
    }
  }
}
```

Repeat with `mail` and `answers` for the other two keys. Leave each key policy
to the account root and the key administrators, and grant no `kms:Encrypt`,
`kms:ReEncrypt*` or `kms:CreateGrant`. Every unwrap is then a CloudTrail
`Decrypt` event that names the user, row and version it opened, which is the
trail to search after a suspected leak. Deleting a key makes everything sealed
under it unrecoverable, so schedule a deletion only after a vault has been
forgotten or exported.

**3. IMDSv2.** The job-description fetch refuses `169.254.169.254` and every
other link-local address, and requiring session tokens on the metadata service
closes the same door for anything that fetch does not cover:

```bash
aws ec2 modify-instance-metadata-options --instance-id <id> \
  --http-tokens required --http-put-response-hop-limit 1
```

boto3 already uses IMDSv2, so the API needs no change.

**4. Gmail (optional).** In Google Cloud, create an OAuth client of type *Web
application* whose only authorised redirect URI is exactly
`HUNTER_GOOGLE_REDIRECT_URI`, and put it on a consent screen that requests
`openid`, `email` and `https://www.googleapis.com/auth/gmail.readonly` - Hunter
refuses a grant with any other scope. Set `GOOGLE_OAUTH_CLIENT_ID` and
`GOOGLE_OAUTH_CLIENT_SECRET`. `gmail.readonly` is a restricted scope: the
consent screen's publishing status and Google's verification requirements
decide who may connect and how long a grant lasts, so check both in the
console before inviting anyone.

**5. Microsoft (Entra).** Phase 1 registers no Entra app: the Microsoft Graph
mail provider is Phase 2 (P2-6). Until then an Outlook or Microsoft 365
mailbox connects by forwarding, or over IMAP where its tenant still allows an
app password.

**6. Forward-only inbound mail (optional, SES).**

1. Verify `HUNTER_INBOUND_MAIL_DOMAIN` in SES, in a region that receives
   mail, and point its MX record at that region's SES inbound endpoint.
2. Add a receipt rule for the domain with **one S3 action**: a private,
   encrypted bucket with a lifecycle rule that expires objects after a day as a
   backstop (the API deletes each object once read). Have the action notify an
   SNS topic, and subscribe an SQS queue to the topic.
3. Set `HUNTER_INBOUND_SQS_QUEUE_URL` to that queue, and grant the instance
   role `sqs:ReceiveMessage` and `sqs:DeleteMessage` on it, plus
   `s3:GetObject` and `s3:DeleteObject` on the bucket.

The `hunter-mail-sync` loop polls the queue every
`HUNTER_MAIL_SYNC_INTERVAL_SECONDS`. A message to an alias that is not an
active, unpaused staff user's connection is read, matched to nothing and
deleted. Forwarding is also the authenticated route for a mailbox whose
provider has no entry in `HUNTER_MAIL_AUTHSERV_IDS`: SES writes its own
`Authentication-Results` verdict on arrival, so status mail forwarded from any
provider can move an application.

**7. Restart and check.** Settings are read at import, so restart
`fastapi.service` after changing any of them. `GET /api/hunter/mail` then
reports `providers_available` as this deployment sees it, and saving a vault
password stops answering `vault_not_configured`.

### Use Supabase as a development database

To run the app locally against a Supabase project instead of a local Postgres.
Every step runs on the developer's machine: a cloud Claude Code session cannot
open a raw TCP connection to a database.

**1. Point `.env` at it.** In Supabase, open Connect, choose **Session
pooler** and copy the URI into the root `.env`. It is accepted as pasted, with
its `postgresql://` scheme (`docs/CONFIGURATION.md`):

```dotenv
DATABASE_URL=postgresql://postgres.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres
```

Percent-encode any special character in the password: `@` is `%40`, `:` is
`%3A`, `/` is `%2F` and `%` is `%25`. A `DATABASE_URL` exported in the shell
would win over `.env`, so clear it first: `unset DATABASE_URL`, or in
PowerShell `Remove-Item Env:DATABASE_URL`.

**2. Check it is empty.** A fresh project has no migration history:

```bash
cd server
PYTHONPATH=.. alembic current        # prints nothing on a fresh database
```

In PowerShell, set `$env:PYTHONPATH='..'` once and drop the prefix. If
`public` already holds a table this app creates, stop: the first two
migrations adopt an existing `users` table instead of creating it.

**3. Migrate.**

```bash
PYTHONPATH=.. alembic upgrade head   # applies all 16 revisions
PYTHONPATH=.. alembic current        # p9e0f1a2b3c4 (head)
PYTHONPATH=.. alembic check          # No new upgrade operations detected.
```

In the SQL editor, `select count(*) from information_schema.tables where
table_schema = 'hunter';` returns 17.

**4. Lock down the Data API.** Supabase grants its `anon` and `authenticated`
roles every new table in `public` and serves them over HTTP to anyone holding
the project's anon key, with row-level security off. That would include
`users`, with its password hashes and TOTP secrets. This app talks to Postgres
directly and uses none of that API, so in the SQL editor run:

```sql
revoke all on all tables    in schema public, hunter from anon, authenticated;
revoke all on all sequences in schema public, hunter from anon, authenticated;
revoke all on schema hunter from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on tables    from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
do $$ declare t record; begin
  for t in select schemaname, tablename from pg_tables where schemaname in ('public', 'hunter') loop
    execute format('alter table %I.%I enable row level security', t.schemaname, t.tablename);
  end loop;
end $$;
-- expect no rows:
select table_schema, table_name, grantee from information_schema.role_table_grants
where table_schema in ('public', 'hunter') and grantee in ('anon', 'authenticated');
```

The app is unaffected: it connects as `postgres`, which owns every table, and
row-level security without `FORCE` does not apply to a table's owner. Run the
block again after any migration that adds a table. The default-privilege
revoke stops new `public` tables being granted, but row-level security is set
per table.

**5. Run the app** from the repository root:

```bash
python -m uvicorn server.main:app --reload --env-file .env
```

`GET http://localhost:8000/health` should report the database `ok`.

Never run `alembic downgrade` against it, and never set `TEST_DATABASE_URL` to
it: the test harness drops and recreates every table.

### Add or upgrade a Python dependency

```bash
# edit server/requirements.in (or requirements-dev.in), then regenerate BOTH:
uv pip compile server/requirements.in --universal \
  --python-version 3.10 --generate-hashes -o server/requirements.txt
uv pip compile server/requirements-dev.in --universal \
  --python-version 3.10 --generate-hashes -o server/requirements-dev.txt
```

`--universal` is required, not cosmetic — a single-version resolve pins
conditional packages unconditionally and breaks the moment CI and the host
disagree on Python. `test_dependency_locks.py` will fail otherwise.

### Update a vendored library

```bash
# bump the version in package.json, then:
npm install
cp node_modules/dompurify/dist/purify.min.js frontend/vendor/purify.min.js
cp node_modules/marked/marked.min.js         frontend/vendor/marked.min.js
```

### Re-subset the fonts

```bash
python -m pip install "fonttools[woff]"
python scripts/vendor_fonts.py     # needs network; output is committed
```

Run after adding an icon that is not already used anywhere on the site.
