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
| `dist/assets/chunk-<hash>.js` | Split chunks — the account code, chat and activity stay lazily loaded |
| `dist/assets/app-logic-<hash>.js` | IIFE build of the classic script |
| `dist/assets/theme-bootstrap-<hash>.js` | IIFE build of the pre-paint script |
| `dist/assets/styles-<hash>.css` etc. | Minified CSS with hashed font assets and rewritten `url()` |
| `dist/index.html` | Asset references rewritten to hashed paths |
| `dist/sw.js` | `CACHE_NAME` and `PRECACHE_URLS` regenerated from what was built |
| `dist/**` | Static files copied by extension allowlist, plus vendor scripts and `.htaccess`. No app page: the deploy adds the seven from `apps/shelf/dist/` |

The precache list is **generated**, not hand-maintained. The old 40-entry manual
list both defeated the lazy loading in `main.js` and let a single renamed file
fail `cache.addAll` and stop the worker installing at all. It now covers the app
shell only — the entry, everything it reaches through **static** imports,
`styles.css`, `fonts.css` and the two classic scripts.

The build **throws** if `index.html` had no asset reference rewritten, or if
`sw.js` had either `CACHE_NAME` or `PRECACHE_URLS` left unrewritten — a silent
no-op there would ship a broken deploy.

`dist/` is gitignored and rebuilt in CI on every run.

---

## CI/CD pipeline

Two workflow files share one definition of the checks:

