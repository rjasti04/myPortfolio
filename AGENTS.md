# AI Agent Operating Protocol (v2.0)

## Environment Context

These are the facts that stop a wrong proposal. Each line names the doc with the rest.

- **Shape**: a static SPA/PWA (`frontend/`), an optional FastAPI backend (`server/`, ASGI/Uvicorn), PostgreSQL and Amazon Bedrock, plus two optional workers on the same host: Hunter's browser worker (`server/hunter_worker/`, headless Chromium) and Quant's research and paper-trading worker (`server/quant_worker/`). Quant's frontend is `apps/quant/`, served at `/quant/` (ADR-038); the Apps pages move to `apps/shelf/` (ADR-041). `docs/ARCHITECTURE.md`
- **Languages**: HTML, CSS and JavaScript ES modules (`frontend/`), TypeScript + TSX (`apps/`), Python 3.11+
- **Stack**: FastAPI, Pydantic v2, SQLAlchemy ORM (async engine, asyncpg), Alembic, boto3, orjson, structlog; vanilla JS modules, a service worker, DOMPurify and marked in the SPA; React, Vite 6 and Tailwind CSS v4 in `apps/quant/`. Some belong to one worker: Playwright to Hunter's, and Polars, DuckDB and NumPy to Quant's. The API never imports Polars or DuckDB
- **Tooling**: Node.js 22+, npm, ESLint, Stylelint, Prettier, Node test runner, jsdom; Vitest and Playwright (`apps/`); ruff, pytest (+ pytest-asyncio, pytest-cov)
- **Build**: `npm run build` (esbuild) emits `dist/`, and the deploy ships that, not `frontend/`, which stays the source of truth and still runs standalone (`docs/FRONTEND.md`). The SPA loads no third-party *asset*. Its one third-party origin is `formsubmit.co`, the contact form's **fallback** for an unreachable `POST /contact`
- **API address**: `getApiBaseUrl()` (`frontend/js/analytics.js`) resolves it at runtime from the hostname; there is no build-time setting for it (ADR-008). Production is `https://rjasti.com/api`
- **Auth**: the API *does* enforce app-level auth: JWT bearer through `get_current_user` (`server/auth/dependencies.py`), 2FA, refresh-token rotation and account lockout. `docs/SECURITY.md` "Routes without a login" lists every public route; four are a standing decision: `POST /chat`, `POST /chat/summarize`, `POST /sessions` and the read-only `GET /theme`
- **Required settings**: the API refuses to start without `DATABASE_URL`, `AWS_REGION`, `DEFAULT_MODEL_ID` and `JWT_SECRET` (`docs/CONFIGURATION.md`)
- **Worker isolation**: both workers exit 78 if `JWT_SECRET`, an AWS credential, a Hunter KMS key id or the JSearch key reaches their environment. Hunter's reaches secrets only through the Unix-socket broker (ADR-028). Quant's never imports `server.config.settings` or boto3 (ADR-035)
- **Off by default**: `/api/quant` answers 404 while `QUANT_ENABLED` is off, and no order is sent unless `QUANT_PAPER_TRADING_ENABLED` is set for both the API and the worker. Trading is Alpaca **paper** only; live trading is out of scope. Hunter and Quant are the admin's; a superuser can be granted Hunter, or Quant research without any trading control (ADR-037)
- **Outside services**: Bedrock, Kafka (a simulator when unconfigured), HIBP and GeoJS; for Hunter, AWS KMS, Gmail and Microsoft Graph (read-only), IMAP, SES, allowlisted ATS hosts and JSearch; for Quant, Nasdaq Data Link and Alpaca paper. What calls each and which setting turns it on: `docs/CONFIGURATION.md`, `docs/BACKEND.md`. A new outbound host is a decision to flag
- **Database**: PostgreSQL schemas `public`, `hunter` and `quant`. Each worker connects under its own least-privilege role. `docs/DATABASE.md`
- **PR automation**: PR Autopilot can take a labelled pull request from CI failure to merge (ADR-036, `docs/AUTOPILOT.md`). Off unless `PR_AUTOPILOT_MODE` is `observe` or `on`
- **Scaling**: rate limiting is in memory, the broker socket is host-local and the Quant worker holds an advisory lock, so the API and both workers are single-instance. Use shared storage such as Redis before running more than one API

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
| A frontend framework or component model in `frontend/` | `frontend/` stays vanilla ES modules, and the long single initialisers in `chat.js` / `auth-ui.js` are its accepted cost. React replacements are built beside it, and a page leaves `frontend/` only when the owner approves its cutover. Quant (`apps/quant/`) is already React | ADR-001, ADR-038, ADR-039 |
| Any third-party **asset** origin in the SPA | Self-hosted fonts, vendored DOMPurify and marked; `script-src` is `'self'` plus three pinned inline hashes, `object-src 'none'`, and the service worker's cross-origin allowlist is empty. The contact form's POST to `formsubmit.co` is the one sanctioned runtime egress | ADR-016 |
| Authenticating `POST /chat`, `POST /chat/summarize`, `POST /sessions` or `GET /theme` | All four are deliberately anonymous. For the chat routes and sessions the guard is the per-IP chat rate limit, the free-message cap and the stream and concurrency caps, not a login — adding auth breaks the visitor-facing demo. `GET /theme` is read-only, non-sensitive config every visitor needs (ADR-033) | `docs/SECURITY.md` "Known limitations" |
| Horizontal scaling of the API as it stands | Rate limiting is in-memory and single-instance; shared-store rate limiting is *proposed*, not built | ADR-012 (Proposed) |
| Client-chosen models, system prompts or token ceilings | The server owns the chat persona, its model and its `max_tokens`; the client sends messages, nothing more. One scoped exception: a Hunter user's call on their *own* Bedrock API key runs on the model they named — prompts and ceilings stay server-owned | ADR-023, ADR-030 |
| Raw SQL migrations | Alembic under `server/alembic/` is the only schema path, and CI runs `alembic check` | ADR-014 |
| A broader ECC install | Three Everything Claude Code skills are vendored under `.claude/skills/` and never hand-edited; its rules, agents, commands, hooks and memory are refused, and `check_agent_config.py` fails if a fourth skill or a foreign hook appears | `docs/ECC.md` |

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

