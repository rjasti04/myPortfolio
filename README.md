# rjWebApp

Personal portfolio and web application for Rajeev Jasti ([rjasti.com](https://rjasti.com)).

Two deployable tiers live in this repository:

- **`frontend/`** — a static, framework-free single-page site and installable PWA:
  hash-routed sections (with icon-only mobile bottom nav, dismissible wayfinding hint
  and section-to-section bridges), an interactive command prompt and `⌘K`
  palette, a live session-activity dashboard (with panel onboarding subtitles),
  an AI chat widget (starter chips, expand-to-`#ai`, synced status and local
  feedback) and full-page view, a live theme customizer (preview pill, undo
  stack and live WCAG AA contrast check), standalone Dev Tools & arcade apps
  (shared `?` shortcuts sheet), and a full account UI (register, login, 2FA
  with single-use recovery codes, magic links, password reset, session management).
- **`server/`** — an optional FastAPI service (`rjWebApp API`, v2.0.0) providing
  JWT authentication, anonymous activity ingest and streaming, and Amazon
  Bedrock–backed chat with conversation persistence.

The frontend runs standalone. Every backend-dependent feature degrades quietly
when the API is unreachable, so the portfolio itself never depends on it.

**Hunter** (`/hunter`, ADR-027) is a job-application copilot for the admin and
any superuser granted the `hunter` permission (ADR-037) that
spans both tiers, plus a browser worker (`server/hunter_worker/`) and a Manifest
V3 extension (`extension/hunter/`). Phase 3 (ADR-029) adds:

- a portal vendor registry — Workday, iCIMS, SuccessFactors, Taleo, Oracle
  Recruiting Cloud and MyGreenhouse, all experimental and dark until enabled
  per vendor;
- the "Send to Hunter" extension, which holds no credential and only opens
  Hunter's share target;
- resume experiments with A/B statistics, and retargeting suggestions;
- H-1B / LCA sponsor data from public USCIS and DOL files;
- translation and LinkedIn-ready profile text.

Hunter also matches LinkedIn and Indeed jobs to the same job on the employer's
Greenhouse, Lever, Ashby or Workday board and, in Autonomous mode, applies
there (portal accounts sit behind a per-vendor opt-in). It never automates
LinkedIn or Indeed.

In Profile → "AI model" a Hunter user can also save their own Amazon Bedrock API
keys (label, region, model id), each probed before it is saved, and pick the
active one; the default is the System key — the instance role plus
`HUNTER_MODEL_ID` (ADR-030). Personal keys stay off unless
`HUNTER_MODEL_KMS_KEY_ID` is set.

**Quant** (ADR-035) is a research and paper-trading worker
(`server/quant_worker/`) over its own `quant` schema; all four PRs (the data
layer; the strategy catalog, backtest engine and validation protocol; the
`/api/quant/*` API and its standalone `/quant/` console (`apps/quant/`, ADR-038); and
Alpaca **paper** trading — the daily cycle, reconciliation, monthly kill
criteria and emailed alerts) ship it dark — every Quant route answers 404 while
`QUANT_ENABLED` is off, and no order reaches Alpaca's paper host unless
`QUANT_PAPER_TRADING_ENABLED` is `true` (the only value either side accepts)
for both the API and the worker and both paper keys are set. Live trading is
out of scope. The admin and any superuser granted the `quant` permission
(ADR-037) use its research side; deployments, limits and every trading control
stay admin-only. Both reach `/quant/` from the account dropdown on `/` and
`/hunter/` (legacy `/quant.html` redirects cleanly via `.htaccess`). All
four ADR-038 PRs are complete: `apps/quant/` ships Overview, Strategies and a
page for each strategy, the 4-step New strategy page, Backtests, a 5-tab Report with
all 78 B2 metrics, Compare, the Paper book, Limits (account, 25 portfolio limits,
budgets and the newest 200 risk events), Data and Alerts, deployed into `dist/quant/`
with legacy `frontend/quant.*` retired.

---

## Table of contents

- [Tech stack](#tech-stack)
- [Repository layout](#repository-layout)
  - [Application layout](#application-layout)
  - [AI and agent tooling layout](#ai-and-agent-tooling-layout)
  - [How the .claude setup works](#how-the-claude-setup-works)
- [Prerequisites](#prerequisites)
- [Quick start](#quick-start)
- [Configuration](#configuration)
- [npm scripts](#npm-scripts)
- [Testing](#testing)
- [Build and deploy](#build-and-deploy)
- [Maintenance helpers](#maintenance-helpers)
- [Documentation index](#documentation-index)

---

## Tech stack

| Tier | Technologies |
| :--- | :--- |
| Frontend | HTML5, vanilla CSS (no preprocessor/framework), ES modules, CSS-painted static backdrop (plus 2D-canvas arcade games), service worker, Web App Manifest, DOMPurify, marked, self-hosted fonts |
| Quant frontend | React 19, TypeScript, Vite 6, Tailwind v4, Radix UI, TanStack Query & Table, React Router v7, tree-shaken ECharts, self-hosted Barlow & Barlow Semi Condensed (`apps/quant/`, ADR-038) |
| App shelf | React 19, TypeScript, Vite 6, CSS modules, pages prerendered to HTML, own service worker, self-hosted fonts; `connect-src 'none'` (`apps/shelf/`, ADR-041) |
| Build | esbuild (bundling, minification, content hashing) via `scripts/build.mjs` |
| Backend | FastAPI, Pydantic v2, SQLAlchemy 2 (async) + asyncpg, Alembic, boto3/Amazon Bedrock, structlog, aiokafka, aiosmtplib, httpx; Polars, DuckDB and NumPy in the Quant worker only |
| Auth | PyJWT (HS256), bcrypt, pyotp (TOTP), qrcode, Have I Been Pwned range API |
| Database | PostgreSQL (SQLite + aiosqlite in the test harness) |
| Tooling | Node.js test runner + jsdom, ESLint, Stylelint, Prettier, Vitest, vitest-axe, Playwright (`apps/quant/`, `apps/shelf/`), pytest, pytest-asyncio, pytest-cov, ruff |
| CI/CD | GitHub Actions → rsync/SSH to EC2 (Apache for static, systemd + Uvicorn for the API) |

`frontend/` stays 100% vanilla ES modules + CSS; the React apps live beside it in `apps/` (ADR-038, ADR-039, ADR-041).

---

## Repository layout

### Application layout

```text
.
├── frontend/                    # Static SPA + PWA (source of truth, runs standalone)
│   ├── index.html               # Single page: all 8 sections, CSP, inline theme bootstrap, pre-boot section router
│   ├── styles.css               # ~11k lines, 25 `#region` blocks (grep '#region' for a map)
│   ├── activity.css / chat.css  # The Activity section; the chat window and AI page. Fetched on demand
│   ├── styles/                  # Design-token reference (tokens.css): live tokens plus proposed ones; no page links it and the build skips it
│   ├── auth-modal.css           # Account modal, 2FA and session UI; fetched on demand
│   ├── app-chrome.css / app-shared.css # Shared header/footer chrome, app-switcher and `?` shortcuts sheet for standalone apps
│   ├── fonts.css / fonts/       # GENERATED by scripts/vendor_fonts.py — do not hand-edit
│   ├── sw.js                    # Service worker (precache + runtime caching strategies)
│   ├── manifest.json            # PWA metadata
│   ├── .htaccess                # Apache canonical-URL rewrites, compression, caching and security headers
│   ├── js/                      # ES modules — see docs/JAVASCRIPT.md
│   │   ├── app-shared/          # Shared standalone app utilities: app-shortcuts.js (`?` trigger & sheet), app-switcher.js, theme-prepaint.js (light default), predictor-chrome.js
│   │   ├── arcade/              # Arcade games: engine, input, audio synth, and 6 games
│   │   ├── diff/                # Text diff calculation, tokenisation, and line alignment
│   │   ├── json/                # JSON parser, validator, JSONPath engine, and converters
│   │   └── terminal/            # Command prompt: registry, output, history, keymap, palette
│   ├── arcade.html / arcade.css # Standalone retro arcade games (2048, Tetris, Flapper, Stack, Snake, Breaker)
│   ├── diff.html / diff.css     # Standalone developer tool: in-browser text diff workbench
│   ├── json.html / json.css     # Standalone developer tool: zero-eval JSON parser, JSONPath & converter
│   ├── admin.css                # Styles for the SPA's App activity view, linked `disabled` from index.html (the Admin dashboard is apps/admin/)
│   ├── privacy.html / privacy.css # Static privacy policy
│   ├── profile-cutout*.{png,webp} # GENERATED by scripts/generate_profile_cutout.py — the landing portrait's front face
│   ├── profile-cutout-back*.{png,webp} # GENERATED by the same script — the face it flips to
│   ├── *-preview.png            # GENERATED by scripts/generate_social_previews.py — Open Graph cards
│   ├── brush-backdrop.webp      # GENERATED by scripts/generate_brush_backdrop.py — painted panel behind the landing portrait
│   ├── launch/                  # GENERATED by scripts/generate_launch_images.py — iOS standalone launch screens
│   ├── vendor/                  # DOMPurify + marked, copied verbatim from npm
│   ├── tests/                   # Node test runner + jsdom suites (87 `*.test.js` files, incl. `uiux-flows.test.js`)
│   ├── worldcup.html            # Standalone side project, served at /worldcup (2026 World Cup bracket predictor, retired)
│   └── ucl.html                 # Standalone side project, served at /ucl (2026/27 Champions League bracket predictor)
├── apps/portfolio/              # React version of the SPA (ADR-039): built and tested in CI, not deployed yet; see its README
├── apps/hunter/                 # Hunter, the job-application copilot, in React (ADR-039), served at /hunter/; see its README
├── apps/admin/                  # The Admin dashboard in React (ADR-039), served at /admin/ (`/admin.html` lands there); see its README
├── apps/quant/                  # Independent Quant UI (ADR-038, PRs 1–4 complete; `base: '/quant/'`, staged into `dist/quant/`)
│   ├── index.html / public/     # Strict CSP, `noindex, nofollow`, `.htaccess`, `quant-prepaint.js`
│   ├── src/                     # `--q-*` dark/light tokens, UI primitives, lazy ECharts suite, typed `quant.py` client, Web-Lock JWT SSO + Password/2FA Login, Step-Up TOTP, Job Tracker, `Cmd+K` palette, `AppShell`, 11 lazy pages from Overview to Alerts, 16 Vitest/`vitest-axe` suites
│   ├── e2e/                     # Playwright E2E (`auth.spec.ts`, `shell.spec.ts`, `desk-core.spec.ts`, `research-charts.spec.ts`, `ops-execution.spec.ts`)
│   └── scripts/                 # `check-budget.mjs` (<= 120/25 KiB gzip, lazy ECharts) & `check-boundaries.mjs`
├── apps/shelf/                  # The Apps pages rebuilt in React (ADR-041), one release at a time; served at their old addresses, copied over the portfolio's dist/; see its README
│   ├── cron.html / crypto.html  # One entry per page, with its metadata and strict CSP (`connect-src 'none'`)
│   ├── src/                     # `engines/` (cron, regex, digests, JWT, time), `apps/cron/` (Schedule with a draggable dial, day buttons and clock-change warnings; Pattern with a replace preview), `apps/crypto/` (Everything from one text, digest and HS-signature JWT checks, Generate, Time), `shell/`, `prerender.tsx`, `worker/shelf-sw.js`
│   ├── tests/ / e2e/            # Vitest (unit, carry-over links and stored values, built pages) and Playwright
│   └── scripts/                 # `check-budget.mjs`, `check-boundaries.mjs`, `finish-build.mjs`, `serve.mjs`
├── shared/                      # Framework-free TypeScript for the four-app migration (ADR-039): API address, session contract, wire types; not used in production yet
├── server/                      # FastAPI service — see docs/BACKEND.md
│   ├── main.py                  # App factory, middleware stack, dual-prefix router mounting
│   ├── config/                  # env readers, settings, Bedrock clients + concurrency slots
│   ├── db/                      # database.py (async engine, session factory, declarative Base), types.py, and the hunter/quant worker grant matrices
│   ├── models/                  # SQLAlchemy ORM models (models/hunter/: the `hunter` schema, 27 tables; models/quant/: the `quant` schema, 28 tables)
│   ├── schemas/                 # Pydantic request/response models (hunter*.py per Hunter area; quant.py)
│   ├── routes/                  # APIRouter definitions (hunter_*_routes.py: automation, insights, language, sponsors, ai, ...; quant_routes.py: the /quant API, research for the `quant` permission, trading admin-only)
│   ├── controllers/             # Session, event and system handlers
│   ├── services/                # auth, bedrock, chat history, kafka/ingest, hibp, email, contact inbox, 2FA recovery codes; services/hunter/ for Hunter
│   │                            #   (Phase 3: portal_vendors, variants/abstats, retarget, sponsors, translate, linkedin_text; ai_keys for personal Bedrock keys;
│   │                            #   employer match: board_registry, board_resolver, employer_match, board_directory, job_search_api)
│   │                            #   services/quant/ for the Quant API: deployments, limits, monitoring, presets, preset_check (a read-only operator CLI), research, tickers, instruments_catalog, alerts (the `quant-alert-watcher` lifespan task); limits also runs the `quant-arming` lifespan task, which publishes the API's half of the paper-trading gate
│   ├── hunter_worker/           # Hunter's Playwright browser worker (no AWS credential; secrets via the broker socket)
│   │   └── adapters/            # ATS form adapters (greenhouse, lever, ashby, workday) and portal adapters (portal, icims, successfactors, taleo, oracle, mygreenhouse); drivers.py picks one
│   ├── quant_worker/            # Quant's numerics worker (no JWT secret, no AWS credential): guard, config, jobs, scheduler, child (each job in its own memory-capped process), runs (closes runs a dead job left open), incidents (its own alerts), broker_check (checks tickers against Alpaca's asset flags); runs ingest, backtest, sensitivity_grid, trading_cycle, monitoring and broker_check jobs
│   │   ├── data/                # Sharadar ingest, Parquet lake, point-in-time helpers, snapshots, in-house Fama-French factors, the `quant.instruments` reference (instruments.py)
│   │   ├── catalog/             # Six strategy templates, their Pydantic parameter schemas, write-once pre-registration, A0 primitives
│   │   ├── engine/              # Panel builder, cost table, fills, simulator (incl. combined netted runs), B2 metrics, research.py (the backtest and sensitivity_grid jobs)
│   │   │   └── validation/      # PBO, bootstrap, sensitivity grid, gates/verdict, placebos, robustness, benchmarks, walk-forward, protocol
│   │   ├── alloc/               # Dollar limits, §10 thresholds, risk budgets, policy.py (threshold defaults, C2 limit table, ramp; read by the API too), plus netting, clusters, portfolio, account and risk for the trading cycle
│   │   ├── broker/              # Alpaca paper client (a paper-only host enum: the live host is unreachable), FakeBroker, dry-run wrapper, Alpaca asset flags
│   │   ├── cycle/               # The daily trading cycle: nine steps, journal-before-submit, reconciliation, NAVs, shadow book
│   │   ├── monitor/             # A7 kill-criteria statistics; job.py, the monthly kill-criteria job
│   │   └── deploy/              # quant-worker.service
│   ├── auth/                    # JWT helpers, dependencies, analytics session tokens
│   ├── middlewares/             # request id, body size, rate limit, server timing
│   ├── utils/                   # IP resolution, role normalisation, logging config
│   ├── alembic/                 # Migrations (48 revisions, single head; c5d6e7f8a9b0 adds the `quant` schema, d6e7f8a9b0c1 adds `quant.instruments`, e8f9a0b1c2d3 adds the superuser `perm_*` columns, f9a0b1c2d3e4 adds `quant.controls.api_paper_armed`/`api_armed_at`, a0b1c2d3e4f5 stops the `quant_worker` role writing them, b1c2d3e4f5a7 records where a derived universe came from, c4d5e6f7a8b0 adds the `broker_check` job kind, head d5e6f7a8b9c1 adds a deployment's activation reason)
│   └── requirements*.{in,txt}   # Direct deps (.in) and generated hash-pinned locks (.txt)
├── tests/                       # Automated test suites
│   ├── backend/                 # pytest suites (unit + integration; tests/backend/quant/ for the Quant models, grants, worker guard, jobs, ingest, factors, catalog, templates, engine, costs, metrics, validation, monitor, research, instruments, deployments, the /quant routes, and PR 4's broker, allocation, limits, risk, alerts, cycle, scheduler and fault suites)
│   ├── evals/                   # Amazon Bedrock chat persona and prompt regression suites
│   └── tooling/                 # Hook integrity, CI configuration, developer tool and PR Autopilot (test_pr_autopilot_*.py) tests
├── extension/hunter/            # "Send to Hunter" Manifest V3 extension: no credential, opens Hunter's share target; loaded unpacked, not shipped in dist/
├── content/                     # Source-of-truth structured data (resume.json)
├── scripts/                     # build.mjs, CSP hash check, docs drift check, worker-grant checks, font vendoring, image helpers, broker labs & SQL queries
│   ├── pr_autopilot/            # PR Autopilot orchestrator (stdlib only; PYTHONPATH=scripts python3 -m pr_autopilot) — see docs/AUTOPILOT.md
│   ├── sqls/                    # Standalone operator SQL queries (activity.sql)
│   └── tests/                   # Node suite for build caching, size budgets, CSP and vendored libs
├── docs/                        # Documentation set (see index below)
├── assets/                      # Generator sources (icon, headshot, landing portrait, paint swipe) — deliberately outside the published web root
├── .github/workflows/           # ci.yml runs every check; deploy.yml re-runs them on main only if the PR's run didn't cover that tree, then deploys; pr-autopilot*.yml run PR Autopilot
├── .github/pr-autopilot.json    # PR Autopilot policy: required checks, attempt limits, forbidden and approval-required paths, agent budgets
└── AGENTS.md                    # Single source of truth for AI-agent operating rules
```

### AI and agent tooling layout

```text
.
├── AGENTS.md                    # Single source of truth for AI-agent operating protocol (v2.0), personas, and rules
├── REVIEW.md                    # The one review policy, for every tool and reviewer: automatic Criticals (ADRs, auth, worker isolation, paper trading), the repo's own guards, the output format (AGENTS.md §5)
├── .claude/                     # Claude Code configuration & agent orchestration
│   ├── CLAUDE.md                # Claude Code entry point (imports @../AGENTS.md); Claude-only text: tier skills, model pin, hooks, vendored skills
│   ├── settings.json            # Permissions deny-list, pinned model, hook wiring, enabled plugins
│   ├── settings.local.json      # Per-machine overrides (enabled MCP servers)
│   ├── agents/                  # Implementer, reviewer and verifier subagents (AGENTS.md §2 roles)
│   │   ├── backend-implementer.md  # Delegated backend/database step of a COMPLEX task
│   │   ├── frontend-implementer.md # Delegated frontend step of a COMPLEX task
│   │   ├── docs-implementer.md     # Audits and synchronizes docs/*.md (excluding docs/review/)
│   │   ├── readme-implementer.md   # Audits and synchronizes README.md with codebase changes
│   │   ├── backend-reviewer.md  # Python/FastAPI/SQLAlchemy expert reviewer, the Hunter and Quant workers and scripts/pr_autopilot/ included
│   │   ├── frontend-reviewer.md # Vanilla ES modules and Quant's React/TypeScript app (apps/quant/): CSP, sanitising, CSS and accessibility reviewer
│   │   ├── docs-reviewer.md     # Documentation accuracy and navigation reviewer
│   │   ├── impact-reviewer.md   # Blast radius of a change outside its diff: callers, consumers, contracts, tests
│   │   ├── performance-reviewer.md # Core Web Vitals, payload size, and query efficiency reviewer
│   │   ├── security-reviewer.md # Auth, CSP, rate-limit, and data-integrity auditor
│   │   └── verifier.md          # Independent PASS/FAIL verdict against the request, spec and gates
│   ├── skills/                  # Domain-specific agent skills (loaded on-demand)
│   │   ├── alembic-guard/       # Migration safety rules, downgrade invariance, and drift checks
│   │   ├── bedrock-eval/        # Bedrock chat evaluation, streaming checks, and guardrail tests
│   │   ├── ci-cd/               # Pinned actions, least privilege, hash-pinned installs, the ci/deploy contract
│   │   ├── frontend-module/     # Vanilla ES module rules & zero third-party asset constraints
│   │   ├── hunter-worker/       # Hunter worker broker verification and Playwright procedures
│   │   ├── intent-planner/      # COMPLEX route: interview, intent + spec, plan review
│   │   ├── kafka-stream/        # Event streaming pipeline, batch flushing & in-memory queue fallback
│   │   ├── pr-autopilot/        # Patch-only rules for PR Autopilot's development and CI remediation agents
│   │   ├── quant-worker/        # Quant worker procedures: env scrub (exit 78), one worker, grants, paper only, memory caps
│   │   ├── review/              # Orchestrator delegating to specialist reviewer subagents
│   │   ├── security-audit/      # Security pre-merge verification checklist
│   │   ├── systematic-debugging/ # Root-cause-first debugging protocol (adapted from Superpowers, MIT)
│   │   ├── test-authoring/      # Writing tests: async pytest on SQLite, Node + jsdom, Vitest and Playwright in apps/quant/, table-driven hook tests
│   │   ├── testing/             # Canonical test-runner protocol across frontend/backend
│   │   ├── tier-trivial/        # Effort level controller for TRIVIAL tasks (low effort)
│   │   ├── tier-small/          # Effort level controller for SMALL tasks (medium effort)
│   │   ├── tier-complex/        # Effort level controller for COMPLEX tasks (xhigh effort)
│   │   ├── fastapi-patterns/    # Vendored ECC skill: FastAPI patterns, schemas, DI, testing
│   │   ├── accessibility/       # Vendored ECC skill: WCAG 2.2 AA accessibility guidelines
│   │   ├── context-budget/      # Vendored ECC skill: Context window consumption auditing
│   │   └── verify/              # Verification loop: brief the verifier, fix → re-verify until PASS
│   ├── rules/                   # On-demand path-scoped agent rules
│   │   ├── database.md          # PostgreSQL table schemas, migration invariants, and worker grants
│   │   ├── design-system.md     # Design token rules and styling constraints
│   │   ├── frontend-js-ui.md    # Component helpers, sanitising and breakpoints for UI in frontend/js/
│   │   ├── hunter-worker.md     # Hunter browser worker broker security and secret isolation
│   │   ├── navigation.md        # Context-efficient navigation and large-file grep map
│   │   ├── orchestration.md     # COMPLEX task routing, subagent roster, and verification loop
│   │   ├── python-async.md      # Structured async concurrency, session lifecycle, and cancellation safety
│   │   ├── quant-frontend.md    # Quant rules (ADR-038)
│   │   ├── quant-worker.md      # Quant worker and API: exit codes, import boundaries, role grants, paper trading only
│   │   └── reference-docs.md    # Documentation token costs and heading map
│   ├── templates/               # Standardized templates for feature development
│   │   ├── intent.md            # Feature requirements capture template
│   │   └── spec.md              # Technical specification template
│   ├── intents/                 # Captured feature requirement records (YYYY-MM-DD-<slug>.md)
│   ├── specs/                   # Technical architecture specifications (YYYY-MM-DD-<slug>.md)
│   ├── ecc/                     # Everything Claude Code integration manifest (install-state.json)
│   ├── scratch/                 # Hook-written session snapshots (compact-state.md)
│   └── hooks/                   # Session, tool and stop hooks
│       ├── _bash_targets.py     # Shared shell-command target parser for the Bash hooks
│       ├── _edit_checks.py      # Linters per edited path and the files the CSP and docs checks cover, for both tools
│       ├── _risk_paths.py       # High-risk and security-sensitive path lists both tools' gates share
│       ├── _secret_patterns.py  # Six vendor-prefixed credential shapes shared by every guard
│       ├── _shell_rules.py      # Shell-command rules both tools' guards import (live migrations, committed migrations and templates, credential exposure, secret files)
│       ├── _workflow_state.py   # Changed-path, fingerprint and note helpers the workflow hooks share
│       ├── auto-lint.py         # Reports Ruff, ESLint, Stylelint and prettier --check findings on an edited file (_edit_checks.py)
│       ├── plan-before-edit.py  # One reminder a session at the first high-risk edit with no intent or spec; never blocks
│       ├── pre-compact.py       # Captures session state snapshot before context compaction
│       ├── protect-bash-writes.py # Prevents unqualified Bash writes, directory traps and credential writes; asks before a live migration
│       ├── protect-lockfiles.py # Prevents accidental modifications to root, Quant and Python lockfiles
│       ├── protect-migrations.sh # Blocks edits to existing Alembic revisions
│       ├── protect-secrets.py   # Blocks credential-shaped text in Write/Edit to tracked files
│       ├── protect-spa-egress.sh # Blocks third-party asset links/scripts in the SPA and `apps/quant/`
│       ├── spa-egress.json      # Egress allowlist read by protect-spa-egress.sh
│       ├── readonly-bash.py     # Read-only Bash command guard
│       ├── session-start.sh     # Web sessions: installs root, Quant and backend dependencies; links the TypeScript language server
│       ├── tier-carry.py        # Reminds orchestrator to carry task tier effort across turns
│       ├── verify-bash-edits.py # Runs the CSP and docs checks after a Bash command writes a file they cover
│       ├── verify-csp.sh        # Validates index.html inline script hashes
│       ├── verify-docs.sh       # Verifies line counts and token metrics in docs
│       └── workflow-gate.py     # Records verifier verdicts and security reviews; sends back unverified or unreviewed work
├── .agents/                     # Antigravity workspace configuration (hooks.json, hooks/, rules/ symlinked to .claude/rules/, skills.json pointing at .claude/skills minus tier-*, plugins/ with a counterpart of every subagent and the local Supabase MCP entry)
├── .ignore                      # Repo-wide ripgrep skips .claude/intents, .claude/specs, docs/review, frontend/vendor
├── .git-blame-ignore-revs       # Prettier reformat commit, hidden from git blame
├── .gitleaks.toml               # gitleaks config for CI's pull-request secret scan
├── ai_prompts/                  # Operational prompt blueprints (sdlc.txt, code_review.txt, to_do.txt)
└── docs/review/                 # Consolidated specialist subagent review findings
```

### How the .claude setup works

The setup is a pipeline of *what is loaded*, *what is guarded*, and *what is verified*.
From the first prompt to the final change, each part fires at a fixed point:

| Part | Where it lives | When it loads or fires |
| :--- | :--- | :--- |
| **Instructions** | `.claude/CLAUDE.md` → `AGENTS.md` | Always, at session start |
| **Rules** | `.claude/rules/*.md` (`paths:` frontmatter) | Only when a matching file is read or edited |
| **Skills** | `.claude/skills/*/SKILL.md` | When a description matches the task, or when invoked; subagents preload their own |
| **Hooks** | `.claude/hooks/*`, wired in `settings.json` | On session, prompt, tool-call, subagent, stop and compaction events |
| **Subagents** | `.claude/agents/*.md` | When the orchestrator delegates a step, review or verification |
| **Plugins** | `enabledPlugins` in `settings.json` | `rj-mods` (local) hooks in at session start; the official plugins act only when invoked |

**1. Session and prompt lifecycle** — classify the task, set effort, route by tier.

```mermaid
flowchart TD
    A([claude starts in repo]) --> B["Load CLAUDE.md → AGENTS.md,<br/>settings.json, enabled plugins"]
    B --> C{{"SessionStart"}}
    C --> C1["session-start.sh<br/>(installs root, Quant and backend deps,<br/>links the TS language server; remote only)"]
    C --> C2["workflow-gate.py<br/>records HEAD as session base"]
    C1 --> D([User prompt])
    C2 --> D
    D --> E{{"UserPromptSubmit"}}
    E --> E1["tier-carry.py<br/>re-states the task's last tier"]
    E --> E2["rj-mods Cache Tax<br/>cold-cache warning"]
    E1 --> F["Orchestrator classifies the task<br/>AGENTS.md §2"]
    E2 --> F
    F --> G["Invoke tier-trivial / tier-small / tier-complex<br/>sets this turn's effort"]
    G --> H{Tier}
    H -->|TRIVIAL| T["Edit directly → lightweight pass"]
    H -->|SMALL| S["Brief plan → implement → testing gates → verify"]
    H -->|COMPLEX| X["intent-planner → Proceed gate → implement → see diagram 3"]
    T --> Z{{"Stop"}}
    S --> Z
    X --> Z
    Z --> Z1["workflow-gate.py<br/>sent back once: high-risk work without a PASS,<br/>or security-sensitive code without a review"]
    Z1 --> Done([Final change and summary])
```

**2. Every tool call** — guards run before and after each edit or shell command, in the
orchestrator and in every subagent.

```mermaid
flowchart LR
    M["Model requests a tool call<br/>(orchestrator or subagent)"] --> P{{"PreToolUse"}}
    P -->|Write / Edit| P1["protect-migrations<br/>protect-spa-egress<br/>protect-secrets<br/>+ plan-before-edit (reminder, never blocks)"]
    P -->|Bash| P2["protect-bash-writes · readonly-bash · protect-lockfiles<br/>(credential writes; asks before live alembic)<br/>+ rj-mods blast radius"]
    P -->|Read| P3["rj-mods read guard<br/>refuses whole-file reads of navigation.md files"]
    P1 --> D1{"exit 2?"}
    P2 --> D1
    P3 --> D1
    D1 -->|yes| BLK["Blocked: reason returned to the model"]
    D1 -->|no| R["Tool runs<br/>(permissions deny-list applies first)"]
    R --> Q{{"PostToolUse"}}
    Q -->|Write / Edit| Q1["verify-csp · verify-docs · auto-lint<br/>+ rj-mods CSP helper"]
    Q -->|Bash| Q2["verify-bash-edits"]
    Q1 --> D2{"exit 2?"}
    Q2 --> D2
    D2 -->|yes| FIX["Gate output returned: the model fixes it"]
    D2 -->|no| NEXT["Result enters the transcript<br/>(rj-mods secret scrubber redacts first)"]
    BLK --> M
    FIX --> M
    NEXT --> M
```

**3. COMPLEX route** — delegation, gates and the independent verdict.

```mermaid
flowchart TD
    A["intent-planner skill<br/>templates → .claude/intents + .claude/specs"] --> B{"User says Proceed?"}
    B -->|no| A
    B -->|yes| C["Orchestrator delegates each step"]
    C --> I1["backend-implementer<br/>fastapi-patterns · alembic-guard"]
    C --> I2["frontend-implementer<br/>frontend-module · accessibility"]
    C --> I3["docs-implementer · readme-implementer"]
    I1 --> G["testing skill: ruff · pytest · npm lint · npm test<br/>check_docs · check_csp_hashes"]
    I2 --> G
    I3 --> G
    G --> SR{"Auth, CSP, secrets, rate limits<br/>or outside-text handling touched?"}
    SR -->|yes| S1["security-reviewer (read-only)<br/>SubagentStart/Stop: workflow-gate.py<br/>stores the review against the sensitive code"]
    SR -->|no| V
    S1 --> V["verify skill briefs the verifier"]
    V --> VS{{"SubagentStart: verifier"}}
    VS --> V1["workflow-gate.py<br/>fingerprints the tree"]
    V1 --> V2["verifier re-runs the gates<br/>readonly-bash.py keeps it read-only"]
    V2 --> VE{{"SubagentStop: verifier"}}
    VE --> V3["workflow-gate.py stores the verdict<br/>(void if the tree changed)"]
    V3 --> R{"Final status"}
    R -->|FAIL| F["Fix exactly what failed<br/>(stop and report after 3 rounds)"]
    F --> G
    R -->|PASS| OK["Stop hook passes: final change<br/>(a PASS does not replace a security review)"]
```

- `{{ }}` hexagons are hook events. Exit code 2 blocks a `PreToolUse` call, or returns a `PostToolUse` gate's output to the model.
- `protect-secrets.py` refuses a Write, Edit or NotebookEdit that puts a credential-shaped value (the shapes in `_secret_patterns.py`) into a tracked file outside the test directories; `protect-bash-writes.py` refuses the same in a command that writes a non-test tracked file or publishes its own text (a commit message, a `gh` body, a diff handed to `git apply`), and answers `alembic upgrade|downgrade|stamp` with an "ask" decision so the owner confirms a live migration (the offline `--sql` form runs unprompted). It also refuses a command that changes, moves or deletes a committed migration or a template. All three shell rules live in `_shell_rules.py`, which Antigravity's guard imports too.
- `PreCompact` runs `pre-compact.py`, which snapshots the branch, tier and active intent/spec to `.claude/scratch/compact-state.md` before the context is compacted.
- `_risk_paths.py` holds the two shared path lists, `HIGH_RISK` and `SECURITY_SENSITIVE`. Claude Code's `workflow-gate.py`, the `plan-before-edit.py` reminder and Antigravity's stop gate all read them; an edit outside the security-sensitive code does not ask for a second review.
- `rj-mods` (`~/claude-mods/rj-mods`) adds blast radius, secret scrubber, Cache Tax, read guard, CSP helper, `/gates` and a gate ledger. The official plugins (`playwright`, `pyright-lsp`, `typescript-lsp`, `code-simplifier`, `frontend-design`, `session-report`) act only when invoked.
- Antigravity runs `.agents/hooks.json`, reads `.agents/rules/` (symlinks to `.claude/rules/`) and loads `.claude/skills/` minus the `tier-*` skills through `.agents/skills.json`; its guard (`.agents/hooks/pre_tool_guard.py`) reads the same credential patterns for file edits, denies live `alembic upgrade|downgrade|stamp` with a reason, and refuses a shell command that changes, moves or deletes a committed migration or a template. Because Antigravity does not say which subagent is calling, the guard holds every subagent's shell to `readonly-bash.py`'s policy, with `npm run format`, `check_docs.py --fix` and `alembic revision` still allowed. Its stop gate (`stop_gate.py`) and lint hook (`post_tool_lint.py`) import the same `_risk_paths.py`, `_workflow_state.py` and `_edit_checks.py`, and the lint hook only reports. Codex reads `AGENTS.md` directly.

---

## Prerequisites

| Requirement | Notes |
| :--- | :--- |
| Node.js ≥ 22 | Declared in `package.json` `engines`; CI uses 22 |
| npm | `npm ci` is used by CI; the deploy installs nothing |
| Python 3.11+ | The production host's version, and the one CI runs the backend suite on |
| PostgreSQL | Required for the API; CI's migration job uses `postgres:16` |
| AWS credentials | Only for chat/model endpoints; must permit `bedrock` and `bedrock-runtime` |
| SMTP relay | Optional; only for password-reset and magic-link email |

Kafka is **optional**. With no broker configured the ingest pipeline runs in
simulated mode and browser events still reach PostgreSQL through
`POST /events/bulk`.

---

## Quick start

### 1. Install dependencies & set up Python virtual environment

```bash
# Install frontend dev dependencies (linters, test runner, esbuild)
npm install

# Install Quant's own packages (the separate React app served at /quant/)
npm --prefix apps/quant ci

# Install the app shelf's packages (the React /cron and /crypto pages)
npm --prefix apps/shelf ci

# Create Python virtual environment for the backend
python3 -m venv server/.venv

# Activate the virtual environment:
source server/.venv/bin/activate

# Install pinned dependencies (runtime + test/lint tooling)
pip install --require-hashes -r server/requirements-dev.txt
```

> **Tip:** You can also run commands directly using the virtual environment binaries without activating it:
> `server/.venv/bin/pip install --require-hashes -r server/requirements-dev.txt`

`requirements.txt` and `requirements-dev.txt` are **generated** locks: every
package is pinned to an exact version with hashes, so CI, your machine and the
production host install byte-identical dependencies. Never edit them by hand.

To add or upgrade a dependency, edit `server/requirements.in` (or
`server/requirements-dev.in`) and regenerate **both**:

```bash
uv pip compile server/requirements.in --universal \
  --python-version 3.11 --generate-hashes -o server/requirements.txt
uv pip compile server/requirements-dev.in --universal \
  --python-version 3.11 --generate-hashes -o server/requirements-dev.txt
```

`--universal` is load-bearing: it emits environment markers so one lock covers
every interpreter from 3.11 up. A single-version resolve pins conditional
packages unconditionally and breaks the moment CI and the host disagree on the
Python version. `tests/backend/unit/test_dependency_locks.py` enforces this.

### 2. Configure the environment

Copy `.env.example` to `.env` in the repository root and fill in the four
required values:

```bash
cp .env.example .env
```

```dotenv
DATABASE_URL=postgresql+asyncpg://postgres:postgres@localhost:5432/rjwebapp
AWS_REGION=us-east-1
DEFAULT_MODEL_ID=us.anthropic.claude-3-5-sonnet-20241022-v2:0
JWT_SECRET=<openssl rand -hex 32>
```

A hosted database works too. Supabase's Session pooler URL is accepted as
pasted - `postgresql://` and all - and `docs/OPERATIONS.md` ("Use Supabase as
a development database") has the steps.

`JWT_SECRET` has **no fallback**. The app refuses to start if it is unset,
shorter than 32 characters, or set to the placeholder that once shipped in this
repository. See `docs/CONFIGURATION.md` for the complete variable reference.

### 3. Apply database migrations (Alembic)

From the repository root, specify the config file path (`-c server/alembic.ini`):

```bash
server/.venv/bin/alembic -c server/alembic.ini upgrade head
# Or with virtual environment activated:
alembic -c server/alembic.ini upgrade head
```

Or from inside `server/`:

```bash
cd server && PYTHONPATH=.. ../server/.venv/bin/alembic upgrade head
```

`server/alembic/env.py` loads `.env` itself via python-dotenv and reads only
`DATABASE_URL`, so migrations run without Bedrock or JWT configuration.

### 4. Run the API (FastAPI / Uvicorn)

From the repository root:

```bash
server/.venv/bin/uvicorn server.main:app --reload --env-file .env --port 8000
# Or with virtual environment activated:
uvicorn server.main:app --reload --env-file .env --port 8000
```

- `--reload`: Enables hot-reloading when backend code changes.
- `--env-file .env`: Hands Uvicorn the root environment file containing `DATABASE_URL` and `JWT_SECRET`.
- `--port 8000`: Local API port targeted by the frontend.

Check service status:
- Health check: `http://localhost:8000/health` (returns `{"status":"ok","db":"connected"}`)
- Interactive OpenAPI docs: `http://localhost:8000/docs`

### 5. Run the frontend web application

Use `scripts/serve.py` to serve `frontend/`. It transparently resolves extensionless routes
(e.g., `/hunter`, `/ucl`, `/arcade`, `/diff`, `/json`) to `.html`,
mirroring Apache rewrite rules in production. `/cron` and `/crypto` come from `apps/shelf/dist/`,
so run `npm --prefix apps/shelf run build` first:

```bash
python3 scripts/serve.py 8888     # http://localhost:8888 (or 8080)
```

Alternatively, standard Python HTTP server works if you navigate with explicit `.html` extensions:

```bash
python3 -m http.server 8080 --directory frontend   # http://localhost:8080
```

On `localhost` / `127.0.0.1` the frontend automatically routes API requests to `http://localhost:8000`
and falls back to the production API if the local health check fails (`frontend/js/analytics.js`).
No configuration changes are required to develop locally.

---

### Local Development Cheatsheet

| Component | Command | Local URL |
| :--- | :--- | :--- |
| **Migrations** | `server/.venv/bin/alembic -c server/alembic.ini upgrade head` | *(Database schema)* |
| **Backend API** | `server/.venv/bin/uvicorn server.main:app --reload --env-file .env --port 8000` | `http://localhost:8000` |
| **Frontend SPA** | `python3 scripts/serve.py 8888` | `http://localhost:8888` |
| **Quant Frontend** | `npm --prefix apps/quant run dev` | `http://localhost:5173/quant/` |
| **App shelf** | `npm --prefix apps/shelf run dev` | `http://localhost:5177/cron.html` |
| **OpenAPI Docs** | *(Served by FastAPI)* | `http://localhost:8000/docs` |


---

## Configuration

Four variables are required (`DATABASE_URL`, `AWS_REGION`, `DEFAULT_MODEL_ID`,
`JWT_SECRET`); roughly thirty more are optional and cover CORS, proxies, rate
limits, Bedrock tuning, the ingest pipeline, SSE behaviour and SMTP.

**→ Complete reference: [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md)**

The frontend needs no build-time configuration. `getApiBaseUrl()` in
`frontend/js/analytics.js` selects the API base from `window.location.hostname`:

| Hostname | API base |
| :--- | :--- |
| `localhost`, `127.0.0.1`, `[::1]` | `http://localhost:8000` (falls back to production on a failed health check) |
| contains `staging` | `https://staging-api.rjasti.com/api` |
| contains `www.` | `https://www.rjasti.com/api` |
| anything else | `https://rjasti.com/api` |

---

## npm scripts

```bash
npm run build         # Build the optimised site into dist/ (what the deploy ships)
npm run lint          # JavaScript + CSS linters
npm run lint:js       # ESLint over frontend/*.js, frontend/js/**/*.js, extension/hunter/*.js, frontend/tests/ and scripts/ (*.mjs, tests/)
npm run lint:css      # Stylelint over frontend/**/*.css
npm run format        # Prettier write over **/*.{html,css,js,mjs,ts,tsx,json,yml,yaml} (Markdown excluded; printWidth 120 in .prettierrc.json; skips .prettierignore)
npm run format:check  # Prettier check over the same globs and ignores (enforced in CI)
npm test              # Node test runner over frontend/tests/ and scripts/tests/
npm run audit         # npm audit --audit-level=high
npm run check:csp     # Verify index.html inline scripts match their CSP sha256 hashes
npm run check:docs    # Verify the counts quoted in the docs match the repo
npm run check:traces  # Verify backdrop traces match static SVG boundaries
npm run check:resume  # Verify resume generator output matches source data
npm run generate:resume # Regenerate resume targets from content/resume.json
```

Quant (`apps/quant/`) scripts (`npm --prefix apps/quant run <name>`): `dev`, `build`, `preview`, `typecheck`, `lint`, `test`, `test:e2e`, `check:budget`, `check:boundaries`.

App shelf (`apps/shelf/`) scripts (`npm --prefix apps/shelf run <name>`): `dev`, `build`, `preview`, `typecheck`, `lint`, `test`, `test:watch`, `test:dist`, `test:e2e`, `check:budget`, `check:boundaries`.

> **Never run `npm run format` on `frontend/index.html`.** Its three inline
> scripts are pinned by `sha256-` hashes in the page's CSP; reformatting one
> invalidates the hash and the browser then refuses to run it *silently*. The
> file is in `.prettierignore`, and `scripts/check_csp_hashes.py` guards it in CI.

---

## Testing

```bash
npm test                                    # Frontend (Node test runner + jsdom)
npm --prefix apps/quant test                # Quant (Vitest + vitest-axe)
npm --prefix apps/quant run test:e2e        # Quant E2E (Playwright)
npm --prefix apps/shelf test                # App shelf (Vitest); `run test:dist` and `run test:e2e` after `run build`
PYTHONPATH=. pytest                         # Backend + evals + tooling (pytest; testpaths in pytest.ini)
PYTHONPATH=. pytest --cov=server --cov-report=term-missing --cov-fail-under=55
ruff check server tests                     # Backend lint
```

`npm test` executes 88 Node + jsdom test files (87 in `frontend/tests/`,
including `uiux-flows.test.js` covering icon-only mobile bottom nav, section
bridges, `#activity` onboarding intros, AI chat, customizer contrast/undo, Dev
Tools shortcuts and Hunter quick-filters, plus `scripts/tests/build.test.js` —
1,220 tests across 139 suites).

`tests/backend/conftest.py` injects `TESTING=true` plus throwaway values for
`DATABASE_URL` (in-memory SQLite), `AWS_REGION`, `DEFAULT_MODEL_ID` and
`JWT_SECRET`, so the suite bypasses rate limiting and the import-time
configuration checks. `PYTHONPATH` must include the repository root.

**→ Details: [`docs/TESTING.md`](docs/TESTING.md)**

---

## Build and deploy

`npm run build` produces `dist/` — bundled, minified, content-hashed, with a
generated service-worker precache list. `frontend/` remains the source of truth
and stays runnable on its own; the build only ever reads from it.
`scripts/build.mjs` enforces minified bundle budgets of **518 KiB JS / 378 KiB
CSS** for the SPA and Dev Tools (`BUDGETS_KIB`; currently 504.9 / 372.3 KiB).
Hunter is the React app in `apps/hunter/`, budgeted by its own `check:budget`.

`.github/workflows/ci.yml` runs every check in parallel on each pull request:

- the agent configuration
- `actionlint` over the workflows
- a gitleaks secret scan of the checked-out tree (pull requests only; gitleaks 8.30.1 built with `go install` at a pinned version, configured by `.gitleaks.toml`)
- frontend lint, Prettier formatting check, test, build, CSP and the shipped-package audit
- Quant frontend (`Quant Frontend Lint, Tests & E2E`, ADR-038; in `.github/pr-autopilot.json`): typecheck, lint, Vitest + `vitest-axe`, build, `check:budget`, `check:boundaries`, Playwright E2E and shipped audit
- React Portfolio (`Portfolio App Lint, Tests & E2E`, ADR-039), when it or what it is built from changes: typecheck, lint, Vitest, build, comparison with the live page, `check:budget`, `check:boundaries`, Playwright E2E and shipped audit
- new Hunter (`Hunter App Lint, Tests & E2E`, ADR-039), when it, `shared/` or the live Hunter page changes: the same steps, with its own checks on the built page
- new Admin (`Admin App Lint, Tests & E2E`, ADR-039), when it, `shared/`, the SPA modules it shares or the admin API changes: the same steps, with its own checks on the built page
- the app shelf (`Redesigned Apps Lint, Tests & E2E`, ADR-041), when `apps/shelf/` changes: typecheck, lint, Vitest, build, `test:dist`, `check:budget`, `check:boundaries`, Playwright E2E and shipped audit
- backend lint, `pip-audit` and pytest, on Python 3.11
- migrations and `alembic check` drift detection against a real PostgreSQL,
  plus the `quant` schema and `quant_worker` grant assertions

On a push to `main`, `.github/workflows/deploy.yml` skips the checks when the
merged pull request's run already passed on this exact tree, and otherwise runs
them on the pushed commit. It builds the release in a job with no secrets (copying
`apps/shelf/dist/` over the portfolio's `dist/`, and refusing a file name both hold), then
deploys it. The deploy:

1. refuses a commit that `main` has already moved past
2. verifies the release against its manifest
3. snapshots the current release
4. rsyncs `dist/` to Apache's document root and `server/` to the API host
5. installs the hash-pinned lock and runs `alembic upgrade head`
6. restarts the systemd units, probes `/api/health` and smoke-tests the
   deployed site

It rolls back automatically on any failure.

PR Autopilot (ADR-036) drives a pull request labelled `autopilot` from CI
failure to merge through `.github/workflows/pr-autopilot*.yml`; it is off
unless the repository variable `PR_AUTOPILOT_MODE` is `observe` or `on`. Setup,
recovery and the security model: [`docs/AUTOPILOT.md`](docs/AUTOPILOT.md).

**→ Details: [`docs/OPERATIONS.md`](docs/OPERATIONS.md)**

---

## Maintenance helpers

All scripts live in `scripts/` and are maintenance steps, not part of the build.

| Script | Purpose | Requires |
| :--- | :--- | :--- |
| `build.mjs` | Produce `dist/` (invoked by `npm run build`) | esbuild |
| `check_csp_hashes.py` | Verify inline `<script>` bodies against the CSP hashes | stdlib only |
| `check_agent_config.py` | Verify agent models, tool permissions and vendored ECC skill boundaries; that each agent exists in both tools and names the areas it covers, that `REVIEW.md` is the one review policy, and that repository paths in instruction files exist (CI) | stdlib only |
| `check_docs.py` | Verify line counts, grep yields, and token estimates across documentation (invoked by `npm run check:docs`) | stdlib only |
| `check_quant_worker_grants.py` | Verify the `quant_worker` role holds exactly the matrix in `server/db/quant_worker_grants.py`, and prove the guard triggers and the single-worker lock (CI `migration-check`) | asyncpg, a migrated PostgreSQL with the `quant_worker` role |
| `check_ui_standards.py` | Verify modern UI templates and CSS/JS adhere to design-system rules | stdlib only |
| `check_backdrop_traces.py` | Verify SVG backdrop path traces against canvas boundaries (invoked by `npm run check:traces`) | stdlib only |
| `vendor_fonts.py` | Re-subset and re-vendor Geist + Plus Jakarta Sans + Sniglet + Font Awesome | `fonttools[woff]`, network, `@fortawesome/fontawesome-free` |
| `optimize_images.py` | Recompress icons/profile images, with timestamped backups under `backups/` | Pillow |
| `verify_images.py` | Report dimensions and sizes of the optimised images | Pillow |
| `generate_profile_pics.py` | Regenerate the 725-wide JPEG headshot the JSON-LD `Person` image points at | Pillow |
| `generate_profile_cutout.py` | Regenerate both background-removed faces of the landing portrait by cropping a bust out of each master — `profile-portrait-master.jpg` for the front (380/570/900-wide PNG + WebP) and `profile-portrait-back-master.jpg` for the back (380/497-wide). Re-encodes from the committed mattes by default; `--rebuild-matte` re-runs the crop and segmentation, `--face` limits it to one side | Pillow; `rembg[cpu]` and a ~1 GB model download for `--rebuild-matte` |
| `generate_brush_backdrop.py` | Recompose the landing portrait's painted panel — one photographed swipe in `assets/brush-stroke-master.jpg`, laid down eleven times as a luminance mask | Pillow |
| `generate_social_previews.py` | Re-render the three 1200x630 Open Graph cards from `scripts/social-previews/` | Pillow, a Chromium or Chrome binary |
| `generate_launch_images.py` | Regenerate the maskable PWA icon and the 17 iOS `apple-touch-startup-image` bitmaps | Pillow |
| `generate_app_tiles.py` | Re-render raster WebP preview tiles for app shelf items | Pillow |
| `generate_resume.py` | Generate and check résumé targets (`index.html`, `terminal/registry.js`, `search-index.js`, `resume_context.py`) from `content/resume.json` (`npm run generate:resume`) | stdlib only |
| `pr_autopilot/` | PR Autopilot orchestrator, run by the `pr-autopilot*.yml` workflows (`PYTHONPATH=scripts python3 -m pr_autopilot <command>`) — see `docs/AUTOPILOT.md` | stdlib only |
| `serve.py` | Local development HTTP server with dual static & API proxying | stdlib only |
| `sqls/activity.sql` | Standalone operator SQL query for inspecting recent session counts and activity by IP | `psql` / SQL client |
| `kafka-poc.ipynb` / `kafka-commands.md` | Standalone Kafka KRaft interactive lab notebook and Docker CLI cheatsheet | Jupyter, `kafka-python`, Docker |
| `rabbitmq-poc.ipynb` / `rabbitmq-commands.md` | Standalone RabbitMQ AMQP interactive lab notebook and Docker CLI cheatsheet | Jupyter, `pika`, Docker |

> `scripts/sqls/activity.sql` and `scripts/{kafka,rabbitmq}-{commands.md,poc.ipynb}` are intentional standalone operator and message-broker lab reference files. They are not wired into CI or runtime and must not be pruned as dead code.

Fonts are self-hosted and subset so no third-party origin sits in the critical
rendering path. `frontend/fonts.css` and `frontend/fonts/` are generated —
after adding an icon that is not already used anywhere, re-run:

```bash
python -m pip install "fonttools[woff]"
python scripts/vendor_fonts.py
```

`frontend/vendor/` holds DOMPurify and marked, copied verbatim from the npm
packages pinned in `package.json`. See `frontend/vendor/README.md` to update.

### Hunter operator steps

Four Hunter steps live outside `scripts/`. Sponsor data (the sponsor chip and a
search's `require_sponsor`) is loaded from a downloaded USCIS Employer Data Hub
or DOL LCA disclosure CSV by an operator CLI, which replaces that source and
fiscal year in one transaction. Try `--dry-run` first: it parses the file and
prints the counts without writing anything.

```bash
python -m server.services.hunter.sponsors import --source uscis_hub|dol_lca --fiscal-year YYYY --file PATH [--dry-run]
```

The board directory (public Greenhouse, Lever, Ashby and Workday boards the
employer match can sweep) is seeded from a downloaded Common Crawl extract or a
CSV by a second operator CLI. It makes no network call; imported boards carry
`origin='directory'`. It exits 0 with a JSON summary, or 2 for an unreadable
file or an unknown CSV layout. The sweep that walks them is off until
`HUNTER_DIRECTORY_SWEEP_PER_HOUR` is set above 0.

```bash
python -m server.services.hunter.board_directory import --file PATH [--source common_crawl|csv]
```

After deploying the superuser permission model (ADR-037), run the one-time
reconcile CLI: it stops Hunter for every non-admin account that no longer holds
the `hunter` permission — pausing its profile, returning scheduled applications
to review and revoking its mail connection — printing one line per account and
a total. `--dry-run` acts on nothing; it exits 3 without acting when
`ADMIN_EMAIL` is empty.

```bash
python -m server.services.hunter.lifecycle reconcile [--dry-run]
```

The "Send to Hunter" extension is loaded unpacked. It is not published to a
store, and `npm run build` does not ship it. Open `chrome://extensions`, turn
on **Developer mode**, choose **Load unpacked** and pick `extension/hunter/`.
Then set the Hunter address in the extension's **Options** (the default is
`https://rjasti.com`).

**→ Details: [`docs/OPERATIONS.md`](docs/OPERATIONS.md) ("Load the Hunter extension", "Import sponsor data", "Reconcile Hunter after the permissions migration")**

### Quant operator steps

The Quant worker runs as `quant-worker.service` from its own environment file
(`QUANT_DATABASE_URL`, `QUANT_DATA_DIR`, `NASDAQ_DATA_LINK_API_KEY`, …), never
the API's `.env`. One-shot ingests and cycles take the worker's advisory lock,
so stop the service first. The worker runs the first rebalance after every
activation as a dry run on its own; `--dry-run` runs one sooner.

```bash
python -m server.quant_worker                                  # the worker loop
python -m server.quant_worker ingest --backfill | --daily | --tbill CSV
python -m server.quant_worker cycle --kind post_close|protective|rebalance --date YYYY-MM-DD [--dry-run]
python -m server.quant_worker repair-runs [--apply]            # list runs a dead job left running or whose grid failed; --apply closes them (exits 75 while the worker holds its lock)
python -m server.services.quant.preset_check [--preset KEY]... [--template KEY] [--tickers A,B]   # read-only: check a universe preset or ticker list against the liquidity and broker rules (exits 0 nothing refused, 1 something refused, 2 usage error)
```

**→ Details: [`docs/OPERATIONS.md`](docs/OPERATIONS.md#set-up-the-quant-worker) (setup, backfill, exit codes) and [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md) (the Quant worker's variables)**

---

## Documentation index

| Document | Read it for |
| :--- | :--- |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | System topology, repository map, request lifecycle, data flows |
| [`docs/API.md`](docs/API.md) | Every HTTP endpoint: auth, sessions, events, SSE, chat, system |
| [`docs/BACKEND.md`](docs/BACKEND.md) | `server/` package-by-package reference |
| [`docs/DATABASE.md`](docs/DATABASE.md) | Tables, columns, indexes, migration chain |
| [`docs/FRONTEND.md`](docs/FRONTEND.md) | Page shell, CSS, PWA, fonts, build output, static assets |
| [`docs/DESIGN.md`](docs/DESIGN.md) | Design token specification, colour scales, and rules for token additions |
| [`docs/design-system.md`](docs/design-system.md) | Design system inventory: token usage across components and pattern audit |
| [`docs/JAVASCRIPT.md`](docs/JAVASCRIPT.md) | Every ES module, its exports and its responsibilities |
| [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md) | Every environment variable and its default |
| [`docs/SECURITY.md`](docs/SECURITY.md) | Auth model, capability tokens, CSP, rate limits, threat notes |
| [`docs/OPERATIONS.md`](docs/OPERATIONS.md) | Build, CI/CD, deploy, rollback, runbook |
| [`docs/TESTING.md`](docs/TESTING.md) | Test suites, how to run them, what each guards |
| [`docs/QUANT.md`](docs/QUANT.md) | Quant strategy templates, validation protocol, and paper-trading guide |
| [`docs/QUANT_DESIGN.md`](docs/QUANT_DESIGN.md) | Quant `--q-*` design tokens, Radix UI primitives, ECharts standards, WCAG 2.2 AA (ADR-038) |
| [`docs/QUANT_FRONTEND.md`](docs/QUANT_FRONTEND.md) | Standalone React/TS/Vite Quant frontend (`apps/quant/`): routes, auth/step-up, wire parity, CSP, budgets, `/quant/` cutover (ADR-038) |
| [`docs/ADR.md`](docs/ADR.md) | Architecture decision records |
| [`docs/AUTOPILOT.md`](docs/AUTOPILOT.md) | PR Autopilot: setup, operation, recovery and security model |
| [`docs/ECC.md`](docs/ECC.md) | Everything Claude Code vendored skills, boundaries, and upgrade workflow |
| [`docs/COMMANDS.md`](docs/COMMANDS.md) | Local development commands: services, migrations, Faker data seeding, and quality gates |
| [`AGENTS.md`](AGENTS.md) | AI-agent operating protocol and context-efficient navigation |

---

## License

Private, unlicensed. All rights reserved.
