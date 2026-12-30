# Architecture

How `rjWebApp` is put together: the runtime topology, the repository map, what
happens to a request, and how data moves between the tiers.

- [System overview](#system-overview)
- [Runtime topology](#runtime-topology)
- [Repository map](#repository-map)
- [Backend request lifecycle](#backend-request-lifecycle)
- [Frontend boot sequence](#frontend-boot-sequence)
- [Data flows](#data-flows)
- [Cross-cutting conventions](#cross-cutting-conventions)
- [Known constraints](#known-constraints)

---

## System overview

Two independently deployable tiers, plus three external dependencies.

```
                    ┌─────────────────────────────────────────┐
                    │  Browser                                │
                    │  ┌───────────────────────────────────┐  │
                    │  │ dist/ (built from frontend/)      │  │
                    │  │  index.html · CSS · ES modules    │  │
                    │  │  service worker · PWA manifest    │  │
                    │  └───────────────────────────────────┘  │
                    └───────┬───────────────┬─────────────────┘
                            │               │
              fetch / SSE   │               │  POST (contact form)
                            ▼               ▼
       ┌────────────────────────────┐   ┌──────────────────┐
       │  Apache (EC2)              │   │  formsubmit.co   │
       │  /var/www/html  ← static   │   └──────────────────┘
       │  /api/*         → proxy    │
       └───────────┬────────────────┘
                   ▼
       ┌────────────────────────────┐
       │  Uvicorn + FastAPI         │
       │  (systemd: fastapi.service)│
       │   middleware → routers     │
       │   → controllers/services   │
       │  + background tasks:       │
       │    kafka-consumer          │
       │    batch-flusher           │
       │    pg-fanout               │
       │    account-purger          │
       │    contact-retention       │
       │    hunter-mail-sync        │
       │    hunter-retention        │
       │    hunter-discovery        │
       │    hunter-autopilot (opt.) │
       │    hunter-broker (opt.)    │
       │    quant-arming            │
       │    quant-alert-watcher     │
       │      (opt.)                │
       └──┬──────────┬──────────┬───┘
          │          │          │
          ▼          ▼          ▼
   ┌────────────┐ ┌────────┐ ┌─────────────────────┐
   │ PostgreSQL │ │ Amazon │ │ SMTP relay          │
   │            │ │Bedrock │ │ api.pwnedpasswords  │
   │            │ │        │ │ (optional Kafka)    │
   └────────────┘ └────────┘ └─────────────────────┘
```

**Frontend** — static hosting capable. No server-side rendering, no build-time
configuration, no framework. Section routing is hash-based and entirely
client-side; the service worker provides the offline shell.

**Backend** — a single ASGI process (`server.main:app`). Stateless apart from
three in-memory structures that are deliberately per-process: the rate limiter's
sliding windows, the SSE listener registry, and the ingest write buffer.

**Hunter's browser worker** — an optional second backend process,
`hunter-worker.service`, that drives headless Chromium through employer-hosted
application forms. It shares no code path with the API's secrets: it connects to
PostgreSQL as its own least-privilege role (`hunter_worker`) and asks the API's
`hunter-broker` task, over a Unix socket, for each secret one lease at a time.
Off by default (`HUNTER_WORKER_ENABLED`); with it off, approving an application
ends in `awaiting_submission` and the user submits. See
[data flow 7](#7-hunter-scheduled-submission-and-discovery).

**Quant's worker** — an optional third backend process,
`quant-worker.service` (ADR-035), that owns Quant's numerics (Polars, DuckDB,
NumPy), its market data and every vendor call, and it drives the Alpaca
**paper** broker. It shares no code path with the API: it never imports
`server.config.settings` or boto3, exits 78 if an API secret reaches its
environment, and connects as its own least-privilege role (`quant_worker`),
which holds `USAGE` on the `quant` schema alone. The API and the worker meet
only in `quant`, and each side owns what it writes: the **API writes** the
deployments, their immutable `deployment_versions` and the research `jobs`
(admin actions on `/api/quant`), which the **worker reads**; the **worker
writes** `quant.instruments` (refreshed from each passed snapshot), runs,
snapshots, `worker_heartbeats`, `alerts` and the paper ledgers (orders, fills,
sub-ledgers, NAVs, risk events), which the **API reads** - ticker
validation runs against `instruments` because the API never reads the lake.
The worker drains `quant.jobs` (claimed `FOR UPDATE SKIP LOCKED` by priority);
alerts are for the API to email. Market data is not in PostgreSQL: Sharadar's point-in-time datasets
are a versioned Parquet lake under `QUANT_DATA_DIR` that only the worker reads,
gated by one validated `data_snapshots` row per ingest. On that lake it runs
the research jobs: a `backtest` (pinned to one passed snapshot, refused without
a pre-registration, the last 756 sessions hidden until the version's one-time
holdout) writes `backtest_runs` and `holdout_runs`, and the `sensitivity_grid`
that follows every single run goes at the lowest priority and yields to any
higher-priority job. Its scheduler also plans the **trading cycle** on each
session - `protective` at open + 10 min, `rebalance` at close − 15 min,
`post_close` once the day's snapshot has passed, and `intraday` stop checks
every 2 min only while a paper deployment asks for them - and a monthly
`monitoring` job that writes A7's kill statistics. A cycle runs nine steps in
order (ingest, targets, risk, net, pre-trade, submit, allocate, reconcile,
update) and stops at the first failed gate: every deployment sizes its own
intents, the worker nets them into one order per symbol, journals each order
before it submits it, splits fills back into per-deployment sub-ledgers, and
reconciles those sub-ledgers against the broker account. Shadow deployments
never touch the broker; their book is the backtest re-run over the same days.
The broker client is built only when `QUANT_PAPER_TRADING_ENABLED` is on in
the worker's environment, both paper keys are set and the API has published
its own arming to `quant.controls.api_paper_armed` (written at API
start-up and every 60 s, honoured as a five-minute lease; re-read with the kill
switch before every order), and its host is an enum
whose one member is `paper-api.alpaca.markets`. The one exception is the
`broker_check` job's read-only client (asset lookups only, no account or
order call), built whenever both paper keys are set. A PostgreSQL advisory lock
keeps it to one instance; its only egress is `data.nasdaq.com`, its bulk-export S3 host (`aws-gis-link-pro-us-east-1-datahub.s3.amazonaws.com`), and that paper
host. It holds no SMTP credential: the API's `quant-alert-watcher` emails the
alerts it raises. The admin drives it from `/quant/`
(`apps/quant/`, [ADR-038](ADR.md)), a React app over the `/api/quant` router - the admin's, with research
access for a superuser granted Quant and every trading control admin-only
(ADR-037) - which answers
404 while `QUANT_ENABLED` is off.

**Degradation** — every backend call is wrapped so that a failure is logged and
swallowed. With the API down, the portfolio still renders, the terminal still
works, and only the activity dashboard, chat and account UI go quiet.

---

## Runtime topology

| Concern | Production | Local development |
| :--- | :--- | :--- |
| Static assets | Apache serving `/var/www/html` (rsynced `dist/`) | `python -m http.server 8080 --directory frontend` |
| API | Uvicorn under `systemd` (`fastapi.service`), fronted by Apache | `uvicorn server.main:app --reload` on `:8000` |
| API base seen by the browser | `https://rjasti.com/api` | `http://localhost:8000` |
| Database | PostgreSQL | PostgreSQL (SQLite in tests only) |
| Kafka | Optional; absent by default | Absent |
| Hunter browser worker | Optional `hunter-worker.service` under `systemd`, its own user and database role | Absent by default |
| Quant worker | Optional `quant-worker.service` under `systemd`, its own user, database role and data directory (`/var/lib/quant`) | Absent by default; `python -m server.quant_worker` with a `QUANT_DATABASE_URL` |

### Dual-prefix router mounting

`server/main.py` mounts every router **twice** — once at `/api` and once at the
root — because whether Apache strips the `/api` prefix before proxying decides
which copy actually serves production. Dropping either without knowing would be
an outage, so both stay. The root copy is registered with
`include_in_schema=False` so `/openapi.json` advertises each endpoint once and
FastAPI does not warn about duplicate operation ids.

The deploy's smoke test probes `GET /api/health` specifically, to prove prefix
routing still works.

### Background workers

Started in the FastAPI `lifespan` context unless `TESTING=true`:

| Task | Function | Role |
| :--- | :--- | :--- |
| `kafka-consumer` | `kafka_stream.run_kafka_consumer` | Consume the activity topic; falls back to the mock generator when no broker is configured |
| `batch-flusher` | `kafka_stream.periodic_flusher` | Drain the write buffer on a timer and prune expired SSE replay rings |
| `pg-fanout` | `kafka_stream.run_pg_fanout` | Hold a `LISTEN` connection for cross-instance SSE relay (no-op unless `ENABLE_PG_FANOUT=true`) |
| `account-purger` | `auth_service.run_account_purger` | Delete accounts soft-deleted more than 30 days ago, at start and every 24 hours |
| `contact-retention` | `contact_service.run_contact_retention` | Delete stored contact messages (`contact_messages`) 365 days after they arrived, at start and every 24 hours |
| `hunter-mail-sync` | `mail_sync.run_mail_sync` | Poll connected mailboxes (Gmail, IMAP, Microsoft Graph) and the SES queue every `HUNTER_MAIL_SYNC_INTERVAL_SECONDS` (300) |
| `hunter-retention` | `retention.run_retention` | Null mail excerpts and delete spent codes and retired secrets every `HUNTER_RETENTION_INTERVAL_SECONDS` (3600) |
| `hunter-discovery` | `discovery.run_discovery` | Poll the shared job boards that saved searches name every `HUNTER_DISCOVERY_INTERVAL_SECONDS` (300), then run the paid keyword search (JSearch, off unless `HUNTER_JOB_SEARCH_API_KEY` and `HUNTER_JOB_SEARCH_CALLS_PER_DAY` are set), the employer match (behind `HUNTER_EMPLOYER_MATCH_ENABLED`) and the LinkedIn enrichment sweep in the same pass; has no switch of its own |
| `hunter-autopilot` | `autopilot.run_autopilot` | One pass every `HUNTER_AUTOPILOT_INTERVAL_SECONDS` (30): reap expired leases and stale Workday verifications; pause on anomalies; fail closed on a sign-in whose result went unreported for 15 minutes (`unreported_login_sweep`); tailor, auto-approve and schedule within pace; promote verified Workday applications (a row already clicked goes to `awaiting_submission`, never a second run); apply exact portal status suggestions. **Started only when `HUNTER_WORKER_ENABLED` is true** |
| `hunter-broker` | `broker.serve` | Serve the secrets broker on the Unix socket the worker connects to; **started only when `HUNTER_BROKER_SOCKET` is set** |
| `quant-arming` | `quant.limits.run_arming_publisher` | At start-up and every 60 s, dark or not: write `quant.controls.api_paper_armed = QUANT_ENABLED and QUANT_PAPER_TRADING_ENABLED` and a fresh `api_armed_at`, the API's half of the paper-trading gate (a five-minute lease to the worker), retrying a failed write after 5, 15, 30 s and then every 60 s, never giving up |
| `quant-alert-watcher` | `quant.alerts.run_alert_watcher` | Every 60 s: raise the `api:heartbeat` P1 when the Quant worker's heartbeat is over 2 minutes old during market hours, or the `api:heartbeat_gap` P2 when outside them the newest beat is over 10 minutes old (a clean stop included; a worker that never beat is left to the P1), then email the owner the worker's alerts through `send_quant_alert` (P1 at once and every 30 minutes until acknowledged, P2 once, one P3 digest a New York evening); **started only when `QUANT_ENABLED` is true** |

On shutdown all of them are cancelled, the remaining buffer is flushed, in-flight
fire-and-forget tasks are awaited, and the SQLAlchemy engine is disposed. The
browser worker is not one of these tasks: it is its own process, and the API
never starts or stops it. Neither is the Quant worker.

---

## Repository map

### `frontend/` — the static tier

| Path | Role |
| :--- | :--- |
| `index.html` | The whole page. Meta CSP (with three `sha256-` pinned inline scripts), JSON-LD structured data, and eight sections: `home`, `about`, `resume`, `hobbies`, `apps`, `activity`, `contact`, `ai` |
| `styles.css` | Global stylesheet, ~11k lines across 25 `#region` blocks. `grep -n '#region' frontend/styles.css` gives a live map |
| `activity.css`, `chat.css` | The Activity section; the chat window and AI page. Linked `disabled`; `js/main.js` switches them on |
| `auth-modal.css` | Account modal, password meter, 2FA and session UI. Linked `disabled`; `js/auth-loader.js` switches it on |
| `fonts.css`, `fonts/` | **Generated** by `scripts/vendor_fonts.py` — subset Geist (the portfolio), Plus Jakarta Sans (the app shelf) and Font Awesome |
| `sw.js` | Service worker: precache install, network-first for documents, stale-while-revalidate for hashed assets, API responses never cached |
| `manifest.json` | PWA metadata (`standalone`, dark splash background, amber `theme_color`, two icons) |
| `.htaccess` | Apache canonical-URL rewrites (extensionless paths, apex host), compression, cache headers (immutable for hashed assets), security headers |
| `js/` | ES modules; see [`JAVASCRIPT.md`](JAVASCRIPT.md) |
| `js/arcade/` | The `/arcade` page's own modules — a shell, a loop/canvas helper, input binders, storage, a Web Audio synth and six games. Built as a separate esbuild entry point; shares nothing with the SPA |
| `js/json/`, `js/diff/` | The two developer utilities' own modules — the `/json` workbench (a tolerant JSON parser and repair engine, an eval-free JSONPath engine, a lazy tree renderer, and YAML/CSV/TypeScript converters) and the `/diff` checker. Each is a separate esbuild entry point and shares nothing with the SPA |
| `js/terminal/` | The command prompt, split into data (`registry`), DOM builders (`output`), `history`, `keymap`, `palette` and the `index` that owns all wiring |
| `vendor/` | DOMPurify + marked, copied verbatim from the npm packages pinned in `package.json` |
| `tests/` | Node test runner + jsdom suites (excluded from `dist/`) |
| `worldcup.html` | Standalone side project, unrelated to the portfolio SPA, served at `/worldcup` (retired — the SPA links to it only from its **Apps** section) |
| `arcade.html` + `arcade.css` | Standalone games page served at `/arcade` — 2048, Tetris, Flapper, Stack, Snake and Breaker, each addressable by fragment (`/arcade#snake`). Reached from the SPA's **Apps** section, which links out to it in a new tab. Unlike the two predictors it keeps the SPA's no-third-party rule: it links the site's own self-hosted `fonts.css` — for the body face and for the wordmark's own subset — and draws its icons as inline SVG, and its own CSP is `script-src 'self'` with no inline script to hash |
| `ucl.html` | Standalone side project, unrelated to the portfolio SPA — the 2026/27 Champions League bracket predictor, served at `/ucl`. Reached from the SPA's **Apps** section, which links out to it in a new tab rather than routing to it |
| `json.html` + `json.css`, `diff.html` + `diff.css` | The two developer utilities left here, served at `/json` and `/diff` and reached from the **Apps** section. `/cron` and `/crypto` are React pages in `apps/shelf/`. Both keep the SPA's no-third-party rule and carry their own CSP with no inline script to hash, and ship `connect-src 'none'` and no `'unsafe-eval'` — for `/json` that is what its query engine's hand-written expression evaluator exists to satisfy, and for `/diff` it is the whole proposition: people compare production configs and proprietary source, and nothing they paste can leave the tab |

### `apps/quant/` — the Quant frontend (ADR-038)

Independent React 19, TypeScript (strict), and Vite 6 frontend with its own
`package.json`/`package-lock.json`, Tailwind CSS v4 `--q-*` tokens (dark-default
plus an independent light toggle under `localStorage["quant_theme"]`),
self-hosted Barlow and Barlow Semi Condensed fonts, strict CSP
(`script-src 'self'`, `style-src 'self'`, `object-src 'none'`, `form-action
'none'`, zero inline scripts), `noindex, nofollow`, and zero cross-product
imports with `frontend/`. All four PRs (PR 1–PR 4) are complete:
`.github/workflows/deploy.yml` builds `apps/quant/` and stages `apps/quant/dist/` into
`release/dist/quant/` (served at `/quant/`), `frontend/sw.js` bypasses `/quant`,
`/quant/*`, and `/quant.html`, and legacy `frontend/quant.*` has been removed.
See [`QUANT_FRONTEND.md`](QUANT_FRONTEND.md) and
[`QUANT_DESIGN.md`](QUANT_DESIGN.md).

| Path | Role |
| :--- | :--- |
| `index.html`, `public/` | Quant HTML entry (strict CSP, `noindex`), `quant-prepaint.js` (first-paint theme sync), and Apache SPA fallback `.htaccess` |
| `src/` | `api/` (typed client, error mapping, `queries.ts` + lazy `ops-queries.ts`, job tracker), `auth/` (native Password + 2FA login, `localStorage` SSO/Web Locks token refresh, ADR-035/037 AccessGate, admin-only Step-Up modal), `components/ui/` (Radix-backed primitives and the signals), `components/quant/` (strategy board, schema-driven settings forms, ticker picker, limits/risk panels, write-once pre-registration, 78/78 B2 diagnostics view), `components/charts/` (lazy tree-shaken ECharts Canvas suite with PNG export & `<details>` tables), `layout/` (`AppShell`, `CommandPalette`, nav), `lib/` (theme, formatters, `pipeline` for the five steps, `params-schema`, `analytics`, `portfolio-limits`, plain words for server keys, CSP-safe style-singleton shim), `pages/` (Login, Overview, Strategies, one strategy, 4-step New strategy, Backtests, 5-tab Report, Compare, Paper book, Limits, Data, Alerts), `styles/` (`tokens.css`, `global.css`), and `test/` (16 Vitest + `vitest-axe` suites) |
| `e2e/` | 5 Playwright Chromium end-to-end specs against `vite preview` |
| `scripts/` | `check-budget.mjs` (`<= 120 KiB` gzip initial JS, `<= 25 KiB` gzip CSS, lazy ECharts) and `check-boundaries.mjs` (cross-product import, token, legacy-file, unsafe-sink, CSP, and ADR-016 egress checks) |

### `apps/portfolio/` — the React Portfolio (ADR-039)

The React version of the SPA: React 19, strict TypeScript, Vite 6, its own
lockfile and tests. CI builds it; production does not serve it yet. The build
prerenders the page and React hydrates it. Until the cutover it reads the live
stylesheets, fonts, images and `.htaccess` from `frontend/`, through the `@site`
alias and links in `public/`. The owner dropped that cutover on 2026-12-23. See its
[README](../apps/portfolio/README.md) and [`MIGRATION.md`](MIGRATION.md).

### `apps/hunter/` — the new Hunter (ADR-039)

Hunter redesigned in React, for `/hunter/`: React 19, React Router, TanStack Query,
Tailwind CSS v4, its own lockfile and tests. It calls the same API and keeps the same
session. CI builds it, and the deploy stages `apps/hunter/dist/` (without `.vite/`)
into `release/dist/hunter/`, served at `/hunter/`. `frontend/sw.js` bypasses `/hunter`,
`/hunter/*` and `/hunter.html`, as it does Quant's. `frontend/` ships no Hunter page;
the old address `/hunter.html` 301s to `/hunter/`.

| Path | What it is |
| :--- | :--- |
| `src/app/` | Who gets in, the frame around the pages, addresses, theme, notices and questions |
| `src/api/`, `src/domain/` | Requests and their error sentences; labels, filters and rules without React |
| `src/ui/`, `src/pages/` | The parts pages are built from; one folder per page, loaded when first opened |
| `scripts/` | The size budget and the boundary check |

See its [README](../apps/hunter/README.md).

### `apps/admin/` — the new Admin (ADR-039)

The admin page redesigned in React, for `/admin/`: the same stack as `apps/hunter/`
with one self-hosted font, the site's variable latin Geist, its own lockfile and tests, and
the site's own look (ADR-040) with its own tokens and charts drawn in the page. It has
the old page's tabs for the same permissions, each at its own address
(`/admin/overview`, `/admin/visitors`, …), and leads the old page's `admin.html#tab`
addresses to it. CI builds it, and the deploy stages `apps/admin/dist/` (without `.vite/`)
into `release/dist/admin/`, served at `/admin/`. `frontend/sw.js` bypasses `/admin`,
`/admin/*` and `/admin.html`. `frontend/` ships no Admin page; the old address
`/admin.html` 301s to `/admin`, which Apache slashes to `/admin/`. The SPA keeps
`admin-overview.js`, `admin-ui.js`, `date-range-picker.js` and `admin.css` for its App
activity tab.
Every tab is built: Overview, Visitors, Users, Inbox, Theme and Logs
([`MIGRATION.md`](MIGRATION.md#admin-progress)).

| Path | What it is |
| :--- | :--- |
| `src/app/` | Who gets in, the frame and its tabs, addresses, the window Overview and Visitors share, theme, notices and questions |
| `src/api/`, `src/domain/` | Requests and their error sentences; permissions, labels, formats and rules without React |
| `src/ui/`, `src/tabs/` | The parts tabs are built from, charts included; one folder per tab, loaded when first opened |
| `src/styles/` | The colour tokens, light and dark, and their Tailwind names |
| `scripts/` | The size budget (first load: 360 KiB of JS, 40 KiB of CSS, 2 KiB of HTML, 40 KiB of fonts; each tab 40 KiB more at most) and the boundary check |

See its [README](../apps/admin/README.md).

### `apps/shelf/` — the redesigned apps (ADR-041)

The Apps section's pages rebuilt in React, one release at a time: `/cron` and `/crypto`
so far, with React 19, strict TypeScript and Vite 6, its own lockfile and tests. Each page
is prerendered and React hydrates it. Its policy is `connect-src 'none'`, with no inline
script and no `style` attribute. CI builds it, and the deploy copies `apps/shelf/dist/`
into `release/dist/` itself, so each page keeps its address; a file name both builds hold
stops the release. Its other files are under `/shelf/`, but for the worker that runs a
pattern, `/cron-search.worker-<hash>.js`. Each page registers its own offline worker,
`/shelf-sw.js`, with its own address as scope; `frontend/sw.js` bypasses all of these.

| Path | What it is |
| :--- | :--- |
| `cron.html`, `crypto.html` | Each page's entry, metadata and policy |
| `src/engines/` | What computes: cron, regular expressions, digests, tokens, time. No React |
| `src/apps/<app>/`, `src/shell/` | One folder per page; the frame both share |
| `src/prerender.tsx`, `src/worker/` | The build's first-visit HTML; the offline worker |
| `scripts/` | The size budget, the boundary check and the build's last step |

See its [README](../apps/shelf/README.md).

### `shared/` — code the applications must agree on (ADR-039)

Framework-free TypeScript with no dependencies: `api-client/` (the API address,
readable errors), `auth/` (token storage, refresh under the `rj-auth-refresh`
lock, the `/auth/*` calls, permissions), `types/` and `utils/`. It is the first
piece of the [four-application migration](MIGRATION.md). No page in production
uses it yet: `frontend/` and `apps/quant/` keep their own clients, and
`shared/tests/` checks that all three use the same keys and lock name.

### `server/` — the API tier

Layered: **routes → controllers/services → models → database**. Routers hold no
logic; controllers own HTTP-shaped work for sessions/events/system; services own
domain logic for auth, Bedrock, chat history, ingest, breach checks and email.

| Package | Contents |
| :--- | :--- |
| `main.py` | App construction, middleware stack, lifespan, dual-prefix router mounting |
| `config/` | `env.py` (side-effect-free readers), `settings.py` (validated configuration), `bedrock.py` (tuned boto3 clients + the concurrency semaphore) |
| `db/` | `database.py` (async engine, `async_sessionmaker`, declarative `Base`, `get_db` dependency), `schemas.py` (the Postgres schemas Alembic compares), `types.py` (the shared `JSONType`), `worker_grants.py` and `quant_worker_grants.py` (the `hunter_worker` and `quant_worker` roles' grant matrices, standard library only) |
| `models/` | `User`, `UserSession`, `UserActivityEvent`, `RefreshToken`, `PasswordHistory`, `AIConversation`, `OneTimeToken`, `hunter/`: Hunter's models, every table in the `hunter` schema, and `models/quant/`: Quant's 28, every table in the `quant` schema |
| `schemas/` | Pydantic v2 request/response models with the size and vocabulary ceilings |
| `routes/` | `auth_routes`, `chat_routes`, `session_routes`, `event_routes`, `system_routes`, and Hunter's four: `hunter_routes`, `hunter_automation_routes`, `hunter_discovery_routes`, `hunter_export_routes`, and Quant's `quant_routes` (admin-only, 404 while `QUANT_ENABLED` is off) |
| `controllers/` | `session_controller`, `event_controller` (including the SSE endpoint), `system_controller` |
| `services/` | `auth_service`, `bedrock_service`, `chat_history_service`, `kafka_stream`, `hibp_service`, `notification_service`, and `hunter/`: the job-application copilot, its scheduler (`leases`, `autopilot`, `pace`), the secrets broker (`broker`, `broker_protocol`) and the discovery loop; and `services/quant/`: the admin Quant API (tickers, deployments and versions, limits, research jobs, monitoring reads) and its alert watcher |
| `auth/` | `security.py` (JWT + password hashing), `dependencies.py` (current-user resolution), `session_token.py` (anonymous capability tokens) |
| `middlewares/` | `request_id`, `body_size`, `rate_limit`, `server_timing` — all pure ASGI |
| `utils/` | `ip_utils` (trusted-proxy-aware client IP), `role_utils` (Bedrock role alternation), `logging_config` (structlog → JSON) |
| `alembic/` | Forty-eight migrations, single head; `env.py` loads `.env` and reads only `DATABASE_URL` |
| `hunter_worker/` | Hunter's browser worker, a separate process rather than a layer of the API: the claim and lease loop, headless Chromium behind a request guard, one adapter per form vendor, and the broker client. It may import only the standard library, SQLAlchemy and asyncpg, Playwright, `db.database`, `models.hunter`, `config.env` and four standard-library-only `services/hunter` modules. `deploy/` holds its systemd unit and a Podman fallback |
| `quant_worker/` | Quant's research and paper-trading worker, a separate process: the guard, its own configuration, the role check and advisory lock, the job queue and heartbeat, the scheduler, `child.py` (each claimed job in its own `spawn` process under a memory cap, every ending an `Outcome`), `runs.py` (closes the backtest runs a dead job left `running` and marks the runs whose grid failed; `repair-runs`), `incidents.py` (the worker's own `worker:` alerts: a snapshot that did not pass, an unclean restart, a failed or refused job), and `data/` (the Sharadar fetcher, the Parquet lake, point-in-time helpers, snapshot validation, in-house factors, the ingest CLI), `catalog/` (the six strategy templates, their parameter schemas, the pre-registration and `family.py`, the trial family key the API shares), `engine/` (the panel builder, cost table, fills, simulator, B2 metrics, the `validation/` protocol and the `backtest` and `sensitivity_grid` jobs), `alloc/` (the dollar limits, §10 thresholds and risk budgets the simulator shares with the live cycle, plus netting, risk clusters, portfolio limits and account triggers), `broker/` (the Alpaca paper client behind a `Broker` protocol, a fake, the dry-run wrapper), `cycle/` (the daily trading cycle's nine steps, its ledgers and reconciliation) and `monitor/` (A7's kill-criteria statistics and the monthly job that acts on them). The only importer of Polars, DuckDB and NumPy. `deploy/` holds its systemd unit |

**→ Package-by-package detail: [`BACKEND.md`](BACKEND.md)**

### Supporting directories

| Path | Role |
| :--- | :--- |
| `tests/backend/` | pytest suites — `unit/` (7 files) and `integration/` (8 files) |
| `scripts/` | `build.mjs`, `check_csp_hashes.py`, `vendor_fonts.py`, `clear_2fa.py` (the operator unlock for a lost second factor — the one script here that touches the database, and the only one that needs `DATABASE_URL`), seven Pillow image helpers (`generate_social_previews.py` renders the cards in `scripts/social-previews/`; `generate_launch_images.py` renders the maskable icon and the iOS launch screens; `generate_brush_backdrop.py` composes the landing portrait's painted panel from one photographed swipe; `generate_profile_cutout.py` crops and mattes the landing portrait, and is the only one with a dependency beyond Pillow) |
| `docs/` | This documentation set |
| `assets/` | `master-icon.png`, `brush-stroke-master.jpg`, and three portrait masters — `profile-pic-master.jpg` (the tight headshot behind the `profile-pic*` variants) plus the two the landing portrait's flip card crops its busts from, `profile-portrait-master.jpg` (front, the outdoor shot) and `profile-portrait-back-master.jpg` (back, the studio shot) — with a committed matte beside each, `profile-cutout-master.png` and `profile-cutout-back-master.png`. All kept outside `frontend/` so the deploy never publishes them |
| `.github/workflows/` | `ci.yml` (every check, run on pull requests and called on `main`; its `secret-scan` job runs on pull requests only), `deploy.yml` (on a push to `main`: calls `ci.yml` on that commit unless the merged pull request's run already passed on the same tree, builds the release, then deploys it), and `weekly-audit.yml` (scheduled verification). The chat-persona evals run inside the backend suite, not a workflow of their own |
| `.claude/` | Active Claude Code agent configuration (skills, subagents, rules, hooks, templates, intents, specs). The review policy is `REVIEW.md` at the root |
| `.agents/` | Antigravity's configuration: `skills.json`, which points it at `.claude/skills/`, `rules/` (a symlink to each `.claude/rules/` file), the plugin agents, the hooks wired in `hooks.json` (the `PreToolUse` guard `hooks/pre_tool_guard.py`; `stop_gate.py` and `post_tool_lint.py`, which read `.claude/hooks/`'s path and lint modules; and `pre_invocation.py`), and `plugins/portfolio-agents/mcp_config.json`, whose one MCP server is the local Supabase stack's loopback endpoint |

---

## Backend request lifecycle

`app.add_middleware` prepends, so the **last** registration is the outermost
layer. Reading `server/main.py` innermost-first:

```
    ┌──────────────────────────────────────────────────────────┐
 4  │ RequestIDMiddleware        outermost — tags every reply  │
    │  ┌────────────────────────────────────────────────────┐  │
 3  │  │ CORSMiddleware          so 413/429 carry CORS too  │  │
    │  │  ┌──────────────────────────────────────────────┐  │  │
 2  │  │  │ RateLimitMiddleware   general / auth / chat  │  │  │
    │  │  │  ┌────────────────────────────────────────┐  │  │  │
 1  │  │  │  │ BodySizeLimitMiddleware  MAX_BODY_BYTES│  │  │  │
    │  │  │  │  ┌──────────────────────────────────┐  │  │  │  │
 0  │  │  │  │  │ ServerTimingMiddleware  app;dur= │  │  │  │  │
    │  │  │  │  │  → router → controller/service   │  │  │  │  │
    │  │  │  │  └──────────────────────────────────┘  │  │  │  │
    │  │  │  └────────────────────────────────────────┘  │  │  │
    │  │  └──────────────────────────────────────────────┘  │  │
    │  └────────────────────────────────────────────────────┘  │
    └──────────────────────────────────────────────────────────┘
```

1. **`RequestIDMiddleware`** — assigns `scope["request_id"]`, appends
   `X-Request-ID`. Outermost so even a rate-limited 429 is correlatable.
2. **`CORSMiddleware`** — origins from `settings.origins` (production domains
   always appended). Exposes `Server-Timing`, `X-Request-ID` and, for Hunter's
   export, `Content-Disposition` and `X-Hunter-Truncated`, none of which is
   CORS-safelisted. Sits above the limiter so rejections are readable by the
   browser rather than surfacing as opaque network errors.
3. **`RateLimitMiddleware`** — three separate sliding windows keyed by client IP:
   chat routes (`CHAT_RATE_LIMIT_PER_MINUTE`, default 60/min), auth routes
   (5/min, hardcoded), everything else (60/min). `_normalise_path` strips the
   optional `/api` mount prefix first, so the strict budgets cannot be
   sidestepped by adding four characters to the URL. Disabled when
   `TESTING=true`.
4. **`BodySizeLimitMiddleware`** — rejects with 413 on `Content-Length` above
   `MAX_BODY_BYTES`, and again mid-stream if the actual body exceeds it.
5. **`ServerTimingMiddleware`** — appends `Server-Timing: app;dur=<ms>` measuring
   handler wall time only. The activity dashboard subtracts it from its own
   `performance.now()` delta to separate network from application time.

Then FastAPI dependency resolution runs — `get_db` (request-scoped
`AsyncSession`), `get_current_user` / `get_optional_current_user` (JWT bearer),
or `require_session_access` (analytics capability token) — before the handler.

---

## Frontend boot sequence

1. **Before paint** — the CSP-hashed inline theme bootstrap applies
   `.dark-theme` from `localStorage.theme`, else the OS preference.
   `js/theme-bootstrap.js` then replays any saved custom palette. `initTheme()`
   in `js/theme.js` must apply the identical rule or the theme visibly changes
   at `DOMContentLoaded`.
2. **Pre-boot section routing** — an inline script *above* `<main>` moves
   `active` from `#home` to the section the URL fragment names, so a refresh on
   `#resume` never paints the landing portrait first. CSP-hashed, like the theme
   bootstrap, and for the same reason: it has to beat the deferred scripts
   below. It watches the parser with a `MutationObserver` rather than reading
   the finished document, because `#home` is the first section in it and a
   streaming response paints long before the last one arrives.
3. **Deferred classic script** — `js/app-logic.js` (assigns `window.AppLogic`).
4. **Module entry** — `js/main.js`, `type="module"`, the only esbuild entry point.
   As it runs, `js/auth-loader.js` fetches the account code (`auth-ui.js`,
   `auth.js`, `auth-modal.css`) if a session is stored or a mailed link opened the
   page. Otherwise that waits for a click on Sign in.
5. **`DOMContentLoaded`** — `main.js` initialises theme, navigation, contact
   form, hero title, animations, tilt, terminal, analytics, skills carousel,
   ripple, scroll-to-top and the theme customizer.
6. **Lazy modules** — `chat.js` loads on first interaction with the chat toggle
   or the `#ai` section, with `vendor/purify.min.js` and `vendor/marked.min.js`; `activity.js` on first interaction with `#activity`.
   Each waits for its stylesheet (`chat.css`, `activity.css`), which pointing at a link to it already requests.
   Both use `AbortController` so the delegated document listeners are removed
   once the module has loaded.
7. **Background layer** — *static, and not part of the boot at all*. The
   animated background is off on every page and every device: the
   `<canvas id="webgl-canvas">` is gone and both canvas modules that painted it
   have been deleted. In its place `<div class="site-backdrop">` in `index.html`
   carries a dot grid behind every section, painted entirely by CSS —
   no image, no script and no motion, and it renders with JavaScript disabled.
   See [Surfaces](DESIGN.md#surfaces).
7. **Service worker** — registered on `load`, then `registration.update()` every
   60s. A waiting worker surfaces an update banner; only the banner's button
   posts `SKIP_WAITING`, so the asset set is never swapped under a running page.

---

## Data flows

### 1. Anonymous activity ingest

```
analytics.js                    FastAPI                     PostgreSQL
────────────                    ───────                     ──────────
POST /sessions           ──►  create UserSession
                              sign HMAC capability token
                         ◄──  { session_id, session_token }
                              + Set-Cookie rj_session_token_<id> (HttpOnly, Strict)

trackEvent(...)  → queue (localStorage, namespaced per session)
  flush on: 10 queued · 2s timer · visibilitychange · pagehide

POST /events/bulk        ──►  assert_session_access per row
  X-Session-Token              unknown event_type → rejected[] (per row)
  {events, client_ts,          known → INSERT
   flush_reason}          ──►  broadcast_event → SSE listeners
                         ◄──  { inserted, rejected[] }
```

Only `5xx` and `429` re-queue; a `4xx` drops the batch and logs which event
types were lost. The queue key is namespaced per session id because the session
lives in `sessionStorage` (per tab) while the queue lives in `localStorage`
(shared) — without namespacing, a second tab would flush the first tab's events
with its own token and lose the whole batch to a 403.

### 2. Live activity stream (SSE)

```
activity.js                          event_controller
───────────                          ────────────────
EventSource(/sessions/{id}/stream)
  withCredentials: true  ──────────► require_session_access (cookie)
                                     register_stream → bounded queue
                         ◄────────── retry: 3000
                         ◄────────── event: hello    {server_time, resumed_from, pipeline}
                         ◄────────── event: activity {i,t,e,p,d}   ← carries id:
                         ◄────────── event: pipeline {…}           ← every 2s
                         ◄────────── : keep-alive                  ← after 15s silence
```

Reconnects send `Last-Event-ID` automatically; `replay_since` closes the gap
from a per-session ring buffer (`SSE_REPLAY_BUFFER` entries, retained for
`SSE_REPLAY_TTL` after disconnect). Each listener queue is bounded by
`SSE_QUEUE_MAXSIZE`; at the cap the **oldest** frame is dropped, because a live
tail beats a stale backlog. `MAX_STREAMS_PER_SESSION` caps concurrent
connections per session and answers 429 (not 403) when exceeded.

EventSource cannot set headers, which is why session creation also sets the
token as an `HttpOnly; SameSite=Strict` cookie. The `?session_token=` query
parameter is a deprecated fallback — still accepted for clients cached from
before that change, but nothing issues one.

### 3. Ingest pipeline and its health report

```
Kafka topic ──► run_kafka_consumer ─┐
(optional)                          ├─► process_incoming_event
run_simulated_consumer ─────────────┘        │
(ENABLE_EVENT_SIMULATOR)                     ├─► add_to_batch ──► save_batch ──► PostgreSQL
                                             │     (KAFKA_BATCH_SIZE, or the
                                             │      periodic_flusher timer)
                                             └─► broadcast_event ──► SSE listeners
                                                        │
                                                        └─► _publish_fanout (NOTIFY)
                                                              when ENABLE_PG_FANOUT
```

`GET /system/pipeline` (and the `pipeline` SSE channel) reports four stages —
`ingress`, `kafka`, `fastapi`, `postgres` — from in-process counters, costing no
database round trip. With no broker attached the Kafka stage is **modelled from
real throughput** (offsets total the events actually processed; depth rises with
arrivals and decays geometrically against wall time) and flagged
`simulated: true`. Set `SIMULATE_KAFKA_METRICS=false` for an honest `bypass`
report instead.

A failed flush returns its events to the buffer, capped at
`MAX_BUFFERED_EVENTS`; overflow and unrecoverable rejections are **counted**, not
just logged, so the `postgres` stage stops reporting healthy when data is lost.
A batch refused by a constraint is bisected, so one event naming an unknown
session costs that event rather than the whole batch.

### 4. AI chat

```
chat.js                              chat_routes                    Bedrock
───────                              ───────────                    ───────
POST /chat/stream                ──► model allowlist check
  Authorization (if signed in)       anonymous & >CHAT_FREE_MESSAGE_LIMIT → 401
  {messages, stream:true}            ensure_alternating_roles
                                     acquire_bedrock_slot (semaphore, 100ms)
                                     bedrock_service.stream_chat_response ──►
                                       Claude  → invoke_model_with_response_stream
                                                 (+ ephemeral prompt caching)
                                       others  → converse_stream
                                 ◄── data: {"text": "…"}          (deltas)
                                 ◄── data: {"type":"metrics", …}  (tokens, cache, latency)
                                     ↳ writes an `ai_llm_telemetry` activity event
                                     ↳ if signed in: zlib-compressed transcript
                                       → ai_conversations
```

The blocking botocore `EventStream` is pumped on a worker thread into a bounded
`asyncio.Queue`, so a model response never pins the event loop. The concurrency
slot is released from both the generator's `finally` and a Starlette background
task, guarded so the second release is a no-op — otherwise a client that
disconnects before the body is iterated leaks a slot permanently.

`system_prompt` is **not** accepted from callers: the server owns the persona
(`bedrock_service.DEFAULT_SYSTEM_PROMPT`).

### 5. Authentication

```
auth-ui.js / auth.js                 auth_routes → auth_service
────────────────────                 ──────────────────────────
POST /auth/register              ──► bcrypt(sha256(password)) → users
POST /auth/login                 ──► verify → 2FA? pre-auth token (5 min, single-use)
                                              else access (30 min) + refresh (30 d)
POST /auth/2fa/verify            ──► burn pre-auth jti, verify TOTP → token pair
POST /auth/magic-link/request    ──► one-time token (10 min) → email
POST /auth/refresh               ──► rotate: revoke old jti, issue new
POST /auth/forgot-password       ──► one-time token (15 min) → email
POST /auth/reset-password        ──► burn jti, HIBP check, history check, revoke all
```

`authenticatedFetch` in `js/auth.js` retries once on 401 behind a single-flight
refresh guard: the server rotates refresh tokens, so concurrent 401s sharing one
token would sign the user out mid-session.

### 6. Contact form

`js/form.js` posts first to the first-party `POST /contact`
(`server/routes/contact_routes.py`). The API writes the message to
`contact_messages` as `pending` and commits it **before** the SMTP send, then
marks it `sent` or `failed`; the answer (200 or 502) is the send's alone, and a
database failure is logged without blocking the email. The owner reads, archives
and deletes the stored messages in the admin-only Inbox tab
(`/admin/contact`), and `contact-retention` deletes them after 365 days. Only
when the API is unreachable or answers 502 does the form fall back to
`https://formsubmit.co/ajax/<CONTACT_EMAIL>` — the only third-party endpoint the
page calls. It carries a honeypot field (a filled one is answered as success,
with nothing sent or stored), a 10-second timeout and an offline guard. Without
JavaScript the form's native POST still goes to FormSubmit.

### 7. Hunter: scheduled submission and discovery

```
hunter-worker                        API process                        PostgreSQL
─────────────                        ───────────                        ──────────
                                     approve (a request), or the
                                     autopilot's auto_approve (30 s)
                                     pace.next_slot ─────────────────►  `scheduled`, scheduled_at
claim_next (every 15 s) ───────────────────────────────────────────────►  oldest due row
                                                                          → `submitting` + lease token
Chromium on the apply URL
  guard: the vendor's hosts only,
  every redirect hop re-checked
profile_fields · resolve_fields ───► hunter-broker (Unix socket)
mail_code · pre_click                SO_PEERCRED uid, lease token,
                                     staff and pause checks
                       ◄──────────── the values for this lease only
journal the click ─────────────────────────────────────────────────────►  submit_clicked_at + event
click, watch for the confirmation
complete_submission ───────────────► seal the answers sent ───────────►  `submitted` (actor system)
                                     autopilot: reap expired leases,
                                     pause on anomalies, fail an
                                     unreported login after 15 min
```

The worker never records a submission: the broker's `complete_submission` does,
and the `hunter_worker` role's guard triggers refuse the worker that move even
with its own database credentials. Playwright's route handler sees only the first
URL of a redirect chain, so the browser context's `request` listener
(`BrowserJob.on_request`) checks each hop too: one that fails the guard freezes
the job's egress, closes the page and ends the run as a `navigation_blocked`
retry. Adapters also type and click only while the main frame is on one of the
vendor's apply hosts (https, port 443, no userinfo, no IP literal), and otherwise
hand the application to the user as `awaiting_submission` (`form_changed`). The
click is
journaled in a committed transaction *before* it happens. A lease that expires
before the click is rescheduled by the autopilot's reaper (up to
`HUNTER_MAX_ATTEMPTS`); one that expires after it ends in `submit_uncertain`,
which pauses the user's automation and which only the user resolves. With no
worker running nothing is lost: rows stay `scheduled` and
`GET /hunter/automation/status` reports it offline.

`hunter-discovery` is independent of the worker. It polls each shared Greenhouse,
Lever or Ashby board once for every user whose saved searches name it, through
the same SSRF-guarded fetch as link intake, and turns new matches into postings
and applications - `discovered`, `queued` when the search auto-queues, or
`filtered_out` by the ghost-job and salary filters; it submits nothing.

After the polls, and only with an operator key and daily budget, the pass asks
the paid keyword search (JSearch, ADR-034 Phase D) once a local day for each
search that opts in. A result with an ATS apply link becomes a posting on that
vendor; a LinkedIn or Indeed result is left `discovered` for the match below.

Then the same pass runs the **employer match** (ADR-034, behind
`HUNTER_EMPLOYER_MATCH_ENABLED`). A LinkedIn or Indeed job has no executor,
because Hunter never automates those sites. So the match looks the job up on the
employer's own board: a direct twin from its apply link, or the one listing job
whose title and location match on a board the owner has already seen
(`user_boards`) or that the resolver finds from the company name. It then moves an
application not yet tailored onto the employer's posting and queues it, so the
autopilot tailors and approves it for a form executor like any other. An
application already tailored is marked `late` for "Switch to employer site" (in
Autonomous mode the pass switches it itself). The LinkedIn posting stays as an
alias. Only then does the enrichment sweep make its one guarded LinkedIn guest
GET for jobs still without a description. In Autonomous mode, and only there, the
autopilot may also approve a portal-vendor job (Workday and the Phase 3 vendors)
when the user turned on that vendor's "Let Autonomous mode create employer
accounts" opt-in. It routes the job through its portal account and may create
that account, up to `HUNTER_AUTONOMOUS_ACCOUNTS_PER_DAY` in any rolling 24 hours.
See
[`BACKEND.md`](BACKEND.md#hunter-package) for the loops, the broker's operations
and the worker.

---

## Cross-cutting conventions

**Vanilla first.** No frontend framework, no CSS framework, no preprocessor.
New dependencies need a real justification; two are vendored (DOMPurify, marked)
and both have a degradation path.

**Nothing third-party in the critical path.** Fonts are self-hosted and subset;
libraries are vendored. The CSP's `script-src` is `'self'` plus three pinned
inline hashes, and `style-src`/`font-src` are `'self'`.

**Output builders over `innerHTML`.** The terminal writes user-controlled
strings through `textContent` (`js/terminal/output.js`), so escaping is
structural rather than remembered at each interpolation. Where HTML strings are
unavoidable, `escapeHTML()` escapes all five significant characters — including
both quote forms, because six call sites interpolate into double-quoted
attributes.

**Motion is opt-out-aware.** Every animated surface checks
`prefers-reduced-motion` and tears itself down when the preference changes
mid-session.

**Configuration fails fast.** `settings.py` raises at import for a missing
`DATABASE_URL`, `AWS_REGION`, `DEFAULT_MODEL_ID`, or a weak/placeholder
`JWT_SECRET`. There are no fallback values.

**Migrations are the schema.** Models use SQLAlchemy ORM with async sessions;
every change ships with an Alembic revision. CI runs `alembic check` against a
real PostgreSQL, so a model changed without a migration cannot reach the deploy.

**Lock files are generated.** `server/requirements*.txt` are `uv pip compile`
output installed with `--require-hashes`. Edit the `.in` files.

---

## Known constraints

| Constraint | Consequence | Mitigation |
| :--- | :--- | :--- |
| In-memory rate limiting | Budgets are per process | Use Redis-backed limiting before running multiple instances |
| In-memory SSE registry | An event ingested by worker A never reaches a listener on worker B | `ENABLE_PG_FANOUT=true` relays broadcasts over Postgres `LISTEN/NOTIFY` |
| In-memory write buffer | Events awaiting a flush are lost if the process dies | Capped at `MAX_BUFFERED_EVENTS`; drops are counted and surfaced by `/system/pipeline` |
| `POST /sessions` is unauthenticated | Session tokens are free to obtain | `MAX_STREAMS_PER_SESSION` caps open streams; chat has its own rate budget and free-message cap |
| Bedrock concurrency is per process | `CHAT_MAX_CONCURRENCY` is not a cluster-wide budget | Acceptable at current scale; revisit with more than one instance |
| `alembic downgrade` is never run by the deploy | A rollback restores code but not schema | Migrations must stay backward-compatible with the previous release (expand now, contract later) |
| One Quant worker | The worker takes a PostgreSQL advisory lock at start-up; a second instance exits 75 and raises a P1 alert | By design (ADR-012, ADR-035); a manual `ingest` or `cycle` takes the same lock, so stop the service first |
| Hunter's broker is per process and per host | Its socket is local to the API's host, and the answers `resolve_fields` released under a lease (kept for the sealed snapshot) and the worker's liveness are held in the API process's memory | One API instance and one worker host, as for the rate limiter |
