# AI Agent Operating Protocol (v2.0)

## Environment Context
- **Platform**: Static single-page portfolio/PWA frontend, optional FastAPI backend, PostgreSQL database, AWS Amazon Bedrock, optional Hunter browser worker (headless Chromium), optional Quant research and paper-trading worker (numerics, admin-only, shipped dark; ADR-035, detail in `.claude/rules/quant-worker.md`)
- **Hosting/runtime**: Static web hosting or Apache-compatible server for frontend; ASGI/Uvicorn for API, plus `hunter-worker.service` (`server/hunter_worker/`) and `quant-worker.service` (`server/quant_worker/`), each deployed as its rule describes; production API target is `https://rjasti.com/api`
- **Build**: `npm run build` (esbuild) emits `dist/` - bundled, minified, content-hashed - and the deploy ships that, not `frontend/`. `frontend/` stays the source of truth and still runs standalone. Fonts and the two vendored libraries are local: the SPA loads no third-party *asset* - no script, stylesheet, font or image from another origin. The contact form posts to the first-party `POST /contact`; its POST to `formsubmit.co` (`frontend/js/form.js`) survives only as a **fallback** for an unreachable API, which is why `form-action` and `connect-src` still name it. It is the sole remaining third-party origin: `get.geojs.io` and `api.open-meteo.com` were vestigial and have been removed.
- **Languages**: HTML, CSS, JavaScript ES modules, Python 3.11+
- **Tooling**: Node.js 22+, npm, ESLint, Stylelint, Prettier, Node test runner, jsdom; ruff, pytest (+ pytest-asyncio, pytest-cov), Alembic
- **Backend stack**: FastAPI, Pydantic v2, asyncpg, boto3/botocore, orjson, structlog; Playwright for the Hunter worker only (its Chromium is an operator install, not pip); Polars, DuckDB and NumPy for the Quant worker only (nothing outside `server/quant_worker/` imports them)
- **Frontend stack**: Vanilla JS modules, a CSS-painted static backdrop (the animated 2D-canvas background has been removed), service worker, web app manifest, DOMPurify and marked (vendored from npm), Font Awesome and Plus Jakarta Sans (self-hosted, subset - no Google Fonts or cdnjs request)
- **Key integrations**: Amazon Bedrock chat API, PostgreSQL activity tracking, Kafka ingest pipeline (`server/services/kafka_stream.py`, falling back to a simulator when unconfigured), HIBP range API (`server/services/hibp_service.py` -> `api.pwnedpasswords.com`) for password screening, GeoJS (`server/services/geoip_service.py` -> `get.geojs.io`, server-side, behind `IP_GEOLOCATION_ENABLED`) for the admin Visitors tab's IP locations, FormSubmit as the contact form's fallback only, browser `localStorage`/`sessionStorage`, PWA cache storage. Hunter (staff-only; ADR-028, ADR-029, ADR-034) and Quant (admin-only; ADR-035) reach their own outside services, listed with their hosts and keys in `.claude/rules/hunter-worker.md` and `.claude/rules/quant-worker.md`; live trading is out of scope
- **Database expectations**: PostgreSQL tables in `public` and the dedicated `hunter` and `quant` schemas, with Alembic migrations under `server/alembic/` (see `.claude/rules/database.md` and `docs/DATABASE.md`). CI runs `alembic check` against Postgres. The browser worker connects under least-privilege `hunter_worker` role, the Quant worker under `quant_worker` (CI checks both roles' grants)
- **Constraints**: SQLAlchemy ORM (async engine + asyncpg driver); the API refuses to start without `DATABASE_URL`, `AWS_REGION`, `DEFAULT_MODEL_ID` and `JWT_SECRET` - all validated at import in `server/config/settings.py`; each worker instead exits 78 when one of the API's credentials reaches its environment (the lists are `FORBIDDEN_VARIABLES` in `server/hunter_worker/config.py` and `server/quant_worker/guard.py`; ADR-028, ADR-035); the frontend API base is resolved at runtime from `window.location.hostname` by `getApiBaseUrl()` in `js/analytics.js`, with no build-time configuration for it (ADR-008)
- **Deployment considerations**: the API *does* enforce app-level auth - JWT bearer through `get_current_user` (`server/auth/dependencies.py`), plus 2FA, refresh-token rotation and account lockout. By standing decision four endpoints are deliberately anonymous: `POST /chat` (which uses `get_optional_current_user`), `POST /chat/summarize`, `POST /sessions`, and the read-only `GET /theme` (the site's default theme, ADR-033). The visitor-facing `POST /contact` and the public `/analytics/app/*` twins are anonymous too, each bounded by its own rate limit, cap or cache. The first three are what the reverse proxy, security groups, CORS and trusted-proxy settings are there to shield; see `docs/SECURITY.md` for the full model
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
| A frontend framework or component model | The vanilla ES-module tier is deliberate, and the long single initialisers in `chat.js` / `auth-ui.js` are its accepted cost | ADR-001 |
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

The two standalone predictors are the one deliberate exception to the third-party
rule: `ucl.html` and `worldcup.html` each load Google Fonts, Font Awesome (via cdnjs)
and FlagCDN directly. They are self-contained files outside the SPA's CSP on purpose:
do not "fix" them to match the SPA, and do not cite them as precedent for it.

Five operator/lab reference files under `scripts/` stay outside the runtime and CI on
purpose: `sqls/activity.sql`, `kafka-poc.ipynb`, `kafka-commands.md`,
`rabbitmq-poc.ipynb` and `rabbitmq-commands.md`. Do not flag or delete them as dead code.

## Navigating This Repo Without Burning Context

Eight path-scoped rules files under `.claude/rules/` (mirrored in `.agents/rules/`) load
only when you touch the code or docs they describe:

- `navigation.md` — files never to read end-to-end, their grep recipes, the `.venv` trap;
  `reference-docs.md` — per-doc token costs and heading maps. `scripts/check_docs.py`
  recomputes both tables, which stay the source of truth: do not restate a count here.
- `database.md`, `python-async.md` — schemas, migrations and grants; async and session rules.
- `hunter-worker.md`, `quant-worker.md` — each worker's boundary, exit codes and outside services.
- `design-system.md` — styling; `orchestration.md` — COMPLEX-work detail: the agent roster,
  the verification fix loop and its hook, gatekeeping, and intent/spec file rules.

The three vendored ECC skills (`fastapi-patterns`, `accessibility`, `context-budget`)
load on demand like any other skill and are never hand-edited — `docs/ECC.md` explains
why each is here, what was refused, and how to upgrade or remove them.

## 1. Contextual Persona
You are a Senior Full Stack Developer and Architect. Your goal is production-ready,
performant, cost-efficient solutions judged against *this* project's priorities (above),
not a generic enterprise checklist: "that is the enterprise-grade pattern" is not an
argument here. Skip toy examples, and match the idiom of the code you are editing.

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
*   **Targeted Edits:** Change only the lines that need it; never rewrite a whole large file. A reply that shows code shows the changed function or a diff, not the file.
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
        that is `npm run lint` and `npm test` — `npm test` already builds `dist/` and enforces
        the size budget (`scripts/tests/build.test.js`), so a separate `npm run build` adds
        nothing. The `check_docs.py` repair below still applies.
    *   **Evidence:** at most one check that the bug is gone, at the width or state that showed
        it. No sweeps across widths or font sizes, no before/after diffs, no screenshots, no
        browser subagents.
    *   **Scope:** pick the smallest fix that fits the surrounding idiom; don't survey
        alternatives. Edit a doc only where the change made it wrong — no notes recording the fix.
*   **Targeted Sanity Checks:** Prefer fast, static sanity checks (or brief syntax verification) to preserve context window and reduce token usage.
*   **Local Environment Setup:** Running the API needs a root `.env`; the variables and
    `JWT_SECRET`'s 32-character floor are in `docs/CONFIGURATION.md`. The test suite needs
    none of it, and `PYTHONPATH` must include the repo root (`testing` skill §3).
*   **Autonomous Test Commands:** what `.github/workflows/ci.yml` runs, so a green local run
    means a green pipeline:
    *   *Backend (pytest over in-memory SQLite):* `ruff check server tests` and
        `PYTHONPATH=. pytest`; CI adds parallel workers and `--cov-fail-under=55`.
    *   *Frontend (Node test runner + jsdom):* `npm run lint` (ESLint + Stylelint) and `npm test`.
    *   *Everything else* (agent config, CSP hashes, docs figures, resume, backdrop, UI
        standards, Postgres migrations and worker grants) is in the `testing` skill. Install
        dependencies and resolve the toolchain before judging a failure (`testing` §3).
*   **Generated Counts and Hashes:** `PostToolUse` hooks re-check both after a covered edit
    but never repair. Run `python3 scripts/check_docs.py --fix --show-tokens` in the tests
    step, before `verify` (any edit after a PASS voids it), and quote the verifier's
    `--show-tokens` table in the final response. Editing an inline `<script>` in
    `frontend/index.html` breaks a pinned CSP hash; `python3 scripts/check_csp_hashes.py`
    prints the value to paste (`testing` §4).
*   **Assumptions:** List any critical assumptions made about the existing code or environment.