Eleven path-scoped rules files carry domain details, so they load only when you
touch the code or docs they describe:

- `.claude/rules/navigation.md` — the files never to read end-to-end, the
  grep recipe that replaces each one, and the `server/.venv/` search trap.
- `.claude/rules/reference-docs.md` — per-doc token costs and the heading-map
  recipe that turns a whole-document read into a section read.
- `.claude/rules/database.md` — table schemas, Alembic invariants, role grants.
- `.claude/rules/python-async.md` — structured concurrency, session lifecycle,
  cancellation safety, non-blocking I/O.
- `.claude/rules/hunter-worker.md` — Hunter's browser worker, its broker and secret isolation.
- `.claude/rules/quant-worker.md` — Quant's worker and API: exit codes, import
  boundaries, role grants, paper trading only.
- `.claude/rules/design-system.md` — styling rules for `frontend/` CSS and markup.
- `.claude/rules/frontend-js-ui.md` — component helpers and sanitising for UI built in `frontend/js/`.
- `.claude/rules/quant-frontend.md` — the separate design system, CSP and RBAC rules for `apps/quant/`.
- `.claude/rules/apps-migration.md` — the four-app migration: what may go in `shared/` and `apps/`.
- `.claude/rules/orchestration.md` — COMPLEX-work detail: the agent roster, the
  verification fix loop, gatekeeping, and intent/spec file rules.

A repo-wide search skips finished intents, specs and reviews (`.ignore`). To
search one, name its folder: `rg <term> .claude/specs`.

`scripts/check_docs.py` recomputes the figures in `navigation.md` and
`reference-docs.md`, and those two files are still the source of truth for them — do not restate a count here.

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

