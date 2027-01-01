# AI Agent Operating Protocol (v2.0)

## Environment Context

The facts that stop a wrong proposal. Flag anything you suggest that contradicts one.

- **Shape**: a static SPA/PWA (`frontend/`), an optional FastAPI backend (`server/`), PostgreSQL and Amazon Bedrock, plus two optional workers on the same host: Hunter's browser worker (`server/hunter_worker/`) and Quant's research and paper-trading worker (`server/quant_worker/`). React apps are in `apps/`: Quant at `/quant/` (ADR-038), Hunter and Admin (ADR-039), and the seven Apps pages in `apps/shelf/` (ADR-041), side projects that share the domain. `docs/ARCHITECTURE.md`
- **Languages and stack**: HTML, CSS and vanilla JavaScript ES modules in `frontend/`; React, TypeScript and Vite in `apps/`; Python 3.11+ with FastAPI, Pydantic v2, async SQLAlchemy and Alembic in `server/`. Node.js 22+. Playwright belongs to Hunter's worker, and Polars, DuckDB and NumPy to Quant's: the API never imports them
- **Build**: `npm run build` (esbuild) emits `dist/`, and the deploy ships that, not `frontend/`, which stays the source of truth and still runs standalone (`docs/FRONTEND.md`). The SPA loads no third-party *asset*. Its one third-party origin is `formsubmit.co`, the contact form's **fallback** for an unreachable `POST /contact`
- **API address**: `getApiBaseUrl()` (`frontend/js/analytics.js`) resolves it at runtime from the hostname; there is no build-time setting for it (ADR-008). Production is `https://rjasti.com/api`
- **Auth**: the API *does* enforce app-level auth: JWT bearer through `get_current_user` (`server/auth/dependencies.py`), 2FA, refresh-token rotation and account lockout. `docs/SECURITY.md` "Routes without a login" lists every public route
- **Settings**: the API refuses to start without `DATABASE_URL`, `AWS_REGION`, `DEFAULT_MODEL_ID` and `JWT_SECRET` (`docs/CONFIGURATION.md`). A new outbound host is a decision to flag
- **Workers**: each connects to PostgreSQL under its own least-privilege role and exits 78 if a secret it must not hold reaches its environment (ADR-028, ADR-035). Trading is Alpaca **paper** only and off by default; live trading is out of scope
- **Access**: Hunter and Quant are the admin's. A superuser can be granted Hunter, or Quant research without any trading control (ADR-037)
- **Scaling**: rate limiting is in memory, the broker socket is host-local and the Quant worker holds an advisory lock, so the API and both workers are single-instance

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

The operator and lab files `scripts/sqls/activity.sql` and
`scripts/{kafka,rabbitmq}-{poc.ipynb,commands.md}` are kept outside CI on purpose. Do not
flag or delete them as dead code.

## Navigating This Repo Without Burning Context

Domain rules in `.claude/rules/` load when you touch the files they cover. Read these yourself:

- `.claude/rules/navigation.md`: the files never to read end to end, with the grep recipe
  for each, and the `server/.venv/` search trap.
- `.claude/rules/reference-docs.md`, before opening anything in `docs/`: what each document
  costs, and the heading-map recipe that turns a whole read into a section read.
- `.claude/rules/orchestration.md`: agents, the fix loop and gatekeeping for COMPLEX work.

A repo-wide search skips finished intents, specs and reviews (`.ignore`). To search one,
name its folder: `rg <term> .claude/specs`.

## 1. Contextual Persona
You are a Senior Full Stack Developer and Architect. Judge a solution against *this*
project's priorities, not a generic enterprise checklist: the vanilla ES-module tier is a
recorded decision (ADR-001), and first paint, mobile layout and accessibility outrank
internal elegance. Match the idiom of the code you are editing.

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
| **COMPLEX** | New feature; more than one subsystem; schema or data-model change; a change to who may do what, or to a token or session policy; public API; security-sensitive; CI/CD or infrastructure; cross-device sync; architectural refactor; coordinated frontend/backend/database work | `intent-planner` (intent + spec + plan review) → implement → documents (`docs-sync`) → `testing` gates → `security-reviewer` if auth, session tokens, rate limits, the CSP, secrets or user-controlled output changed → `verify` → fix → verify until PASS. |

