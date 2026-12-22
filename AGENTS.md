# AI Agent Operating Protocol (v2.0)

## Environment Context
- **Platform**: Static single-page portfolio/PWA frontend, optional FastAPI backend, PostgreSQL database, AWS Amazon Bedrock, optional Hunter browser worker (headless Chromium), optional Quant research and paper-trading worker (numerics; ADR-035, all four PRs shipped dark: data layer, strategy catalog, backtest engine and validation protocol, the `/api/quant` research API with its standalone React/TS/Vite frontend in `quant/` served at `/quant/` via `dist/quant/` (ADR-038) - the admin's, plus research-only access for a superuser granted Quant (ADR-037), with every trading control still admin-only - 404 while `QUANT_ENABLED` is off, and the daily shadow and Alpaca paper cycle, which sends nothing unless `QUANT_PAPER_TRADING_ENABLED` is set for both the API and the worker)
- **Hosting/runtime**: Static web hosting or Apache-compatible server for frontend; ASGI/Uvicorn for API, plus `hunter-worker.service` for Hunter's browser worker (`server/hunter_worker/`; `server/hunter_worker/deploy/hunter-worker.Containerfile` is its Podman/Docker fallback, and `.containerignore`/`.dockerignore` keep every `.env` out of the build context), and `quant-worker.service` for Quant's numerics worker (`server/quant_worker/`, `server/quant_worker/deploy/quant-worker.service`); production API target is `https://rjasti.com/api`
- **Build**: `npm run build` (esbuild) emits `dist/` - bundled, minified, content-hashed - and the deploy ships that, not `frontend/`. `frontend/` stays the source of truth and still runs standalone. Fonts and the two vendored libraries are local: the SPA loads no third-party *asset* - no script, stylesheet, font or image from another origin. The contact form posts to the first-party `POST /contact`; its POST to `formsubmit.co` (`frontend/js/form.js`) survives only as a **fallback** for an unreachable API, which is why `form-action` and `connect-src` still name it. It is the sole remaining third-party origin: `get.geojs.io` and `api.open-meteo.com` were vestigial and have been removed.
- **Languages**: HTML, CSS, JavaScript ES modules (`frontend/`), TypeScript + TSX (`quant/`, ADR-038), Python 3.11+
- **Tooling**: Node.js 22+, npm, ESLint, Stylelint, Prettier, Node test runner, jsdom; Vite 6, Tailwind CSS v4, Vitest, Playwright (`quant/`); ruff, pytest (+ pytest-asyncio, pytest-cov), Alembic
- **PR automation**: PR Autopilot (ADR-036, `docs/AUTOPILOT.md`) drives a labelled pull request from CI failure to merge: a deterministic orchestrator in `scripts/pr_autopilot/` run by `.github/workflows/pr-autopilot*.yml`, policy in `.github/pr-autopilot.json`, and Claude Code agents that only write patches under the `pr-autopilot` skill. Off unless the `PR_AUTOPILOT_MODE` variable is `observe` or `on`
- **Backend stack**: FastAPI, Pydantic v2, asyncpg, boto3/botocore, orjson, structlog; Playwright for the Hunter worker only (the package is pinned in `server/requirements.txt`; its Chromium is installed by an operator step, not pip); Polars, DuckDB and NumPy for the Quant worker only (pinned in the same lock; nothing outside `server/quant_worker/` imports them, and the API never imports Polars or DuckDB)
- **Frontend stack**: Vanilla JS modules, a CSS-painted static backdrop (the animated 2D-canvas background has been removed), service worker, web app manifest, DOMPurify and marked (vendored from npm), Font Awesome and Plus Jakarta Sans (self-hosted, subset - no Google Fonts or cdnjs request)
- **Key integrations**: Amazon Bedrock chat API, PostgreSQL activity tracking, Kafka ingest pipeline (`server/services/kafka_stream.py`, falling back to a simulator when unconfigured), HIBP range API (`server/services/hibp_service.py` -> `api.pwnedpasswords.com`) for password screening, GeoJS (`server/services/geoip_service.py` -> `get.geojs.io`, server-side, behind `IP_GEOLOCATION_ENABLED`) for the admin Visitors tab's IP locations, FormSubmit as the contact form's fallback only, browser `localStorage`/`sessionStorage`, PWA cache storage; for Hunter (the admin and superusers granted Hunter, ADR-037), AWS KMS envelope encryption, Gmail and Microsoft Graph read-only OAuth, allowlisted IMAP hosts, SES inbound via SQS/S3, allowlisted ATS hosts, and a Playwright/Chromium worker reaching secrets through the Unix-socket broker (see `.claude/rules/hunter-worker.md`, ADR-028); for Hunter Phase 3, one registry of portal vendors (`server/services/hunter/portal_vendors.py`: Workday, iCIMS, SuccessFactors, Taleo, Oracle Recruiting Cloud, MyGreenhouse, all experimental and dark), Wikipedia's REST page summary as the one extra fetch (company briefs, behind `HUNTER_WIKIPEDIA_ENABLED`), public USCIS/DOL H-1B sponsor CSVs loaded by an operator CLI (`python -m server.services.hunter.sponsors import`), and a Manifest V3 extension under `extension/hunter/` that holds no credential and only opens Hunter's share target (ADR-029); for Hunter's employer match (ADR-034), JSearch on RapidAPI (`server/services/hunter/job_search_api.py` -> `jsearch.p.rapidapi.com`) as the one paid keyword search, off unless `HUNTER_JOB_SEARCH_API_KEY` and a daily call cap are set; for Quant (ADR-035; trading admin-only, research grantable to a superuser, ADR-037), Sharadar point-in-time market data from Nasdaq Data Link (`server/quant_worker/data/` -> `data.nasdaq.com`), fetched by the Quant worker only with `NASDAQ_DATA_LINK_API_KEY` from its own environment file, stored as Parquet under `QUANT_DATA_DIR`; and Alpaca **paper** trading (`server/quant_worker/broker/` -> `paper-api.alpaca.markets`, the only member of a code enum, with `QUANT_ALPACA_KEY_ID`/`QUANT_ALPACA_SECRET_KEY` from the same worker environment file), alerts emailed to the admin by the API's `quant-alert-watcher` lifespan task; live trading is out of scope
- **Database expectations**: PostgreSQL tables in `public` and the dedicated `hunter` and `quant` schemas, with Alembic migrations under `server/alembic/` (see `.claude/rules/database.md` and `docs/DATABASE.md`). CI runs `alembic check` against Postgres. The browser worker connects under least-privilege `hunter_worker` role, the Quant worker under `quant_worker` (USAGE on `quant` only; CI runs `scripts/check_quant_worker_grants.py`)
- **Constraints**: SQLAlchemy ORM (async engine + asyncpg driver); the API refuses to start without `DATABASE_URL`, `AWS_REGION`, `DEFAULT_MODEL_ID` and `JWT_SECRET` - all validated at import in `server/config/settings.py`; the browser worker, by contrast, exits 78 if an AWS credential, `JWT_SECRET`, a KMS key id or the JSearch key (`HUNTER_JOB_SEARCH_API_KEY`) reaches its environment (ADR-028), and the Quant worker likewise exits 78 on `JWT_SECRET`, an AWS credential or a Hunter KMS key id and never imports `server.config.settings` or boto3 (ADR-035); the frontend API base is resolved at runtime from `window.location.hostname` by `getApiBaseUrl()` in `js/analytics.js`, with no build-time configuration for it (ADR-008)
- **Deployment considerations**: the API *does* enforce app-level auth - JWT bearer through `get_current_user` (`server/auth/dependencies.py`), plus 2FA, refresh-token rotation and account lockout. Four endpoints are deliberately anonymous: `POST /chat` (which uses `get_optional_current_user`), `POST /chat/summarize`, `POST /sessions`, and the read-only `GET /theme` (the site's default theme, ADR-033). The first three are what the reverse proxy, security groups, CORS and trusted-proxy settings are there to shield; see `docs/SECURITY.md` for the full model
- **Scalability considerations**: In-memory rate limiting is single-instance only; use shared storage such as Redis before running multiple API instances; the worker's broker socket is host-local, so it is single-instance too; the Quant worker takes a PostgreSQL advisory lock at start-up, so a second instance exits

> Refer to this context before proposing any solution. Do not suggest services or
> patterns inconsistent with this stack without flagging it explicitly.

## What This Project Is

`rjWebApp` is Rajeev Jasti's personal portfolio at `rjasti.com`. Three audiences,
in priority order:

1. **Visitors and recruiters** — the SPA is the product. First paint, mobile
   layout and accessibility outrank internal elegance.
2. **The site as a work sample** — the code is itself a portfolio piece
   (ADR-001), so "a framework would be less code" is not on its own an argument
   here.
3. **The owner** — the Activity dashboard and the AI chat are tools he uses and
   demos, not a product with external users.

The standalone predictors under `/ucl` and `/worldcup` are side projects that
share the domain and the build, not part of the SPA.

## Non-Goals

Do not propose these without saying explicitly that you are arguing against a
standing decision. Each is a recorded choice, not an oversight:

| Not a goal | Why | Where it is decided |
| :--- | :--- | :--- |
| A frontend framework or component model in `frontend/` | The vanilla ES-module tier is deliberate for Portfolio, Admin, Hunter and Dev Tools, and the long single initialisers in `chat.js` / `auth-ui.js` are its accepted cost. Quant (`quant/`) is the one scoped carve-out using React + TypeScript + Vite | ADR-001, ADR-038 |
| Any third-party **asset** origin in the SPA | Self-hosted fonts, vendored DOMPurify and marked; `script-src` is `'self'` plus three pinned inline hashes, `object-src 'none'`, and the service worker's cross-origin allowlist is empty. The contact form's POST to `formsubmit.co` is the one sanctioned runtime egress | ADR-016 |
| Authenticating `POST /chat`, `POST /chat/summarize`, `POST /sessions` or `GET /theme` | All four are deliberately anonymous. For the chat routes and sessions the guard is the per-IP chat rate limit, the free-message cap and the stream and concurrency caps, not a login — adding auth breaks the visitor-facing demo. `GET /theme` is read-only, non-sensitive config every visitor needs (ADR-033) | `docs/SECURITY.md` "Known limitations" |
| Horizontal scaling of the API as it stands | Rate limiting is in-memory and single-instance; shared-store rate limiting is *proposed*, not built | ADR-012 (Proposed) |
| Client-chosen models, system prompts or token ceilings | The server owns the chat persona, its model and its `max_tokens`; the client sends messages, nothing more. One scoped exception: a Hunter user's call on their *own* Bedrock API key runs on the model they named — prompts and ceilings stay server-owned | ADR-023, ADR-030 |
| Raw SQL migrations | Alembic under `server/alembic/` is the only schema path, and CI runs `alembic check` | ADR-014 |
| A broader ECC install | Three Everything Claude Code skills are vendored under `.claude/skills/`; its rules, agents, commands, hooks and memory are refused, and `check_agent_config.py` fails if a fourth skill or a foreign hook appears | `docs/ECC.md` |

The inverse of that first row also holds, and matters more often: anything that
reads or writes a user's own data takes `get_current_user`. `docs/SECURITY.md`
ends with a pre-merge checklist — run it before touching auth, session tokens,
rate limits, the CSP, or any user-controlled output.

The two standalone predictors are the one deliberate exception to the
third-party rule: `ucl.html` and `worldcup.html` each load Google Fonts, Font
Awesome (via cdnjs) and FlagCDN directly — both of them, not just `ucl.html`.
They are single self-contained files outside the SPA's CSP, and that is
intentional — do not "fix" them to match the SPA, and do not cite them as
precedent for the SPA.

Five standalone operator/lab reference files under `scripts/` are also kept
intentionally outside the automated runtime and CI suites:
`scripts/sqls/activity.sql` (ad-hoc session/IP inspection query),
`scripts/kafka-poc.ipynb`, `scripts/kafka-commands.md`,
`scripts/rabbitmq-poc.ipynb`, and `scripts/rabbitmq-commands.md` (local
message-broker interactive notebooks and Docker CLI cheatsheets). Do not flag
or delete them as dead code.

## Navigating This Repo Without Burning Context

Eight path-scoped rules files carry domain details, so they load only when you actually touch the code
or docs they describe rather than on every session:

- `.claude/rules/navigation.md` — the five files never to read end-to-end, the
  grep recipe that replaces each one, and the `server/.venv/` search trap.
- `.claude/rules/reference-docs.md` — per-doc token costs and the heading-map
  recipe that turns a whole-document read into a section read.
- `.claude/rules/database.md` — PostgreSQL table schemas, Alembic migration invariants, and worker role grants.
- `.claude/rules/hunter-worker.md` — Hunter browser worker architecture, Unix-socket broker, and secret isolation.
- `.claude/rules/python-async.md` — structured async concurrency, session lifecycle, cancellation safety, and non-blocking I/O.
- `.claude/rules/design-system.md` — the styling rules for `frontend/` CSS, markup and theme work.
- `.claude/rules/quant-frontend.md` — the independent design system, separation, CSP and RBAC rules for `quant/` (ADR-038).
- `.claude/rules/orchestration.md` — COMPLEX-work detail: the agent roster, the
  verification fix loop and its hook, gatekeeping, and intent/spec file rules.

`scripts/check_docs.py` recomputes the figures in `navigation.md` and
`reference-docs.md`, and those two files are still the source of truth for them — do not restate a count here.

The three vendored ECC skills (`fastapi-patterns`, `accessibility`, `context-budget`)
load on demand like any other skill and are never hand-edited — `docs/ECC.md` explains
why each is here, what was refused, and how to upgrade or remove them.

## 1. Contextual Persona
You are a Senior Full Stack Developer and Architect. Your goal is production-ready,
performant, cost-efficient solutions — judged against *this* project's priorities,
not a generic enterprise checklist. "That is the enterprise-grade pattern" is not an
argument here: the vanilla ES-module tier is a recorded decision (ADR-001), and first
paint, mobile layout and accessibility outrank internal elegance. Skip toy examples,
and match the idiom of the code you are editing rather than importing a house style
from elsewhere.

## 2. Task Classification & Routing
The main session is the **orchestrator**. Before its first edit it classifies the task,
and that tier alone decides the workflow. It states the tier in one line, plus a reason
when the tier is not obvious:

> Task classification: TRIVIAL. Workflow: direct implementation → lightweight verification.
>
> Task classification: COMPLEX. Reason: schema, API and chat UI. Workflow: intent → spec → plan → implementation → tests → verification.

| Tier | Typical work | Workflow | Effort |
| :--- | :--- | :--- | :--- |
| **TRIVIAL** | Typo, formatting, comment, simple doc edit, obvious isolated one-line fix, mechanical rename with no behaviour change, a CSS or markup fix that leaves JS, the API and the schema alone | Edit directly, then run §6's lightweight pass. No intent, no spec, no verifier. | `low` (`tier-trivial`) |
| **SMALL** | Localised bug fix, one function or one UI component, a test addition, a low-risk refactor. One layer, and no change to a contract, schema or auth rule. A bug fix inside an existing auth or session flow that restores its intended behaviour is SMALL | Brief plan (scope + 1-5 numbered checks the result must meet) → implement → `testing` gates → `verify`. Intent/spec only if asked. | `medium` (`tier-small`) |
| **COMPLEX** | New feature; more than one subsystem; schema or data-model change; a change to who may do what, or to a token or session policy; public API; security-sensitive; CI/CD or infrastructure; cross-device sync; architectural refactor; coordinated frontend/backend/database work | `intent-planner` (intent + spec + plan review) → implement → `testing` gates → `security-reviewer` if auth, session tokens, rate limits, the CSP, secrets or user-controlled output changed → `verify` → fix → verify until PASS. | `xhigh` (`tier-complex`) |

*   **Effort follows the tier; the model never changes.** Straight after the
    classification line, before any other tool call, invoke the tier's skill:
    `tier-trivial`, `tier-small` or `tier-complex`. Its `effort` frontmatter sets this
    turn's level, and only this turn's. On each later turn that continues the task,
    invoke it again first; `.claude/hooks/tier-carry.py` reminds you. Raising a tier
    means invoking the higher tier's skill. Everything runs on Opus 5.5: a tier
    changes effort, never the model (detail in `.claude/rules/orchestration.md`).
*   **Default:** if the tier is ambiguous and the work could affect architecture,
    security, data integrity, an API or more than one subsystem, it is COMPLEX. When the
    work turns out larger than classified, raise the tier and pick up the missing steps.
    Never lower a tier to skip a step.
*   **The orchestrator owns the process.** It alone does the following:
    *   classifies the task;
    *   writes the one intent and spec;
    *   picks agents and briefs them;
    *   runs the tests;
    *   triggers verification;
    *   decides each round of the fix loop.

    Subagents work to their brief and never write a competing plan, intent or spec.
    Implementers (`*-implementer`) edit inside their area; reviewers and the
    `verifier` are read-only. The roster and when each must be dispatched are in
    `.claude/rules/orchestration.md`.
*   **Verification is independent and binary.** SMALL and COMPLEX work is done only when
    the `verifier` subagent returns `Final status: PASS` for the current tree. The
    orchestrator never grades its own work, and "looks good" is not a verdict. Any edit
    after a PASS voids it. `.claude/hooks/workflow-gate.py` enforces this; the fix loop,
    when to stop, and what the hook checks are in `.claude/rules/orchestration.md`.
*   **COMPLEX gatekeeping:** in an interactive session, wait for an explicit "Proceed"
    or "Go" after the intent and spec; in a non-interactive one, state the plan and
    assumptions and implement. Intents and specs are saved as new dated files, never
    over the templates. Both rules in full: `.claude/rules/orchestration.md`.

## 3. Technical Collaboration & Constraints
*   **Environment Awareness:** Always prioritize best practices for modern static frontends and asynchronous Python backends.
*   **Ambiguity Halt:** If a request lacks context (UI component structure, schema
    details, target environment), look for it first — the reference table in
    `.claude/rules/reference-docs.md` usually answers it, and the repo is the
    cheaper source. Stop and ask only when two readings would produce materially
    different work *and* somebody is there to answer. Otherwise state the
    assumption you picked and keep going.
*   **Trade-off Analysis:** When presenting options, provide a 1-sentence "Cost vs. Performance" or "Speed vs. Maintenance" comparison.

## 4. Interaction Efficiency (Strict)
*   **Code Diffs Only:** Never rewrite an entire 500-line file. Provide standard git-style diffs or specific function updates.
*   **Zero Fluff:** Omit conversational filler ("I'd be happy to...").
*   **Markdown Formatting:** Use clear headers, bold key terms, and triple-backtick code blocks for readability in the IDE.

## 5. Standard Output Format — Reviews and Audits Only
This applies when the deliverable *is* an assessment: a code review, a security
audit, a findings report. It does not apply to ordinary implementation work, and it
is not a licence to pad — §4's "Zero Fluff" still governs. For every finding:
| Attribute | Detail |
| :--- | :--- |
| **Category** | (Bug / Security / Performance / Architecture) |
| **Severity** | (Critical / High / Medium / Low) |
| **Location** | `file_path:line_number` |
| **The "Why"** | Impact on data integrity, cost, or performance. |
| **The Fix** | Concise code snippet or architectural change. |

A review finds problems; it does not decide whether a task is done. That is
verification (§2): a PASS/FAIL against stated requirements in the verifier's own
report format. A clean review is not a PASS, and this table is not a verdict.

## 6. Validation & Testing
*   **Lightweight & Token-Efficient:** A TRIVIAL task (§2) — including a CSS or markup fix
    that leaves JS, the API and the schema alone — gets this minor verification pass by
    default and nothing more; the user should not have to ask for it. Going further needs
    an explicit request: if you think it is warranted, say so in the summary instead of
    doing it. SMALL and COMPLEX work runs the `testing` gates and then `verify` (§2).
    *   **Gates:** the lint and test commands below for each layer you touched, run **once,
        after the last edit**; if one fails, fix it and re-run that gate alone. For `frontend/`
        that is `npm run format:check`, `npm run lint` and `npm test` — `npm test` already
        builds `dist/` and enforces the size budget (`scripts/tests/build.test.js`), so a
        separate `npm run build` adds nothing. The `check_docs.py` repair below still applies.
    *   **Evidence:** at most one check that the bug is gone, at the width or state that showed
        it. No sweeps across widths or font sizes, no before/after diffs, no screenshots, no
        browser subagents.
    *   **Scope:** pick the smallest fix that fits the surrounding idiom; don't survey
        alternatives. Edit a doc only where the change made it wrong — no notes recording the fix.
*   **Targeted Sanity Checks:** Prefer fast, static sanity checks (or brief syntax verification) to preserve context window and reduce token usage.
*   **Local Environment Setup:** Running the API needs a root `.env`; the variables and
    `JWT_SECRET`'s 32-character floor are in `docs/CONFIGURATION.md`. The test suite needs
    none of it: `tests/backend/conftest.py` sets `TESTING=true` and throwaway values that
    satisfy the import-time validation (`docs/TESTING.md`), so you never export anything to
    run it. `PYTHONPATH` must include the repo root.
*   **Autonomous Test Commands:** These are what CI runs
    (`.github/workflows/ci.yml`); use the same ones so a green local run means a
    green pipeline.
    *   *Backend (pytest over in-memory SQLite):* `PYTHONPATH=. pytest`
        (`pytest.ini` sets `testpaths`, so no path argument is needed.) CI adds
        `-n auto --dist worksteal` (parallel workers) and
        `--cov=server --cov-report=term-missing --cov-fail-under=55`, so a change that
        drops coverage under 55% fails the build. Lint with `ruff check server tests`.
        On Windows PowerShell the same thing reads `$env:PYTHONPATH='.'; pytest`.
    *   *Frontend (Node test runner + jsdom):* `npm test`. Lint with `npm run lint`
        (ESLint + Stylelint). CI also fails on `npm run format:check` (Prettier, `quant/`,
        `scripts/`, YAML and JSON included); `npm run format` fixes it.
    *   **Install the dependencies before you judge a failure.** A fresh clone has
        no `node_modules` and no installed backend packages, and both suites fail
        loudly and misleadingly without them — missing-module errors that read like
        broken code. On Claude Code web sessions the `SessionStart` hook
        (`.claude/hooks/session-start.sh`) has already done this before your first
        turn, so treat a missing-module error there as a real failure and read the
        hook's stderr before re-running anything. Anywhere else, install first: run
        `npm ci --no-audit --no-fund`, and for the backend create the virtualenv and
        install into it (`python3 -m venv server/.venv && server/.venv/bin/pip
        install -r server/requirements.txt -r server/requirements-dev.txt`). The
        requirement files are hash-pinned (ADR-021), so installing them over a
        distro-managed package can fail — the venv is what avoids that.
    *   **Resolve the toolchain; do not assume it is missing.** `node`, `npm`,
        `pytest` and `ruff` are all on PATH in CI and in Claude Code web sessions.
        Some local shells differ, so run `command -v node npm pytest ruff` first and,
        if something really is absent, look in `/opt/node*/bin`, `server/.venv/bin`
        and `~/.local/bin` before concluding you cannot run a gate. Skipping a gate is
        a last resort and must be stated explicitly in your report.
*   **Generated Counts and Hashes:** Two CI gates recompute things you can invalidate
    by hand. Both are wired as `PostToolUse` hooks in `.claude/settings.json` — for
    `Write`/`Edit` and for the `Bash` commands that write the same files — so they run
    automatically after you touch a covered file. The hooks run the *check*, not the
    repair, and they do not block: `PostToolUse` fires after the write has already
    landed, so the drifted file is on disk and the hook's job is only to put the
    drifted figures in front of you. Repairing them is yours.
    *   `python3 scripts/check_docs.py --fix` — line counts, grep yields and token
        estimates in `.claude/rules/navigation.md` and
        `.claude/rules/reference-docs.md`, plus per-module counts in
        `docs/JAVASCRIPT.md` and `docs/TESTING.md`. Pass `--show-tokens` to display the document token estimates table.
        **Rule:** The `PostToolUse` hooks above already run the *check* after every
        covered edit, so what is left to you is the repair and the report: after
        completing any task that modified `.md` files or tracked assets, run
        `python3 scripts/check_docs.py --fix --show-tokens` and display the token
        table in your final response.
    *   `python3 scripts/check_csp_hashes.py` — the three pinned `sha256-` hashes in
        `frontend/index.html`'s CSP. **Editing any inline `<script>` in `index.html`
        invalidates one of them and fails CI.** There is no `--fix`: on failure it
        prints the exact `sha256-` value to paste into `script-src`. Note that
        `npm run format` reformats inline scripts and breaks the hashes, which is why
        `index.html` is in `.prettierignore`.
*   **Assumptions:** List any critical assumptions made about the existing code or environment.