| File | Runs on | Does |
| :--- | :--- | :--- |
| `.github/workflows/ci.yml` | Pull requests to `main`, and when called | Every check (see [Quality gates](#quality-gates)) |
| `.github/workflows/deploy.yml` | Push to `main` | Skips the checks if the pull request's run already covered this exact tree, otherwise calls `ci.yml` on the pushed commit; builds the release; deploys it |
| `.github/workflows/weekly-audit.yml` | Mondays 04:00 UTC, or by hand | Re-scans an unchanged `main` for newly published advisories |
| `.github/workflows/pr-autopilot.yml` | A finished CI or Wake run, `issues: labeled`, push to `main`, every six hours, or by hand | PR Autopilot's reconciler: re-reads each `autopilot`-labelled pull request, reruns, dispatches the agent, updates the branch or merges (see [PR Autopilot](#pr-autopilot)) |
| `.github/workflows/pr-autopilot-wake.yml` | Labels, pushes, closing and reopening on a pull request to `main`; its reviews and review comments (Actions has no trigger for a resolved thread; the six-hourly sweep picks one up) | A no-permission echo job whose completion wakes the reconciler through `workflow_run` |
| `.github/workflows/pr-autopilot-agent.yml` | `workflow_dispatch` only | Runs the remediation agent for one pull request, publishes its re-guarded patch, then wakes the reconciler |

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
                    ├─ build     npm ci → npm run build, then apps/quant/, apps/hunter/,
                    │            apps/admin/ and apps/shelf/, no secrets (parallel with pr-check)
                    │   └─► release-<sha> = dist/ (+ dist/quant/, dist/hunter/, dist/admin/,
                    │                       apps/shelf/dist/ merged in) + COMMIT + dist.sha256
                    │
                    └─ deploy  needs build, and ci green or proven by pr-check;
                        one at a time
                        tip-of-main check → download + verify the release
                        → SSH key → snapshot → verify sources
                        → rsync server/ and dist/ → pip install (if lock changed, --require-hashes --only-binary=:all:)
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

- `build` checks out `github.sha`, runs `npm ci` and `npm run build`, builds
  `apps/quant/`, `apps/hunter/`, `apps/admin/` and `apps/shelf/` with their own lockfiles,
  and stages `release/`:
  - a copy of `dist/`, with `apps/quant/dist` as `dist/quant/`, and `apps/hunter/dist` and
    `apps/admin/dist` (each less its `.vite/` build manifest, which is for the budget
    check) as `dist/hunter/` and `dist/admin/`
  - `apps/shelf/dist` copied into `dist/` itself, so the seven apps (`/arcade`, `/cron`, `/crypto`, `/diff`,
    `/json`, `/ucl`, `/worldcup`) keep their addresses (ADR-041). It ships no source maps. A file name both builds hold stops the step, rather than one
    replacing the other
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

Every workflow except PR Autopilot's runs with `permissions: contents: read`;
those three default to `permissions: {}` and grant each job only what it needs
(see [`AUTOPILOT.md`](AUTOPILOT.md#security-model)). Every action is pinned
to a commit SHA, with Dependabot keeping the pins current, and the `actionlint`
binary is pinned by version and sha256.

### PR Autopilot

PR Autopilot (ADR-036) drives a pull request labelled `autopilot` from a failing
check to merge; [`AUTOPILOT.md`](AUTOPILOT.md) is the full reference. It runs
from the three `pr-autopilot*.yml` workflows above, always on `main`'s copy of
`scripts/pr_autopilot/` and `.github/pr-autopilot.json`, and leaves `ci.yml` and
`deploy.yml` untouched: its merges land on `main` like any other and deploy
through `deploy.yml`.

- **Off by default.** Nothing runs until the repository variable
  `PR_AUTOPILOT_MODE` is `observe` (record what it would do) or `on`.
- **Setup** (the GitHub App; the `pr-autopilot-agent` environment with
  `ANTHROPIC_API_KEY` and the `pr-autopilot` environment with
  `AUTOPILOT_APP_PRIVATE_KEY` and `AUTOPILOT_APP_ID`, both restricted to
  `main`): [`AUTOPILOT.md`](AUTOPILOT.md#one-time-setup).
- **The release build restores no cache.** `deploy.yml`'s `build` job runs
  `npm ci` from the registry because the autopilot's agent job runs branch
  code on `main`'s cache scope.
- **Emergency stop.** Set `PR_AUTOPILOT_MODE` to `off`, or add `autopilot:hold`
  to a single pull request. What to do after a bad push or merge:
  [`AUTOPILOT.md`](AUTOPILOT.md#recovery).

---

## Quality gates

All fifteen jobs in `ci.yml` run on every pull request, the app jobs after
their change checks. Fourteen of them run again on a push to `main` unless
[`pr-check`](#when-main-runs-the-checks-again) shows the pull request's run
already covered that tree; `secret-scan` is the exception, pull requests only. The deploy needs the fourteen green, in one run or
the other. Their job names are what branch protection matches, so they stay
stable.

### `agent-config-check` (5 min)

`python3 scripts/check_agent_config.py`: the agent configuration under
`.claude/` and `.agents/` (skills and `.agents/skills.json`, agents, hooks,
settings, rules and their `.agents/rules/` symlinks, MCP servers, `.ignore`),
and the size of the entry points: `AGENTS.md` at most 14,500 bytes, and at most
16,500 with `.claude/CLAUDE.md`. Every agent must exist in both tools and name
the areas it covers, the one review policy is `REVIEW.md` at the root and
nothing may name its old path, and a backticked repository path in an
instruction file must exist.

### `workflow-lint` (5 min)

`actionlint` 1.7.12 over every file in `.github/workflows/`. The binary comes
from the actionlint release and is checked against its published sha256. It
checks syntax, expressions, the `needs` graph and the call into `ci.yml`, and
runs `shellcheck` over every `run:` block.

`deploy.yml` does not run on pull requests. Without this job, a mistake in it
would surface only after merge, as a push that runs nothing. Dependabot does not
track the pin, so bump the version and checksum together.

### `secret-scan` (8 min, pull requests only)

`gitleaks dir . --config .gitleaks.toml --no-banner --redact --ignore-gitleaks-allow`
over the checked-out tree, then `gitleaks git . --log-opts="$BASE_SHA..$HEAD_SHA"`
with the same flags over every commit the pull request adds (the checkout uses
`fetch-depth: 0` for it), so a credential committed and deleted again inside one
pull request - gone from the tree, still in the public history - is found too
(weekly audit 20261122-S2). The agent guards (see `docs/SECURITY.md`, "Agent guardrails") stop an agent
writing six vendor-prefixed credential shapes; this asks the same question of the
whole tree, whoever wrote it, with gitleaks' full default rule set. `--redact`
keeps a finding's value out of the log, which on a public repository is public,
and the checkout sets `persist-credentials: false` so no token sits in
`.git/config` for the scanner to walk past.

- **Pull requests only** (`if: github.event_name == 'pull_request'`). A scan
  after the merge cannot un-publish a credential, so the job is skipped when
  `deploy.yml` calls `ci.yml` and is not on the deploy path.
- **The pin.** gitleaks 8.30.1 is built from source with
  `go install github.com/zricethezav/gitleaks/v8@v8.30.1` (Go ships on the hosted
  runner; `GOTOOLCHAIN=auto` fetches the toolchain the module asks for). The Go
  checksum database verifies every module, which is what pins it. Dependabot does
  not see the version: bump `GITLEAKS_VERSION` in the job's `Install gitleaks`
  step by hand.
- **The allowlist.** `.gitleaks.toml` extends the default rules with a path
  allowlist, each entry anchored at the repository root: the test directories
  (`tests/`, `frontend/tests/`, `scripts/tests/`),
  `scripts/rabbitmq-commands.md` (RabbitMQ's documented default login), the two
  question-catalog JSON files, and `node_modules/`, `.venv/` and `dist/`, which
  exist only in a local checkout.
- **Locally**: install the same version
  (`go install github.com/zricethezav/gitleaks/v8@v8.30.1`) and run the job's
  two commands from the repository root, with `--log-opts="origin/main..HEAD"`
  for the commit scan.

A finding is a real credential until proven otherwise. **Rotate it first** - the
pull request's branch is already public - then remove it from the tree and read
it from the environment (`docs/CONFIGURATION.md`). A deliberate fake belongs
under a test directory. An inline `gitleaks:allow` comment clears nothing - the
job runs with `--ignore-gitleaks-allow` and the agent guards ignore it too, so no
line can wave itself through. One reviewed exception elsewhere is its
fingerprint, printed with the finding, in a committed `.gitleaksignore`; add a
path to `.gitleaks.toml` only when the whole file is fakes, because a path
exempts every future line in it.

### `frontend-check` (20 min, Node 22)

1. `npm ci`
2. `npm run lint` — ESLint + Stylelint
3. `npm run format:check` — Prettier, **blocking**; `npm run format` fixes it
4. `npm test` — Node test runner + jsdom
5. `npm run build` — a build failure is caught here rather than mid-deploy
6. `python3 scripts/check_csp_hashes.py` — sees both the source and the built page
7. `python3 scripts/check_docs.py` — the counts the docs quote still match the
   repository; `--fix` applies the corrections locally
8. `python3 scripts/generate_resume.py --check` — the generated regions of the
   biography copies (`index.html`, the terminal registry, the search index, the
   chat persona's context) still match `content/resume.json`; a hand-edit to
   one fails here
9. `npm run audit` — `continue-on-error`, so transitive dev advisories are
   visible without blocking a portfolio deploy
10. `npm audit --omit=dev --audit-level=high` — **blocking**, over the three
    packages whose bytes ship (`dompurify`, `marked`, Font Awesome, now
    `dependencies`). An unreachable advisory endpoint is a warning, not a failure

The release the deploy ships is not this job's `dist/`: `deploy.yml`'s `build`
job makes it, so it exists whether or not `ci.yml` ran on `main`. See
[How the release is bound to its commit](#how-the-release-is-bound-to-its-commit).

### `quant-frontend-check` (20 min, Node 22)

Quant's own frontend (ADR-038), run from `apps/quant/` against its own lockfile:

1. `npm ci --no-audit --no-fund`
2. `npm run typecheck` — TypeScript
3. `npm run lint`
4. `npm test` — Vitest: unit, RBAC, XSS and accessibility tests
5. `npm run build` — the production bundle
6. `npm run check:budget` — the bundle budget
7. `npm run check:boundaries` — the product-separation and security boundaries
8. `npx playwright install --with-deps chromium`, browsers cached on the lockfile
   hash, then `npm run test:e2e` — Playwright against the production preview build
9. `npm audit --omit=dev --audit-level=high` — **blocking**, over the packages
   that ship. An unreachable advisory endpoint is a warning, not a failure

### `portfolio-frontend-check` (20 min, Node 22)

The React Portfolio (ADR-039), run from `apps/portfolio/`. It is not deployed.
`portfolio-changes` runs first and skips it on a pull request that touches none of
`apps/portfolio/`, `shared/`, `content/`, `ci.yml` or `frontend/` (its tests
aside). A skipped job satisfies a required check. Anything else, a failed
comparison or a push to `main` included, runs it.

1. `npm ci --no-audit --no-fund`
2. `npm run typecheck` — also covers `shared/`
3. `npm run lint` — also covers `shared/`
4. `npm test` — Vitest
5. `npm run build` — the prerendered page
6. `npm run test:dist` — the built page against `frontend/index.html`: markup,
   metadata, security policy and inline-script hashes
7. `npm run check:budget`, `npm run check:boundaries`
8. `npx playwright install --with-deps chromium`, then `npm run test:e2e`
9. `npm run test:visual` — pictures of every section against the live page
10. `npm audit --omit=dev --audit-level=high` — **blocking**, as for Quant

### `hunter-frontend-check` (20 min, Node 22)

Hunter (ADR-039), run from `apps/hunter/` and served at `/hunter/`.
`hunter-changes` skips it on a pull request that touches none of `apps/hunter/`,
`shared/` or `ci.yml`, as above.

1. `npm ci --no-audit --no-fund`
2. `npm run typecheck`, `npm run lint` — both also cover `shared/`
3. `npm test` — Vitest
4. `npm run build`, then `npm run test:dist` — the built page's expected security policy, and
   every file the page names
5. `npm run check:budget`, `npm run check:boundaries`
6. `npx playwright install --with-deps chromium`, then `npm run test:e2e`
7. `npm audit --omit=dev --audit-level=high` — **blocking**, as for Quant

### `admin-frontend-check` (20 min, Node 22)

Admin (ADR-039), run from `apps/admin/` and served at `/admin/`.
`admin-changes` skips it on a pull request that touches none of `apps/admin/`,
`shared/`, `frontend/js/permissions.js`, `frontend/js/theme-palette.js`,
`server/routes/admin_routes.py`, `server/routes/admin_log_routes.py`,
`server/schemas/theme.py`, `server/models/site_theme.py` or `ci.yml`, as above: the files its
tests read now that the old Admin page is gone. Both are required checks in
`.github/pr-autopilot.json`.

1. `npm ci --no-audit --no-fund`
2. `npm run typecheck`, `npm run lint` — both also cover `shared/`
3. `npm test` — Vitest
4. `npm run build`, then `npm run test:dist` — the live page's security policy, and
   every file the page names
5. `npm run check:budget` (first load: 360 KiB of JS, 40 KiB of CSS, 2 KiB of HTML, 40 KiB of fonts; each tab 40 KiB more at most),
   `npm run check:boundaries`
6. `npx playwright install --with-deps chromium`, then `npm run test:e2e`
7. `npm audit --omit=dev --audit-level=high` — **blocking**, as for Quant

### `shelf-frontend-check` (20 min, Node 22)

The redesigned apps (ADR-041), run from `apps/shelf/` and served at `/arcade`,
`/cron`, `/crypto`, `/diff`, `/json`, `/ucl` and `/worldcup`. `shelf-changes` skips it on a pull request that touches neither `apps/shelf/`
nor `ci.yml`, as above. Both are required checks in `.github/pr-autopilot.json`.

1. `npm ci --no-audit --no-fund`
2. `npm run typecheck`, `npm run lint`
3. `npm test` — Vitest: unit and carry-over tests
4. `npm run build`, then `npm run test:dist` — each page's security policy, the files it
   names, and what it shows without its script
5. `npm run check:budget`, `npm run check:boundaries`
6. `npx playwright install --with-deps chromium`, then `npm run test:e2e`
7. `npm audit --omit=dev --audit-level=high` — **blocking**, as for Quant

### `backend-check` (15 min, Python 3.11)

Python 3.11 because the production host runs 3.11.14: the suite tests the
interpreter that ships. It used to run 3.10 and 3.12, the declared floor and a
newer release, and neither was the host's. The job is a one-entry matrix, so
the version appears once and in the check name — change it with the host, and
update the branch protection's required check to match. The declared floor is
3.11 too (`ruff.toml`'s `py311`, the locks' `--python-version 3.11`): the 3.10
floor was dropped on 2026-11-10, because nothing tested it and its lock
branch resolved Pillow and dnspython releases with known advisories.

1. `pip install --require-hashes -r server/requirements-dev.txt` (a superset of
   the runtime lock resolved in one pass, so CI can never test against a
   different version of a shared package than production installs)
2. `pip-audit -r server/requirements.txt --require-hashes --disable-pip
   --ignore-vuln CVE-2026-137940` — **blocking**; the one ignored advisory is
   explained in [SECURITY.md](SECURITY.md#supply-chain)
3. `ruff check server tests`
4. **Install Chromium for the `browser` tests** (10 min).
   `python -m playwright install --with-deps chromium` (Playwright is already
   in the lock), then the step reads `chromium.executable_path` from
   Playwright, checks the file is executable, and exports
   `HUNTER_BROWSER_EXECUTABLE` and `HUNTER_REQUIRE_BROWSER=1` to the steps
   after it. With `HUNTER_REQUIRE_BROWSER` set, a missing or unlaunchable
   Chromium fails the adapter, Workday and end-to-end tests instead of skipping
   them, so a broken install cannot make them quietly vanish from the run
   (`docs/TESTING.md`, "The `browser` marker and the fixture harness"). The
   tests launch Chromium unsandboxed, because the runner is root; they do not
   prove the worker's sandbox or egress block.
5. `pytest -n auto --dist worksteal --cov=server --cov-report=term-missing --cov-fail-under=55 --durations=25`.
   The suite is CPU-bound. bcrypt at production cost 12 in the auth tests was
   most of it, so `tests/backend/conftest.py` hashes at cost 4, and the one
   heartbeat test that needs real cost opts back into 12. `--durations=25`
   lists the slowest tests in the log, so a later slowdown names its cause.
   - `-n auto` runs one `pytest-xdist` worker per vCPU. Each is its own process
     with its own in-memory database.
   - `worksteal` keeps the slow auth tests from piling onto one worker.
   - Locally, four workers take 46 s. `pytest-cov` merges the workers' data
     before the floor is checked.
   - A plain `pytest` still runs serially, and the weekly audit runs it that
     way. Between them the two catch order dependence in either direction. The
     weekly audit installs no Chromium and sets no `HUNTER_REQUIRE_BROWSER`, so
     the `browser` tests skip there, with their reason.
6. `python3 scripts/check_backdrop_traces.py`. It needs Pillow, which is why it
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
2. **Create the worker roles** — `CREATE ROLE hunter_worker LOGIN
   PASSWORD 'ci-only'` and the same for `quant_worker`, over asyncpg,
   throwaways. Hunter's Phase-2 revision and the Quant revision grant each role
   its privileges only if it exists when the revision runs (in production a DBA
   creates it), so without this step the grants would never execute in CI
3. `alembic upgrade head` against real PostgreSQL
4. **`alembic check`** — compares the models against the schema the migrations
   just built and fails if they disagree
5. **Assert the Hunter schema** — exactly 27 tables in `hunter` since revision
   `e6f7a8b9c0d2` (the workflow's `EXPECTED`), and no
   `public` table sharing a name with one. `alembic check` cannot see where a
   table landed: a model and a migration that both lost `schema="hunter"`
   would still agree
6. **Assert the Quant schema** — exactly 28 tables in `quant` since revision
   `d6e7f8a9b0c1` (the workflow's `EXPECTED`), and no `public`
   or `hunter` table sharing a name with one, for the same reason
7. **Assert the `hunter_worker` grants** —
   `python scripts/check_hunter_worker_grants.py` reads the migrated database
   back against the matrix in `server/db/worker_grants.py`, which the revision
   also renders its `GRANT`s from. It checks both directions: every granted
   privilege is held, and the role holds no other privilege on any table,
   column or sequence in `hunter` or `public`, so a table the matrix does not
   know must show nothing at all. It also asserts `USAGE` without `CREATE` on
   the schema, no default privileges naming the role, and that the role is
   neither a superuser nor able to create roles, bypass row security or
   replicate, is a member of no role (a `SET ROLE` would step outside the
   guards), and holds no `CREATE` on schema `public` or `hunter` or on the
   database (it could shadow what a guard calls). Last, it checks the four
   guard triggers: each exists, is enabled, runs its declared function, is
   `FOR EACH ROW` and `BEFORE UPDATE` (`applications`, `portal_accounts`) or
   `BEFORE INSERT` (`application_events`, `status_suggestions`), its function
   is not `SECURITY DEFINER` and pins `search_path = pg_catalog, pg_temp`, and
   the role owns neither the function nor its table, so it could not drop the
   guard
8. **Assert the `quant_worker` grants** —
   `python scripts/check_quant_worker_grants.py` does the same against
   `server/db/quant_worker_grants.py`: `USAGE` on `quant` only, every table and
   column in `quant`, `public` and `hunter` held to exactly the matrix (nothing
   at all outside `quant`), no sequence or default privileges, no `CREATE`
   anywhere, no superuser and no membership, and the five Quant triggers
   present, enabled, `BEFORE ... FOR EACH ROW` on their declared events, not `SECURITY DEFINER`,
   `search_path` pinned and not owned by the role. Unlike the Hunter script it
   also proves behaviour, in one transaction it always rolls back: under
   `SET LOCAL ROLE quant_worker` the worker can pause a deployment and engage
   the kill switch and is refused every other status, a release, arming paper
   trading (even through a temporary column grant), a write to the
   owner's tables, an alert acknowledgement, a risk decision, a `DELETE` and a
   read of `public` or `hunter`; a pre-registration is write-once for the admin
   role too; and two connections racing for the advisory lock as the role get
   exactly one winner
9. `alembic downgrade base && alembic upgrade head && alembic check`, which
   proves reversibility. The downgrade drops the triggers and revokes the
   grants while the columns they name still exist; the role exists for the
   whole job, so the re-upgrade grants again.
   - The second `check` is what makes the round trip a comparison. A downgrade
     that leaves something behind (a table, an index, a column no later upgrade
     recreates) does not make the re-upgrade fail; it shows up only as drift.
10. **Prove the `hunter_worker` guards refuse** — installs the dev lock and runs
   `tests/backend/integration/test_hunter_worker_pg.py` with
   `HUNTER_TEST_PG_URL` at the job's own `postgres:16` and
   `HUNTER_TEST_PG_ROLE=hunter_worker`. Step 7 says what the role holds; this
   runs the statements the worker issues, and the ones it must not, under
   `SET ROLE hunter_worker`, so a regression in the trigger SQL fails here. It is
   last because it seeds rows. The suite's own database stays SQLite.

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
| Verify sources | Refuses if `server/` or `release/dist/` has fewer than 5 files, or if `index.html`, `assets/` or `.htaccess` is missing from the release, or `index.html` or `.htaccess` from `release/dist/quant/`, `release/dist/hunter/` or `release/dist/admin/`, or `arcade.html`, `cron.html`, `crypto.html`, `diff.html`, `json.html`, `ucl.html`, `worldcup.html`, `shelf-sw.js` or `shelf/theme.js` from `release/dist/` | `rsync --delete` mirrors the source: an empty source doesn't fail, it **deletes the destination** — and one of them is Apache's document root |
| rsync `server/` | Excludes `.venv`, `venv`, `__pycache__`, `.env*`, `.git` | `.env*` exclusion is why a deploy can never clobber host configuration |
| rsync `release/dist/` → web root | `--rsync-path="sudo rsync"` | Ships the verified build output, not the source tree |
| Install + migrate (15 min) | Compare `server/requirements.txt` SHA-256 against `.venv/.requirements.sha256`; skip `pip` on a match, else clear the stamp, run `timeout --kill-after=30 14m pip install --require-hashes --only-binary=:all:`, write the stamp on exit 0; then `alembic upgrade head` | Skips a redundant reconcile when the lock is unchanged and clears the stamp first so an interrupted install never looks current. `--only-binary=:all:` refuses slow sdist compilation on EC2 while `--require-hashes` enforces the lock CI tested; the 14 min remote `timeout` stops `pip` cleanly on the host before Actions' 15 min step timeout kills `ssh`. `alembic/env.py` loads `.env` itself, since an SSH command does not inherit systemd's environment |
| Configure & restart | Write Apache `AllowOverride All` config, test syntax (`httpd -t`), restart `fastapi.service` and `httpd`, then `hunter-worker.service` | The worker restarts last because it talks to the broker the API serves, and only if `systemctl list-unit-files` knows the unit, so a deploy made before the worker was set up stays green. The deploy never installs or updates the unit, its drop-in or `worker.env` (see [Set up the Hunter worker](#set-up-the-hunter-worker)) |
| **Health probe** | `fastapi.service` and `httpd` active; then, if the worker's unit is installed, up to 15 rounds of "active, and still active 2 s later"; then up to 12 × 5 s polls of `HEALTH_CHECK_URL` for `"status":"ok"` | A restart returning 0 only means systemd accepted the unit. An import-time failure — a missing `JWT_SECRET`, say — exits after systemd has reported success, leaving the site down behind a green checkmark. The worker is automation, not the site: one that will not stay active is a `::warning::` with the last 40 lines of its journal, never a failure, and nothing is rolled back for it. A job it held is settled by the lease reaper when the lease expires |
| **Smoke test** | `GET /` is 200 · the served `sw.js` cache version matches what this run built · `GET /api/health` is 200 · extensionless app routes resolve · `GET /hunter/` is 200 and `/hunter.html` lands on `/hunter/` · `GET /admin/` is 200 and `/admin.html` lands on `/admin/` · `GET /regex` is 301 (**warning only**) | `/health` only runs `SELECT 1`. It cannot tell you whether Apache is serving the new frontend, or whether the `/api` prefix still routes — the two things a deploy is most likely to break. `/regex` is defined only by `.htaccess`, so a 301 there shows its headers and redirects are live. That check is a warning because rolling back cannot fix a host that ignores `.htaccess`; promote it once a deploy shows 301. Read-only; nothing writes to production data |

### What stays in the deploy, and why CI cannot do it

| Check | Why it belongs here |
| :--- | :--- |
| Tip-of-`main` check | `main` can move between the checks finishing and the deploy starting |
| Release verification | Proves the bytes that arrived are the bytes the `build` job hashed, across the upload/download hop |
| Snapshot | Captures the state of the host, not of the repository |
| `alembic upgrade head` | Changes the production schema. CI proves only that the chain applies to an empty database |
| Units active + health probe | Import-time configuration (`JWT_SECRET`, `DATABASE_URL`) exists only on the host |
| Worker restart + liveness check | The worker's unit, drop-in and environment file exist only on the host, and whether it stays up depends on them |
| Smoke test | Apache routing, the `/api` prefix and the landed `sw.js` are properties of the deployed site |
| Rollback + confirmation | Recovers the host |

### Deploy the Vector config by hand

The admin Logs tab reads a Valkey list, `logs:list`, that Vector fills from
journald (`fastapi.service`, `httpd.service`, `hunter-worker.service`) and the
httpd and Alembic log files. `deploy/vector/vector.yaml` is host configuration:
the deploy workflow never ships it, and CI has no `vector` binary, so its VRL
is checked only on the host. A typo there stops log shipping entirely, so
validate before you restart:

```bash
sudo cp deploy/vector/vector.yaml /etc/vector/vector.yaml
sudo vector validate /etc/vector/vector.yaml
sudo systemctl restart vector

# Entries are arriving, and the newest one (the tail) looks right
valkey-cli LLEN logs:list
valkey-cli LRANGE logs:list -1 -1
```

Vector's redis sink appends with `rpush`, so the newest entry is the tail; the
config states the method rather than relying on Vector's default, because the
API reads from the tail. Vector cannot trim a list, so retention is the API's
job: the `log-trimmer` lifespan task runs `LTRIM logs:list -N -1` every
`LOGS_TRIM_INTERVAL_SECONDS` and keeps the newest `LOGS_MAX_ENTRIES`
(`docs/CONFIGURATION.md#admin-logs`). With the API stopped the list grows
unbounded until it starts again.

The owner chose Vector over Fluent Bit on 2026-11-03; `deploy/fluent-bit/` has
been removed, and `tests/backend/test_admin_logs.py` fails if it comes back.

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
| `hunter-worker.service` will not stay active after the restart | A warning with the tail of its journal. The deploy continues, nothing rolls back and the site is unaffected; see [The Hunter worker is offline](#the-hunter-worker-is-offline) |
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
and the half-deployed release was left in place. `Install Dependencies and Run
Migrations` and `Roll Back Failed Deployment` each carry `timeout-minutes: 15`,
and the step budgets sum to 62 min inside the job's `timeout-minutes: 65` (the
full breakdown sits in a comment above it). A deploy cancelled by hand part-way
through rolls back for the same reason.

1. Resolve `deploy-backups/current` → the newest snapshot.
2. Terminate any lingering `.venv/bin/pip` process from an interrupted deploy
   (`pkill -f`, up to 10 s `pgrep` wait, then `pkill -9`) before touching code
   or `.venv`.
3. `rsync -a --delete` the snapshot's `server/` and `html/` back.
4. Reconcile `.venv` against the restored `server/requirements.txt`: skip `pip`
   when its SHA-256 already matches `.venv/.requirements.sha256`, otherwise clear
   the stamp, run `timeout --kill-after=30 14m pip install --require-hashes
   --only-binary=:all:`, and write the stamp on exit 0.
5. Restart `fastapi.service` and `httpd`, then `hunter-worker.service` and
   `quant-worker.service` (`--no-block`) where their units are installed. A
   snapshot holds `server/` and the web root only, so an installed unit, its
   drop-in and `worker.env` are not rolled back.
6. Print the recorded pre-deploy Alembic revision and the remaining rollback
   points.
7. A follow-up step (3 min) polls the health URL up to 6 × 5 s and fails loudly
   if service is not restored. The workers are not part of that confirmation.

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
| `/home/<EC2_USERNAME>/fastapi/.venv/` | Python virtualenv (`pip`, `alembic`, `.requirements.sha256` lock stamp) |
| `/home/<EC2_USERNAME>/fastapi/.env` | Service configuration — **never touched by a deploy** |
| `/home/<EC2_USERNAME>/deploy-backups/` | Timestamped snapshots, `current` symlink |

Units: `fastapi.service` (Uvicorn) and `httpd` (Apache). Apache serves the
static site and proxies `/api`. Where Hunter's browser worker is set up, a
third, `hunter-worker.service`, runs `python -m server.hunter_worker` from the
same virtualenv. Its pieces are all host configuration, so a deploy never
touches them:

| Path | Contents |
| :--- | :--- |
| `/etc/systemd/system/hunter-worker.service` | The unit, rendered by hand from `server/hunter_worker/deploy/hunter-worker.service` |
| `/etc/systemd/system/hunter-worker.service.d/allow.conf` | The operator drop-in carrying `IPAddressAllow` |
| `/etc/hunter-worker/worker.env` | The worker's own environment file. Never the API's `.env` |
| `/var/lib/hunter-worker/` | The unit's `StateDirectory`: the worker's `HOME` and `XDG_CACHE_HOME` |
| `/run/hunter-broker/broker.sock` | The broker's Unix socket, served by the API (`HUNTER_BROKER_SOCKET`; this is the worker's default too) |
| `/opt/pw-browsers/` | Chromium, outside any home directory, which the unit hides (`HUNTER_BROWSER_EXECUTABLE`) |

Where Quant's worker is set up ([Set up the Quant worker](#set-up-the-quant-worker)),
`quant-worker.service` runs `python -m server.quant_worker` from the same
virtualenv. A deploy does not install it; where its unit is installed, the
deploy (and a rollback) restarts it with `--no-block`, after the API, and the
health step only warns if it will not stay up:

| Path | Contents |
| :--- | :--- |
| `/etc/systemd/system/quant-worker.service` | The unit, rendered by hand from `server/quant_worker/deploy/quant-worker.service` |
| `/etc/systemd/system/quant-worker.service.d/allow.conf` | The operator drop-in carrying `IPAddressAllow` for the database host and the resolver |
| `/etc/quant-worker/worker.env` | The worker's own environment file (root, `0600`). Never the API's `.env` |
| `/var/lib/quant/` | The unit's `StateDirectory` (`0700`) and the default `QUANT_DATA_DIR`: the Parquet lake under `lake/`, downloads in flight, research scratch under `research/`, and the worker's `HOME` and cache. Needs a few GB, on a disk (never `tmpfs`) |

---

## Monitoring

| Signal | Where |
| :--- | :--- |
| `GET /health` | Liveness plus a real database round trip |
| `GET /system/pipeline` | Per-stage ingest health, no database cost — safe to poll |
| `X-Request-ID` | On every response; correlates to structured log lines |
| `Server-Timing: app;dur=` | Handler time, separable from network time |
| `journalctl -u fastapi.service` | Structured JSON application logs |
| `GET /api/hunter/automation/status` | Staff only. `worker_enabled`, and `worker_online`, true while the worker has pinged the broker within the last 60 s, with `last_ping_at` |
| `journalctl -u hunter-worker.service` | The browser worker's log: ids, job kinds, outcomes and reason codes, never an answer, a mailed code, a URL's query string or a lease token |
| `journalctl -u quant-worker.service` | The Quant worker's log: `quant_worker_*` and `quant_ingest_*` lines with job ids, kinds, outcomes and snapshot summaries, never a key or the database URL |
| `quant.worker_heartbeats` | One row per worker id, upserted every `QUANT_HEARTBEAT_SECONDS` (15) from its own thread, so it beats while a job runs: `beat_at`, `started_at`, `pid`, `code_version`, and `state` - `phase` (`running`, `idle`, or `stopped` after a stop that ran its course; a crash leaves the last running phase), `job_kind` and `jobs` (each running job's id, kind, weight, deployment, start, child pid, memory cap and peak MB). A stale `beat_at` means the worker is down |
| `quant.data_snapshots` | One row per ingest; a `failed` newest row holds trading cycles ([Set up the Quant worker](#set-up-the-quant-worker), "Reading a snapshot") |
| `client_error` events | Client-side exceptions, forwarded through the analytics pipeline into `user_activity_events` |
| `/admin/` → Logs tab (the Admin app) | Configured admin only. The newest `LOGS_MAX_ENTRIES` journald and log-file lines from the Valkey buffer, filterable by service, level, text and request id, with a live tail (`GET /admin/logs`) |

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
`answers_vault_not_configured` and `ai_keys_not_configured` (a user's own
Bedrock API keys) are the four KMS keys; `gmail_not_configured`
the Google client; `microsoft_not_configured` the Entra app;
`forwarding_not_configured` the inbound domain. See
[Set up Hunter](#set-up-hunter). A KMS key that is set but unusable - a wrong
ARN, a policy that refuses the encryption context - is a 500 instead, and the
traceback in `journalctl -u fastapi.service` names the AWS error or a
`SealError`.

### The Hunter worker is offline

`GET /api/hunter/automation/status` reports `worker_online: false` once the
worker has not pinged the broker for 60 s. It pings from its poll loop and its
job heartbeat, at most once every 20 s (about every 30 s at the defaults). The
API keeps the last ping in memory, so the worker reads as offline after an API
restart until its next ping. With the worker down a `scheduled` application
simply waits, because the lease reaper handles only `submitting` rows. Check in
this order:

1. **`worker_enabled` is `false`.** `HUNTER_WORKER_ENABLED` is off in the API's
   `.env`, or the API was not restarted after it was set. The autopilot does not
   run either, and the reaper is its first step.
2. **The unit.** `systemctl status hunter-worker`, then
   `journalctl -u hunter-worker.service -n 60`.
   - Exit status 78. With "refusing to start, the environment holds a credential
     the worker must not", `worker.env` holds something the worker must never see
     (an AWS credential variable, `JWT_SECRET` or a `HUNTER_…KMS_KEY_ID`, listed in
     step 3 of [Set up the Hunter worker](#set-up-the-hunter-worker); the message
     names the variable, never its value). With a bare `hunter-worker: <message>`
     it holds a value the worker cannot use or lacks one: `DATABASE_URL must be set`,
     a non-integer, `HUNTER_LEASE_SECONDS must be at least 30`, a malformed
     `HUNTER_PORTAL_CONSENT_SHA256`. `RestartPreventExitStatus=78`
     stops systemd retrying: fix the file, then restart the unit.
   - `hunter_worker_poll_failed error=…` on every poll: the database. Check
     `DATABASE_URL` and the role's password, then the drop-in. Without
     `IPAddressAllow` for the database host and the resolver the unit reaches
     neither, and it fails as a plain connection error. A database address that
     changed needs the drop-in changed too.
   - Running, with `hunter_worker_ping_failed`: the broker (next step).
3. **The broker.** In `journalctl -u fastapi.service`:
   - No `hunter_broker_listening` after the last start, with
     `HUNTER_BROKER_SOCKET` set: the task could not bind, usually because the
     API's user cannot create the socket's directory or give it its group.
   - `hunter_broker_peer_refused uid=N`: N is the uid the broker saw, and
     `HUNTER_BROKER_WORKER_UID` is not it. It must equal `id -u hunter-worker`;
     the broker closes every other connection without a reply.
   - `hunter_broker_group_missing`: no group named `HUNTER_BROKER_GROUP`
     exists, so the directory and socket kept the API's own group.
   - On disk, `ls -ld /run/hunter-broker` and `ls -l /run/hunter-broker/` show
     the directory `0750`, the socket `0660`, both in `hunter-broker`, and the
     unit lists that group in `SupplementaryGroups`.
4. **Chromium.** The worker is up and pinging, but every job logs
   `hunter_worker_adapter_failed`: Chromium is missing, is not what
   `HUNTER_BROWSER_EXECUTABLE` names, or cannot launch under the unit. Run the
   spike ([Validate Chromium on the host](#validate-chromium-on-the-host)). An
   application ends `scheduled (adapter_error)` on its first two attempts, retried
   after 10 and 20 minutes, and `awaiting_submission (attempts_exhausted)` on the
   third, which is not an anomaly reason and resets the run. Automation pauses
   only when three `adapter_error` outcomes fall back to back across one user's
   applications ([A user's automation paused itself](#a-users-automation-paused-itself)),
   so a single application never pauses it.

### An application is `submit_uncertain`

Hunter clicked Submit, or may have, and cannot say the employer received it.
Nothing automatic leaves this status and nothing retries it, because a second
click could apply twice; only the user moves it. The worker lands here when the
page showed no confirmation after the click, when a job outran its budget after
the click (or its adapter failed: a clicked job is never rescheduled, so that is
recorded as `confirmation_missing`, not `page_timeout` or `adapter_error`), when a
broker stop code reaches a clicked job, when `complete_submission` could not be
recorded within about a minute of broker errors, and when a clicked job is still
running `HUNTER_SHUTDOWN_GRACE_SECONDS` after SIGTERM or cannot record its
result inside the 100 s stop budget that follows it. The API's reaper lands here
when a clicked job's lease expires, which is a worker that was killed or lost.

The user's automation then pauses (reason `auto_anomaly`), at once when the
reaper made the move and within one autopilot pass (30 s) when the worker did,
every `scheduled` application goes back to review, and a
`hunter.worker.submit_uncertain` row in `audit_events` records it. The operator diagnoses; the user decides, with
`POST /api/hunter/applications/{id}/resolve-uncertain` (`outcome`: `submitted`
records it as submitted by the user, with the sealed answer snapshot;
`not_submitted` returns it to `ready_for_review` with the approval cleared and
the attempts reset). The user can check the employer's confirmation mail or the
portal first. Never move the row by SQL. To see why it landed:

```sql
SELECT created_at, event_type, actor, from_status, to_status, reason_code
FROM hunter.application_events
WHERE application_id = '<application id>' ORDER BY id DESC LIMIT 10;
```

`reason_code` reads `lease_expired` for the reaper and `confirmation_missing`
or the adapter's own code for the worker. Repeats for one vendor mean its form
changed: stop approving that vendor's applications until it is fixed.

### A user's automation paused itself

`GET /api/hunter/automation/status` carries `paused_at`, `paused_reason` and
`warmup_remaining`. A pause hands every `scheduled` application back to
`ready_for_review` and stops the autopilot approving anything for that user.

| `paused_reason` | Set by | Cleared by |
| :--- | :--- | :--- |
| `auto_anomaly` | Three moves in a row out of `submitting`, by the worker or the system (the broker's `submitted`, the reaper's own), with a reason in `adapter_error`, `form_changed`, `page_timeout`, `navigation_blocked`, `confirmation_missing`, `captcha_present`, `login_wall` or `portal_login_failed` (a success, or a move with any other reason, such as the worker's `attempts_exhausted` or the reaper's `lease_expired`, resets the run), or any move to `submit_uncertain`. The autopilot's anomaly sweep logs `hunter_auto_paused` (`reason=auto_anomaly` for a run, `reason=submit_uncertain` for a worker's move); a pause the reaper makes logs no such line, and leaves only the `lease_expired` event and the `hunter.worker.submit_uncertain` audit row | The user: `POST /api/hunter/automation/resume` behind a step-up. The autopilot then approves nothing until the user has approved three applications by hand (`warmup_remaining` is 3) |
| `user` | The user's own Pause | The user's Resume |
| `account_inactive` | The account lifecycle: soft-deleted, the Hunter permission removed (ADR-037), or the `reconcile` CLI below | Granting Hunter again. The user cannot resume it (409 `paused`) |

Only outcomes after the user's last resume count, so a resume is not undone by
the run that caused the pause. Find the cause in the user's recent
`application_events` (the query above, over `user_id` and
`from_status = 'submitting'`) before telling them to resume: three
`form_changed` or `captcha_present` in a row is a vendor page that moved, and
resuming only repeats it. An operator brake that needs no user action is on
`hunter.profiles`: `admin_suspended_at` set stops the claim, the broker (`paused`),
discovery and the autopilot for that user, and `admin_max_per_day` lowers the
daily ceiling that applies above the user's own cap (25 when unset). No route
writes either; set them in SQL.

### Stopping or restarting the worker

`sudo systemctl stop hunter-worker` (a deploy does the same restart) sends
SIGTERM. The worker stops claiming at once. A job that has not yet clicked is
cancelled and returned to `scheduled`, due now, with its attempt refunded. A job
that has already journaled its click gets up to `HUNTER_SHUTDOWN_GRACE_SECONDS`
to record its result: 60 by default, and never more, because a larger value is
lowered to 60. If it is still running then, the worker records `submit_uncertain`
(`confirmation_missing`) itself. A confirmed submission the broker cannot record
is retried for at most 60 s, and after SIGTERM only inside a 100 s stop budget,
so the worker settles `submit_uncertain` itself instead of being killed
mid-retry. A Workday account job holds no click, so it releases its lease and
stops. The unit allows `TimeoutStopSec=120`, which leaves the grace and the call
that records the result room to finish inside the deploy's restart step. If
systemd does kill the worker, the clicked job's
lease expires and the reaper records `submit_uncertain` (`lease_expired`) within
one autopilot pass of that expiry; an unclicked one is rescheduled the same way.
A stop that takes more than a few seconds usually means a job was in its
post-click grace; look for new `submit_uncertain` rows afterwards.

### Leases and the reaper

The worker takes a lease of `HUNTER_LEASE_SECONDS` (90) on each application and
each Workday account it works on, and renews it every third of that. The reaper
is the first step of the autopilot pass (every `HUNTER_AUTOPILOT_INTERVAL_SECONDS`,
30) and needs `HUNTER_WORKER_ENABLED`. For each `submitting` row whose lease has
expired it decides from the click journal:

| Journal | Result |
| :--- | :--- |
| Click recorded (`submit_clicked_at`) | `submit_uncertain` (`lease_expired`), the user's automation paused, never retried |
| No click, attempts used up (`HUNTER_MAX_ATTEMPTS`, 3) | `awaiting_submission (attempts_exhausted)` |
| No click, the pace gate or a company cap refuses a new slot | `awaiting_submission`, with the gate's reason |
| No click otherwise | `scheduled` again at the next pace slot; if the user is paused by then, back to `ready_for_review` (`auto_paused`) like every other `scheduled` row |

It also clears expired leases on Workday accounts. A row stuck in `submitting`
longer than a lease means the autopilot is not running (`HUNTER_WORKER_ENABLED`
off, or the API down), not that the worker is slow. `hunter_reap_failed` in the
API journal names a row the reaper could not settle; the rest are unaffected.

### Check the worker role's grants and guards

The guard triggers are what stop a worker with its own database credentials from
marking an application `submitted`, forging a lease or unsaying a journaled click (`docs/DATABASE.md`, "The
`hunter_worker` role"). To check them, and the whole grant matrix, against the
production database:

```bash
# From a checkout of the deployed commit: a deploy ships server/, not scripts/.
# It needs DATABASE_URL and asyncpg, which the application's virtualenv has.
DATABASE_URL=<the URL the API uses> ~/fastapi/.venv/bin/python scripts/check_hunter_worker_grants.py
```

It prints one line per difference and exits 1, or `hunter_worker: privileges
match server/db/worker_grants.py`. By hand, the triggers are:

```sql
SELECT c.relname, t.tgname, t.tgenabled
FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'hunter' AND t.tgname LIKE 'trg\_hunter\_worker\_%' AND NOT t.tgisinternal;
```

Four rows are expected, each `O` (enabled; the script also accepts `A`):
`trg_hunter_worker_application_guard` on `applications`,
`trg_hunter_worker_portal_account_guard` on `portal_accounts`,
`trg_hunter_worker_event_guard` on `application_events` and
`trg_hunter_worker_suggestion_guard` on `status_suggestions`. The script also
checks each trigger's event and timing (`BEFORE UPDATE` for the first two,
`BEFORE INSERT` for the others, `FOR EACH ROW`), its function and pinned
`search_path`, that the function is not `SECURITY DEFINER`, and that the role owns
neither the table nor the function. It also fails a role that is a superuser or
has `CREATEROLE`, `BYPASSRLS` or `REPLICATION` (the guards would not bind it),
one that is a member of any role (`SET ROLE` would change `current_user` and
switch the triggers off), and one with `CREATE` on schema `public`, on schema
`hunter` or on the database (it could shadow what a guard calls). Grants missing because the role was created after the migration ran
are given by running that revision's `GRANT` block again. Render it from the
`server` directory with `../.venv/bin/alembic upgrade
p9e0f1a2b3c4:q0f1a2b3c4d5 --sql` (the same `DATABASE_URL` the deploy uses) and
run only the `DO $grants$ … $grants$` block it prints, which carries its own
`IF EXISTS` guard; the rest of that output is DDL that has already been applied.
The triggers act only when `current_user = 'hunter_worker'`, so the worker's
`DATABASE_URL` must log in as that role. A statement the guards or the grants
refuse fails with SQLSTATE `42501` (`insufficient_privilege`).

### A Workday account needs attention

A Workday portal account in `needs_attention` is one the bot has stopped using
until a person looks. The application waiting on it goes back to the user as
`awaiting_submission`. Four ways in; the account has no reason column, so the
reason is the application's `block_reason` or the worker's log:

| How it got there | Application block reason | What clears it |
| :--- | :--- | :--- |
| A sign-in failed. The bot gets one attempt: it is spent before the password is released, and a failure turns the bot's access off | `portal_login_failed` | The user fixes the credentials or the portal, then turns "Let Hunter sign in" back on behind a step-up. A failed sign-in (failure count above zero) returns the account to `active` |
| A sign-in's result never arrived: an `active` account still holding its spent attempt 15 minutes after `last_login_at`. The API logs `hunter_portal_login_unreported` | `portal_login_failed` | The same |
| 24 hours in `awaiting_verification` with no verification mail | `verification_timeout` | Not the bot-access switch, which leaves a timed-out account where it is. The application is the user's to submit by hand |
| The worker failed closed creating or verifying the account | `portal_login_failed` | Depends on the reason, which only the worker's journal has: `hunter_worker_account_attention subject=<account id> kind=<account_create or account_verify> reason=<code>`, with `consent_text_unrecognised`, `form_changed`, `form_validation` (a login error was visible after the click), `captcha_present`, `login_wall`, `code_host_mismatch` or `verification_failed`. The bot-access switch does not revive the account |

The account-create click is journaled first (`portal_account_created`: the
generated password becomes current and the account moves to
`awaiting_verification`), so a failure after the click moves it on to
`needs_attention`. A creation with no visible result, neither the created marker
nor a login error before the deadline, does not fail closed: the account stays
`awaiting_verification` until the verification mail arrives or the 24 hours pass.
A job that hit something transient does not land here: it holds the lease for
ten minutes (`hunter_worker_account_held`) and tries again. A failed daily status
check does not change the account's state either; only a sign-in the broker is
told failed does. For `consent_text_unrecognised` the operator can act: read the
text and [add its hash](#add-a-reviewed-consent-text).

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

First ask whether they saved their recovery codes: any unused one signs in at
the 2FA prompt, and also works in **Manage 2FA → Disable** instead of the
authenticator code, after which they can enrol a new authenticator themselves
(`docs/SECURITY.md`, "Recovery codes"). If they have none left - or `JWT_SECRET`
was rotated since they generated them, which voids every set - there is no way
back in through the site: `disable` demands a live TOTP or recovery code,
`/2fa/setup` refuses to reissue a secret while one is enrolled, password reset
does not touch the 2FA columns, and the magic-link path re-challenges. Clear
the factor for them — see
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
| **Status** | Hunter worker (`systemd`) | `sudo systemctl status hunter-worker` |
| **Restart** | Hunter worker (`systemd`) | `sudo systemctl restart hunter-worker` *(SIGTERM first; see [Stopping or restarting the worker](#stopping-or-restarting-the-worker))* |
| **Live logs** | Hunter worker (`systemd`) | `sudo journalctl -u hunter-worker.service -f` |
| **Status** | Quant worker (`systemd`) | `sudo systemctl status quant-worker` |
| **Restart** | Quant worker (`systemd`) | `sudo systemctl restart quant-worker` *(stops between jobs; a deploy restarts it with `--no-block`)* |
| **Live logs** | Quant worker (`systemd`) | `sudo journalctl -u quant-worker.service -f` |
| **Re-read the unit** | Hunter worker (`systemd`) | `sudo systemctl daemon-reload && sudo systemctl restart hunter-worker` *(after changing the unit or a drop-in; a deploy does not)* |
| **Status** | Vector (`systemd`) | `sudo systemctl status vector` |
| **Validate config** | Vector (`systemd`) | `sudo vector validate /etc/vector/vector.yaml` *(before every restart; see [Deploy the Vector config by hand](#deploy-the-vector-config-by-hand))* |
| **Restart** | Vector (`systemd`) | `sudo systemctl restart vector` |
| **Buffer depth** | Valkey (`logs:list`) | `valkey-cli LLEN logs:list` |

---

### Deploy without CI

Not recommended — it skips every gate. If unavoidable, follow the same order:
snapshot, build, verify sources are non-empty, rsync, clear
`.venv/.requirements.sha256`, install with `--require-hashes
--only-binary=:all:`, write the new SHA-256 stamp, `alembic upgrade head`,
restart, probe health.

### Roll back further than one release

```bash
ls -1d ~/deploy-backups/20*/ | sort -r      # available snapshots
SNAP=~/deploy-backups/<stamp>
rsync -a --delete "$SNAP/server/" ~/fastapi/server/
sudo rsync -a --delete "$SNAP/html/" /var/www/html/
rm -f ~/fastapi/.venv/.requirements.sha256
~/fastapi/.venv/bin/pip install --require-hashes --only-binary=:all: -r ~/fastapi/server/requirements.txt
sha256sum ~/fastapi/server/requirements.txt | awk '{print $1}' > ~/fastapi/.venv/.requirements.sha256
sudo systemctl restart fastapi.service httpd
sudo systemctl restart hunter-worker.service            # only where the worker is set up
sudo systemctl restart --no-block quant-worker.service  # only where the worker is set up
cat "$SNAP/alembic-revision"                # schema revision at that point
```

### Rotate `JWT_SECRET`

Generate with `openssl rand -hex 32`, update the host `.env`, restart
`fastapi.service`. **Every** outstanding token becomes invalid: all users are
logged out, pending reset and magic links stop working, and every live analytics
session token is refused (browsers create fresh sessions automatically).

### Clear a lost second factor

For an account whose authenticator is gone and which has no unused recovery
code left. Runs on the host, against the database.

```bash
cd ~/fastapi
python scripts/clear_2fa.py --email someone@example.com
```

It prints the account's 2FA and lockout state, asks you to type the address back
to confirm, then clears `totp_secret`, `is_totp_enabled` and `totp_last_step` —
and with them both lockout tallies: `totp_failed_attempts` / `totp_locked_until`,
which the wrong codes that led here will normally have set, and
`failed_login_attempts` / `locked_until`, since an owner in this position has
usually been trying their password too. It also deletes the account's rows in
`user_recovery_codes`, used or not. That is the state `disable_2fa` leaves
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
will hand out a fresh QR code and secret key for the new authenticator; enabling
it issues a new set of recovery codes.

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
object someone added by hand makes the downgrade fail instead of vanishing. If
the browser worker will run, also create its database role before the deploy
that brings the Phase-2 migration
([Set up the Hunter worker](#set-up-the-hunter-worker), step 1).

**2. Four KMS keys.** Create four symmetric customer-managed keys, one per
purpose - for example `alias/rjwebapp-hunter-portal`, `-mail`, `-answers` and
`-model` - and set `HUNTER_PORTAL_KMS_KEY_ID`, `HUNTER_MAIL_KMS_KEY_ID`,
`HUNTER_ANSWERS_KMS_KEY_ID` and `HUNTER_MODEL_KMS_KEY_ID` to their ARNs. Grant the instance role only the two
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

Repeat with `mail`, `answers` and `model` for the other three keys. Leave each key policy
to the account root and the key administrators, and grant no `kms:Encrypt`,
`kms:ReEncrypt*` or `kms:CreateGrant`. Every unwrap is then a CloudTrail
`Decrypt` event that names the user, row and version it opened, which is the
trail to search after a suspected leak. Deleting a key makes everything sealed
under it unrecoverable, so schedule a deletion only after a vault has been
forgotten or exported.

The `model` key seals users' own Bedrock API keys (ADR-030). It can be added
later, on its own, to a deployment that already runs the other three: until
`HUNTER_MODEL_KMS_KEY_ID` is set and the API restarted, saving or testing a key
answers 503 `ai_keys_not_configured`, the Profile tab's AI model section says
personal keys are not set up, and Hunter runs on the System key (the instance
role and `HUNTER_MODEL_ID`). The instance role needs no Bedrock permission for
a user's key: each user creates a Bedrock API key in the Bedrock console of
their own AWS account, with `bedrock:InvokeModel` on the model they name, and
the save-time probe refuses one that cannot answer.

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

**5. Microsoft (Entra, optional).** Outlook and Microsoft 365 mail is read
through Microsoft Graph with a delegated `Mail.Read` grant. Without this step an
Outlook mailbox connects by forwarding, or over IMAP where its tenant still
allows an app password. In the Entra admin center, under *App registrations*,
register an application:

1. **Platform: Web**, with one redirect URI, exactly `HUNTER_MS_REDIRECT_URI`
   (default `https://rjasti.com/api/hunter/mail/oauth/microsoft/callback`).
   Not *Single-page application*: the API redeems the authorization code itself,
   server-side, with PKCE (S256) and the client secret.
2. **Supported account types** that include the mailboxes that will connect.
   `HUNTER_MS_AUTHORITY` is the path segment of the `login.microsoftonline.com`
   authorize and token URLs: `common` (the default), `organizations`,
   `consumers`, a tenant ID or a domain. Whichever it is, Hunter accepts an
   id_token only from its own tenant's v2 issuer, addressed to this app, with
   the address of the account or the profile's contact address.
3. **API permissions:** Microsoft Graph, *delegated*, `Mail.Read`, plus `openid`,
   `email` and `offline_access`, and **no `User.Read`**. Entra adds `User.Read` to
   a new registration; remove it. Hunter reads the scopes the token response
   reports and refuses the grant (`scope_mismatch`) if any is outside `openid`,
   `email`, `offline_access`, `profile` and `Mail.Read`.
4. **Certificates & secrets:** one client secret. Its value is
   `MICROSOFT_OAUTH_CLIENT_SECRET` and the application (client) ID is
   `MICROSOFT_OAUTH_CLIENT_ID`. The secret is used for the code exchange and for
   every token refresh, so an expired one stops new connections and mail sync
   alike: note its expiry and replace it before then.

Set the two variables (and `HUNTER_MS_AUTHORITY` or `HUNTER_MS_REDIRECT_URI` if
they are not the defaults) and restart `fastapi.service`. `GET /api/hunter/mail`
then lists `ms_graph_oauth` in `providers_available`; until both client variables
are set, connecting Outlook answers 503 `microsoft_not_configured`.

Once connected, the `hunter-mail-sync` loop reads the inbox through Graph's delta
query (`/me/mailFolders/inbox/messages/delta`), refusing any link that is not on
`graph.microsoft.com`, and fetches each message as raw MIME. The reader returns
the messages and a cursor, and the cursor is stored only after the whole batch
has been processed: a message that fails leaves it where it was, and the next
pass re-reads the batch (processing is idempotent). The cursor is the round's
delta link (`graph_delta`) or, when a pass stopped at the 50-message fetch limit
partway through a round, its next link (`graph_next`); with neither, the first
sync starts a round filtered to the connection's backfill date. A message fetch
that answers 400, 404 or 410 (deleted since the delta listed it, or a request that
will never succeed) is skipped and logged as `hunter_mail_message_skipped` (a hash
of the message id, never the id), so one such message cannot stop the mailbox; any
other non-200 answer (throttling, a 403, a 5xx) raises `graph_fetch_failed` rather
than counting as no mail, so the cursor never moves past an unread message. It
refreshes the token once on a 401; a revoked grant
marks the connection as needing reconnection (`token_revoked`). Exchange Online
writes its `Authentication-Results` verdict as the topmost header and often with
no authserv-id, so for the `outlook` source alone `HUNTER_MAIL_AUTHSERV_IDS`
accepts an id-less topmost header; one that carries an id must carry the value
configured for `outlook`, and the default has none. Disconnecting deletes the
stored token but Microsoft has no per-app revoke: the user removes Hunter from
the apps that can access their Microsoft account, as the Email tab tells them.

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

**7. The browser worker (optional).** Automatic submission runs in a separate
process with its own user, database role and egress rules. It is dark until the
steps in [Set up the Hunter worker](#set-up-the-hunter-worker) are done and
`HUNTER_WORKER_ENABLED` is on; Workday and the Phase-3 portal vendors need a
second switch ([Turn on Workday portal automation](#turn-on-workday-portal-automation),
[Phase-3 portal vendors](#phase-3-portal-vendors)).

**8. Restart and check.** Settings are read at import, so restart
`fastapi.service` after changing any of them. `GET /api/hunter/mail` then
reports `providers_available` as this deployment sees it, and saving a vault
password stops answering `vault_not_configured`.

### Set up the Hunter worker

The browser worker (ADR-028) is optional. Until it is set up and
`HUNTER_WORKER_ENABLED` is on, approving an application ends in
`awaiting_submission` and the user submits, and a deploy passes without any of
it. It runs Chromium against third-party application pages, so it is its own process
under its own system user, database role, environment file and egress rules. It
holds no AWS credential, no `JWT_SECRET` and no KMS key id, and asks the API's
broker for each secret one lease at a time. The variables are in
`docs/CONFIGURATION.md` ("The browser worker's environment"), the grants in
`docs/DATABASE.md` ("The `hunter_worker` role") and the reasons in
`docs/SECURITY.md`, "Hunter" (the full architecture diagrams, workflows, and operational command cheat sheet are in [`server/hunter_worker/README.md`](../server/hunter_worker/README.md)). Do the steps in this order. Playwright's Python
package arrives with the deploy's hash-checked install; the Chromium binary and
everything below are operator steps.

**1. The database role, before the migration.** A DBA creates it. Revision
`q0f1a2b3c4d5` grants the role its privileges only if the role exists when the
revision runs, because `CREATE ROLE ... PASSWORD` needs `CREATEROLE` and would
put a secret in a migration:

```sql
CREATE ROLE hunter_worker LOGIN PASSWORD '<a generated password>';
```

Give it no other attribute and no membership in another role. The CI check fails
a role that is a superuser, or can create roles, bypass row security or
replicate; that is a member of any role (`SET ROLE` would step outside the
guards); or that can `CREATE` in schema `public` or `hunter`, or in the database.
PostgreSQL 14 and older let `PUBLIC` create in `public`, so there the DBA also
runs `REVOKE CREATE ON SCHEMA public FROM PUBLIC` or the check fails; CI runs
`postgres:16` and cannot show it. Create the role before the deploy that brings
the Phase-2 migration and the grants apply by themselves; created later, run the
revision's `GRANT` block by hand ([Check the worker role's grants and guards](#check-the-worker-roles-grants-and-guards)).
The same migration chain adds four guard triggers that confine what the role may
write: `BEFORE UPDATE` on `applications` and `portal_accounts`, `BEFORE INSERT`
on `application_events` and `status_suggestions`. Each function pins
`search_path = pg_catalog, pg_temp`. They act only when
`current_user = 'hunter_worker'`, so the worker's `DATABASE_URL` must log in as
this role.

**2. The system user and the broker group.**

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin hunter-worker
sudo groupadd --system hunter-broker
sudo usermod -aG hunter-broker <the user fastapi.service runs as>
id -u hunter-worker        # the value for HUNTER_BROKER_WORKER_UID
```

The API serves the broker's Unix socket itself. When it starts it creates the
socket's directory (`0750`) if it is missing, then gives the directory and the
socket (`0660`) the group `HUNTER_BROKER_GROUP`, and the unit's
`SupplementaryGroups=hunter-broker` lets the worker in. So the API's user must be
able to create that directory, which is under root-owned `/run`, and must belong
to the group to hand it over. A `RuntimeDirectory=hunter-broker` line in a
drop-in on `fastapi.service` is the simplest way to the first; the group change
reaches the API at its next start.

**3. The worker's environment file.** The unit reads `/etc/hunter-worker/worker.env`
as root before it drops privileges. It is never the API's `.env`.

```bash
sudo install -d -m 0750 /etc/hunter-worker
sudo touch /etc/hunter-worker/worker.env && sudo chmod 0600 /etc/hunter-worker/worker.env
```

```dotenv
DATABASE_URL=postgresql+asyncpg://hunter_worker:<password>@<database host>:5432/<database>
HUNTER_BROKER_SOCKET=/run/hunter-broker/broker.sock
HUNTER_BROWSER_EXECUTABLE=/opt/pw-browsers/chromium
```

A non-empty value for any of these in this file makes the worker exit 78 and stay
down: `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`,
`AWS_SECURITY_TOKEN`, `AWS_BEARER_TOKEN_BEDROCK`, `AWS_PROFILE`, `AWS_ROLE_ARN`, `AWS_WEB_IDENTITY_TOKEN_FILE`,
`AWS_SHARED_CREDENTIALS_FILE`, `AWS_CONFIG_FILE`,
`AWS_CONTAINER_CREDENTIALS_RELATIVE_URI`, `AWS_CONTAINER_CREDENTIALS_FULL_URI`,
`AWS_CONTAINER_AUTHORIZATION_TOKEN`, `AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE`,
`JWT_SECRET`, and any name matching `HUNTER_[A-Z0-9_]*KMS_KEY_ID`. They are
credentials or the pointers to one (a profile, a role, a credentials file); the
list is fixed, so `AWS_REGION` is not on it. The worker also exits 78 at startup
if, on PostgreSQL, its `DATABASE_URL` user is not `hunter_worker` or that role is
a member of another one: the guard triggers act only for `current_user =
'hunter_worker'`, so the API's own `DATABASE_URL` in this file would switch them
off. The message names the user it connected as. A value the API also reads (`HUNTER_MAX_ATTEMPTS`,
`HUNTER_CONSENT_MAX_AGE_DAYS`, `HUNTER_LEASE_SECONDS`,
`HUNTER_PORTAL_AUTOMATION_ENABLED`, `HUNTER_PORTAL_STATUS_INTERVAL_HOURS`) belongs
here with the same value if you change it from the default
(`docs/CONFIGURATION.md` lists what drifts when they disagree).

**4. Chromium.** Install it outside any home directory: the unit hides `/home`
behind an empty tmpfs and gives back only `server/` and `.venv/`, so a browser in
the deploy user's cache is invisible to the worker.

```bash
sudo PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers ~/fastapi/.venv/bin/python -m playwright install --with-deps chromium
PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers ~/fastapi/.venv/bin/python -c 'from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    print(p.chromium.executable_path)'
sudo ln -sfn <the path it printed> /opt/pw-browsers/chromium
```

`--with-deps` also installs Chromium's system libraries through `apt`, so it is
for Debian-family hosts (CI uses it). Elsewhere install those libraries with the
distribution's package manager, or use the Podman fallback below. The path
Playwright prints carries a browser revision that belongs to the pinned
`playwright` version: after a deploy that changes the pin in
`server/requirements.txt`, run the install again, repoint the symlink and restart
the worker. `HUNTER_BROWSER_EXECUTABLE` names the symlink.

**5. The egress drop-in.** The template denies the instance metadata service and
every private, loopback, link-local and carrier-grade-NAT range, and sets no
`IPAddressAllow` on purpose: the database host and the resolver are specific to
the host. Until this drop-in exists the worker reaches neither and stops, which
is the failure it is meant to have.

```ini
# /etc/systemd/system/hunter-worker.service.d/allow.conf
[Service]
IPAddressAllow=<database host address>/32 <resolver address>/32
```

systemd checks the allow list before the deny list. List addresses, not names:
the database, and each nameserver in `/etc/resolv.conf`. Loopback is denied too,
so a stub resolver on a loopback address must be listed. A database whose address
changes (a failover, a new instance) needs this file changed with it. The broker
is a Unix socket and is not affected.

**6. Install the unit.** The deploy ships the template to
`<app dir>/server/hunter_worker/deploy/` and never installs it:

```bash
sed -e 's|__APP_DIR__|/home/<user>/fastapi|g' \
    /home/<user>/fastapi/server/hunter_worker/deploy/hunter-worker.service \
  | sudo tee /etc/systemd/system/hunter-worker.service >/dev/null
sudo systemctl daemon-reload
```

Run the sed again, then `daemon-reload` and a restart, after any later change to
the template. The worker's code and virtualenv are the deploy's own, bound into
the unit read-only, so a deploy replaces them and the restart it makes picks the
new code up.

**7. Validate, then start.** Prove the sandbox and the egress block on this host
([Validate Chromium on the host](#validate-chromium-on-the-host)), then
`sudo systemctl enable --now hunter-worker`.

**8. Point the API at it.** In the API's `.env`:

```dotenv
HUNTER_BROKER_SOCKET=/run/hunter-broker/broker.sock
HUNTER_BROKER_GROUP=hunter-broker
HUNTER_BROKER_WORKER_UID=<id -u hunter-worker>
HUNTER_WORKER_ENABLED=true
```

Restart `fastapi.service`. The API refuses to start with a socket and no positive
uid. `GET /api/hunter/automation/status` then reports `worker_enabled: true` and,
within a minute, `worker_online: true`. From here an approval in `review_each`,
`review_documents`, `auto_strong` or `auto_all` mode hands an application to the
worker when its `https` apply URL is on a vendor's own host (`boards.greenhouse.io`,
`job-boards.greenhouse.io` and their `.eu.` hostnames, `jobs.lever.co`,
`jobs.eu.lever.co`, `jobs.ashbyhq.com`) and the posting was classified as that
vendor (Workday only under its own switch). An employer's careers page that embeds
a Greenhouse or Lever form is not the vendor's page and has no executor. It, every
other target, `copilot` and a paused user all end in `awaiting_submission`
(`adapter_not_available`), and the user submits. Users unlock the two automatic modes themselves,
in the Profile tab, behind the terms and a step-up.

To rotate the role's password, `ALTER ROLE hunter_worker PASSWORD '<new>'`,
change `DATABASE_URL` in `worker.env`, and restart the unit.

### Validate Chromium on the host

Nothing in CI proves the worker's isolation: the tests launch Chromium
unsandboxed, outside the unit. The proof is the infra spike, run once on the
host after the unit is installed and again after a change to the unit, the kernel
or the Chromium build. `python -m server.hunter_worker.spike` launches headless
Chromium exactly as the worker does (sandbox on, the scrubbed environment), loads
a fixture form at `https://spike.hunter.test/apply` through the job's request
guard so nothing leaves the machine, fills it, submits it and prints one JSON
line: `ok`, `chromium_version`, `sandbox`, `launch_ms`, `peak_rss_mb` (compare it
with the unit's `MemoryMax=1G`) and `steps` (`launch`, `open_form`, `fill`,
`submit`, `confirmation`, `guard`). The page also asks for an image at the
metadata address and one at a host it does not declare, and `guard` passes only
if the request guard blocked at least two requests. The Chromium it uses is
`--executable`, else `HUNTER_BROWSER_EXECUTABLE`, else Playwright's own.

| Exit | Meaning |
| :--- | :--- |
| 0 | Every step passed |
| 1 | A step failed, fewer than two requests were blocked, or (with `--unsandboxed`) Chromium would not start |
| 2 | Chromium would not start with its sandbox. The report says `launch_failed`. Use the Podman fallback; never switch the sandbox off |
| 3 | `--probe-egress` connected somewhere it should not have |

**`--probe-egress`** also opens TCP connections, with a 2 s timeout each, to
`169.254.169.254:80`, `10.0.0.1:80`, `192.168.0.1:80`, `172.16.0.1:80` and an
unused loopback port. It adds `egress` to the report, with each target's `result`
(`connected`, `timeout`, `refused`, `errno_N` or an exception name), and exits 3
if any is `connected`. It proves `IPAddressDeny` only when it runs inside the
unit's restrictions; run anywhere else it measures the host's network, not the
unit. A `refused` on the loopback line means the connection reached the loopback
stack, so the deny list did not apply to the process.

**`--unsandboxed`** launches Chromium without its sandbox and reports
`sandbox: false`. It exists for a root shell, where Chromium cannot sandbox: the
tests and a container build. A pass with it says nothing about the host, and the
worker never passes it.

To run the spike inside the unit's own restrictions, replace its `ExecStart` for
one run with a drop-in, then remove the drop-in:

```bash
sudo systemctl stop hunter-worker
sudo mkdir -p /etc/systemd/system/hunter-worker.service.d
sudo tee /etc/systemd/system/hunter-worker.service.d/spike.conf >/dev/null <<'EOF'
[Service]
Restart=no
ExecStart=
ExecStart=/home/<user>/fastapi/.venv/bin/python -m server.hunter_worker.spike --probe-egress
EOF
sudo systemctl daemon-reload
sudo systemctl start hunter-worker
while systemctl is-active --quiet hunter-worker; do sleep 1; done
sudo journalctl -u hunter-worker.service -n 5 --no-pager -o cat   # the JSON line
sudo systemctl show hunter-worker -p ExecMainStatus               # the exit code
sudo rm /etc/systemd/system/hunter-worker.service.d/spike.conf
sudo systemctl daemon-reload
```

**The Podman fallback.** If the spike exits 2 under the unit, the answer is a
container, where Chromium's sandbox runs inside the container's own user
namespace:
`server/hunter_worker/deploy/hunter-worker.Containerfile`. **It has never been
built or run**: the environment that wrote it had no Podman. Build it from the
repository root with the Playwright version the lock pins:

```bash
podman build -f server/hunter_worker/deploy/hunter-worker.Containerfile \
  --build-arg PLAYWRIGHT_VERSION=<the playwright== pin in server/requirements.txt> \
  -t hunter-worker .
```

The base image is Microsoft's Playwright image for that version, whose tag moves:
pin it by digest once you have chosen one. The image installs
`server/requirements.txt` with `--require-hashes`, copies `server/`, runs as the
image's unprivileged `pwuser` and starts `python -m server.hunter_worker`. It holds
no secret in any layer: `.containerignore` at the repository root (Podman;
`.dockerignore` is the same list, for Docker) keeps every `.env*` file (a backup
or a suffix too), `id_rsa*` and `id_ed25519*` keys, `.venv`, `*.pem`, `*.key` and
`*.p12` out of the build context, so a `server/.env` in the checkout is never sent,
and a `RUN` step after the `COPY` of `server/` fails the build if any of those names
is under `/app` anyway. It takes
the worker's environment from `--env-file` (leave out `HUNTER_BROWSER_EXECUTABLE`,
which names a host path) and the broker's directory bind-mounted from the host, with `HUNTER_BROKER_SOCKET` naming the socket's path inside the container. The
same rules hold: no credential in that environment, and
`HUNTER_BROKER_WORKER_UID` must be the uid the API sees for the container's
process. A container has no `IPAddressDeny`. The egress block is yours to build,
with the host firewall or the container network, and to prove: run the spike
inside the container with `--probe-egress` and require exit 0 before enabling it.

### Turn on Workday portal automation

Workday automation is experimental. It drives a portal whose terms restrict
automated access, its selectors model the public candidate UI, and none of it has
run against a live tenant (`docs/SECURITY.md`). Three switches must all be on:

1. **The operator's.** `HUNTER_PORTAL_AUTOMATION_ENABLED=true` in the API's `.env`
   **and** in `worker.env`, then restart `fastapi.service` and the worker. The
   broker answers every `portal_*` operation `not_available` while the API's copy
   is off, and while the worker's own is off it claims no Workday account job and
   gives a Workday application no adapter. With it off, a Workday application
   keeps ending in `awaiting_submission (adapter_not_available)`.
2. **The user's.** In the Vault tab, behind a step-up, the user reads the consent
   text and opts in. The consent lasts 30 days (fixed) and is to the wording
   current when they gave it; a new wording needs a new consent.
3. **The account's.** A bot-created account starts with the bot's access on; a
   failed sign-in turns it off, and turning it back on takes a step-up. Daily
   status checks are a per-account switch, off until the user turns them on.

Approving a Workday application with no usable account writes a
`pending_creation` account with a generated password and parks the application in
`awaiting_verification (portal_account_pending)`. The worker creates the account,
then opens the verification link the user's connected mailbox received; without a
connected mailbox the account times out after 24 hours. Once the account is
`active` the autopilot schedules the application. The worker ticks a consent box
only for a text an operator has reviewed
([Add a reviewed consent text](#add-a-reviewed-consent-text)), and a failed
sign-in, a CAPTCHA or an unknown page returns the application to the user
([A Workday account needs attention](#a-workday-account-needs-attention)).

### Phase-3 portal vendors

iCIMS, SAP SuccessFactors, Oracle Taleo, Oracle Recruiting Cloud and MyGreenhouse
(`server/services/hunter/portal_vendors.py`) use the same three switches as
Workday, and are **experimental**: their host rules, selectors and sender
domains are modelled from public documentation and validated against modelled
fixtures only, never a live tenant. Each stays off until:

1. the operator's `HUNTER_PORTAL_AUTOMATION_ENABLED=true` in both the API's `.env`
   and `worker.env` (on top of `HUNTER_WORKER_ENABLED`), with both restarted;
2. the user opts in to **that vendor** in the automation settings, behind a
   step-up, accepting that vendor's own consent text (30 days; a consent to
   Workday or any other vendor does not count);
3. the account's bot access is on.

Approving an iCIMS, SuccessFactors or Taleo application creates the account as
Workday does (SuccessFactors also confirms it by mail; iCIMS and Taleo go
straight to `active`). Oracle and MyGreenhouse sign in with a code mailed to the
login email, so they need a connected mailbox: an Oracle account is written
`active` with no password on approval, and a MyGreenhouse account is one the user
adds in the Vault (no password) and turns status checks on for - Hunter never
applies through MyGreenhouse, and what it reads waits in Suggestions. A
`needs_attention` account on any vendor is handled as in
[A Workday account needs attention](#a-workday-account-needs-attention). The
worker side of these vendors (`server/hunter_worker/adapters/`) is documented
with the worker.

### Turn on the employer match

The employer match (ADR-034) finds a LinkedIn or Indeed job again on the
employer's own Greenhouse, Lever or Ashby board, and moves its application there
so the worker can apply. It is off until `HUNTER_EMPLOYER_MATCH_ENABLED=true` is
set in the API's `.env` and `fastapi.service` is restarted; the worker does not
read it. It runs inside the `hunter-discovery` pass and adds no outbound host:
the resolver probes only the Greenhouse, Lever and Ashby APIs already allowlisted,
within `HUNTER_RESOLVER_PROBES_PER_HOUR`. The pace settings are
`HUNTER_EMPLOYER_MATCH_PER_PASS`, `HUNTER_RESOLVER_PROBES_PER_HOUR` and
`HUNTER_COMPANY_LOOKUP_TTL_DAYS` (`docs/CONFIGURATION.md`).

Check it on one known employer before relying on it:

1. Share a LinkedIn job from a company whose Greenhouse board you know lists the
   same job, and leave the application in `discovered` or `queued`, untailored.
2. After the next discovery pass (`HUNTER_DISCOVERY_INTERVAL_SECONDS`), the card
   reads "LinkedIn → Greenhouse (employer site)". `GET /hunter/discovery/status`
   counts it under `employer_match.matched_7d`, and the application's events show
   `employer_matched`.
3. The application's apply URL is
   `https://boards.greenhouse.io/embed/job_app?for={token}&token={id}`, never the
   employer's own careers page. With the worker on, open that URL from the worker
   host (or watch the first scheduled run) and confirm it lands on Greenhouse's
   own form. An embed URL that redirects off Greenhouse is stopped by the
   worker's host guard and handed back to the user. That is safe, but it means
   this employer's jobs will not auto-submit.

`employer_match.unmatched` counts the jobs it could not place (`no_board`,
`ambiguous`, or `no_match` after 3 checks); those stay for the user to submit. A
job tailored before it was matched shows "Switch to employer site" instead of
moving.

### Turn on Workday career-site search

A Workday career site becomes a board when a user shares, receives in an alert
or adds (`POST /hunter/boards`) a link to it; Hunter never guesses a tenant.
Those boards are kept and followed with the switch off, but nothing reads them
until `HUNTER_WORKDAY_DISCOVERY_ENABLED=true` is set in the API's `.env` and
`fastapi.service` is restarted (the worker does not read it). On, each
`hunter-discovery` pass also leases a due Workday board somebody follows unmuted
and searches it with Hunter's one POST, `/wday/cxs/{tenant}/{site}/jobs` on the
board's own Workday host - a host the job-description GET already reached, so
no allowlist or firewall change is needed. With the employer match on too, a
LinkedIn job's title is searched (one page) on the Workday sites its owner
follows. The caps are `HUNTER_WORKDAY_MAX_PAGES` (5 search POSTs of 20 results
per poll, shared by its search texts; at most 10) and `HUNTER_WORKDAY_JD_PER_POLL`
(10 job-description GETs per poll, shared with re-checking postings the results
stopped showing; at most 50); a posting closes only when
its own GET answers 404. Setting it back to `false` and restarting stops both
the Workday polls and the employer match's Workday searches.

To check it, add one Workday career site you know (`POST /hunter/boards` with
its `https://{tenant}.wdN.myworkdayjobs.com/{site}` URL), give a search with
scope `known` a role that site lists, and after the next pass look for the
`hunter_discovery_board_polled` log line with `ats=workday` and a new posting
on the board. A search text refused by the guard or answered with an error or a
redirect costs only that text; when every POST of a poll fails, it shows as a
board failure and backs off like any other. A site stuck failing on the wrong
host (a link to it named another Workday host first) is repaired by adding its
real careers URL with `POST /hunter/boards`.

### Load the board directory and turn on its sweep

A search with scope `all` can also reach boards no user has met yet: the
**board directory**, Greenhouse, Lever, Ashby and Workday boards the operator
imports from a downloaded file (ADR-034, Phase C). The import makes no request,
and the sweep that polls the directory is off until it is given a rate.

1. Get a file of URLs and copy it to the API host. Either a **Common Crawl
   index shard** filtered to the board hosts (CDX JSON lines or CDXJ
   `urlkey timestamp {json}` lines, gzipped or not), or a **CSV** with a `url`
   column or the columns `ats,token[,site,host]`.
2. On the API host, with the API's environment (its `.env` and virtualenv, from
   the repo root):

   ```bash
   python -m server.services.hunter.board_directory import --file /path/to/index.cdxj.gz
   ```

   `--source common_crawl|csv` is optional: a `.csv` or `.csv.gz` name reads as
   `csv`, anything else as `common_crawl`. Exit **0** prints one JSON line
   (`source`, `filename`, `sha256`, `rows_read`, `boards_seen`, `boards_added`,
   and `skipped` by reason - `bad_line`, `no_url`, `not_a_board`); exit **2** is
   an unreadable file (missing, not UTF-8, broken gzip) or a CSV of unknown
   layout, with nothing written.
3. Re-running the same file prints `boards_added: 0`; an existing board, and its
   origin, is never changed. Every run adds a row to `hunter.board_imports`
   (`SELECT source, filename, boards_seen, boards_added, imported_at FROM
   hunter.board_imports ORDER BY imported_at DESC;`), and the directory boards
   are `hunter.boards` rows with `origin = 'directory'`.
4. To sweep them, set `HUNTER_DIRECTORY_SWEEP_PER_HOUR` (0 to 600) in the API's
   `.env` and restart `fastapi.service`. Each `hunter-discovery` pass then polls
   up to `ceil(per_hour x HUNTER_DISCOVERY_INTERVAL_SECONDS / 3600)` directory
   boards nobody follows unmuted and not polled in the last 24 hours, through
   the same list APIs as any board - no allowlist or firewall change. It sweeps
   nothing until a user has a search with scope `all`; a Workday directory
   board waits for `HUNTER_WORKDAY_DISCOVERY_ENABLED`. A board the sweep finds a
   job on for a user becomes one they follow (`user_boards.origin =
   'directory_match'`, until they follow 500) and is polled as usual from then
   on; the daily caps apply as for any poll. Any value above 0 sweeps at least
   one board a pass - 12 an hour at the default 300-second interval - so a
   smaller setting is rounded up to that.
5. To turn it off, set it back to `0` and restart. The imported boards stay,
   unpolled.

### Turn on the paid job search

A search can also be looked up once a day on a paid keyword search, JSearch on
RapidAPI (ADR-034, Phase D), which reaches jobs on boards nobody has met yet.
It is off until it has both a key and a daily budget, and every call is billed
to the operator's RapidAPI account. What leaves the server is an opted-in
search's roles and first location, with no user identity, resume or
application data.

1. Subscribe to JSearch on RapidAPI and copy the application key.
2. Set `HUNTER_JOB_SEARCH_API_KEY` in the **API's** `.env` only. Never put it in
   the worker's EnvironmentFile: the worker refuses to start with it (exit 78,
   naming the variable). The key is sent only as the `X-RapidAPI-Key` header to
   `jsearch.p.rapidapi.com`, and never logged or returned.
3. Set `HUNTER_JOB_SEARCH_CALLS_PER_DAY` (0 to 1000) to the calls a UTC day you
   are willing to pay for, across all users, and restart `fastapi.service`. The
   API host must be able to reach `jsearch.p.rapidapi.com:443`; nothing else
   changes, and the worker never needs it.
4. A user then ticks "Also look for this search on job sites once a day" on a
   search with at least one role. Each `hunter-discovery` pass searches every
   such search not yet searched in its owner's local day, oldest first, until
   the cap is reached. A failed call counts against the cap and still waits for
   the next local day. A LinkedIn or Indeed result waits for the employer match,
   which needs `HUNTER_EMPLOYER_MATCH_ENABLED`; an ATS result is ingested on
   the employer's board. The daily caps apply as for any discovery.
5. Watch the spend: `search_api.calls_today` and `cap` in
   `GET /api/hunter/discovery/status`, or
   `SELECT day, calls FROM hunter.search_api_usage WHERE provider = 'jsearch'
   ORDER BY day DESC;`. The logs carry `hunter_search_api_searched` and
   `hunter_search_api_failed` (with a `reason`) and `hunter_search_api_daily_cap`,
   with the search id and counts, never the key or the query.
6. To rotate the key, regenerate it in RapidAPI, replace
   `HUNTER_JOB_SEARCH_API_KEY` in the API's `.env` and restart; the old key stops
   working at RapidAPI's end.
7. To turn it off, set `HUNTER_JOB_SEARCH_CALLS_PER_DAY=0` or unset the key, and
   restart. Searches keep their opt-in, and the Searches tab says the job search
   is switched off on this server.

### Let Autonomous mode create employer accounts

Under Autonomous mode only, the autopilot may approve a portal-vendor job
(Workday and the [Phase-3 portal vendors](#phase-3-portal-vendors)) and create
its employer account itself. It never does without all of these:

1. the worker running and `HUNTER_WORKER_ENABLED=true`;
2. that vendor's portal automation fully on, with all three switches of
   [Turn on Workday portal automation](#turn-on-workday-portal-automation): the
   operator's `HUNTER_PORTAL_AUTOMATION_ENABLED` in both `.env` files, the user's
   own opt-in and live 30-day consent for that vendor, and bot access on the
   account;
3. the vendor's consent and terms texts reviewed and their hashes in
   `HUNTER_PORTAL_CONSENT_SHA256`
   ([Add a reviewed consent text](#add-a-reviewed-consent-text)). Otherwise
   account creation ends `consent_text_unrecognised`;
4. the owner's own opt-in: in the Vault tab, under that vendor's
   consent card, "Let Autonomous mode create employer accounts", behind a step-up,
   accepting its separate consent text. It lasts 30 days and is dropped when that
   vendor's portal automation is turned off or its consent lapses.

New accounts are capped at `HUNTER_AUTONOMOUS_ACCOUNTS_PER_DAY` (3) in any rolling
24 hours, revived accounts included. A job over the cap stays `ready_for_review`
until the window frees or the user approves it. The automation screen lists what
still waits for the owner.

### Load the Hunter extension

`extension/hunter/` is a Manifest V3 browser extension that opens Hunter's share
target for the current tab or a right-clicked link. It holds no credential and
reads no page (ADR-029); the user must be signed in to Hunter in that browser. It
is not published to a store by this repo, and `npm run build` does not ship it
in `dist/`. To load it in Chrome (or another Chromium browser):

1. Open `chrome://extensions` and turn on **Developer mode**.
2. **Load unpacked**, and choose the repository's `extension/hunter/` directory.
3. Open the extension's **Options** and set the Hunter address - `https://rjasti.com`
   by default; any `https://` origin, or `http://localhost[:port]` /
   `http://127.0.0.1[:port]` for development. Anything else is refused and the
   default kept.
4. Click the toolbar button (or `Alt+Shift+H`) on a job page, or right-click a
   link and **Send link to Hunter**. A new tab opens `/hunter/` with the link;
   a LinkedIn or Indeed posting still needs its text pasted.

Publishing it to a store, and the extension id that comes with that, is the
owner's step.

### Import sponsor data

The sponsor chip and a search's `require_sponsor` read public H-1B data the
operator loads; until a file is loaded the lookup says no data is loaded and the
filter does nothing.

1. Download the **USCIS H-1B Employer Data Hub** export for a fiscal year, or the
   **DOL OFLC LCA disclosure** file, and save it as CSV (the LCA file is
   published as XLSX). Both are large; copy the file to the API host.
2. On the API host, with the API's environment (its `.env` and virtualenv, from
   the repo root):

   ```bash
   python -m server.services.hunter.sponsors import --source uscis_hub --fiscal-year 2025 --file /path/to/hub.csv --dry-run
   python -m server.services.hunter.sponsors import --source uscis_hub --fiscal-year 2025 --file /path/to/hub.csv
   ```

   `--source` is `uscis_hub` or `dol_lca`; `--dry-run` parses and prints the
   counts without writing. Exit **0** prints one JSON line (`rows_read`,
   `rows_loaded`, `employers`, `skipped`, `sha256`, ...); exit **2** is
   `unknown_layout` (a header the parser does not recognise - nothing written)
   or a usage error; exit **1** is an unreadable file.
3. Re-running for the same source and fiscal year replaces that year in one
   transaction. Lookups read each source's newest three fiscal years.

The header aliases were written from the files' published documentation, so
check a real download with `--dry-run` first; a drifted layout fails as
`unknown_layout` rather than loading zeros.

### Reconcile Hunter after the permissions migration

Revision `e8f9a0b1c2d3` (ADR-037) clears every superuser grant that predates the
per-area permissions, with an audit row each. It does not touch Hunter: an
account it demoted may still hold an unpaused profile, `scheduled` applications
or a mail connection. Every Hunter route, background job and broker call already
refuses such an account, but its Gmail grant stays live at Google until the
lifecycle revokes it. Run this **once, after the deploy that applies
`e8f9a0b1c2d3`**; it is not a start-up task on purpose, because under a
mistyped `ADMIN_EMAIL` a sweep would pause the owner's own profile.

1. On the API host, with the API's environment (its `.env` and virtualenv, from
   the repo root), and `ADMIN_EMAIL` set as in production:

   ```bash
   python -m server.services.hunter.lifecycle reconcile --dry-run
   python -m server.services.hunter.lifecycle reconcile
   ```

   It selects every account not at `ADMIN_EMAIL` (verified or not, so a run can
   never touch the owner) whose stored `perm_hunter` is false and that still has
   an unpaused Hunter profile, a `scheduled` application or a mail connection,
   and runs the account lifecycle on each: profile paused (`account_inactive`),
   nothing left `scheduled`, the Gmail grant revoked at Google and the mail
   token deleted. It prints one account id per line - never an address - and
   `total: N`; `--dry-run` lists the same accounts and acts on none.
2. Exit **0** after the listing; exit **3** (`admin_email_unset`) when
   `ADMIN_EMAIL` is empty - the kill switch is on, so it acts on nothing and
   reads nothing; exit **2** is a usage error.
3. It is idempotent: a second run should print `total: 0`. An account it lists
   again had a step fail the first time (the log has a
   `hunter_lifecycle_failed` line naming the step); re-run it.

A code rollback without a downgrade reads safely against this schema, but the
previous release's grant route fails on the CHECK
`ck_users_superuser_permissions` until the code rolls forward, and a downgrade
does not restore the cleared grants.

### Add a reviewed consent text

A Workday tenant shows a consent or terms checkbox when an account is created,
and some application stages carry an agreement or attestation. The worker ticks
one only when the SHA-256 of its **normalised** text is in
`HUNTER_PORTAL_CONSENT_SHA256` in `worker.env`, a comma-separated list of hex
digests; the list built into the code is empty, so with this unset it ticks none.
For an application stage the user must also have saved an answer to that exact
question. Anything else fails closed: account creation stops with
`consent_text_unrecognised` and an application goes back to the user.

**1. Read the text yourself**, on the tenant's own page, and decide whether it is
one Hunter may agree to on a user's behalf. The worker does not log or store the
hash of a text it refused, so the page is the only source.

**2. Hash it.** Save the text to a file and hash it. The normalisation (NFKC,
case-folded, punctuation, symbols and whitespace folded away) absorbs a
re-render and nothing a reader would notice; a changed clause is a different
text and a different hash.

```bash
cd ~/fastapi && PYTHONPATH=. .venv/bin/python -c '
import sys
from server.hunter_worker.portal_consent import consent_sha256
print(consent_sha256(sys.stdin.read()))' < consent.txt
```

**3. Add it** to `HUNTER_PORTAL_CONSENT_SHA256` (digests separated by commas) and
`sudo systemctl restart hunter-worker`. A malformed entry makes the worker exit
78.

The list applies to the next attempt. An account that already stopped on an
unrecognised text is `needs_attention`, and account jobs claim only
`pending_creation`, `awaiting_verification` and `active` accounts, so adding the
hash does not revive it.

### Set up the Quant worker

Quant's worker ([ADR-035](ADR.md)) is optional and dark: the admin API and
`/quant.html` queue its research jobs once `QUANT_ENABLED` is on, it trades
the Alpaca **paper** account only once paper trading is armed ([Run Quant
paper trading](#run-quant-paper-trading)), and a deploy passes without it. It is its own
process under its own system user, database role, environment file and data
directory, and holds no AWS credential, no `JWT_SECRET`, no SMTP password and
no Hunter key. The variables are in `docs/CONFIGURATION.md` ("The Quant
worker's environment"), the grants in `docs/DATABASE.md` ("The `quant_worker`
role") and the reasons in `docs/SECURITY.md`, "Quant". Polars, DuckDB and
NumPy arrive with the deploy's hash-checked install of the runtime lock;
everything below is an operator step.

**1. The database role, before the migration.** A DBA creates it, as for
`hunter_worker`; revision `c5d6e7f8a9b0` grants the role its matrix only if it
exists when the revision runs:

```sql
CREATE ROLE quant_worker LOGIN PASSWORD '<a generated password>';
```

No other attribute and no membership: the worker exits 78 at start if its
`current_user` is not `quant_worker` or the role belongs to another role, and
`scripts/check_quant_worker_grants.py` fails such a role. Created after the
revision ran, run the revision's `GRANT` block by hand
(`server.db.quant_worker_grants.guarded_block(grant_statements())` renders it),
then run the CI script against the host's database to confirm it.

**2. The system user and the environment file.** The unit template's header
carries the same commands:

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin quant-worker
sudo install -d -m 0750 -o root -g quant-worker /etc/quant-worker
sudo install -m 0600 -o root -g root /dev/null /etc/quant-worker/worker.env
```

```dotenv
QUANT_DATABASE_URL=postgresql+asyncpg://quant_worker:<password>@<database host>:5432/<database>
NASDAQ_DATA_LINK_API_KEY=<key>
```

systemd reads the file as root before it drops privileges. Never point
`EnvironmentFile=` at the API's `.env`: `JWT_SECRET`, `SMTP_PASSWORD`,
`HUNTER_JOB_SEARCH_API_KEY`, `GOOGLE_OAUTH_CLIENT_SECRET`,
`MICROSOFT_OAUTH_CLIENT_SECRET`, any AWS credential variable or any
`HUNTER_*KMS_KEY_ID` makes the worker exit 78 and stay down. Leave
`DATABASE_URL` out; the worker overwrites it with `QUANT_DATABASE_URL` anyway.

**3. The unit and its drop-in.** Render the template with the app directory,
then give it the two addresses it may reach on the private network. The unit
denies instance metadata, loopback and every private range, and systemd
filters by IP, so without this drop-in the worker cannot reach the database or
DNS and stops (fail closed):

```bash
sed -e 's|__APP_DIR__|/home/<user>/fastapi|g' \
    /home/<user>/fastapi/server/quant_worker/deploy/quant-worker.service \
  | sudo tee /etc/systemd/system/quant-worker.service >/dev/null
sudo mkdir -p /etc/systemd/system/quant-worker.service.d
sudo tee /etc/systemd/system/quant-worker.service.d/allow.conf >/dev/null <<'EOF'
[Service]
IPAddressAllow=<database host IP>/32 <resolver IP>/32
EOF
sudo systemctl daemon-reload && sudo systemctl enable --now quant-worker
```

`StateDirectory=quant` creates `/var/lib/quant` (`0700`, the worker's), the
only writable path and the default `QUANT_DATA_DIR`. `MemoryMax=2G`,
`CPUQuota=100%` and `Nice=10` are starting points; size them so a backtest
leaves the API, PostgreSQL and the Hunter worker their share.

**Memory.** Each job runs in its own child process under a cap of its own
(`QUANT_JOB_MEMORY_MB`, 1536, for the heavy kinds - `backtest`,
`sensitivity_grid`, `ingest`, `trading_cycle`; `QUANT_LIGHT_JOB_MEMORY_MB`, 256,
for `monitoring` and `broker_check`), sampled from the child's anonymous RSS. A child past its cap
is killed and its job failed "MemoryCapExceeded: the job's process passed its N
MB memory cap (peak X MB); the worker kept running"; a child the kernel kills
fails its job "JobProcessKilled: the job's process was killed by signal 9, most
likely out of memory". A child that cannot be started (`EAGAIN`, `ENOMEM`,
`TasksMax`) fails its job "JobProcessFailed", a result over 8 MB
"JobResultTooLarge" (refused before it is read), and one that cannot be read
"JobResultUnreadable". Either way the worker keeps claiming jobs. The child
raises its own OOM score, and the unit's `OOMPolicy=continue` keeps a kernel OOM
kill from stopping the service (the default would stop it and abandon every
job). Keep `QUANT_MAX_HEAVY_JOBS` heavy caps, one light cap and about 200M for
the worker under `MemoryMax`, and raise `MemoryMax` before
`QUANT_MAX_HEAVY_JOBS`. At the defaults a `conservative_formula` backtest on
the full stock universe and its whole 233-point grid both complete inside 2
GiB with the same verdict and DSR as an uncapped run; a larger `MemoryMax` (4G
or more) makes them faster, not possible.

**4. Load the data.** `BULK_EXPORT_HOSTS` in `server/quant_worker/data/fetch.py`
allows `aws-gis-link-pro-us-east-1-datahub.s3.amazonaws.com` (the presigned S3
export host returned by `data.nasdaq.com`), and any link or redirect to
another host is refused (`fetch_failed`). If Nasdaq Data Link rotates its
export bucket hostname, update `BULK_EXPORT_HOSTS` and deploy before running an
ingest. The T-bill load needs no download.

The first loads are one-shot CLI runs. They take the same advisory lock as the
service (a second holder exits 75 with "stop quant-worker first"), so run them
inside the unit's own sandbox by swapping its `ExecStart` for one run, as the
Hunter spike does:

```bash
sudo systemctl stop quant-worker
sudo tee /etc/systemd/system/quant-worker.service.d/once.conf >/dev/null <<'EOF'
[Service]
Restart=no
ExecStart=
ExecStart=/home/<user>/fastapi/.venv/bin/python -m server.quant_worker ingest --backfill
EOF
sudo systemctl daemon-reload && sudo systemctl start quant-worker
while systemctl is-active --quiet quant-worker; do sleep 5; done
sudo journalctl -u quant-worker.service -n 20 --no-pager -o cat   # quant_ingest_done: {...}
sudo systemctl show quant-worker -p ExecMainStatus                 # the exit code
sudo rm /etc/systemd/system/quant-worker.service.d/once.conf
sudo systemctl daemon-reload && sudo systemctl start quant-worker
```

| Subcommand | What it does |
| :--- | :--- |
| `ingest --backfill` | The full export of every Sharadar dataset (SEP, SFP, SF1, DAILY, TICKERS, ACTIONS) into a new lake version. Run it first: a daily ingest with no passed snapshot fails `no_base_version` |
| `ingest --daily` | TICKERS and ACTIONS in full, replacing the base's copy (ACTIONS has no `lastupdated`, and the vendor rejects the filter on it), the rest rows with `lastupdated` on or after the base snapshot's session, merged by key, so vendor corrections land |
| `ingest --tbill <CSV>` | FRED's `DTB3` CSV, the 3-month T-bill spliced before BIL. Copy the file into `/var/lib/quant` first (the only path the sandbox gives the worker) and name it there. Needs no vendor key. CLI-only: a queued `tbill` job is rejected |
| `cycle --kind {post_close,protective,rebalance} --date YYYY-MM-DD [--dry-run]` | One trading cycle for one session, then a one-line JSON summary; see [Run Quant paper trading](#run-quant-paper-trading) |
| `repair-runs [--apply]` | Lists, one JSON line each, the backtest runs a dead job left `running` and the runs whose grid failed, then a count; `--apply` closes them. With `--apply` it takes the advisory lock and exits 75 while the worker holds it - the running worker closes them itself at start and every ten minutes, so this is for a stopped worker |
| `run` (or no subcommand) | The worker loop the unit runs |

An ingest exits `0` when its snapshot passed, `1` when it failed (the row is
written either way), and `78` when `--backfill` or `--daily` runs without
`NASDAQ_DATA_LINK_API_KEY` (nothing fetched, no row). After that the service
queues the daily ingest itself, on weekdays once New York passes
`QUANT_INGEST_AT` (20:00), keyed per day so it is queued once, and retries a
failed one at most three times a day, 30 minutes apart. A failed snapshot fails
its job (`IngestFailed`, naming the snapshot and its blocking codes) after its
`failed` row is written, so a late vendor file is retried while signals stay
blocked. A snapshot is `stale` only when its session is behind the expected
one; bars that arrive before 20:00 do not fail it. The scheduler knows no
holidays, so a holiday's ingest runs and finds nothing new.

**The lake and its disk.** Everything lives under `<QUANT_DATA_DIR>/lake/`:
`parts/<dataset>/<year or all>-<hash>.parquet` (content-addressed, so a new
version shares every unchanged file with its base), `manifests/<snapshot id>.json`
(one per version), `CURRENT` (the newest **passed** version; a failed ingest
never moves it) and `tmp/`. Every write is a temp file and `os.replace`. Each
ingest prunes to the newest five manifests plus `CURRENT` and deletes files no
kept manifest names; downloads go to `<QUANT_DATA_DIR>/downloads/` and are
removed when the ingest ends. Budget a few GB for the full history and a
backfill's downloads.

**Reading a snapshot.** Every ingest writes one `quant.data_snapshots` row, and
the newest row (by `session_date`, then `created_at`) gates trading: while it
is `failed`, the worker holds every `trading_cycle` job (`jobs.signals_blocked`)
and other kinds still run; a later passing ingest releases them.

```sql
SELECT created_at, kind, session_date, status, row_counts, issues, diff
FROM quant.data_snapshots ORDER BY session_date DESC, created_at DESC LIMIT 5;
```

`issues` is a list of `{code, severity, ...}`, at most 50, with a few examples
each. `blocking` ones fail the snapshot: duplicate keys, no price data, a stale
session (not the expected latest session; vendor files are assumed ready by
20:00 ET), a dataset under 95% of its previous row count, more than 2% of held
symbols without a bar, and any fetch, parse or build failure (`fetch_failed`,
`tbill_unreadable`, `build_failed`, `no_base_version`). `warning` ones are
recorded only: gaps for active symbols, an unexplained daily move over 50%,
rows dropped because a ticker did not resolve. `diff` compares the version with
the previous passed snapshot (`previous_snapshot_id`): row-count changes and
the vendor's corrections per dataset. A failed snapshot's lake version is the
base unchanged, so fix the cause and run the ingest again.

**The instrument reference.** After each **passed** snapshot, once `CURRENT`
points at the new version, the ingest refreshes `quant.instruments` - the
listings the API validates tickers against, since it cannot read the lake:
one upsert per SEP or SFP `permaticker`, in batches of 1,000 in one
transaction, never deleting a row and never touching the Alpaca columns. The
log says `quant_instruments_refreshed: <count>`. A refresh that fails is
logged as `quant_instruments_refresh_failed: <exception type>` and recorded as
one `quant.events` row with `kind = 'instruments_refresh_failed'` (its
`payload` holds the snapshot id and the exception type, never the text); it **never
fails the snapshot** - the snapshot stays passed and `CURRENT` stays moved -
but the API keeps validating against the previous listings until a later
passed ingest refreshes them (the Data tab shows the reference's as-of date).
If even the event cannot be written the log says
`quant_instruments_refresh_failure_unrecorded`. A failed snapshot leaves the
table alone.

```sql
SELECT occurred_at, code_version, payload FROM quant.events
WHERE kind = 'instruments_refresh_failed' ORDER BY occurred_at DESC LIMIT 5;
SELECT max(last_price_date), count(*) FROM quant.instruments;
```

**Checking the presets.** A preset is frozen and never edited, but the
reference it is judged against moves, so check the list presets when one is
frozen and after a reference refresh. Run the read-only CLI on the **API host**
with the API's environment (it uses the API's database session and the same
rules as Create, `deployments.check_universe`):

```bash
python -m server.services.quant.preset_check [--preset KEY]... [--template KEY] [--tickers A,B,...]
python -m server.services.quant.preset_check --template trend_ensemble --tickers SPY,IWM,EFA
```

With no option it judges every list preset against every template it fits;
`--preset` (repeatable) and `--template` narrow that. `--tickers` judges a
typed list instead (exclusive with `--preset`), against `--template` or every
template that takes a list. It prints one JSON line per check: `valid`, the
`refusals` and `warnings` (`{ticker, code, rule}`), `rules` giving each rule
family `passed`, `warned` or `refused`, `reference_as_of`, and `derivable` -
the list "Use this preset without the refused tickers" would create, with each
dropped ticker's rule, median dollar volume and sessions - when a preset is
refused over named tickers only and the rest passes. The broker rule reads
`warned` (`alpaca_unchecked`) for every fund the broker has not checked. It
exits `0` when nothing checked is refused, `1` when anything is, and `2` on a
usage error. It writes nothing. A refused preset stays as it is: the owner
either derives a list from it in the wizard or a new preset key is frozen.

**Research jobs.** The loop also runs `backtest` and `sensitivity_grid` jobs
when they are queued; the admin queues them from `/quant.html`
(`POST /api/quant/backtests` and the holdout), one active job per dedupe key. A backtest is pinned to one passed
snapshot (the one it names, else the latest) and reads that snapshot's lake
version, so a backtest pinned to a snapshot whose version has been pruned (only
the newest `KEEP_VERSIONS`, five, are kept) is refused with "the data
snapshot's lake version has been pruned"; so is a version without a
pre-registration or a max-drawdown limit, a second holdout, and a holdout whose
window a run in the family has already seen (fewer than 756 unseen sessions:
"a backtest in this version's family has seen part of the holdout window").
Refusals land
in `jobs.error` as a fixed sentence; everything else goes to the worker log.
Every `single` backtest queues its own `sensitivity_grid`, the lowest-priority
kind and the longest: before each grid point it checks for a higher-priority
job and, if one is waiting, puts its own row back to `queued` and lets it run,
then resumes where it stopped. Finished points are scratch files under
`<QUANT_DATA_DIR>/research/grid/<run id>/` (one `.npy` of daily returns per
configuration), removed when the grid completes. A grid
cut short by a stop is failed at the next start like any orphan and leaves its
directory behind; a grid queued again for the same run resumes from it, and
otherwise it is safe to delete. Count these directories in the disk budget
alongside the lake.

**Broker checks.** The wizard's Universe step queues a `broker_check` job
(`POST /api/quant/tickers/broker-check`, one at a time, at most six an hour by
anyone, else 429 `broker_check_rate_limited`) for funds the broker
has not yet answered for. The worker asks Alpaca's paper API for each symbol's
tradable and fractionable flags - at most 100 symbols, one request at a time
at least 1 s apart, so the trading cycle keeps most of the shared rate
budget; the worker never starts one while a trading cycle runs, and it
claims after monitoring (priority 50) - and records them on `quant.instruments` in one commit. Its client
(`broker.factory.make_assets_client`) can only read an asset and is built
whenever both `QUANT_ALPACA_KEY_ID` and `QUANT_ALPACA_SECRET_KEY` are in the
worker's file, whether `QUANT_PAPER_TRADING_ENABLED` is on or off. Without the
keys the job is refused ("broker_check: the worker has no Alpaca paper
keys ..."); a broker error fails it with "BrokerCheckFailed: the broker did
not answer (<code>); nothing was recorded". Downgrading below revision
`c4d5e6f7a8b0` deletes every `broker_check` job (the recorded flags stay), and
below `d5e6f7a8b9c1` drops `deployments.activation_reason` and every recorded
activation override reason (the `quant.deployment.activated` audit events
keep their copies).

A rule-universe job keeps its wide (sessions x symbols) arrays in scratch files
under `<QUANT_DATA_DIR>/research/scratch/`, each unlinked as soon as it is made,
so its space is freed with the array and at the latest when the job's process
exits: there is nothing to sweep, and `ls` shows nothing. Their pages are page
cache the kernel writes back and reclaims under pressure, which is why
`QUANT_DATA_DIR` must be on a disk, never `tmpfs`. At full width each array is
about 120 MB and a run makes some twenty over its life (an estimate, not a
measured peak), so allow a few GB free on that disk; the space is reserved up
front, so a full disk fails the job cleanly rather than crashing it.

A backtest run left `running` by a job that ended without closing it (killed
past its cap, or the worker stopped under it) is closed `failed` with the job's
own error at the next start, after every job and every ten minutes; a single
run whose grid job failed records `sensitivity = {status: "failed", job_id,
error}` and keeps no verdict; the API reports it as `sensitivity_status`
`failed`.

**Exit codes.** `journalctl -u quant-worker.service -n 60` shows why it stopped;
`systemctl show quant-worker -p ExecMainStatus` gives the code.

| Code | Meaning | Restarted? | What to do |
| :--- | :--- | :--- | :--- |
| `0` | Clean stop (SIGTERM or SIGINT, between jobs) | No | - |
| `78` | Refused to start: a forbidden credential in the environment (named, never its value), a missing or invalid variable, a non-PostgreSQL URL, or a database user that is not `quant_worker`, is a member of another role, holds `SUPERUSER`, `BYPASSRLS`, `CREATEROLE`, `CREATEDB` or `REPLICATION`, or holds `CREATE` on the database or on schema `quant` or `public` | No (`RestartPreventExitStatus=78`) | Fix `worker.env` or the role, then `systemctl start quant-worker` |
| `75` | Another worker holds the advisory lock | Yes, after 30 s | Find the other instance (a second host, a one-shot ingest or cycle still running). The refusal also raises a P1 `quant.alerts` row |
| `69` | The lock's connection was lost while running | Yes, after 30 s | Usually a database restart or a network blip; look at the database if it repeats |

**One worker at a time.** At start the worker takes `pg_try_advisory_lock` on
`ADVISORY_LOCK_KEY` on a dedicated connection and holds it for its lifetime.
PostgreSQL releases it the moment that connection dies, which is why the
worker re-checks it before every claim and exits 69 when it is gone.

**Orphaned jobs.** SIGTERM stops the worker between jobs; the job in flight
runs to its end within `TimeoutStopSec=300`. A job still `running` when the
unit kills it, or when the host dies, is failed with "abandoned: the worker
stopped while this job was running" at the next start, which is safe because
the lock means no other worker can be running it. Failing it frees its dedupe
key, so the scheduler may queue it again under its own retry rules. A start that
finds the last heartbeat not `stopped`, or jobs left running, raises
`worker:restart` (P2) naming the previous worker, its last beat and phase, and
the abandoned job ids, plus a `worker:job_failed` for each abandoned job.

**Upgrades.** Where the unit is installed, a deploy restarts the worker with
`--no-block` (it stops between jobs, so a running backfill can hold the stop for
up to `TimeoutStopSec`; a job cut short is failed on the next start) and the
health step warns, without rolling back, if it will not stay up. Re-render the
unit only when the template changes. Once paper trading is armed, respect the
deploy freeze in [Run Quant paper trading](#run-quant-paper-trading).

### Run Quant paper trading

The worker's trading cycle ([ADR-035](ADR.md); `server/quant_worker/cycle/`)
runs every deployment the admin has put in `shadow` or `paper`. Shadow needs
nothing here: a shadow book is the backtest re-run over the same sessions and
never touches the broker. **Paper** trades the Alpaca paper account and nothing
else - the broker host is a code enum holding only `paper-api.alpaca.markets` -
and stays off until every step below is done. Live trading does not exist.

**1. The keys.** Create a **paper** key pair in Alpaca's dashboard and add it,
with the worker's flag, to `/etc/quant-worker/worker.env` (root-owned `0600`,
step 2 of [Set up the Quant worker](#set-up-the-quant-worker)). Never put them
in the API's environment file or the database:

```dotenv
QUANT_ALPACA_KEY_ID=<paper key id>
QUANT_ALPACA_SECRET_KEY=<paper secret>
QUANT_PAPER_TRADING_ENABLED=true
```

Set the env ceilings too (`QUANT_MAX_ORDER_NOTIONAL`, `QUANT_MAX_DAILY_NOTIONAL`,
`QUANT_MAX_GROSS`; `docs/CONFIGURATION.md`): they bind under whatever the page
allows. With the worker's flag off or either key unset the worker never builds
a trading broker client; a paper deployment is then skipped each cycle with one P2
(`worker:paper_disabled`). The keys alone (flag off) still serve the read-only
[broker checks](#set-up-the-quant-worker), which can place no order.

**2. Arm paper.** Both flags are needed (CB12): `QUANT_PAPER_TRADING_ENABLED=true`
in the worker's file (step 1) **and** in the API's environment (restart
`fastapi.service`), which lets `POST /quant/deployments/{id}/activate` move a
deployment to `paper`. Activation spends a step-up and refuses until the
readiness list is empty (`docs/API.md`). Write it as `true`: in both files
`1`, `yes` and `on` read as off. The API's `quant-arming` task also
publishes `QUANT_ENABLED and QUANT_PAPER_TRADING_ENABLED` to
`quant.controls.api_paper_armed`, with a fresh `api_armed_at`, at start-up and
every 60 s while it runs. The arming is a lease: the worker counts the API as
armed only while that column is true and `api_armed_at` is at most five minutes
behind its own clock and at most 60 s ahead of it (`API_ARMING_LEASE`,
`API_ARMING_SKEW`), and builds no broker otherwise - it is false until the API on
this code has started once, and a paper deployment is then skipped each cycle
with one P2 (`worker:paper_disarmed_by_api`, which says so when the lease lapsed). If
a write fails the API retries after 5, 15 and 30 s, then every 60 s, never
giving up (`quant_arming_publish_failed`), and logs `quant_arming_lease_lapsed`
at error once the failures outlast the five-minute lease.

**Disarming.** To stop paper trading from the API side, set
`QUANT_PAPER_TRADING_ENABLED` (or `QUANT_ENABLED`) off in the API's environment
and restart `fastapi.service` - every API process: each one publishes, so a
second process still running on the old environment keeps the lease fresh. The worker re-checks the arming before every
order, so a batch already sending stops at its next order (`events` row
`paper_disarmed` listing the unsent orders) and the next cycle sends nothing.
A `controls` row that vanishes mid-batch stops it too, as `controls_missing`
(P1).
Turning the worker's own flag off needs a worker restart instead. **Stopping**
every API process, or the API failing to write, also disarms: the lease lapses within
five minutes and the worker sends nothing more; a quick restart does not
disarm. The `worker:paper_disarmed_by_api` alert is emailed by the API's alert
watcher, so with the API down it goes out once the API is back. To stop sooner
with the API down, engage the kill switch directly in `quant.controls` to stop
new buys (sells and protective exits still go), or stop `quant-worker.service`
to send nothing at all. A paper deployment trades
`exposure × state.ramp.fraction`, starting at 25% and rising 25 points per
completed month whose tracking error stays in band.

**3. The first rebalance after an activation is a dry run - always.** The
worker enforces it, not this runbook: while no `cycle_dry_run` event from a
rebalance that reached the broker is newer than the latest `activated_at` in
the paper book, the rebalance runs as a dry run whatever its payload asked
(an `events` row `cycle_dry_run_forced` says so), so after each activation
real paper orders start at the *second* rebalance. Protective and intraday
exits are never forced dry: they only reduce risk, and a new deployment holds
nothing before its first real rebalance. A dry run reads
the real paper account - clock, positions, prices - and sends nothing: the
would-be orders, crosses and cancels go into one `quant.events` row
(`kind = 'cycle_dry_run'`) and nothing is journalled. Inspect that row before
the next session's rebalance; to stop trading from starting, pause the
deployment or engage the kill switch. To see a dry run sooner than the
scheduled one, run it as a one-shot. It takes the service's advisory lock, so
stop the service first and run it in the unit's sandbox, as for the ingest:

```bash
sudo systemctl stop quant-worker
sudo tee /etc/systemd/system/quant-worker.service.d/once.conf >/dev/null <<'EOF'
[Service]
Restart=no
ExecStart=
ExecStart=/home/<user>/fastapi/.venv/bin/python -m server.quant_worker cycle --kind rebalance --date <YYYY-MM-DD> --dry-run
EOF
sudo systemctl daemon-reload && sudo systemctl start quant-worker
while systemctl is-active --quiet quant-worker; do sleep 5; done
sudo journalctl -u quant-worker.service -n 20 --no-pager -o cat   # the cycle's one-line JSON summary
sudo systemctl show quant-worker -p ExecMainStatus                 # 0 ran (even if a gate stopped it), 2 refused payload, 1 crash
sudo rm /etc/systemd/system/quant-worker.service.d/once.conf
sudo systemctl daemon-reload && sudo systemctl start quant-worker
```

A rebalance needs the previous session's snapshot to have passed; a
`post_close` needs that session's own. A gate that stops the cycle writes an
`events` row `cycle_stopped` naming the step and the reason:

```sql
SELECT occurred_at, kind, payload FROM quant.events
WHERE kind IN ('cycle_dry_run', 'cycle_stopped') ORDER BY occurred_at DESC LIMIT 5;
```

**The schedule** (New York time; open and close from the broker's clock when
one exists, so half-days are right, else 09:30 / 16:00 on the NYSE calendar).
Nothing is planned while no deployment is running, and a slot the worker
missed while down is skipped, never replayed late:

| Cycle | When | Retries |
| :--- | :--- | :--- |
| `protective` | open + 10 min: the stops queued at the last close, as marketable limits 2% through a price confirmed on two polls | 3, 10 min apart |
| `intraday:HHMM` | every 2 min from open + 12 to close − 17 min, only while a paper deployment has `stop_check = 'intraday'` | none (the next slot supersedes it) |
| `rebalance` | close − 15 min: targets, the risk layer, one netted `day` limit order per symbol inside a ±5% collar | none: a failed rebalance skips the day |
| `post_close` | once that session's daily snapshot has passed: fills, reconciliation, NAVs, the shadow re-run, close-based stops, the account triggers | 3, 10 min apart |
| `monitoring` | once the month's last `post_close` has succeeded: A7's kill statistics, then a pause, a halve proposal, a stop request or the ramp's step | - |

**Deploy freeze.** While paper trading is armed, do not deploy between 15:30
and 16:15 New York time: the rebalance runs at close − 15 min. Nothing enforces
this; it is the operator's rule. Every cycle stamps its `code_version` on the
`events` rows it writes.

**The kill switch.** `/quant.html`'s Overview, or `POST /api/quant/kill-switch`.
Engaging is free and never needs step-up; releasing does. Engaged, every cycle
drops new buys and internal crosses, cancels open buy orders, and still sends
sells and protective exits. The worker re-reads the switch before every order,
so one engaged mid-batch holds back the batch's remaining buys (one
`kill_switch` blocked risk event) and, as soon as it sees the switch, cancels
every open buy at the broker - even when only sells are left to send; an
order-sending cycle that stops early at any step still cancels open buys. That
cancel needs only the worker's flag and keys, not the API's arming. The worker engages it on its own (intraday −7%, a
−25% drawdown, a cash gap over 0.5% of equity) but never releases it, and
**nothing ever liquidates automatically** - the switch included.

**If the app is down.** Every order is a `day` order, so nothing outlives the
session. To flatten by hand, stop the worker (`sudo systemctl stop
quant-worker`, so no cycle runs meanwhile) and close the positions from
Alpaca's own paper dashboard. The next `post_close` will find the ledger and
the broker disagreeing, pause the deployments holding the closed symbols
(`reconciliation_mismatch`), freeze those symbols and raise a P1; stop or
re-shadow those deployments on the page before trading again. Every other
deployment still gets that session's NAV row, stops and pause triggers (an
`events` row `partial_update` names the ones left out); no account row and no
re-allocation proposal is written for the session, and the cycle still stops
at `reconcile`.

**Alerts.** The worker writes `quant.alerts`; the API's `quant-alert-watcher`
(running while `QUANT_ENABLED`) emails them to `ADMIN_EMAIL`. Acknowledge them
on the page's Alerts tab:

| Severity | Mail | Means |
| :--- | :--- | :--- |
| **P1** | At once, then every 30 min until acknowledged | Act now: the kill switch engaged, an order whose outcome is unknown (symbol frozen), an unexplained ledger mismatch or unknown corporate action, a broker auth failure (all trading halted), the worker's heartbeat over 2 min old in market hours (`api:heartbeat`, raised by the API), a second worker, a monitoring `stop` request, a failed snapshot while a deployment is in the paper book, a failed trading cycle |
| **P2** | Once per incident | Look today: stale data, a rejected or frozen symbol, a broker error streak or 429, a paused deployment, paper disabled while a paper deployment exists, a spin-off or cash merger booked, a monitoring `pause` or `review`, a failed snapshot otherwise, a worker restart that abandoned work, any other failed job, a refused trading cycle, the heartbeat over 10 min old outside market hours (`api:heartbeat_gap`, raised by the API) |
| **P3** | One digest after 18:00 New York, only on a day with something to report | For the record: the account's equity, day return and drawdown, the day's orders and fills, open allocation proposals, and the P3 alerts (a split applied, a partial fill, a refused job other than a trading cycle) |

The worker's own incidents, raised best effort (a write that fails is logged,
and the job's outcome stands):

| Key | Severity | Raised when |
| :--- | :--- | :--- |
| `worker:snapshot:<kind>` | P1 while a deployment is in the paper book, else P2 | A snapshot did not pass, from the ingest job or the CLI; names the session and the blocking codes. An ingest that failed because its snapshot failed raises only this |
| `worker:restart` | P2 | A start found the last beat not `stopped` or jobs left running; names the previous worker, its last beat and phase, and the abandoned job ids |
| `worker:job_failed:<kind>[:<deployment id>]` | P1 for `trading_cycle`, else P2 | A job failed, with its stored error; abandoned jobs raise it at start |
| `worker:job_refused:<kind>[:<deployment id>]` | P2 for `trading_cycle` (that day's cycle did not run), else P3 | A job was refused (`JobRejected`: its payload was not runnable) |

An open incident keeps the severity and title it opened with; a repeat bumps
its count and detail. Nothing acknowledges an alert but the admin.

A mail never carries an alert's `detail`, a key or the account number; the
page has the detail.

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
  --python-version 3.11 --generate-hashes -o server/requirements.txt
uv pip compile server/requirements-dev.in --universal \
  --python-version 3.11 --generate-hashes -o server/requirements-dev.txt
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