| Tier | Typical work | Workflow |
| :--- | :--- | :--- |
| **TRIVIAL** | Typo, formatting, comment, simple doc edit, obvious isolated one-line fix, mechanical rename with no behaviour change, a CSS or markup fix that leaves JS, the API and the schema alone | Edit directly, then run §6's lightweight pass. No intent, no spec, no verifier. |
| **SMALL** | Localised bug fix, one function or one UI component, a test addition, a low-risk refactor. One layer, and no change to a contract, schema or auth rule. A bug fix inside an existing auth or session flow that restores its intended behaviour is SMALL | Brief plan (scope + 1-5 numbered checks the result must meet) → implement → `testing` gates → `verify`. Intent/spec only if asked. |
| **COMPLEX** | New feature; more than one subsystem; schema or data-model change; a change to who may do what, or to a token or session policy; public API; security-sensitive; CI/CD or infrastructure; cross-device sync; architectural refactor; coordinated frontend/backend/database work | `intent-planner` (intent + spec + plan review) → implement → `testing` gates → `security-reviewer` if auth, session tokens, rate limits, the CSP, secrets or user-controlled output changed → `verify` → fix → verify until PASS. |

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
    after a PASS voids it. A stop hook in each tool enforces this; the fix loop and when
    to stop are in `.claude/rules/orchestration.md`.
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
        (ESLint + Stylelint). CI also fails on `npm run format:check` (Prettier, `apps/quant/`,
        `scripts/`, YAML and JSON included); `npm run format` fixes it. After a UI change
        run `python3 scripts/check_ui_standards.py` too.
    *   *`shared/` and `apps/`:* the gates in `.claude/rules/apps-migration.md`.
    *   *Quant frontend:* `npm --prefix apps/quant` with `run typecheck`, `run lint` and
        `test`. Run the tests on their own. After a dependency
        or build change add `run build`, `run check:budget` and `run check:boundaries`.
    *   **Install the dependencies before you judge a failure.** Without them both suites
        fail with missing-module errors that read like broken code. Run
        `npm ci --no-audit --no-fund` (and `npm --prefix apps/quant ci` for Quant), then
        `python3 -m venv server/.venv && server/.venv/bin/pip install -r
        server/requirements.txt -r server/requirements-dev.txt`. Use the venv: the files
        are hash-pinned (ADR-021), so installing over a distro package can fail.
    *   **Resolve the toolchain; do not assume it is missing.** `node`, `npm`,
        `pytest` and `ruff` are all on PATH in CI and in Claude Code web sessions.
        Some local shells differ, so run `command -v node npm pytest ruff` first and,
        if something really is absent, look in `/opt/node*/bin`, `server/.venv/bin`
        and `~/.local/bin` before concluding you cannot run a gate. Skipping a gate is
        a last resort and must be stated explicitly in your report.
*   **Generated Counts and Hashes:** two CI gates recompute things you can invalidate by hand.
    *   `python3 scripts/check_docs.py --fix` — line counts, grep yields and token
        estimates in `.claude/rules/navigation.md` and
        `.claude/rules/reference-docs.md`, plus per-module counts in
        `docs/JAVASCRIPT.md` and `docs/TESTING.md`.
        **Rule:** after any task that modified `.md` files or tracked assets, run
        `python3 scripts/check_docs.py --fix --show-tokens` and display the token
        table in your final response.
    *   `python3 scripts/check_csp_hashes.py` — the three pinned `sha256-` hashes in
        `frontend/index.html`'s CSP. **Editing any inline `<script>` in `index.html`
        invalidates one of them and fails CI.** There is no `--fix`: on failure it
        prints the exact `sha256-` value to paste into `script-src`. Note that
        `npm run format` reformats inline scripts and breaks the hashes, which is why
        `index.html` is in `.prettierignore`.
*   **Assumptions:** List any critical assumptions made about the existing code or environment.