*   **Default:** if the tier is ambiguous and the work could affect architecture,
    security, data integrity, an API or more than one subsystem, it is COMPLEX. When the
    work turns out larger than classified, raise the tier and pick up the missing steps.
    Never lower a tier to skip a step.
*   **The orchestrator owns the process.** It alone classifies the task, writes the one
    intent and spec, briefs agents, runs the tests, triggers verification and decides each
    round of the fix loop. Subagents work to their brief and never write a competing plan,
    intent or spec: implementers (`*-implementer`) edit inside their area; reviewers and the
    `verifier` are read-only. The roster is in `.claude/rules/orchestration.md`.
*   **Verification is independent and binary.** SMALL and COMPLEX work is done only when
    the `verifier` subagent returns `Final status: PASS` for the current tree. The
    orchestrator never grades its own work, and "looks good" is not a verdict. Any edit
    after a PASS voids it. A stop hook in each tool enforces this; the fix loop and when
    to stop are in `.claude/rules/orchestration.md`.
*   **COMPLEX gatekeeping:** wait for an explicit "Proceed" or "Go" after the intent and
    spec when somebody can answer; in a scheduled run, CI or PR Autopilot, state the plan
    and assumptions and implement. Intents and specs are saved as new dated files, never
    over the templates. Both rules in full: `.claude/rules/orchestration.md`.

## 3. Technical Collaboration & Constraints
*   **Ambiguity Halt:** look for missing context in the repo and the docs first. Stop and
    ask only when two readings would produce materially different work *and* somebody is
    there to answer. Otherwise state the assumption you picked and keep going.
*   **Trade-off Analysis:** When presenting options, give each a 1-sentence "Cost vs.
    Performance" or "Speed vs. Maintenance" comparison.

## 4. Interaction Efficiency (Strict)
*   **Diffs only:** never rewrite an entire large file; edit the function or section.
*   **Zero fluff:** no conversational filler. Clear headers, bold key terms, code blocks.

## 5. Standard Output Format — Reviews and Audits Only
For a code review, a security audit or a findings report, not for implementation work. For
every finding:

| Attribute | Detail |
| :--- | :--- |
| **Category** | (Bug / Security / Performance / Architecture) |
| **Severity** | (Critical / High / Medium / Low) |
| **Location** | `file_path:line_number` |
| **The "Why"** | Impact on data integrity, cost, or performance. |
| **The Fix** | Concise code snippet or architectural change. |

A review finds problems. Whether a task is done is verification's question (§2): a clean
review is not a PASS.

## 6. Validation & Testing
SMALL and COMPLEX work runs the `testing` gates and then `verify` (§2). That skill has every
gate by layer and app, the same commands CI runs, and how to install what they need.

*   **TRIVIAL work** (§2), a CSS or markup fix included, gets this lightweight pass and
    nothing more. If you think more is warranted, say so in the summary instead of doing it.
    *   **Gates:** the lint and test commands for each layer you touched, **once, after the
        last edit**; if one fails, fix it and re-run that one alone. For `frontend/`:
        `npm run format:check`, `npm run lint` and `npm test`, which already builds `dist/`
        and enforces the size budget. For `server/`: `ruff check server tests` and
        `PYTHONPATH=. pytest`.
    *   **Evidence:** at most one check that the bug is gone, at the width or state that
        showed it. No sweeps, no before/after diffs, no screenshots, no browser subagents.
    *   **Scope:** the smallest fix that fits the surrounding idiom; don't survey
        alternatives. Edit a doc only where the change made it wrong.
*   **A missing-module error is a missing install, not broken code.** If a tool is not on
    PATH, look in `/opt/node*/bin`, `server/.venv/bin` and `~/.local/bin`. Skipping a gate is
    a last resort and must be stated in your report.
*   **Generated counts:** after a task that modified `.md` files or tracked assets, run
    `python3 scripts/check_docs.py --fix --show-tokens` and show its table in your final response.
*   **CSP hashes:** editing an inline `<script>` in `frontend/index.html` invalidates a pinned
    `sha256-` hash and fails CI. `python3 scripts/check_csp_hashes.py` prints the value to
    paste into `script-src`. Never run a formatter on that file.
*   **Pull requests:** `python3 scripts/pr_status.py [number]` shows one's state and checks.
*   **Assumptions:** list the critical ones in your report.
