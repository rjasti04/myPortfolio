# Four-Application Migration

The audit, target and plan for turning the site into four React applications
(Portfolio, Quant, Hunter, Admin) on one FastAPI backend. The decision is
[ADR-039](ADR.md); the requirements are
`.claude/specs/2026-12-22-four-app-architecture.md` for the foundation and the
Portfolio, `.claude/specs/2026-12-23-hunter-react.md` for Hunter and
`.claude/specs/2026-12-24-admin-react.md` for Admin.

The pages of the Apps section are a separate move, [ADR-041](ADR.md) and
`.claude/specs/2026-12-30-apps-shelf-react.md`: see [App shelf progress](#app-shelf-progress).

**The Portfolio stays as it is.** On 2026-12-23 the owner dropped its conversion: the
page works, and React would change nothing for a visitor. `apps/portfolio/` stays in the
repository, tested and not served, until the owner decides whether to keep it.

**Production still serves `frontend/`.** Nothing here changes what a visitor
gets until the owner approves a cutover (see [Cutover](#cutover)).

## Implementation plan

The ordered steps and the checks that close them are in each spec's delivery plan.

| Phase | Delivers | State |
| :--- | :--- | :--- |
| 1 Audit | This document | Done |
| 2 Foundation | `apps/portfolio/`, `shared/`, CI job, guard rails | Done: `shared/` with tests, the `apps/portfolio/` package, its CI job and guard rails |
| 3 Portfolio | The SPA, then the Dev Tools and `/privacy`, in React | Dropped by the owner on 2026-12-23. The SPA was ported and matched the live page (below); the Dev Tools and `/privacy` were not started |
| 4 Hunter | Feature-parity redesign in `apps/hunter/` | In progress (below) |
| 5 Admin | Feature-parity redesign in `apps/admin/` | In progress (below) |
| 6 Integration | Cutovers, Quant's move to `apps/quant/`, removal of replaced files | In progress: Hunter and Admin cut over, both old pages removed, Quant moved (below) |

### Hunter progress

Every page is built, and Hunter is cut over: the release serves `apps/hunter/` at
`/hunter/` (#411, deployed 2026-12-24), and the old page has left `frontend/`.

| Step | State |
| :--- | :--- |
| Frame: access, navigation, themes, "Add a job", links shared from elsewhere | Done |
| Today: next steps, suggestions from mail, follow-ups, setup | Done |
| Jobs: list and board, search, filters, sorting, moves with Undo, bulk skip, downloads | Done |
| The job page: text, tailoring, approval, answers, outreach, outcomes | Done |
| Resumes with experiments and translation, Insights | Done |
| Profile with automation and AI keys, Answers | Done |
| Searches, Email, Vault | Done |
| Cutover: `/hunter/` in the release, the service worker, links, share target, extension | Done (#411) |
| Removal: `frontend/hunter.html`, `hunter.css`, `js/hunter/` and their tests leave `frontend/` | Done (#415) |

### Admin progress

A redesign with the old page's tabs and permissions (owner, 2026-12-24), since
2026-12-29 in the site's own look (ADR-040): its own tokens, the site's Geist font and
charts drawn in the page. Each tab has its own address (`/admin/overview`,
`/admin/visitors`, …), and the old page's `admin.html#tab` addresses lead to it. It
is delivered in three steps, and with step C every tab is built. Admin is cut over: the
release serves `apps/admin/` at `/admin/` (#413, deployed 2026-12-24), and the old page
has left `frontend/`.

| Step | State |
| :--- | :--- |
| Frame: access by permission, tabs and their addresses, the shared window, theme, CI and guard rails | Done (#409) |
| Overview | Done (#409) |
| Visitors | Done (#409) |
| Users, Inbox | Done (#410) |
| Theme with saved themes, Logs | Done (#412) |
| Cutover: `/admin/` in the release, the service worker, links | Done (#413) |
| Removal: `frontend/admin.html`, `js/admin.js`, `js/admin-{inbox,logs,theme,theme-library,users,visitors}.js` and their tests leave `frontend/`; `admin.css` keeps only what App activity uses | Done (#416) |

### Quant's move

Step 5 of the integration (`.claude/specs/2026-12-24-integration.md`): Quant's frontend
moved from the top level to `apps/quant/`, with its behaviour unchanged. The release
still serves it at `/quant/`, and its isolation, budgets, CSP and RBAC are as they
were (ADR-038). Quant's header links to `/admin` and `/hunter` without the slash, and
the link guards' scan of Quant's source, follow in a separate pull request after the move.

### App shelf progress

The seven pages of the Apps section, redesigned in `apps/shelf/`. Unlike the apps above
they keep their addresses, so a page's old files leave `frontend/` in the same release
that brings the new one.

| Release | Pages | State |
| :--- | :--- | :--- |
| 1 | Cron & Regex, Crypto | Built; `frontend/{cron,crypto}.{html,css}`, `js/cron/`, `js/crypto/` and their tests are gone |
| 2 | JSON, Diff | Built; `frontend/{json,diff}.{html,css}`, `app-chrome.css`, `js/json/`, `js/diff/` and their tests are gone. What changed for a visitor: the spec's Release 2 table |
| 3 | Champions League, World Cup, Arcade | Built, not live; `frontend/{ucl,worldcup,arcade}.html`, `arcade.css`, `app-shared.css`, `js/arcade/`, `js/app-shared/` and their tests are gone. What changed for a visitor: the spec's Release 3 table |

### Portfolio progress

`npm run test:dist` holds the built page to the live one. That compares markup, not
looks: the pixel comparison below does that.

| Slice | State |
| :--- | :--- |
| Page, metadata, structured data, policy, section switching, lazy loading | Done |
| Navigation (menu, swipe, shortcuts, titles, announcer, transitions), toasts, offline banner, theme and palette | Done |
| Reveals, stats, hero, carousel, app filter, experience groups, résumé dialog, ripple, tilt, spring hover | Done |
| Pull to refresh, analytics, error reporting, service worker | Done |
| Contact form, terminal, command palette | Done |
| Account: header menu, sign-in dialog with its 12 panels, mailed links, questions before something final | Done |
| Chat: the AI page, the widget, saved chats, voice input | Done |
| Activity: this visit's events and the App activity report | Done |
| Pixel comparison with the live page | Done (below) |
| Dev Tools and `/privacy` | Not started; dropped |

### Pixel comparison

`npm --prefix apps/portfolio run test:visual`, also a step in CI, takes a picture of the
whole page, live and new, and counts the pixels that differ. It covers the eight sections
with the backend down, and the report, a visit and a chat with stand-in data: 11 views, each
in both themes at 1440 and 390 px, 44 in all. Animations are finished first, and motion is
reduced. It fails on a difference over 0.5% that has no known cause, or that stays without
its cause.

Run on 2026-12-23:

| Views | Pixels that differ | Cause |
| :--- | :--- | :--- |
| 40 of 44 | 0.06% at most | |
| About, phone | 0.79% dark, 0.71% light | The live carousel grows by itself, here by 2 px. The new one does not, on purpose. With the same height in both: 0.00% |
| About, desktop | 1.38% dark, 1.27% light | The edges of the skill cards and their text are smoothed differently, because the new page starts its reveals later, on purpose. Layout and colours are the same. Without the cards' `will-change`: 0.00%. After scrolling to the cards: 0.00% |

Not compared: open dialogs, menus and panels, hover states and anything in motion. The unit
and browser tests cover how those behave, not how they look next to the live page.

## Architecture today

```mermaid
flowchart TB
  B[Browser] --> A[Apache: rjasti.com]
  A -->|/| D["dist/ (esbuild of frontend/)"]
  A -->|/quant/| Q["dist/quant/ (Vite build of apps/quant/)"]
  A -->|/api/*, prefix stripped| F[FastAPI, one Uvicorn process]
  D --- P[index.html: Portfolio SPA]
  D --- SH["arcade, cron, crypto, diff, json, ucl, worldcup (Vite build of apps/shelf/)"]
  D --- PR["privacy"]
  F --> PG[(PostgreSQL: public, hunter, quant)]
  F --> BR[Amazon Bedrock]
  F --> KA[Kafka or simulator]
  HW[Hunter browser worker] --> PG
  HW -->|Unix socket broker| F
  QW[Quant worker] --> PG
```

One merge to `main` builds both frontends, stages them into a single tree and
`rsync --delete`s it to the web root. Any unfinished app in that tree would go
live, which is why the new apps stay out of it until cutover.

## Feature inventory

### Portfolio

`frontend/index.html`: 2,842 lines, eight hash-routed sections, all present in
the document and toggled by `.active`.

| Area | Features | Source |
| :--- | :--- | :--- |
| Shell | Hash routing with per-section title, canonical and `og:url`; deep state such as `#activity/ip`; View Transitions; number-key shortcuts and `?` overlay; swipe between sections; pull to refresh; offline banner; route announcer; scroll to top | `navigation.js`, `app-logic.js`, `swipe-handler.js`, `main.js` |
| Theme | Light and dark, following the system until the visitor chooses; palette customiser with presets, saved themes, randomise, contrast check and undo; site default from `GET /theme`; pre-paint bootstrap | `theme.js`, `theme-customizer.js`, `theme-palette.js`, `site-theme.js` |
| Home | Kinetic name, portrait that turns, About and Resume routes with the PDF download, icon row with Contact, AI, profiles and theme shuffle | `hero-title.js`, `home-portrait.js` |
| About | Stat counters; the command prompt with history, completion, a palette and generated search index | `animations.js`, `terminal/*`, `search-index.js` |
| Resume | Experience generated from `content/resume.json`, role grouping, skills carousel, PDF dialog | `experience-groups.js`, `skills-carousel.js`, `resume-pdf.js` |
| Hobbies, Apps | Cards; app filter | `apps-filter.js` |
| Activity | This session's events: brushable strip, families, path ranking, search, grouped pages, live SSE with the pipeline chain and latency; the public App activity tab over `/analytics/app/*` | `activity.js`, `activity-charts.js`, `app-activity.js`, `admin-overview.js` |
| Chat | Two surfaces (widget and `#ai`) on one state; streaming with stop; up to 50 local conversations merged with server history and across tabs; summaries; edit, regenerate, copy, feedback; voice input; usage totals; free-message cap; sanitised Markdown with highlighted code | `chat.js`, `syntax-highlighter.js` |
| Contact | First-party `POST /contact`, FormSubmit fallback, honeypot, prompts, counter | `form.js` |
| Account | Register, verify, log in, 2FA with QR and recovery codes, magic link, reset, sessions, username, delete account | `auth.js`, `auth-ui.js` |
| Platform | Session analytics and event queue, client-error reports, installable manifest, service worker with an update banner | `analytics.js`, `error-handler.js`, `sw.js` |
| Dev Tools | Arcade (6 games), Cron and Regex, Crypto and Encode, JSON/YAML/JSONPath, Diff and Patch | `apps/shelf/` |
| Static | `/privacy` | — |
| Predictors | `/ucl` and `/worldcup` | `apps/shelf/` |

### Quant

`apps/quant/`: React 19, strict TypeScript, Vite 6, 41 endpoints under `/quant`.
Login with 2FA, Overview, Deployments (wizard and workspace), Backtests,
Compare, Validation, Paper, Risk with the kill switch, Data, Alerts. Step-up
before any trading control. **Protected: no redesign, no refactor.**

### Hunter

The old page, `frontend/hunter.html` with 24 modules and about 13,700 lines, is
gone; the inventory below is what `apps/hunter/` carries. 91 endpoints. Every
router takes `require_hunter` except the two OAuth callbacks. Network and Prep left
the page in #349, on 2026-11-02; on 2026-12-23 the owner decided they do not
come back, and their modules, routes and tables were removed. Where each
capability goes in the new app is in section 4 of its spec.

| Tab | Features |
| :--- | :--- |
| Home | Link intake (paste, PWA share target, bookmarklet), setup checklist, next steps, suggestions inbox, status board and eight-column board, filters, bulk skip, follow-ups, CSV and XLSX export |
| Review card | Job text, tailoring with claims and coverage, outreach, approve, employer switch, applied, outcome, undo, uncertain-submission resolution |
| Insights | Response rate, funnel, splits, retargeting suggestions |
| Resumes | Upload, parse, activate, rename, download, experiments, translate, LinkedIn text |
| Profile, Answers | Profile, automation consent, the user's own Bedrock keys, question catalogue |
| Searches, Email, Vault | Saved searches, boards, discovery; Google, Microsoft, IMAP and forwarding; encrypted portal accounts with step-up reveal, rotate and export |

### Admin

The old page, `frontend/admin.html` with nine modules, is gone; the tabs below are what
`apps/admin/` carries. The SPA keeps `admin-overview.js`, `admin-ui.js`,
`date-range-picker.js` and `admin.css` for its App activity tab. Tabs are built per
permission (ADR-037):

| Tab | Who | Endpoints |
| :--- | :--- | :--- |
| Overview | `owner_analytics` or `client_errors` | `/admin/analytics/overview`, `funnel`, `locations`, `llm`, `errors` |
| Visitors | `visitor_ips` | `/admin/analytics/ip-activity` |
| Users | admin | `/admin/users`, `/admin/users/{id}/permissions` |
| Inbox | admin | `/admin/contact` |
| Theme | admin | `/admin/theme`, `/admin/theme/presets` |
| Logs | admin | `/admin/logs` |

## Dependency map

| Shared thing | Portfolio | Admin | Hunter | Quant | Consequence |
| :--- | :---: | :---: | :---: | :---: | :--- |
| `styles.css` | ✓ | ✓ | ✓ | | Cannot be deleted before Hunter and Admin move |
| `admin.css` | App activity tab | ✓ | ✓ | | Same |
| `auth.js`, `analytics.js`, `modal.js`, `utils.js`, theme modules | ✓ | ✓ | ✓ | | Copied into `shared/` or the app, not moved |
| `admin-overview.js`, `admin-ui.js` | App activity tab | ✓ | UI helpers | | The new Portfolio carries its own version |
| `rj_access_token`, `rj_refresh_token`, Web Lock `rj-auth-refresh` | ✓ | ✓ | ✓ | ✓ | A frozen contract: every app must use the same keys and lock |
| `theme`, `rj_theme_palette`, `rj_theme_default`, `rj_theme_library` | ✓ | ✓ | ✓ | `quant_theme` | Frozen for the three |
| Service worker, scope `/` | ✓ | bypassed | bypassed | bypassed | `/admin`, `/hunter` and `/quant` each bypassed, old addresses included |
| `manifest.json` | ✓ | | share target | | Points at `/hunter/`; `/hunter.html` keeps redirecting there |
| FastAPI contract | ✓ | ✓ | ✓ | ✓ | No endpoint changes in this migration |

## Risks

| # | Risk | Severity | Planned handling |
| ---: | :--- | :--- | :--- |
| 1 | A merge deploys an unfinished app | High | New apps are built and tested in CI but are not in the release until cutover |
| 2 | Losing a behaviour nobody listed | High | Port module by module, tests with each; `frontend/` stays until the owner approves its removal |
| 3 | React slows first paint | High | Prerender the page to HTML, keep the pre-paint scripts, lazy-load account, chat, activity and customiser; a size budget in CI |
| 4 | Two sources drift while both exist | Medium | A parity test compares the prerendered markup with `frontend/index.html` on every run |
| 5 | Token refresh races between apps | High | Same storage keys and the same Web Lock, with tests on both |
| 6 | Service worker serves old HTML after cutover, or intercepts another app | High | Same worker URL and cache-name scheme, `/api/` and `/quant` bypasses, rollback restores the previous tree |
| 7 | CSP weakened by a build tool | High | Same policy and the same three pinned hashes, checked on the built page |
| 8 | Guard rails and CI skip the new paths | Medium | Risk paths, autopilot policy, Dependabot and lockfile guards are extended with the app |
| 9 | Moving Quant to `apps/quant/` breaks a live product | Medium | Its own mechanical change, after approval |

## Target architecture

```text
apps/
├── portfolio/   React + TS + Vite, base "/"         (built, not used)
├── hunter/      base "/hunter/"                      (Phase 4)
├── admin/       base "/admin/"                       (Phase 5)
├── shelf/       /arcade, /cron, /ucl, … one page an app (ADR-041)
└── quant/       base "/quant/"                       (moved here in Phase 6, step 5)
shared/          framework-free TypeScript, no React, no CSS
├── api-client/  API address, JSON requests, error messages
├── auth/        token storage, refresh with the shared lock, session events
├── types/       wire types used by more than one app
└── utils/       clipboard, timing
frontend/        live until cutover, then removed page by page
server/  tests/  scripts/  docs/
```

- **Each app stands alone**: own `package.json`, lockfile, config, tests,
  budget. `shared/` is source, imported through the `@shared/*` alias and
  compiled by whichever app uses it. It is not a published package.
- **Shared code is limited to contracts that must not differ** between apps:
  the token keys, the refresh lock, the API address. UI is never shared.
- **Quant keeps its own client.** Moving it onto `shared/` would be a refactor
  of a protected app for no user benefit.
- **The backend stays the only authority.** Hiding a control is presentation;
  every guard remains a FastAPI dependency.

## Cutover

Each one needs the owner's approval, because a merge to `main` is a production deploy.
Hunter is first, as its own pull request once every page is built; Admin follows,
in its own pull request once steps B and C are in.

1. The release adds `apps/hunter/dist` to the tree as `hunter/`, with its own Apache
   fallback, as `apps/quant/public/.htaccess` does today. The rest keeps coming from
   `frontend/`. Done for Hunter: the deploy stages it without `.vite/` and fails if
   `hunter/index.html` or `hunter/.htaccess` is missing.
2. The live rules already send `/hunter.html` to `/hunter`, with whatever was shared.
   Once there is a `hunter/` directory, Apache adds the slash, as it does for `/quant`.
   The service worker has to leave `/hunter/` alone, as it does `/quant`. Done for
   Hunter: the service worker leaves `/hunter`, `/hunter/…` and `/hunter.html` alone,
   every link, the share target and the extension name `/hunter/`, and the smoke test
   checks `GET /hunter/` is 200 and that `/hunter.html` lands on `/hunter/`.
3. Smoke tests, the manifest check and rollback are unchanged.
4. After a stable period, the replaced files leave `frontend/`. Done for Hunter:
   `frontend/hunter.html`, `hunter.css`, `js/hunter/` and the old page's tests are
   gone, and `/hunter.html` still 301s to `/hunter/`. Done for Admin: `frontend/admin.html`,
   `js/admin.js`, the six tab modules and the old page's tests are gone, the rules of
   `admin.css` App activity does not use are removed, and `/admin.html` still 301s to
   `/admin/`.
5. `/admin/` follows the same path, from `apps/admin/dist`. At its cutover the server
   must redirect `/admin.html` to `/admin/`, and the app already leads the old page's
   `#tab` addresses to their tab. Done for Admin: the deploy stages it without `.vite/`
   and fails if `admin/index.html` or `admin/.htaccess` is missing; the live rules send
   `/admin.html` to `/admin`, which Apache slashes; the service worker leaves `/admin`,
   `/admin/…` and `/admin.html` alone; every link names `/admin/`; and the smoke test
   checks `GET /admin/` is 200 and that `/admin.html` lands on `/admin/`.

## Decisions waiting for the owner

None.

## Decided

- Whether to cut Hunter over to React in production: decided 2026-12-24, it is cut
  over (`.claude/specs/2026-12-24-integration.md`).
- Whether to cut Admin over to React in production: decided 2026-12-24, it is cut
  over, with the `/admin.html` redirect.
- Whether to keep `apps/portfolio/`: decided 2026-12-24, it stays as it is, not served.
- Whether to move Quant to `apps/quant/`: decided 2026-12-24, it moves (step 5).
- Whether to delete a page's files from `frontend/` once its replacement is live:
  decided 2026-12-24, the old pages are removed.

- Whether Hunter's Network and Prep come back: decided 2026-12-23, they do not.
  Their modules, routes, services and four tables were removed (revision
  `e6f7a8b9c0d2`, `.claude/specs/2026-12-23-hunter-remove-network-prep.md`).
