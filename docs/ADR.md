# Architecture Decision Records

Numbered decisions, their status today, and — where a decision has been
superseded — what replaced it and why.

**Status legend:** `Accepted` (in force) · `Superseded` (replaced; the record is
kept for history) · `Amended` (in force, with the correction noted) ·
`Proposed` (not implemented).

**Adding one:** take the next free number from the table below — currently
**040** — append the record at the end of the file and add its row above. The
shape is `## ADR-0NN: Title`, `**Status**:`, then `### Context` (the forces in
play), `### Decision` (what was chosen, in the present tense), `### Rationale`
(why — ideally with the measurement that settled it) and `### Consequences`
(what this costs, including what it makes harder). Superseding a record does not
delete it: set its status to `Superseded by ADR-0NN`, add a `### Why it was
superseded` section, and cut the body back to a summary.

| # | Decision | Status |
| ---: | :--- | :--- |
| 001 | Vanilla JavaScript over a framework | Amended (see ADR-038, ADR-039) |
| 002 | Service worker for PWA | Superseded by ADR-018 |
| 003 | FastAPI for the backend | Amended |
| 004 | No ORM, raw SQL | Superseded by ADR-014 |
| 005 | Incremental DOM updates | Accepted |
| 006 | SRI verification in the service worker | Superseded by ADR-016 |
| 007 | URL-based pagination state | Superseded by ADR-020 |
| 008 | Environment-aware API configuration | Amended |
| 009 | Toast notifications for async operations | Accepted |
| 010 | Lazy loading with IntersectionObserver | Amended |
| 011 | Virtual scrolling | Proposed |
| 012 | Redis caching for multi-instance rate limiting | Proposed |
| 013 | WebSocket for real-time updates | Superseded by ADR-019 |
| 014 | SQLAlchemy ORM + Alembic migrations | Accepted |
| 015 | Capability tokens for anonymous analytics sessions | Accepted |
| 016 | Self-host and vendor every third-party asset | Accepted |
| 017 | esbuild build step with content hashing | Accepted |
| 018 | Network-first documents, stale-while-revalidate assets | Accepted |
| 019 | Server-sent events over WebSocket | Accepted |
| 020 | Fetch the session once, filter locally | Accepted |
| 021 | Hash-pinned, universally-resolved dependency locks | Accepted |
| 022 | Commands as data | Accepted |
| 023 | Server owns the chat persona and its cost ceilings | Accepted |
| 024 | Design tokens are the styling contract | Accepted |
| 025 | One motion scale, shared by CSS and JS | Accepted |
| 026 | Roles for the admin panel | Amended (see ADR-037) |
| 027 | Hunter, a job-application copilot for staff users | Amended (see ADR-034) |
| 028 | Hunter's browser worker holds no API credential | Accepted |
| 029 | Hunter's browser extension holds no credential | Accepted |
| 030 | Hunter users may run Hunter on their own Bedrock API key | Accepted |
| 031 | Hunter users may set parse and tailoring output-token limits | Accepted |
| 032 | Autonomous mode may auto-submit unverified L3 claims, logged | Accepted |
| 033 | The site default theme lives in the database and reaches clients through a cached anonymous GET | Accepted |
| 034 | Hunter finds employers' boards and applies to LinkedIn and Indeed jobs on the employer's ATS | Accepted |
| 035 | Quant, an admin-only research and paper-trading workspace in a separate numerics worker | Amended (see ADR-037, ADR-038) |
| 036 | PR Autopilot: a deterministic orchestrator drives pull requests from task to merge, with agents that only write patches | Accepted |
| 037 | Superuser access is an explicit set of per-area permissions | Accepted |
| 038 | Quant uses an independent React, TypeScript, and Vite frontend isolated in `quant/` | Accepted |
| 039 | Four React applications on one backend, migrated page by page | Amended (the Portfolio stays in `frontend/`) |
| 040 | One look for the portfolio, Instrument: solid grey panels, one loud colour, neutral grounds | Accepted |
| 041 | The app shelf in React: one package, a prerendered page for each app, no network | Accepted |

---

## ADR-001: Vanilla JavaScript over a framework

**Status**: Amended (see ADR-038 and ADR-039; `frontend/` stays vanilla ES modules until each page's React replacement is cut over)

### Context
Choose between vanilla JavaScript and a framework (React, Vue) for the frontend.

### Decision
Vanilla JavaScript with ES modules.

### Rationale
- **Performance** — no framework overhead; faster initial load.
- **Simplicity** — a single-page portfolio does not need a virtual DOM.
- **Demonstration** — the site is itself a portfolio piece.
- **Bundle size** — two runtime dependencies (DOMPurify, marked), both vendored.
- **Control** — full control over DOM manipulation and optimisation.

### Consequences
- More manual DOM code; state lives in module closures.
- No component model, so large surfaces (`chat.js`, `auth-ui.js`) became long
  single initialisers.
- Easier to optimise for specific cases, and no framework upgrade treadmill.

---

## ADR-002: Service worker for PWA

**Status**: Superseded by ADR-018 (caching strategies) and ADR-016 (no CDN)

### Context
Offline support and better performance for returning visitors.

### Decision (original)
A service worker with cache-first for CDN resources and stale-while-revalidate
for the app shell.

### Why it was superseded
Both halves changed. There are no CDN resources any more (ADR-016), so
`ALLOWED_ORIGINS` is empty. And stale-while-revalidate for documents served the
previous deploy's HTML against the current deploy's assets — a mismatch that
only resolved on the *second* reload (ADR-018).

The core decision — ship a service worker — stands.

---

## ADR-003: FastAPI for the backend

**Status**: Amended

### Decision
FastAPI with async SQLAlchemy over asyncpg for PostgreSQL, and boto3 for Amazon
Bedrock.

### Rationale
- Async/await throughout, which the streaming endpoints depend on.
- Pydantic v2 for validation at the boundary.
- Auto-generated OpenAPI docs.
- Rich AWS ecosystem.

### Amendments
Two consequences recorded originally are no longer true:

- ~~"Database migrations not included (external tool needed)"~~ — Alembic is
  in-repo with nine revisions and a CI drift check (ADR-014).
- ~~"No built-in authentication (intentional for demo)"~~ — the service now has
  a full authentication system: JWT access/refresh with rotation, TOTP 2FA,
  magic links, password reset, breach checking, password history, account
  lockout and soft deletion. See [`SECURITY.md`](SECURITY.md).

---

## ADR-004: No ORM, raw SQL

**Status**: Superseded by ADR-014

Raw `asyncpg` queries were chosen for directness. They became error-prone as the
authentication models arrived: manual parameter binding, fragmented query
strings, and no schema versioning at all.

---

## ADR-005: Incremental DOM updates

**Status**: Accepted

### Context
Rebuilding the activity list on every refresh caused flicker and lost expanded
row state and focus.

### Decision
Update incrementally, and explicitly restore focus across re-renders.

### Consequences
More complex rendering logic (`FOCUS_SCOPES`, `focusKey`, `restoreFocus` in
`activity.js`), in exchange for a list that does not fight the reader — and a
live SSE stream that appends rather than refetches.

---

## ADR-006: SRI verification in the service worker

**Status**: Superseded by ADR-016

### Context
CDN resources could be compromised, so the worker verified Subresource Integrity
hashes before caching them.

### Why it was superseded
The problem was removed rather than mitigated. With every asset self-hosted
(ADR-016) there is no cross-origin resource to verify: `ALLOWED_ORIGINS` in
`sw.js` is the empty set, and the CSP's `script-src` is `'self'` plus three
pinned inline hashes. Maintaining SRI hashes for resources that no longer exist would
be pure cost.

---

## ADR-007: URL-based pagination state

**Status**: Superseded by ADR-020

Pagination state in query parameters was proposed for shareability and refresh
survival. The dashboard now fetches the whole session once and filters in
memory, so "page" is a view over local state rather than a server request —
there is nothing meaningful to put in the URL, and a shared link would point at
another visitor's session anyway. Pagination state is held in the module.

---

## ADR-008: Environment-aware API configuration

**Status**: Amended

### Decision
Auto-detect the API base from `window.location.hostname`.

### Rationale
- Works out of the box locally, with no build-time configuration.
- No credentials or environment files in the frontend.

### Amendments
- The `window.APP_CONFIG` override described originally was never implemented
  and does not exist. Resolution is entirely by hostname.
- `getApiBaseUrl()` lives in `frontend/js/analytics.js`, **not** `config.js`.
- A localhost base additionally probes `/health` and falls back to the
  production API if the local backend is down.

### Consequences
Adding an API origin means touching two places: `getApiBaseUrl()` and the
`connect-src` directive of the CSP in `index.html`. The loopback origins are the
exception on the way out: they stay in the source CSP, which local development
serves, and `build.mjs` strips them from every page that ships with them.

---

## ADR-009: Toast notifications for async operations

**Status**: Accepted

`showToast(message, type)` in `utils.js` — `role="status"` for screen readers,
icon per type, auto-dismissed after 3.2 s, appended to a `#toast-container`.
Used for copy confirmations, network errors and form feedback.

---

## ADR-010: Lazy loading with IntersectionObserver

**Status**: Amended

`IntersectionObserver` is used, but for **animation and visibility gating**, not
image loading:

- `animations.js` — scroll reveals and stat counters.
- `skills-carousel.js` — initialise when visible.

Images use the browser's native `loading="lazy"` instead. The `data-src`
mechanism and the `lazyLoadImages()` helper described in the original record
were never implemented.

The related decision that *is* in force is lazy **module** loading:
`main.js` dynamically imports `chat.js` and `activity.js` only when needed, and
the build's generated precache list deliberately excludes those chunks so the
service worker does not undo it. The animated background was the third such
import until it was removed.

---

## ADR-011: Virtual scrolling

**Status**: Proposed

For an activity list with thousands of rows, render only visible rows. Not
needed today — the API caps a page at 500 events, which is far beyond any real
browsing session, and the list is paginated at 20.

---

## ADR-012: Redis caching for multi-instance rate limiting

**Status**: Proposed

The in-memory sliding-window limiter is per process, so N instances means N×
the intended budget. A shared store is required before running more than one
instance. The same constraint applied to SSE fan-out and was solved differently
— see ADR-019.

---

## ADR-013: WebSocket for real-time updates

**Status**: Superseded by ADR-019

---

## ADR-014: SQLAlchemy ORM + Alembic migrations

**Status**: Accepted (supersedes ADR-004)

### Context
Raw SQL, manual parameter binding and script-based schema setup became
error-prone as the authentication models arrived.

### Decision
SQLAlchemy ORM with the async `asyncpg` driver, and Alembic for versioned
migrations.

### Rationale
- Declarative models replace fragmented query strings.
- Automatic parameter binding removes a whole injection class.
- Structured, trackable, reversible schema changes.
- Better type hinting and alignment with the Pydantic models.

### Consequences
- Migrations must be run for local and production setup.
- An extra abstraction layer, and session lifecycles must be managed carefully
  (FastAPI dependency injection, `expire_on_commit=False`).
- CI runs `alembic check` against real PostgreSQL, so a model changed without a
  migration cannot reach the deploy.
- `server/models/__init__.py` must import every model, or autogenerate stops
  seeing that table and proposes dropping it.

---

## ADR-015: Capability tokens for anonymous analytics sessions

**Status**: Accepted

### Context
Activity endpoints identified a visitor solely by the `session_id` in the URL.
Anyone holding or guessing an id could read that visitor's full behavioural
trail and device metadata, or write events attributed to them — and `POST
/events` answered 404 for an unknown session and 201 for a real one, which made
the id space probeable.

### Decision
Issue an HMAC-SHA256 capability token at session creation and require it on every
session-scoped call. Deliver it in the response body, and also as an `HttpOnly;
SameSite=Strict` cookie.

### Rationale
- Requiring a login is impossible: these sessions exist precisely so an
  anonymous visitor can be tracked.
- An HMAC over the id needs no storage and cannot be derived from the id alone.
- The cookie covers `EventSource`, which cannot set headers — the alternative
  was a query parameter that landed in access logs, browser history and
  `Referer`.
- A 403 identical whether or not the session exists closes the probing oracle.

### Consequences
- Rotating `JWT_SECRET` invalidates every live session token (browsers create
  fresh sessions automatically).
- The client must store the token alongside the id; a pre-token session is
  discarded on load.
- The event queue must be namespaced per session, or a second tab flushes the
  first tab's events with its own token and loses the batch to a 403.

---

## ADR-016: Self-host and vendor every third-party asset

**Status**: Accepted (supersedes the CDN half of ADR-002 and all of ADR-006)

### Context
Two render-blocking third-party stylesheets (Google Fonts, cdnjs for Font
Awesome) sat in the critical path, plus CDN-loaded DOMPurify and marked. Each
was an independent single point of failure — a corporate proxy, an ad blocker or
a regional block was enough. Measured with the CDNs stalling, first contentful
paint was 3.2 s against ~250 ms for the site's own assets.

### Decision
Self-host and subset the fonts (`scripts/vendor_fonts.py`); vendor DOMPurify and
marked verbatim from the pinned npm packages.

### Consequences
- `script-src` is `'self'` plus three pinned inline hashes; `font-src` is `'self'`.
- The service worker's cross-origin allowlist is empty.
- SRI verification became unnecessary (ADR-006 superseded).
- Font and library updates are manual, committed steps rather than a version
  bump in a URL — `vendor_fonts.py` needs network access, so it is a maintenance
  script rather than part of the build.

---

## ADR-017: esbuild build step with content hashing

**Status**: Accepted

### Context
There was no build step: the deploy rsynced source verbatim, so the site shipped
unminified CSS and ~30 separate ES module requests. Because filenames were not
content-hashed, `.htaccess` had to hold CSS and JS at `max-age=3600,
must-revalidate` — every returning visitor revalidating every file, every hour.

### Decision
`scripts/build.mjs` emits `dist/` with esbuild: bundled, minified,
content-hashed, code-split, with a generated service-worker precache list.

### Rationale
- Content hashing makes `immutable` caching safe, which is the whole point.
- Code splitting preserves the lazy loading `main.js` arranges.
- Generating the precache list removes a hand-maintained 40-entry list that both
  defeated lazy loading and could fail `cache.addAll` outright.

### Consequences
- `frontend/` must stay runnable standalone — the build only reads from it.
- Inline `<script>` bodies must never be touched, or the CSP hashes break.
  The build rewrites attributes only, and `check_csp_hashes.py` verifies the
  built page as well as the source.
- The build throws rather than silently no-opping if its rewrites do not match.

---

## ADR-018: Network-first documents, stale-while-revalidate assets

**Status**: Accepted (supersedes the caching half of ADR-002)

### Context
`index.html` names the hashed asset files. A stale cached copy points at a build
that no longer exists, so stale-while-revalidate for documents served the
previous deploy's HTML against the current deploy's assets — a mismatch that
only resolved on the second reload.

### Decision
Documents and navigations: network-first, cache as offline fallback.
Everything else same-origin: stale-while-revalidate. API responses: never cached.

### Rationale
Stale-while-revalidate is safe for content-hashed assets precisely because a
cached asset can never be the wrong version of itself. It is unsafe for the one
file that *names* them.

### Consequences
- A network round trip per navigation when online.
- `skipWaiting()` is not called on install; only the update banner's button
  requests it, so the asset set is never swapped under a running page.
- Precaching uses per-URL `cache.add` with `Promise.allSettled`, so one missing
  file cannot stop the worker installing and leave the visitor with no offline
  shell at all.

---

## ADR-019: Server-sent events over WebSocket

**Status**: Accepted (supersedes ADR-013)

### Context
The activity dashboard needs live event delivery.

### Decision
Server-sent events on a single connection carrying three named channels
(`hello`, `activity`, `pipeline`).

### Rationale
- The data flow is entirely server→client; a duplex channel buys nothing.
- `EventSource` gives automatic reconnection and `Last-Event-ID` resume for free.
- It is plain HTTP, so it passes through the existing proxy, CORS and middleware
  stack unchanged.
- Named channels avoid a second polling loop for pipeline health.

### Consequences
- `EventSource` cannot set headers, which is what drove the `HttpOnly` session
  cookie (ADR-015).
- Each listener queue must be bounded (`SSE_QUEUE_MAXSIZE`), dropping the oldest
  frame — a live tail beats a stale backlog.
- A per-session replay ring is needed to close the reconnect gap.
- Connections must be capped per session (`MAX_STREAMS_PER_SESSION`): an SSE
  request holds a worker slot indefinitely, and a session token is free.
- The registry is per process, so multi-instance deployments need
  `ENABLE_PG_FANOUT` (Postgres `LISTEN/NOTIFY`) — no extra infrastructure beyond
  the database already in the stack.

---

## ADR-020: Fetch the session once, filter locally

**Status**: Accepted (supersedes ADR-007)

### Context
The activity dashboard offers search, event-family, time-slice and path filters,
and draws a session-wide timeline strip.

### Decision
Fetch the whole session in one request (`limit=500`, the API's own page ceiling)
and hold it in memory. Every filter is local.

### Rationale
- 500 events is far beyond any real browsing session.
- Filtering becomes instant, with no request per interaction.
- The timeline strip needs the complete series to draw a shape at all.
- Server-side aggregates (`/summary`, `/funnel`) are still used for the headline
  figures and the path list, where the database does the work better.

### Consequences
- A session that somehow exceeded 500 events would be truncated.
- Pagination is a view over local state, so there is nothing to put in the URL
  (ADR-007 superseded).
- Live SSE events append to the in-memory set rather than triggering a refetch.

---

## ADR-021: Hash-pinned, universally-resolved dependency locks

**Status**: Accepted

### Context
Every package was specified with `>=`, and CI additionally installed its test
tools unversioned, so a breaking upstream release could reach production through
the deploy's `pip install` without a single line of this repository changing.

### Decision
`server/requirements.in` and `requirements-dev.in` are human-edited; both `.txt`
locks are generated with `uv pip compile --universal --generate-hashes` and
installed with `--require-hashes`.

### Rationale
- `--require-hashes` makes an unpinned or substituted artifact a hard failure
  rather than a silent upgrade.
- `--universal` emits environment markers so one lock covers every interpreter
  from the floor up (3.11 since 2026-11-10; 3.10 before). A single-version
  resolve pins conditional packages unconditionally — a 3.10 resolve pinned
  `backports-asyncio-runner`, which refuses to install on 3.11 — so it breaks
  the moment CI and the host disagree.
- The dev lock includes the runtime set, resolved in one pass, so CI can never
  test against a different version of a shared package than production installs.

### Consequences
- Adding a dependency means regenerating **both** locks.
- CI tests Python 3.11, the production host's interpreter. It tested 3.10 and
  3.12 until 2026-09-29, when it was found that neither was the host's version.
  The untested 3.10 floor was dropped on 2026-11-10: its lock branch had
  resolved Pillow 12.3.0 and dnspython 2.8.0, both with known advisories.
- `test_dependency_locks.py` asserts every direct dependency is pinned, every pin
  carries a hash, and the two locks agree.

---

## ADR-022: Commands as data

**Status**: Accepted

### Context
The command prompt, the mobile chip row and the `Ctrl+K` palette all need to
know what commands exist. Behaviour bolted onto a DOM closure meant `help`,
tab-completion and the palette drifted from what was implemented, and commands
reached the page through hardcoded selectors that silently broke on refactors.

### Decision
Each command is a descriptor (`name`, `summary`, `usage`, `hidden`, `chip`,
`complete`, `run`) in `terminal/registry.js`. `run` receives an injected `ctx`
and returns DOM nodes built by `terminal/output.js`; it never touches
`document` directly.

### Rationale
- One source of truth for three surfaces — the palette is simply a second
  renderer over the same registry.
- Side effects go through `ctx`, so a nav or theme refactor cannot silently
  break a command.
- Output builders write through `textContent`, making escaping **structural**
  rather than something each handler must remember.

### Consequences
- Adding a command is a descriptor, and it appears in `help`, completion, the
  chips and the palette automatically.
- Commands cannot render arbitrary HTML — by design.

---

## ADR-023: Server owns the chat persona and its cost ceilings

**Status**: Accepted (narrowed for Hunter by ADR-030)

### Context
`/chat` spends money per call and takes no authentication. It once accepted a
caller-supplied `system_prompt` with no length limit, and enforced its
free-message cap only in the browser.

### Decision
The server owns the system prompt (`bedrock_service.DEFAULT_SYSTEM_PROMPT`), and
every ceiling is enforced server-side: message count, per-message and total
characters, the anonymous free-message limit, a dedicated per-IP rate budget,
and a concurrency semaphore that `/chat/summarize` must also take.

### Rationale
- A caller-supplied system prompt turned the site's AWS account into a free
  general-purpose LLM, and billed up to `MAX_BODY_BYTES` of input tokens per
  request — the free-message limit counts *messages*, so one short message
  carrying a megabyte of prompt passed every check.
- Any limit enforced only in the browser is not a limit.

### Consequences
- The client's `FREE_MESSAGE_LIMIT` and summarisation threshold must stay in
  sync with the server's values; drift shows up as premature login prompts or
  422s.
- Changing the assistant's persona is a backend deploy.
- The concurrency slot must be released idempotently from two paths, because a
  client that disconnects before the body is iterated would otherwise leak it
  permanently.

---

## ADR-024: Design tokens are the styling contract

**Status**: Accepted

### Context
`frontend/styles.css` carries roughly 200 custom properties in its first 470
lines, and the reasoning behind them was written down only as comments beside
them. None of it was reachable from `docs/ADR.md`, from the `docs/README.md`
task index, or from `scripts/check_docs.py`. An agent sent to "change styling"
is routed to `FRONTEND.md#styling`, which would not have told it that the
three-hue separation is a standing constraint rather than an aesthetic
preference — so the most-cited rule in the stylesheet was also the least
discoverable thing in the repo.

Spacing made the cost concrete. Blur went from nine radii to four, the sheen
edge from twenty alphas to two, and type, elevation and radius were each
laddered deliberately — but spacing was never given the same treatment, and had
drifted to 36 distinct literals, because nothing recorded that putting a visual
dimension on a scale was the house rule.

### Decision
The token layer is the contract every stylesheet rule is written against, and
`docs/DESIGN.md` is its specification. Four rules hold:

1. **Three-hue separation.** The palette is built from exactly three hues, no
   two closer than 60° on the wheel. Saturation travels with the hue.
2. **Contrast is measured, not estimated.** Every `-text` variant is chosen
   against a computed ratio and clears WCAG AA for normal text on `--bg`.
3. **Every visual dimension is a scale.** Type, spacing, radius, elevation,
   blur, sheen and motion are ramps. A new value joins a ramp or becomes a named
   token; it does not become the 37th literal.
4. **Both themes, always.** A colour or elevation token defined under `:root`
   with no counterpart under `body.dark-theme` is a bug in one of the themes.

### Rationale
- The palette two revisions back paired amber with Solarized's own green and
  yellow: two of three hues within 30° of each other, which is one colour twice.
  The separation rule is what stops that recurring.
- `#fff` on the accent fill failed WCAG AA sitewide before `--on-accent` existed.
  Dark ink measures 11.2:1 on citron and 4.9:1 on azure, against 1.7:1 and 3.9:1
  for white — the kind of judgement eyes get wrong and a contrast function gets
  right.
- A scale nothing is obliged to use is documentation, not a system. Making the
  ramp the contract is what turns 36 spacing literals into eight rungs.

### Consequences
- New CSS must reach for a token. Where none fits, the change is to add a rung
  and say why, not to write a literal.
- The runtime palette engine (`frontend/js/theme-customizer.js`) writes over this
  layer on `body`, so **renaming a colour token is a two-file change**: the
  `clearCustomPalette` list must move with it, or a custom palette will fail to
  clear and the old property stays on `body` permanently.
- Values tuned against a specific layout stay off the ramp on purpose. The 10px,
  14px, 18px and 22px spacings in the hero, activity and chat regions are
  recorded exceptions, not debt.
- `docs/DESIGN.md` is a file that can go stale. It is prose, so
  `scripts/check_docs.py` cannot verify it beyond its size and heading count.

---

## ADR-025: One motion scale, shared by CSS and JS

**Status**: Accepted

### Context
The stylesheet defines six durations and three easings, and then went around
them. Of 132 `transition` declarations, 21 carried a raw duration; nine UI-state
transitions ran at a 200ms that is not a rung on the general ramp; five
`cubic-bezier()` curves sat inline with no name; and `frontend/js/animations.js`
declared `TERMINAL_INTRO_START_MS = 180` and `TERMINAL_INTRO_STEP_MS = 180` —
`--motion-base` restated in a second language, free to drift the moment the
token moved.

### Decision
`--motion-*` and `--ease-*` are the whole vocabulary of motion. Every UI-state
transition names a rung. Every easing is a token, including the single-purpose
ones. JS that animates alongside CSS reads the scale through
`motionMs(name, fallback)` in `frontend/js/config.js` rather than restating it.

### Rationale
- The five signature curves were folded *into* the token layer rather than onto
  `--ease-press`, because they are not interchangeable: the portrait flip, the
  hero title's per-character roll-up and the press ripple each read wrong on
  another curve. Homogenising them would have cost the site its character to buy
  tidiness — the opposite of the trade this decision is making.
- Snapping 250ms, 200ms and 150ms onto `--motion-medium`, `--motion-base` and
  `--motion-fast` moves each by 10–30ms, under the threshold at which a duration
  change is perceptible, and buys 38 declaration lines onto the scale.
- `--motion-page` (200ms) and `--motion-reveal` (520ms) are named for one job
  each — the section router and the IntersectionObserver reveal — and are
  deliberately not general rungs. Reaching for `--motion-page` on a button hover
  because the number looked close is the mistake this distinction prevents.
- Long-running ambient animations stay off the ramp. The scale spans 120–320ms
  and describes UI state changes; a 10s scanline or a 1.4s typing indicator has
  nothing to do with it.

### Consequences
- `motionMs` caches per token, so a stylesheet whose motion tokens changed at
  runtime would not be observed. Nothing does that today — the customiser writes
  colour only.
- The fallback argument is load-bearing under jsdom and in the window before the
  stylesheet applies, where the property resolves empty.
- Three transitions keep a raw duration by design: the 0.35s hero panel lift,
  the 0.45s portrait bounce and the 760ms portrait flip.
- The blanket `prefers-reduced-motion` rule in the ACCESSIBILITY region still
  overrides all of this, and must keep doing so.

---

## ADR-026: Roles for the admin panel

**Status**: Amended (superuser access narrowed to explicit permissions by ADR-037). ADR-039 replaces its page: the panel is the React app `apps/admin/` at `/admin/`, and `frontend/admin.html`, `js/admin.js`, its tab modules and `admin.test.js` no longer exist (the address 301s to `/admin/`), so the header parity below no longer applies.

### Context
One account could read the aggregate analytics: `require_owner` compared the
caller's email with `OWNER_EMAIL`, and `users` deliberately had no role column,
because a column "for a site with a single real account would be a schema
change in service of a constant". The owner then asked to let trusted people
read the traffic without sharing a password, to see who has an account, and to
see which addresses visit - so accounts grew past one, which is exactly when
the review that proposed owner analytics said to revisit it
(`.claude/intents/2026-09-25-admin-panel.md`).

### Decision
Two staff roles, resolved from the live `users` row on every request by one
function, `resolve_role()` in `server/auth/dependencies.py`:

- **admin** - the account whose *verified* email equals `ADMIN_EMAIL`. It
  comes from configuration, never the database, and defaults to
  `inboxtorj@gmail.com`. An explicitly empty `ADMIN_EMAIL=` is the kill switch:
  no admin, and every superuser grant ignored (kept, not deleted).
- **superuser** - any other account holding `users.superuser_granted_at`, a
  timestamp rather than a boolean for the same reason `email_verified_at` is
  one. Only the admin grants or revokes it, through
  `PATCH /admin/users/{user_id}/superuser`.

Two gates replace `require_owner`: `require_superuser` for the four aggregate
routes, `require_admin` for the user list, role changes and the per-IP view.
`role_condition()` mirrors the resolver in SQL for the user-list filter. Every
completed sign-in and every role change writes one row to `audit_events`.

The panel is a standalone page, `/admin`, not a section of the SPA. It wears a
copy of the SPA header - driven by the SPA's own theme, customiser and
`initHeaderControls()` - and `frontend/tests/admin.test.js` fails if the copy
drifts from `index.html`.

### Rationale
- **The role is never a JWT claim.** A claim would outlive a revoke by up to the
  access token's 30 minutes; reading the row on every request makes a revoke
  take effect on the next one, at the cost of nothing - `get_current_user`
  already loads it.
- **Configuration for the admin, the database for superusers.** The API can
  neither demote nor lock out the top role, "one admin" is true by construction,
  and a direct database write can create at most a superuser.
- **The default address is safe to ship.** It is already public as the contact
  address, and the match needs a verified account, so registering it without
  access to its inbox gains nothing. Shipping no default meant an unconfigured
  deployment had no admin at all.
- **A standalone page, reversing the 09-25 intent's non-goal.** The intent kept
  the panel inside the SPA to avoid duplicating the shell. The panel shipped as
  `/admin` instead, which keeps staff-only markup and styles out of
  `index.html` and the render-blocking stylesheet; the duplication that remains
  is the header, and a parity test holds it.

### Amendments
- ~~"`require_admin` for the user list, role changes and the per-IP view"~~ —
  at the owner's request the per-IP view (`GET /admin/analytics/ip-activity`,
  the Visitors tab) now takes `require_superuser`, so a superuser grant also
  shows every visitor's full address, and `/privacy` says so. The user list
  and role changes stay `require_admin`, and the per-IP view still has no
  `/analytics/app` twin.
- **Amended by ADR-037.** A superuser no longer holds everything staff could
  see: the admin grants an explicit set of five permissions, `require_superuser`
  and `PATCH /admin/users/{user_id}/superuser` are gone, and each guard asks for
  its own permission (`require_permission`). `resolve_role`, the live-row read
  and the kill switch are unchanged.

### Consequences
- After a deploy with neither variable set, a verified `inboxtorj@gmail.com` is
  the admin in every environment, staging included.
- Deleting an account clears its grant, so reactivating within 30 days signs
  back in as a user.
- Any change to the SPA header has to be made in `admin.html` too; the parity
  test says where.
- `test_admin_management.py` generates its auth matrix from the OpenAPI schema,
  so a new `/admin` route is held to admin-only until it is mapped to a
  permission (ADR-037).

---

## ADR-027: Hunter, a job-application copilot for staff users

**Status**: Amended (Phases 1, 2 and 3 implemented; Phase 2's automation and Phase 3's portal vendors dark behind `HUNTER_WORKER_ENABLED` and `HUNTER_PORTAL_AUTOMATION_ENABLED`). The worker is ADR-028; the browser extension is ADR-029. ADR-034 amends its LinkedIn guest-GET, egress and auto-approval statements for the employer match. ADR-037 replaces its staff gate (`require_superuser`, below) with the Hunter permission: the admin, or a superuser granted Hunter. ADR-039 replaces its page: Hunter is the React app `apps/hunter/` at `/hunter/`, and `/hunter.html` and `frontend/js/hunter/` no longer exist (the address 301s to `/hunter/`).

### Context
The owner asked for a tool that does the repeatable work of a job search for
him and the superusers he delegates: tailoring a resume to each posting,
answering the same screening questions on every form, keeping the logins that
employer portals make you create, and tracking what happened to each
application. Commercial auto-apply tools do this with volume and with
LinkedIn and Indeed bots their terms forbid, and they lock users out of the
portal accounts they create. Hunter is also the first feature here that stores
credentials for other services, and the first Bedrock workload besides chat, so
it had to fit the existing boundaries: staff roles (ADR-026), the server-owned
model (ADR-023), no third-party assets (ADR-016), Alembic (ADR-014) and a single
API host (ADR-012). The plan is `.claude/intents/2026-10-03-hunter.md` and
`.claude/specs/2026-10-03-hunter.md`.

### Decision
- **A standalone staff page over its own routes and schema.** `/hunter.html`
  and `frontend/js/hunter/*` are vanilla modules with their own CSP and build
  budget. `server/routes/hunter_routes.py` sets `require_superuser` on the
  router. Seventeen tables live in a dedicated `hunter` Postgres schema,
  created by one Alembic revision, with composite `(id, user_id)` foreign keys.
- **Human-gated and phased.** Phase 1 prepares, tracks and connects: link
  intake, tailoring, an approval card, "I applied", outcomes and metrics.
  Phase 2 adds a separate worker that can submit employer-hosted Greenhouse,
  Lever and Ashby forms (and, behind a second switch, Workday) in the modes the
  user chose, at a pace the user set (ADR-028). It is delivered dark: until
  `HUNTER_WORKER_ENABLED` is set the automatic modes still answer 409
  `phase_unavailable`. No code path signs in to, scrapes or submits on LinkedIn
  or Indeed, and nothing evades detection. (A LinkedIn or Indeed job may now be
  applied to on the employer's own ATS instead; see ADR-034.)
- **Rewrite levels 0-3, held by a deterministic verifier.** L0 sends the master
  byte for byte. L1 only selects and reorders its sentences, with no model
  call. L2 rewrites, with every bullet citing its source from the same role or
  project; unsupported wording or skills-only tech are flagged (`skill_placement`).
  L3 may add claims, each flagged until the user ticks it. Duplicate bullets are
  rejected. Employers, dates, degrees, certifications and titles form an
  immutable fingerprint at every level, and approval is bound to the sha256 of
  the package the user reviewed. If synthesis falls back to L1, the fallback is
  recorded transparently with its reason.
- **KMS envelope encryption, one key per purpose.** Portal passwords, mailbox
  secrets and special-category answers are sealed with per-value data keys
  under three customer-managed keys. The encryption context binds each
  ciphertext to its user, owning row, secret, version and tenant.
- **Step-up for the vault.** Reveal, export, forget and saving a typed
  password need the password, and the TOTP code, re-entered within
  `HUNTER_STEP_UP_MAX_AGE_SECONDS` (five minutes) on the same session. One
  grant buys one action.
- **Read-only mail, rules first.** Gmail OAuth with `gmail.readonly`, an IMAP
  app password, or a forwarding alias - never the mailbox password.
  Deterministic rules classify; only a DMARC-aligned DKIM pass, read from the
  mailbox provider's own topmost verdict, may change state; Bedrock sees only
  unmatched, non-sensitive job mail (capped per day until 2026-11-10, when the
  cap was removed as an accepted risk: `SECURITY.md` "Known limitations").
- **A per-user AI budget ledger.** Every Bedrock call first reserves its
  estimated cost in `hunter.ai_usage`, and background calls never take the
  last two of the shared chat slots.

### Rationale
- **A schema of its own** is a boundary a later least-privilege worker role can
  be granted, and one that can be backed up or purged on its own. The cost is
  `include_schemas` with an `include_name` filter in Alembic, and a
  `schema_translate_map` for the SQLite tests.
- **KMS over a key in an environment variable** puts every decrypt in
  CloudTrail with its context, and lets an IAM condition hold the API to its
  own app's ciphertexts. Over Secrets Manager it costs one key per purpose
  rather than one secret per credential.
- **Human-gated by default**, because LinkedIn's and Indeed's terms forbid
  bots, Workday's restrict automation, and a submitted application cannot be
  taken back. The user stays the one making every claim. (Autonomous mode may
  now approve portal-vendor jobs behind a per-vendor opt-in; see ADR-034.)
- **The superuser gate rather than a new grant** keeps one role model
  (ADR-026). Whether the vault and the mailbox deserve a grant of their own is
  an open question for the owner.

### Consequences
- The operator can technically decrypt the vault, mailbox tokens and sealed
  answers. The vault and mail screens and `/privacy` say so.
- Three KMS keys, a Google Cloud OAuth client and, optionally, SES inbound with
  SQS and S3 are manual setup (`docs/OPERATIONS.md`). Until each exists, its
  feature answers 503.
- The migration runs `CREATE SCHEMA`, so the app's database user needs
  `CREATE` on the database, or a DBA creates the `hunter` schema first.
- Phase 2 adds Microsoft Graph mail, board polling and job-alert discovery,
  ghost-job and salary filters, follow-up reminders (drafts the user sends
  themselves - Hunter sends no mail) and a CSV/XLSX export. The worker's
  Greenhouse, Lever, Ashby and Workday adapters were written against fixtures
  that approximate those vendors' forms and have never run against a live one,
  which is why the whole phase ships off.
- Phase 1's mail-sync and retention loops run inside the API process on the
  instance role. Browser automation is deliberately absent from Phase 1:
  Phase 2 puts it in `hunter-worker.service`, with no AWS access, before any is
  built.
- New dependencies: `cryptography`, `python-docx` (which brings `lxml`) and
  `tzdata` in Phase 1; `playwright` in Phase 2.
- **Phase 3 amendment (Revision 4).** Phase 3 widens what Hunter reaches, not
  what it may do unasked. Acting features stay dark: iCIMS, SuccessFactors,
  Taleo, Oracle Recruiting Cloud and MyGreenhouse join Workday in one stdlib
  registry (`portal_vendors.py`) shared with the worker, each experimental and
  behind both switches, a per-vendor consent and a step-up. Advisory features
  are live for staff users and all `require_superuser`: resume experiments,
  retargeting, a contacts CRM (user-supplied data, never sent to Bedrock),
  text-only interview practice, cited company briefs, H-1B / LCA sponsor data
  loaded by an operator CLI, translation and LinkedIn text, each AI output
  checked deterministically. The one new egress is Wikipedia's REST summary,
  behind `HUNTER_WIKIPEDIA_ENABLED` (ADR-034's employer match adds no host:
  it probes only the Greenhouse, Lever and Ashby APIs already allowlisted, and
  its one POST, Workday's job search, goes to Workday hosts already allowlisted;
  its Phase D paid keyword search adds `jsearch.p.rapidapi.com`, off unless a key
  and a daily cap are set); `hunter.html`'s CSP and the SPA are
  unchanged. Nine tables join the `hunter` schema (26), all forbidden to
  `hunter_worker`, and no dependency is added.
- **Amended 2026-12-23 — Network and Prep removed.** The contacts CRM, interview
  practice and cited company briefs are gone, with their routes, services and
  settings (`HUNTER_PREP_SESSIONS_PER_DAY`, `HUNTER_BRIEFS_PER_DAY`,
  `HUNTER_WIKIPEDIA_ENABLED`). Revision `e6f7a8b9c0d2` drops `contacts`,
  `contact_interactions`, `interview_sessions` and `company_briefs` (`hunter`
  has 27 tables), and the Wikipedia egress is closed: `fetch.host_allowed` no
  longer admits `en.wikipedia.org`. No host, setting, route or permission is
  added (`.claude/specs/2026-12-23-hunter-remove-network-prep.md`).

---

## ADR-028: Hunter's browser worker holds no API credential

**Status**: Accepted (implemented; dark behind `HUNTER_WORKER_ENABLED`)

### Context
Hunter's Phase 2 submits applications by driving headless Chromium on pages the
user does not control: an employer's form, a job board, a Workday portal. That
makes the browser the least trusted process the project has ever run. The API
process holds everything worth stealing: the JWT secret, the KMS roles that
open every sealed credential, and a database user with access to every table.
A browser exploit inside the API would have all of it. The intent already
required the worker to be a separate unit with no AWS access and a schema-scoped
database role (`.claude/intents/2026-10-03-hunter.md`); this record fixes how.

### Decision
- **A separate systemd unit, `hunter-worker.service`**, under its own user,
  with a memory ceiling, no core dumps, `NoNewPrivileges`, a read-only
  filesystem, the deploy user's home hidden (`ProtectHome=tmpfs`, binding back
  only the code and the virtualenv, so the API's `.env` is not there to read)
  and `IPAddressDeny` over the metadata service, loopback and every private
  range. The database host and the resolver are allowed by an operator drop-in,
  so a missing drop-in fails closed. Chromium keeps its own sandbox; nothing in
  the worker turns it off.
- **No shared code path to the API's secrets.** `server/hunter_worker/` imports
  neither `server.config.settings`, boto3 nor the sealer, a test proves it in a
  subprocess, and the worker refuses to start (exit 78) if its environment holds
  an AWS credential, the JWT secret or a KMS key id.
- **A secrets broker inside the API, on a Unix socket.** The worker asks for a
  secret one operation at a time, each bound to a live lease token it holds
  and to the user and application it was issued for. The socket is
  `SO_PEERCRED`-checked against the worker's uid. Releasing a password needs the
  portal's exact origin; a login spends its single attempt before the password
  is sent. State changes that need the API's logic (sealing the answers sent,
  appending a form question to the plan, recording a submission) happen in the
  broker, not in the worker.
- **A least-privilege database role, enforced twice.** `hunter_worker` has
  column-level grants on the few columns it writes and none at all on
  `answers`, `portal_secrets`, `mail_*` or `ai_usage`. Grants cannot restrict
  values, so two `BEFORE UPDATE` triggers that bind only that role permit
  exactly the worker's own state moves: never `submitted`, never a second click
  on a submitted row, never a forged lease. A CI step asserts both the grants
  and the triggers on a real database.
- **Click-journaled submission.** The click and its ledger row are committed
  before the click happens. A lease that expires after it ends in
  `submit_uncertain`, which only the user can resolve; it is never retried. A
  missing confirmation is uncertain only if a submit request was seen on the
  wire.
- **Nothing unreviewed is sent.** A required form field outside the approved
  plan sends the application back to `needs_input` and clears the approval. The
  auto modes need a step-up, a 30-day consent, a warm-up of reviewed
  submissions, and pause themselves on a run of failures or any uncertain
  submission.

### Rationale
- A separate unit costs a second process and a small protocol; it buys a
  boundary an exploit has to cross twice, once out of Chromium's sandbox and
  once past the unit's egress and filesystem limits, and then finds a database
  role that cannot read a secret or mark a submission.
- A broker in the API (rather than a second KMS-holding service) reuses the
  one component that already holds the instance role, and each release is a
  CloudTrail-visible decrypt bound to a lease.
- Triggers in addition to grants, because the claim "a compromised worker
  cannot mark an application submitted" is false for column grants alone. A
  review found it before it shipped.

### Consequences
- The operator creates a system user, a database role and its password, an
  environment file and a systemd drop-in, and validates Chromium and the egress
  block on the host with `python -m server.hunter_worker.spike --probe-egress`
  (`docs/OPERATIONS.md`). None of that could be tested where the code was
  written: the egress block, the sandboxed launch and the unit's namespaces are
  proven only on the host.
- A compromised worker can still act on applications the user has approved and
  scheduled (fill and submit them early), read the documents and plans of every
  user, and write junk to the ledger. It cannot approve, mark submitted,
  resubmit, read a secret or reach the API's environment.
- The broker keeps a submitted row's lease token until it expires so a retried
  `complete_submission` stays idempotent.
- A new Hunter table is invisible to the worker until someone adds it to
  `server/db/worker_grants.py` and writes a revision; the test that every table
  is either granted or forbidden makes that decision unavoidable.
- The Workday adapter is experimental: it drives a portal whose terms restrict
  automation, its consent-text allowlist ships empty, and it is off unless
  `HUNTER_PORTAL_AUTOMATION_ENABLED` and the user's own consent are both set.

---

## ADR-029: Hunter's browser extension holds no credential

**Status**: Accepted (the share target it opens is now `/hunter/`, the React app of ADR-039)

### Context
One-click intake from any job page was asked for: pasting a link into Hunter
works but is slow. An extension that carries an API token, or holds host
permissions, would be a new credential to store, scope and revoke, and a
page-reading surface on every site the user visits. LinkedIn's user agreement
names browser plug-ins that copy its pages, so an extension that read a posting
there would be the thing it prohibits.

### Decision
A Manifest V3 extension, `extension/hunter/`, with permissions exactly
`activeTab`, `contextMenus` and `storage`, and no host permissions, content
scripts, `scripting` or web-accessible resources. The toolbar button, or a
right-clicked link, opens `{origin}/hunter.html?url=&title=&source=extension`
- Hunter's existing share target - in a new tab. The page's own session and
role gate do the intake, recorded as `via: "extension"`. The extension makes no
fetch, injects no script and reads no page content on any site.

### Rationale
There is no token to steal, revoke or scope, so ADR-026's live role check is
unchanged and the only authority is the signed-in Hunter tab. ADR-016 is
untouched: the extension is not part of the SPA and adds nothing to its CSP. A
link sent this way takes exactly the same intake path as a pasted one, so it
gets the same fetch allowlist and the same refusal to read LinkedIn or Indeed
beyond what Hunter already does.

### Consequences
- The job text of a LinkedIn or Indeed posting still has to be pasted; the
  extension cannot supply it.
- It does nothing useful without a signed-in Hunter tab in that browser.
- Store publication, and the extension id that comes with it, are the owner's
  step; this repo only ships the unpacked directory (`docs/OPERATIONS.md`).
- Each send opens a tab.

---

## ADR-030: Hunter users may run Hunter on their own Bedrock API key

**Status**: Accepted (narrowed by ADR-031)

### Context
Every Hunter AI call - resume parse, tailoring, the mail fallback, posting
extraction, briefs, LinkedIn text, translation and interview prep - ran on one
server-owned model (`HUNTER_MODEL_ID`) through the instance role, billed to the
site's AWS account and capped by the per-user daily budget. The owner asked to
use his own Bedrock keys, with a model per key, and to pick which one Hunter
uses. ADR-023 lists client-chosen models as a non-goal, and ADR-027 brought
Hunter in under that rule, so this is a deliberate, scoped exception. The plan
is `.claude/intents/2026-10-22-hunter-own-bedrock-keys.md` and
`.claude/specs/2026-10-22-hunter-own-bedrock-keys.md`.

### Decision
- A Hunter user may save up to ten **Bedrock API keys** (the single bearer key
  from the Bedrock console - not IAM key pairs, not other providers), each with
  a label, a region from a server list and a model id they type. One may be
  active; with none active the **System key** - the instance role and
  `HUNTER_MODEL_ID` - is used, exactly as before.
- Prompts and token ceilings stay server-owned for every key. Only a call
  billed to the user's own key may run on a model the user named. `/chat` and
  the System key's model are untouched.
- A key is accepted only after a probe on it succeeds: a system prompt with an
  8,000-token ceiling (Hunter's largest), then a one-page PDF that decides
  whether the key may parse resumes. The probe, not a model list kept here,
  decides what works.
- Calls go out with bearer auth on a per-call botocore session whose token
  provider reads a private dictionary and which has no credential provider:
  the instance role never signs a user-key call, and `os.environ` is never
  written.
- A failure on a user key fails with its reason and is never retried on the
  System key. User-key calls do not reserve or spend the daily AI budget; their
  usage is counted on the key.
- Keys are sealed with KMS envelope encryption under a fourth purpose key,
  `HUNTER_MODEL_KMS_KEY_ID`, bound to user, row, version and region (ADR-027);
  adding one needs a fresh step-up; a key is never returned, logged or exported;
  the browser worker may not read the table (ADR-028).

### Rationale
- ADR-023 exists so an anonymous caller cannot turn the site's AWS account into
  a free LLM. A staff user spending on their own AWS account does not do that,
  and the parts of ADR-023 that still matter - server-owned prompts and
  ceilings - hold for every key.
- A model allowlist kept in code would go stale within months and could not
  promise what a model does in the user's region; the probe measures it.
- Bedrock API keys reach Bedrock only, so a leaked one cannot touch the rest of
  the user's AWS account, unlike an IAM key pair.
- The process-wide `AWS_BEARER_TOKEN_BEDROCK` variable would let two users'
  calls race and the instance role sign a user call; a private token provider
  per session does not.
- Step-up on add answers the one theft that matters: a stolen bearer token
  adding the thief's key and so routing the user's resumes to the thief's AWS
  account. Switching among one's own keys, testing or deleting one cannot.

### Consequences
- A fourth KMS key and its IAM grant are manual setup (`docs/OPERATIONS.md`);
  until then the Profile tab says personal keys are not set up, and Hunter runs
  on the System key.
- The operator can technically decrypt a stored key, as with the vault; the
  Profile tab says so.
- A user-key call builds a fresh botocore session (~100 ms of CPU, on the worker
  thread). Hunter's call rate makes that acceptable; a busier caller would want
  a short-lived client cache.
- A model that cannot read documents leaves the resume parse failing with
  `ai_key_no_documents` while it is active; a resume already parsed is
  unaffected.
- Model quality is the user's choice: the deterministic verifier still checks
  every tailored resume, whatever model wrote it.

---

## ADR-031: Hunter users may set parse and tailoring output-token limits

**Status**: Accepted

### Context
Resume tailoring at rewrite levels 2 and 3 capped output tokens at
`TAILOR_MAX_TOKENS = 4000`, causing JSON truncation on long resumes. Resume
parsing previously suffered a similar issue (fixed in `08c9d36` by raising its
limit to 8000). While raising the default tailoring limit to 8000 resolves standard
long resumes, users with unusually long resumes or models with larger output token
windows (via BYOK under ADR-030) need configurable output token ceilings. ADR-030
reiterated that token ceilings stay server-owned; allowing user-configurable ceilings
requires an explicit, narrow exception. The plan is
`.claude/intents/2026-10-22-hunter-token-limits.md` and
`.claude/specs/2026-10-22-hunter-token-limits.md`.

### Decision
- Hunter users may configure `parse_max_tokens` and `tailor_max_tokens` in their
  Profile (integers between 1,000 and 32,000, or null).
- Blank (null) values fall back to code defaults (8,000 tokens for both parse and
  tailoring).
- The server enforces ceilings at call time: values are clamped to [1,000, 8,192]
  on the System Bedrock key, and [1,000, 32,000] when the user's own Bedrock API key
  is active.
- Spend reservations against the daily AI budget follow the effective value on the
  System key.
- ADR-030 is narrowed: client-configured output token limits are accepted for Hunter
  resume parse and tailoring only, bounded by hard server-enforced ceilings.

### Rationale
- 8,192 tokens matches the System model's maximum output token capability, protecting
  server-paid Bedrock costs from arbitrary over-consumption while eliminating
  truncation bugs.
- Users utilizing their own Bedrock API keys fund their own API calls and may employ
  models capable of up to 32,000 output tokens.
- Hard clamping on the server guarantees security and budget integrity regardless of
  database or client-side tampering.

### Consequences
- `hunter.profiles` adds nullable `parse_max_tokens` and `tailor_max_tokens` columns
  (Alembic revision `y8b9c0d1e2f3`).
- The Profile tab exposes both limits with clear hints regarding defaults and System
  vs. BYOK ceilings.
- Stored values above 8,192 remain intact in profile settings so that switching
  between System and BYOK keys clamps dynamically at call time without data loss.

## ADR-032: Autonomous mode may auto-submit unverified L3 claims, logged

**Status**: Accepted (amends ADR-027 for the `autonomous` apply mode only)

### Context
ADR-027's autopilot approves an application only when every claim brake holds:
no unverified claims, a rewrite level of 2 or less, and a document verification
of `pass`. An L3 rewrite almost always carries at least one claim the user has not
ticked, so under `auto_strong` and `auto_all` the strongest-fitting rewrites always
wait for a human. The owner asked for a mode that submits them anyway, trusting
fit instead of a tick, and accepting that he answers for what it sends. The plan is
`.claude/intents/2026-10-27-hunter-autonomy-and-site-theme.md` and
`.claude/specs/2026-10-27-hunter-autonomy-and-site-theme.md` (R1-R3).

### Decision
- A seventh apply mode, `autonomous`, joins `auto_strong` and `auto_all` in
  `leases.AUTO_MODES`, `profile.AUTO_MODES` and `applications.SCHEDULING_MODES`.
- In `autopilot.auto_approve_reason`, under `autonomous` only:
  - the fit score must be present and at least `profile.auto_min_fit_score`,
    else the reason is `fit_below_minimum`;
  - the `unverified_claims`, `rewrite_level` and verification-pass checks are
    bypassed: a document verified `flagged` may go;
  - a document verified `rejected`, never verified, or missing still blocks with
    `verification` (`AUTONOMOUS_VERIFICATIONS = {pass, flagged}`; it fails closed).
- Everything else still applies: consent, pause (a paused profile reads as
  `not_auto_mode`), warm-up, `answers_unresolved`, the executor, the per-pass
  caps and the ready backlog.
- Enabling it takes the same step-up and consent as `auto_strong` and `auto_all`.
- Every claim an autonomous approval sends is logged: the `auto_approved` event's
  `details` gain `autonomous: true` and `unconfirmed_claims`, a list of
  `{id, text, reason}` built by `autopilot.claim_log`, capped at 200 entries
  (`CLAIM_LOG_LIMIT`) with `text` and `reason` each capped at 500 characters
  (`CLAIM_TEXT_LIMIT`). The application detail returns them in `events[].details`
  (set on `auto_approved` events only), and the review card shows "Sent with N
  unconfirmed claims" with the list.
- This is an exception to the event-detail allowlist: `states.EVENT_DETAIL_KEYS`
  admits `autonomous` and `unconfirmed_claims`, and `STRUCTURED_DETAIL_KEYS =
  {"unconfirmed_claims"}` is the one key `pipeline._clean` keeps as a list rather
  than flattening to a string. Every other detail key stays an id, level or code.

### Rationale
- Fit at or above the user's own minimum is the one brake that still says the
  posting is worth applying to; the claim brakes are what the owner chose to waive.
- Logging the exact claim text sent keeps the waiver auditable: the user can see,
  per application, what an employer received without his confirmation.
- Bounding the log (200 entries, 500 characters) keeps the ledger an index, not a
  copy of the resume.

### Consequences
- An unconfirmed claim can reach an employer, under the owner's name. The label
  ("Autonomous (even unconfirmed claims)"), the automation terms and the per-application
  log are the mitigations; the mode is opt-in behind step-up.
- The event ledger now holds user-written text (claim text) for this one event
  type, which ADR-027's allowlist otherwise excludes. `docs/SECURITY.md` records it.
- Alembic revision `e5f6a7b8c9d0` widens `ck_hunter_profiles_apply_mode` and
  `ck_hunter_searches_apply_mode`; its downgrade rewrites `autonomous` to
  `auto_strong` first.

## ADR-033: The site default theme lives in the database and reaches clients through a cached anonymous GET

**Status**: Accepted (the Theme tab is now the React Admin's, ADR-039; `admin.html` and `hunter.html` no longer exist, so the SPA is the one `loadSiteTheme` caller)

### Context
The theme customiser (`theme-customizer.js`) lets each visitor pick a palette and
light/dark mode, stored in their own browser. The owner wanted to choose the
palette every *new* visitor sees, from the admin panel, without a rebuild or a
deploy. That default has to reach anonymous visitors, must not cost first paint,
and must not change the SPA's CSP.

### Decision
- One row in the `public.site_theme` table (`id` fixed at 1 by
  `ck_site_theme_single_row`): `mode` (`light`, `dark` or NULL for the system
  preference), `primary_hex`, `secondary_hex`, `accent_hex`, `updated_at`, and
  `updated_by` (FK `users.id`, `ON DELETE SET NULL`).
- `GET /api/theme` is deliberately anonymous and read-only. It returns the three
  raw colours and the mode, or `{"theme": null}` when no row exists, always with
  `Cache-Control: public, max-age=300`. The general per-IP rate limit is its guard.
- `PUT /api/admin/theme` and `DELETE /api/admin/theme` take `require_admin`. Each
  colour must match `^#[0-9a-fA-F]{6}$` and is stored lower-cased; the writes add
  `admin_theme_updated` / `admin_theme_reset` audit events.
- Clients fetch it after `DOMContentLoaded`, never before paint (`site-theme.js`
  `loadSiteTheme`, called by the SPA, `admin.html` and `hunter.html`), validate
  every field, derive light and dark palettes with the customiser's
  `getDerivedPalette`, and cache `{mode, raw, palette, updated_at}` in
  `localStorage["rj_theme_default"]`. A failure leaves the cache untouched, silently.
- The external `theme-bootstrap.js` applies that cache before first paint on the
  next load, pattern-checking each palette value. No inline script changes, so no
  CSP hash changes.
- Precedence: the visitor's own `theme` and `rj_theme_palette`, then the admin
  default, then the OS preference and the built-in palette.

### Rationale
- A database row plus an admin form is the smallest thing that changes the
  default without a deploy; a five-minute public cache keeps the anonymous read
  cheap.
- Fetching after paint keeps first paint independent of the API; caching in
  `localStorage` lets the next load paint the default with no flash.
- Reusing `theme-bootstrap.js` (already external) avoids touching the three pinned
  inline-script hashes (ADR-016).

### Consequences
- A visitor's first visit shows the built-in theme; the default appears once the
  fetch lands (live, without a reload, unless the visitor has a palette of their
  own) and from first paint on later visits.
- An admin change takes up to five minutes (the cache lifetime) to reach visitors.
- One more deliberately anonymous endpoint, listed in `docs/SECURITY.md`.
- The apps' pages (`apps/shelf/`) are excluded: they load
  neither the bootstrap nor `site-theme.js`.

### Amendments
- **Amended 2026-11-03 — saved themes.** The admin can keep up to 24 named
  presets in a second table, `public.site_theme_preset`, through four
  `require_admin` routes under `/api/admin/theme/presets` (audit events
  `admin_theme_preset_created` / `_updated` / `_deleted`). A preset is a draft:
  loading one only fills the Theme tab's editor, and only `PUT /api/admin/theme`
  publishes. `site_theme` stays the single row visitors read, and `GET
  /api/theme` is unchanged.

## ADR-034: Hunter finds employers' boards and applies to LinkedIn and Indeed jobs on the employer's ATS

**Status**: Accepted (amends ADR-027's R63/R95 for the `autonomous` apply mode and R78 for alert jobs; Phases A, B, C and D of the plan)

### Context
Almost every job on the owner's Hunter board came from a LinkedIn alert email
(`target: linkedin`), so the owner had to submit each one himself: ADR-027 never
lets Hunter sign in to, scrape or submit on LinkedIn or Indeed. Most of those jobs
are also posted on the employer's own Greenhouse, Lever, Ashby or Workday board,
where the browser worker (ADR-028) can apply. Yet `hunter.boards` stayed empty
unless a user typed board tokens into a search, `links.classify` threw away the
board name in every link, and an application's `target` never changed after
intake. Even in Autonomous mode the autopilot never approved a portal-vendor job.
Separately, `enrichment.py` broke Hunter's own rules: it spoofed a Chrome user
agent, made raw httpx requests outside the SSRF guard, retried on a timer and
logged its transitions as `actor="user"`. The plan is
`.claude/intents/2026-10-28-hunter-employer-match.md` and
`.claude/specs/2026-10-28-hunter-employer-match.md`. This record covers Phases
A, B, C and D. Phase B answers what Phase A left: discovery still polled only the
boards a search typed in, so every harvested board sat unread, and the many
employers on Workday had no board Hunter could read at all. Phase C answers what
B left: Hunter knew only the boards its users had already met. Phase D answers
what C left: a job on a board no import or user had met was still out of reach,
and a keyword search across job sites is a paid service.

### Decision
- **The LinkedIn and Indeed refusal stands.** No bot, no sign-in, no Easy Apply,
  no reading of pages by the extension (ADR-029 is unchanged), and no detection
  evasion. A LinkedIn or Indeed job reaches automation only by being found again
  on the employer's own ATS.
- **Boards are harvested.** Every Greenhouse, Lever or Ashby link Hunter takes in
  (pasted, from an alert, from a board poll) creates or keeps one shared
  `hunter.boards` row and one `hunter.user_boards` row for that user
  (`board_registry.harvest`). EU Greenhouse boards are skipped, since their list
  host is not allowlisted. A company-to-board resolver (`board_resolver.py`) tries
  up to three slugs from the company name on the already-allowlisted Greenhouse,
  Lever and Ashby board APIs, through the guarded fetch, under
  `HUNTER_RESOLVER_PROBES_PER_HOUR`. It caches every answer, globally, in
  `hunter.company_lookups` for `HUNTER_COMPANY_LOOKUP_TTL_DAYS`.
- **The employer match** (`employer_match.py`, behind
  `HUNTER_EMPLOYER_MATCH_ENABLED`, off by default) runs in each discovery pass
  after the board polls. It checks up to `HUNTER_EMPLOYER_MATCH_PER_PASS`
  LinkedIn/Indeed postings and creates the employer's posting (P2,
  `source_kind='employer_match'`). The LinkedIn posting (P1) stays behind as an
  alias through the existing, previously unused `postings.duplicate_of_id`, and
  intake follows that alias one hop.
  - Only an application in `discovered`, `needs_input`, or `queued` with no
    document is moved: one compare-and-set UPDATE on `(id, user_id, version,
    status, document_id IS NULL)` moves it onto P2 and queues it. A miss rolls
    back with nothing kept.
  - A `ready_for_review` application never approved or clicked is `late`. The
    twin is recorded on P1 (`employer_twin`), and the review card offers "Switch
    to employer site" (`POST /hunter/applications/{id}/employer-switch`), which
    re-queues it with the package cleared. In Autonomous mode the match pass
    makes that switch itself.
  - Scheduled or later applications are never moved. A user who already has P2
    gets A1 `skipped` as `duplicate_posting`, never a second application.
- **The wrong-employer guard.** A wrong match means an automatic application to
  the wrong employer, so a twin must prove itself:
  - a Greenhouse board counts only when its board name keys to P1's company;
  - a guessed Lever or Ashby board, and a followed one too (its key comes only from
    the slug), counts only with a unique title match, compatible locations and
    the company named in the twin's description;
  - a direct twin from LinkedIn's offsite apply link is trusted only when its
    board is already followed from another job, or its company keys to the
    LinkedIn company, or its description names that company;
  - a Workday tenant is never guessed. Only one Hunter has already seen is used.
- **Greenhouse's apply URL is Greenhouse's own embed form**
  (`boards.greenhouse.io/embed/job_app?for={token}&token={id}`), not the listing's
  `absolute_url`. That URL is often the employer's careers page, which no executor
  automates. Discovery's Greenhouse parser stores the embed URL too.
- **LinkedIn's offsite apply link** is read from the one guest GET the original Hunter
  spec's R15 already allows. It is parsed, never fetched or followed. Hunter rebuilds it from
  the classified link, so the raw URL is never stored.
- **R78 is amended.** A matched alert job is queued and follows the user's apply
  mode. An alert's title, company and location are read from the email itself
  (`mail_rules` / `alerts.extract_jobs`) before any LinkedIn request. An alert job
  gets at most one honest guarded guest GET, and only after the match.
- **Enrichment is brought back in line.** It fetches only through the guarded
  fetch with Hunter's own user agent, makes one attempt per job ever, stops the
  sweep on the first 999, 429 or 403, is held to `HUNTER_ENRICH_PER_HOUR`, logs as
  actor `system` and writes no placeholder title or company. It runs only inside
  the discovery pass, after the match; the `hunter-auto-enrich` loop is gone.
- **R63/R95 are amended for `autonomous` only.** With a per-vendor "Let Autonomous
  mode create employer accounts" opt-in, Autonomous mode may approve portal-vendor
  jobs and create their employer accounts itself. The opt-in has its own consent
  text and version, needs a step-up and lasts 30 days. It is dropped when that
  vendor's portal automation is disabled or its consent has lapsed. New accounts
  are capped at `HUNTER_AUTONOMOUS_ACCOUNTS_PER_DAY` in any rolling 24 hours, and a
  revived (previously forgotten) account counts. `auto_strong` and `auto_all`
  still leave portal jobs to the user.
- **A search has a scope (Phase B).** `criteria.scope` is `listed` (only the
  boards it names), `known` (those and every board its owner follows unmuted)
  or `all` (as `known`, plus Phase C's directory sweep); criteria version 3. A
  v1/v2 row has no scope: one that names boards reads `listed`, so it keeps
  polling exactly what it did, and one that names none reads `known`.
- **Only followed boards are polled.** A search's listed boards are followed
  for its owner (`origin='search'`), and `lease_due` takes only a board at least
  one user follows unmuted. Muting is how a user stops a board; a board nobody
  watches costs no request.
- **Bounded concurrency.** A pass polls its leased boards in an
  `asyncio.TaskGroup` under `Semaphore(4)`, each board in sessions of its own,
  with no transaction open across a request.
- **Workday career sites are boards.** `hunter.boards` admits `workday`, keyed
  by tenant and site with the host (revision `a7b8c9d0e1f2`). Harvest keeps one
  only from a link whose host is Workday's own and on the fetch allowlist; the
  employer match lists a followed one but never guesses one.
- **Workday's job search is Hunter's one POST.** `fetch.guarded_post_json`
  sends `{appliedFacets, limit: 20, offset, searchText}` to
  `/wday/cxs/{tenant}/{site}/jobs` on a Workday host only: a 1 KB body cap, no
  redirect followed, and otherwise the GET's pinning, size and time caps. A poll
  sends at most `HUNTER_WORKDAY_MAX_PAGES` POSTs in all, shared by its search
  texts, and reads at most `HUNTER_WORKDAY_JD_PER_POLL` job descriptions. A result list is a ranking, not
  the board, so absence closes nothing; only a posting's own 404 does. All of it
  is behind `HUNTER_WORKDAY_DISCOVERY_ENABLED`, off by default.
- **Board routes.** `POST /hunter/boards {url}` follows the board a careers or
  job URL names (`origin='manual'`) without fetching anything: 500 followed
  boards per user, 60 manual adds an hour, and a repeat returns the existing
  follow unmuted. `PATCH /hunter/boards/{id} {muted}` acts on the caller's own
  follow only. `GET /hunter/discovery/status` lists them as `known_boards`.
- **A board directory, imported by the operator (Phase C).**
  `python -m server.services.hunter.board_directory import --file F` reads a
  downloaded Common Crawl index shard (CDX or CDXJ, gzipped or not) or a CSV,
  sends every URL through `links.classify` and the harvest rules, inserts the
  missing boards with `origin='directory'` and records one
  `hunter.board_imports` row per run. It makes no request, and never changes an
  existing board.
- **The directory sweep (Phase C).** With `HUNTER_DIRECTORY_SWEEP_PER_HOUR`
  above 0 (off by default) and at least one `scope='all'` search, each pass also
  leases `ceil(per_hour * interval / 3600)` directory boards that nobody follows
  unmuted and that were not polled in the last 24 hours, through the same
  parsers, `matches()` and `Semaphore(4)`. Every `scope='all'` search is
  interested, and an owner who muted the board is not, even through a search
  that lists it. A sweep that creates an application makes its owner follow
  the board (`origin='directory_match'`), up to the 500-follow cap, so from then
  on the normal lease polls it; a board nobody wanted, or whose poll raised,
  waits 24 hours.
- **A paid keyword search, off by default (Phase D).** JSearch on RapidAPI sits
  behind one module, `job_search_api.py`, and runs in the discovery pass after
  the board polls and before the employer match, only while
  `HUNTER_JOB_SEARCH_API_KEY` is set and `HUNTER_JOB_SEARCH_CALLS_PER_DAY` is
  above 0. A search opts in with `criteria.use_search_api` and needs at least one
  role; each such search is searched at most once a local day of its owner,
  oldest first. Every call is reserved first against the global per-UTC-day cap
  in `hunter.search_api_usage` (one UPDATE that raises `calls` only below the
  cap), with an `audit_events` row that spaces the search's calls; a failed call
  counts. The key goes only as the `X-RapidAPI-Key` header to
  `jsearch.p.rapidapi.com/search`: `fetch.guarded_get` accepts extra headers for
  that one host and path alone, follows no redirect with them, and the host is
  not on the shared-link allowlist. A result whose apply link is on a form or
  portal vendor is ingested on that vendor only once the job has been read from
  that ATS - its text, title, company and pay are the ATS's, never JSearch's, so
  an auto mode never applies with a third party's description - and falls back
  to its LinkedIn or Indeed link, or is dropped, when the ATS cannot be read. It
  lands with `source_kind='search_api'` and its board followed (`origin='search_api'`, held to the 500-follow cap); a LinkedIn-
  or Indeed-only result becomes a `discovered` LinkedIn or Indeed posting, never
  queued by the search, so the employer match finds it on the employer's ATS.
  The usual daily caps apply.

### Rationale
- **Moving the application, not retargeting the posting in place.** Retargeting
  would leave LinkedIn's `external_id` in front of discovery closure, mail
  matching, the broker's Greenhouse sync and the ghost repost check. The alias
  reuses `UNIQUE(user_id, canonical_key)` for dedupe.
- **Moving only before tailoring.** `tailor.package_sha256` does not hash the
  destination, and a package tailored for LinkedIn has no answers for the ATS
  form's questions. Moving an approved package would carry it to a form it was
  never built for.
- **A LinkedIn bot was rejected again.** It was the owner's first choice in the
  original plan and is still declined: LinkedIn's terms (§8.2) and the account
  bans.
- **Open-web crawling was rejected.** Scraping search engines or fetching career
  sites brings back the SSRF exposure and cost the 2026-10-03 intent ruled out.
  The resolver probes only hosts already on the allowlist.
- **Guessing Workday tenants was rejected.** A tenant name cannot be confirmed
  from a company name, and a wrong one is the wrong employer.
- **A separate Autonomous opt-in.** The existing Workday consent covers only
  accounts "you approve an application for". New wording needs its own consent,
  and keeping it separate leaves every existing consent valid.
- **The v1/v2 scope default.** Reading an old listed search as `known` would
  silently widen what it polls. A search with no boards polled nothing before
  Phase B, so reading it as `known` widens only searches that had no reach.
- **A POST was accepted for Workday only.** Workday's public career-site search
  has no GET: the listing a candidate sees in the browser is that POST. Holding
  it to one path shape on two host suffixes, with a tiny fixed body and no
  redirect, keeps it a read. Tenants are still never guessed, for the reason
  above; a Workday board exists only because a user shared, saw or added a link
  to it.
- **Follow-gated polling over polling everything harvested.** Every harvested
  board would be polled forever; tying the lease to an unmuted follow makes cost
  follow interest and gives the user one switch.
- **Importing the directory from a file over crawling it.** The API process gets
  no new egress, the CLI has the sponsor import's shape (operator-run, one
  provenance row per import), and a file can be checked before it is loaded.
  The sweep is the one exception to follow-gated polling, so it is off by
  default and held to an hourly budget.
- **One paid provider behind one module, over scraping job sites.** A keyword
  search across job sites is what the board polls cannot do; scraping one is
  what ADR-027 refuses. A paid API is honest about the cost, so it is off until
  the operator sets a key and a daily budget, and the LinkedIn refusal still
  holds: a LinkedIn result is never applied to on LinkedIn.

### Consequences
- Vendor APIs rate-limit the match: a 429 ends the pass's resolving, and the
  probe budget can defer a lookup to a later pass.
- Alert hints depend on LinkedIn's and Indeed's email layouts, which drift. A
  layout Hunter does not recognise falls back to the URL alone.
- The Workday adapter has still run only against fixtures. The first live tenant
  that Autonomous mode creates an account on is the real test.
- Alembic revision `f6a7b8c9d0e1` adds `hunter.user_boards` and
  `hunter.company_lookups` (29 tables in the schema), both forbidden to
  `hunter_worker`. It also adds `boards.origin` and the `postings.employer_*`
  columns. `applications.enrich_next_at` and `profiles.enrich_retry_minutes` are
  no longer read or written.
- Phase A adds no egress host. The resolver and the match call only the
  Greenhouse, Lever and Ashby APIs and the LinkedIn guest page already in
  `docs/SECURITY.md`'s egress table.
- Phase B adds no host either, but one method: the Workday job-search POST, on
  hosts the job-description GET already reached. Revision `a7b8c9d0e1f2` adds
  `boards.host` and `boards.site` and replaces the boards' unique key with two
  partial unique indexes; its downgrade deletes Workday boards.
- A Workday search ranks rather than lists, so a match can be missed, and the
  description budget can leave a new match for a later poll.
- Phase C adds no host and no method. Revision `b8c9d0e1f2a3` adds
  `hunter.board_imports` (30 tables in the schema, forbidden to `hunter_worker`)
  and the partial `ix_hunter_boards_directory`; `boards.origin` may now say
  `directory`. The sweep reuses the Greenhouse, Lever, Ashby and Workday list
  calls under its per-hour budget, and the directory is only as fresh as the
  operator's last import.
- Phase D adds one egress host, `jsearch.p.rapidapi.com` (GET `/search` only,
  with the key as a header), a third-party paid provider that sees the opted-in
  searches' roles and first location. Each call costs the operator money, up to
  `HUNTER_JOB_SEARCH_CALLS_PER_DAY` a UTC day. Revision `c9d0e1f2a3b4` adds
  `hunter.search_api_usage` (31 tables in the schema, forbidden to
  `hunter_worker`), and `HUNTER_JOB_SEARCH_API_KEY` is on the worker's forbidden
  environment (exit 78). The test fixture follows JSearch's documented response
  shape but was written, not recorded from a live call; the first live call is
  its real test.

---

## ADR-035: Quant, an admin-only research and paper-trading workspace in a separate numerics worker

**Status**: Accepted, amended by ADR-037 (superusers granted Quant get research access) and ADR-038 (standalone React/TS/Vite frontend in `quant/`) (delivered in four PRs, each dark behind its flag. PR 1 is implemented: the `quant` schema and its revision, the `quant_worker` role, the worker skeleton and the data layer. PR 2 is implemented: the six-template catalog, the backtest engine, the validation protocol and the worker's `backtest` and `sensitivity_grid` research jobs, still dark - nothing queues them until PR 3. PR 3 is implemented: the deployments, limits and research API under `/api/quant` and the standalone `/quant.html` page, 404 while `QUANT_ENABLED` is off. PR 4 is implemented: the Alpaca paper broker client, the daily trading cycle with its risk layer, reconciliation and circuit breakers, the monthly monitoring job, and the API's alert watcher. Still dark: `QUANT_PAPER_TRADING_ENABLED` is off on both the API and the worker, so no deployment can be activated and no broker client is built, and the first production cycle is `--dry-run`)

### Context
The owner wants to research, validate and paper-trade systematic trend-following
and cross-sectional factor strategies from inside rjasti.com: several strategy
templates at once against one broker account, each with its own tickers, dollar
limits, risk budget and thresholds, and every result labelled by a validation
protocol built to reject weak strategies. Two forces dominate. Backtests lie in
well-known ways (survivorship, look-ahead, recycled tickers, delisting returns,
restated fundamentals, data snooping, publication decay, optimistic paper
fills), so the data layer and the protocol matter more than the web stack. And
the numerics (Polars, DuckDB, NumPy over years of daily bars) and the broker and
vendor keys must not live in the API process, which holds the JWT secret, the
KMS roles and a full-privilege database user. The plan of record is
`.claude/intents/2026-11-28-quant.md`; the requirements are
`.claude/specs/2026-11-28-quant.md`.

### Decision
- **Paper trading is the v1 end state; real money is impossible by
  construction.** The broker host is a code enum holding only
  `paper-api.alpaca.markets`, a live key does not authenticate there, and the
  first production cycle is `--dry-run`. Live trading needs a new intent and an
  amendment to this record.
- **Admin-only (ADR-026).** Every `/api/quant` route takes router-level
  `require_admin` and returns 404 unless `QUANT_ENABLED`; superusers get nothing.
  *Amended by ADR-037:* the router gate is now `require_permission(QUANT)`, so a
  superuser granted Quant gets research access (reads, deployments, backtests,
  shadow, the holdout run); every trading control and step-up keep a route-level
  `require_admin`.
  Anything that raises risk (activate, raise a limit, allocation or budget,
  loosen a threshold, release the kill switch, liquidate now) needs step-up;
  anything that lowers it never does. `/quant.html` is a standalone page with its
  own CSP (`connect-src 'self'`), `noindex`, not in the public app switcher.
- **A separate `quant-worker.service`, on ADR-028's pattern.** It owns the
  numerics, the market data and every broker and vendor call; the API owns
  configuration, approvals and alerts; they meet only in the `quant` schema. The
  worker never imports `server.config.settings` or boto3, exits 78 if
  `JWT_SECRET`, an AWS credential or a Hunter KMS key id reaches its
  environment, takes a PostgreSQL advisory lock or exits (one worker, ADR-012),
  claims jobs with `FOR UPDATE SKIP LOCKED` by priority (trading cycle >
  backtest > sensitivity grid) and writes a heartbeat row every minute. It holds
  no SMTP credential: an API-side watcher emails alerts.
- **A dedicated `quant` schema (ADR-014, ADR-027's pattern)** created by one
  Alembic revision, and a least-privilege `quant_worker` role enforced twice:
  column-level grants with USAGE on `quant` only and nothing in `public` or
  `hunter`, and `BEFORE UPDATE` triggers that bind that role, so it can pause a
  deployment and engage the kill switch but never set any other status, release
  the switch, or write limits, budgets, versions or pre-registrations.
  Pre-registration is write-once for every role, the API included.
- **Market data in a Parquet + DuckDB lake, not in PostgreSQL.** Sharadar's
  point-in-time datasets (SEP, SFP, SF1 `ART`/`ARQ` only, DAILY, TICKERS,
  ACTIONS) are stored by dataset and year under `QUANT_DATA_DIR` and keyed on
  `permaticker`, never on the reusable ticker symbol. Delisting returns are −30%
  for performance-related or unknown delistings and 0% for mergers (stressed at
  −50%); fundamentals are usable `lag` sessions after their `datekey` (default 3)
  and only while the report period is at most 15 months old; one share class per
  company; an ETF is eligible 252 sessions after inception and at ≥ $5M median
  dollar volume; the 3-month T-bill is spliced before BIL. Every ingest is
  validated into a `data_snapshots` row, and a failed snapshot blocks signals
  and trading. Fama-French MKT, SMB and HML are built in-house from the same
  data, so there is no extra egress and no publication lag.
- **`polars`, `duckdb` and `numpy` join the hash-pinned runtime lock
  (ADR-021).** No separate quant lock: `protect-lockfiles.py` allows installs
  from the runtime and dev locks only. The API never imports Polars or DuckDB,
  and nothing outside `server/quant_worker/` imports any of the three (except
  `scripts/generate_profile_cutout.py`, an offline image tool that predates
  Quant and imports NumPy on a developer machine only); fpdf2
  loads NumPy as an optional accelerator whenever it is installed, so NumPy in
  the API process through fpdf2 is accepted. No SciPy, no Zipline-Reloaded, and
  VectorBT only offline (its sweeps are declared as trials).
- **Broker and vendor keys live only in the worker's 0600 `EnvironmentFile`**,
  never in the API `.env` or the database. No KMS envelope for one owner's paper
  key; that is revisited before any live phase.

### Rationale
Hunter already built every platform piece this needs — a standalone staff page
with its own CSP and build budget, a dedicated schema, a separate
least-privilege worker, `SKIP LOCKED` job claiming, step-up auth and dark-launch
flags — so Quant reuses each instead of inventing a second pattern. *Speed vs.
maintenance:* an in-house target-weight engine costs a PR of tests and removes a
heavy event-driven simulator whose dependency tree fights the hash-pinned lock.
Keeping years of daily bars in Parquet keeps PostgreSQL to app state and
results, and the worker's `MemoryMax`/`CPUQuota`/`Nice` keep a backtest from
starving the API on the one EC2 host.

### Consequences
- Three new runtime dependencies (~100 MB of wheels) on the API host's
  virtualenv, though the API imports none of them; an AST scan and a subprocess
  test hold that boundary.
- A second worker unit to operate: its own system user, `EnvironmentFile`,
  database role (created by a DBA, as `hunter_worker` is) and a data directory
  that needs a few GB.
- A paid data subscription; the break-even capital is shown on the Overview.
- Vendor details not yet confirmed (Sharadar column names and sign conventions,
  delisting codes, closed-ETF coverage, the exchange field behind NYSE
  breakpoints; Alpaca's fractional time-in-force and `client_order_id` reuse)
  sit behind adapters with fixture tests until keys exist.
- Paper P&L is never treated as evidence of edge and paper fills never calibrate
  the cost table: at Sharpe 0.3–0.6, telling a dead strategy from an unlucky one
  takes about three years.

---

## ADR-036: PR Autopilot: a deterministic orchestrator drives pull requests from task to merge, with agents that only write patches

**Status**: Accepted

### Context

Every pull request here goes through the same loop by hand: open it, wait for
CI, read a failed job's log, fix the cause, push, wait again, merge. Most of the
waiting is mechanical, and much of the fixing is too: a lint rule, a stale doc
count, a test the change broke. Claude Code can do the fixing, but an agent that
opens a pull request and exits leaves the loop to a human, and an agent trusted
to drive the whole loop would hold a write credential while executing branch
code, decide for itself whether a check counts, and could "fix" CI by skipping a
test.

The repository's constraints shape the answer: GitHub Actions is the only
runtime; `main` has no branch protection (a free private repository cannot add
rulesets); events raised with `GITHUB_TOKEN` start no workflow, so a fix pushed
with it would never rerun CI and a merge made with it would never reach
`deploy.yml`; and a job can be cancelled at any time.

### Decision

Split the work by what it needs to be trusted with:

- **The orchestrator is deterministic Python** (`scripts/pr_autopilot/`, stdlib
  only). It never calls a model. Each run is a level-triggered reconcile: read
  the pull request's facts from GitHub, read its ledger, decide, act. Its
  decisions are pure functions of those inputs.
- **State lives in a ledger comment** on the pull request (or task issue),
  written by `github-actions[bot]`: a readable audit table plus a JSON state
  block. Only that author's comment is read.
- **Agents only write patches.** The Development Agent and the CI Remediation
  Agent are Claude Code, headless, in a job with a read-only token. A guard
  checks the patch, main's validation commands re-run the work, and a separate
  publish job, which executes nothing from the branch, re-checks everything and
  pushes one fast-forward commit with a GitHub App token.
- **Failures are classified by rule, not by model.** Infrastructure failures
  are rerun with exponential backoff and never edited; a flaky test gets one
  rerun; a security finding blocks for a human; everything else gets at most
  three remediation attempts per opt-in.
- **CI results are bound to the head SHA.** An older green run is never
  evidence for a newer commit, and the merge is a REST call carrying that SHA.
- **Merging needs a label.** The `autopilot` label opts a pull request in;
  `autopilot:merge` authorises the merge; either counts only when its latest
  application was by a user with write access. Approval-required paths need a
  human approval as well. The autopilot never approves and never pushes `main`.
- **Off by default.** `PR_AUTOPILOT_MODE` is `off`, `observe` (record what it
  would do) or `on`.

### Rationale

- A deterministic orchestrator is testable state by state: every rule in the
  specification has a test with no network, and a scripted agent drives the
  whole lifecycle against a real git remote in the test suite.
- Level-triggered reconciliation makes lost, repeated and out-of-order events
  harmless, and makes the orchestration survive any job ending: the next event,
  or the six-hourly sweep, reconciles from the same facts.
- Keeping the model out of state, credentials and merge decisions means a
  prompt injected through a CI log or an issue body can at worst produce a bad
  patch, which the guard, the validation step and CI each judge independently.
- An App token is the one credential whose pushes and merges start workflows,
  and it is minted per job with `contents` and `pull-requests` only, so GitHub
  itself refuses any push that touches `.github/workflows/`.
- A comment needs no database, no extra service and no repository write, and it
  is readable by the people the audit trail is for.

### Consequences

- An owner must create a GitHub App (or a fine-grained PAT as the fallback), two
  environments restricted to `main` (`pr-autopilot-agent` for the Anthropic key,
  `pr-autopilot` for the App key, so the job that runs branch code never shares
  one with the key that can push), their secrets, and the mode variable before
  anything runs (`docs/AUTOPILOT.md`).
- The agent job runs on `main`'s cache scope, so it saves no cache and the
  release build in `deploy.yml` restores none.
- Actions minutes: a reconcile is about thirty seconds per CI completion on a
  labelled pull request, and an agent run includes a full dependency install.
  The private repository pays for both; `observe` mode costs only the reconcile.
- The agent job runs the branch's own tests with the Anthropic key in its
  environment. `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` keeps it out of the agent's
  tool subprocesses, but code that runs as the same user can still read it, so
  anyone who can push a branch a maintainer labels can reach the key. Forks are
  refused for this reason.
- The ledger is bookkeeping, not a gate: a write-access user can forge one with
  a branch workflow, but every merge condition is re-read from GitHub.
- Without branch protection, the autopilot's merge gate is the only gate on an
  automatic merge. The gate is conservative (all checks green on the head, no
  requested changes or unresolved threads, up to date with `main`), and a human
  applies the merge label.

---

## ADR-037: Superuser access is an explicit set of per-area permissions

**Status**: Accepted (amends ADR-026 and ADR-035)

### Context
ADR-026 made "superuser" one switch: `users.superuser_granted_at` and one
`require_superuser` guard. Granting it handed over everything staff could see at
once - the owner analytics, the client-error report, every anonymous visitor's
full IP address, and Hunter - while Quant could not be shared at all, because
ADR-035 made it admin-only. The owner could not give someone Hunter without also
showing them visitors' addresses, or show them analytics without Hunter, and the
Users tab's one "Make superuser… / Revoke" button gave the access model no
visible place to live. The plan of record is
`.claude/intents/2026-12-12-superuser-permissions.md`; the requirements are
`.claude/specs/2026-12-12-superuser-permissions.md`.

### Decision
- **Five permissions, and nothing else.** `server/auth/permissions.py` defines
  `Permission`, a `StrEnum` whose order is canonical: `owner_analytics`
  (the four aggregate reports), `client_errors` (the client-error report),
  `visitor_ips` (the per-IP Visitors view), `hunter` and `quant`. A superuser
  holds at least one, chosen by the admin; the admin holds all five; a user
  holds none. No custom roles, groups or expiry dates.
- **Stored as five boolean columns on `users`** (`perm_*`, `NOT NULL DEFAULT
  false`), with `superuser_granted_at` kept as the role marker and the "since"
  date. The CHECK `ck_users_superuser_permissions` makes a superuser with
  nothing, or a user with something, impossible in the database itself.
- **One question everywhere.** `has_permission(user, p)` and `permissions_of`
  in `server/auth/dependencies.py` read the live row through the unchanged
  `resolve_role`, so the kill switch (empty `ADMIN_EMAIL`) still leaves nobody
  holding anything while the columns are kept. `require_permission(p)` is the
  route guard (one cached dependency per permission, 403 `"Not permitted."`
  whichever is missing) and `permission_condition(p)` its SQL mirror for the
  user list. `require_superuser` is gone. The `/admin/analytics` reports take
  `owner_analytics`, `errors` takes `client_errors`, `ip-activity` takes
  `visitor_ips`; every other `/admin` route stays `require_admin`. Every
  `/hunter` route, the Hunter step-up gate, the broker and every Hunter
  background job ask for `hunter`.
- **Quant is grantable as research only.** `/quant` takes `quant_enabled` then
  `require_permission(QUANT)`. Reads and research writes (deployments,
  pre-registration, shadow, backtests, the holdout run) are open to a Quant
  superuser in the owner's one shared workspace; step-up, activate, pause, stop,
  every limit, risk threshold and budget, the kill switch and alert
  acknowledgement keep a route-level `require_admin`.
- **One write per change.** `PUT /admin/users/{user_id}/permissions` replaces
  the whole set (an empty list revokes) and replaces
  `PATCH /admin/users/{user_id}/superuser`. Its audit row
  (`admin_superuser_granted`, `admin_superuser_permissions_changed` or
  `admin_superuser_revoked`) records the previous and new sets in the same
  transaction. The Hunter lifecycle runs only when `hunter` is removed or added.
- **Existing superusers start with nothing.** Revision `e8f9a0b1c2d3` audits
  and clears every grant before adding the CHECK; an operator CLI,
  `python -m server.services.hunter.lifecycle reconcile`, stops Hunter for
  accounts left holding its state.
- **The Users tab shows and edits the set**: an Access column, a Permission
  filter and a side panel of five switches, a full-screen sheet at 1024 px and
  below. `GET /auth/me` returns `permissions`, and every page gate and menu
  link reads it.

### Rationale
| Decision | Alternative rejected | Why |
| :--- | :--- | :--- |
| Five boolean columns plus a CHECK | A `user_permissions` table; a JSON list; a bitmask | Hunter's background jobs check loaded `User` rows synchronously, so columns need no extra query or loader. A table cannot enforce "at least one" across rows, JSON cannot be validated or filtered portably, and a bitmask is opaque |
| Keep `superuser_granted_at` as the role marker | Derive the role from the columns | `role_condition`, the user-list filter and the "since" date already read it; the CHECK keeps the two in step |
| Existing superusers start with nothing | Carry over the four areas they saw | The owner's choice. With "at least one permission", nothing means they become users |
| Hunter clean-up by an operator CLI | An automatic start-up sweep | Under a mistyped `ADMIN_EMAIL` a sweep would pause the owner's own profile and revoke his Gmail grant. Until the CLI runs, every Hunter route, job and broker call already refuses these accounts |
| `PUT …/permissions` with the whole set | Keep `PATCH …/superuser` and add per-permission PATCHes | One request, one transaction, one audit row; the panel saves the set it shows |
| Quant research for superusers; trading stays `require_admin` | Read-only; full control | The owner's choice. Shadow never starts from paper, and an edit never moves a paper deployment's pinned version, so research writes cannot change trading |
| The same 403 body whichever permission is missing | Name the missing permission | It does not tell a probing account which areas exist |
| A side panel beside the table, a sheet on phones | An inline checkbox matrix; a modal | It stays legible on phones and has room to say what each permission exposes |

### Consequences
- The migration clears every existing grant, deliberately and audited
  (`admin_superuser_revoked`, actor NULL, reason `permissions_migration`), and a
  downgrade does not restore them. Rolling the code back without a downgrade
  reads safely - the old code reads `superuser_granted_at`, NULL for everyone
  migrated - but its grant route fails closed on the CHECK until the code rolls
  forward.
- The `reconcile` CLI is a one-time post-deploy step (`docs/OPERATIONS.md`).
- A Quant superuser can spend a deployment's single-use holdout. It is audited
  under their id, and the admin can revoke Quant.
- Generated auth matrices over every `/admin`, `/hunter` and `/quant` route in
  the OpenAPI schema hold each single-permission superuser to its area, so a new
  route has to be mapped to a permission or stay admin-only.
- The admin bundle and the Quant page grew (the side panel, research mode), and
  their build budgets in `scripts/build.mjs` rose with them.

---

## ADR-038: Quant uses an independent React, TypeScript, and Vite frontend isolated in `quant/`

**Status**: Accepted (amends ADR-001 and ADR-035)

### Context
ADR-001 keeps the portfolio SPA, Admin dashboard, Hunter, and Dev Tools on
vanilla ES modules with zero framework dependencies, and ADR-035 initially
applied the same constraint to `/quant.html`. In practice, Quant is a separate
quantitative research and paper-trading product with stateful multi-step
creation workflows (`wizard.js` reached 1,431 lines of imperative DOM code),
JSON-Schema parameter forms, a 25-row directional portfolio-limits matrix,
60+ structured B2 institutional diagnostics (`BacktestOut.diagnostics`), and
interactive financial charts (equity curves, underwater drawdowns, 2D
sensitivity heatmaps, tornado bars). Layering Quant onto `styles.css` and
`admin.css` also tied its visual identity and tokens to the portfolio website.
The plan of record is `.claude/intents/2026-12-19-quant-ui-redesign.md`; the
requirements are `.claude/specs/2026-12-19-quant-ui-redesign.md`.

### Decision
- **Scope ADR-001 to `frontend/`.** The portfolio SPA, Admin, Hunter, and Dev
  Tools remain pure vanilla ES modules built by `scripts/build.mjs`, retaining
  their existing identity, Liquid Glass design tokens, and size budgets.
- **Isolate Quant in top-level `quant/`.** Quant is a standalone React 19,
  TypeScript (strict), and Vite 6 application with its own `package.json`,
  lockfile, Tailwind CSS v4 `--q-*` design tokens (dark-default with an
  independent light-mode toggle), owned Radix UI primitives, TanStack Query,
  React Router v7, TanStack Table, and tree-shaken Apache ECharts (lazy async
  chunk).
- **Serve at `https://rjasti.com/quant/` via `dist/quant/`.** Keeping Quant on
  the same origin preserves existing `/quant` and `/quant.html` links in
  Portfolio, Admin, and Hunter plus `localStorage` SSO tokens (`rj_access_token`,
  `rj_refresh_token` with Web Locks refresh deduplication), while adding a
  native Quant Password + 2FA login screen and remaining one Vite `base` change
  away from moving to a dedicated subdomain or repository.
- **Enforce separation technically.** ESLint `no-restricted-imports`,
  `quant/scripts/check-boundaries.mjs`, `quant/scripts/check-budget.mjs`,
  `quant-frontend.md` path-scoped rules (mirrored in `.claude/rules/` and
  `.agents/rules/`), and lockfile/egress guards prevent cross-product imports,
  style leakage, unsafe HTML sinks, or third-party asset origins (ADR-016
  remains fully in force).
- **Preserve ADR-035 and ADR-037 invariants.** Quant stays `noindex, nofollow`,
  404-when-off (`QUANT_ENABLED=false`), paper-trading only, and role-enforced
  (Admin full access; granted superusers research-only with no trading controls).
- **Four-PR incremental rollout.** PR 1 lands governance, `quant/` scaffold,
  design system, auth, AppShell, and CI (including Playwright E2E) while legacy
  `frontend/quant.html` stays live in production; PRs 2–3 build all Desk and
  Research screens; PR 4 delivers Paper/Risk/Data/Alerts, switches `deploy.yml`
  to ship `dist/quant/`, adds the 1-line `frontend/sw.js` `/quant` bypass, and
  removes legacy `frontend/quant.*`.

### Rationale
| Decision | Alternative rejected | Why |
| :--- | :--- | :--- |
| React + TypeScript + Vite in `quant/` | Keep vanilla ES modules in `frontend/js/quant/` | Typed wire contracts (`server/schemas/quant.py`), declarative state/polling (TanStack Query), accessible Radix dialogs, and interactive ECharts solve Quant's real engineering bottlenecks without touching `frontend/` |
| Serve at `/quant/` via `dist/quant/` | Immediate `quant.rjasti.com` subdomain | Zero DNS/TLS/CORS/Apache-vhost churn and zero edits to Portfolio/Admin/Hunter links, while preserving independent build/test/deploy boundaries |
| Tree-shaken Apache ECharts (Canvas) | TradingView Lightweight Charts + second library | One CSP-safe, theme-reactive engine covers equity/drawdown curves, 2D sensitivity heatmaps, tornado bars, rolling Sharpe, and monthly return grids |
| 4-step Creation Wizard -> Deployment Workspace Lifecycle Rail | Keep 10-step linear wizard duplicating Deployments detail | Removes duplicate forms, makes draft resumption automatic, and exposes existing `PATCH`/`PUT` post-creation editing |

### Consequences
- A second Node package (`quant/package.json` + `quant/package-lock.json`) and
  a dedicated `quant-frontend-check` CI job (including cached Playwright
  Chromium E2E) run alongside the root frontend checks.
- Initial Quant JS/CSS is budgeted independently in `quant/scripts/check-budget.mjs`
  (`<= 120 KiB` gzipped initial JS shell, `<= 25 KiB` gzipped CSS, ECharts
  lazy-loaded); the portfolio SPA's `BUDGETS_KIB` and `CRITICAL_BUDGETS_KIB`
  stay strictly unaffected.
- `frontend/sw.js` requires a 1-line `/quant` bypass at PR 4 cutover so the
  portfolio service worker never intercepts or caches Quant routes.

**Note (2026-12-25)**: Quant's frontend moved from `quant/` to `apps/quant/` (Phase 6,
step 5 of `docs/MIGRATION.md`). Nothing about `/quant/`, its isolation, budgets, CSP or
RBAC changed.

---

## ADR-039: Four React applications on one backend, migrated page by page

**Status**: Amended (amends ADR-001 and ADR-038; on 2026-12-23 the owner dropped the
Portfolio's conversion, so `frontend/index.html` stays the Portfolio and ADR-001 holds for it)

### Context
The owner asked for the site to become four independently built applications -
Portfolio, Quant, Hunter and Admin - in React, TypeScript and Vite, over the
one FastAPI backend. ADR-001 kept `frontend/` on vanilla modules, and ADR-038
made Quant the only exception. Portfolio, Hunter and Admin also share modules
and stylesheets, and one merge to `main` deploys the whole tree, so replacing
them in place would put half-finished pages in front of visitors.

### Decision
- **New apps live in `apps/<name>/`**, each with its own dependencies, build,
  tests and budget. `apps/portfolio/` is first; Hunter and Admin follow. Quant
  stays in `quant/` until a separate, mechanical move to `apps/quant/`.
- **`frontend/` stays the production source until a cutover the owner
  approves.** The new apps are built and tested in CI but are not part of the
  release. No new feature goes into `frontend/` without the same change in the
  app that replaces it; a parity test fails when the two drift.
- **`shared/` holds framework-free TypeScript only**: the API client, the token
  and refresh contract, wire types, small utilities. No React, no CSS, no UI.
- **The Portfolio is prerendered to HTML and hydrated.** It keeps the existing
  class names, stylesheets, URLs, pre-paint scripts and CSP.
- **ADR-008, ADR-016, ADR-018, ADR-024 and ADR-033 stay in force** for the new
  apps: runtime API address, no third-party asset origin, the caching
  strategies, the design tokens and the site theme.

### Rationale
| Decision | Alternative rejected | Why |
| :--- | :--- | :--- |
| Build beside `frontend/`, then cut over | Convert `frontend/` in place | `main` auto-deploys, and Hunter and Admin still import the same modules |
| Prerender and hydrate | Client-only React | First paint, search metadata and reading with scripts off are existing behaviour, and a client-only shell loses all three |
| Keep hash routing without a router library | React Router | URLs must not change; all eight sections are in one document and the rules are a few hundred lines that already exist |
| Keep `styles.css` and the class names | Tailwind, as in Quant | An exact visual match is a requirement, and a comparison against the live page can prove it |
| `shared/` as aliased source | A published or workspace package | No release step and no version skew; each app compiles only what it imports |

### Consequences
- Two copies of the Portfolio exist until cutover. The parity test is what makes
  that safe, and it is removed with the old copy.
- React and React DOM add about 60 KiB gzipped to a page that had none. The
  budget holds the rest down by loading account, chat, activity and the theme
  customiser on demand.
- A third Node package and lockfile, and one more CI job.

**Note (2026-12-25)**: Quant's frontend moved from `quant/` to `apps/quant/` (Phase 6,
step 5 of `docs/MIGRATION.md`). Nothing about `/quant/`, its isolation, budgets, CSP or
RBAC changed.

---

## ADR-040: One look for the portfolio, Instrument: solid grey panels, one loud colour, neutral grounds

**Status**: Accepted

### Context
The portfolio wore three layers of decoration at once: a circuit drawing behind
every section, translucent blurred panels over it, and an amber, emerald and violet
triad in gradients and glows. Keeping text readable over that took a scrim, a tint, a
saturation pass and per-pixel measurements, and each fallback (reduced transparency, no
`backdrop-filter`, high contrast) had to be written again. The theme customiser could
still produce text below AA, because a palette's text shade was a fixed step from its
fill. The owner chose this look from three mock-ups.

### Decision
- **Panels are opaque** and the ground is a dot grid in CSS. The token names stay
  (`--glass-*`), because every surface already names them.
- **One loud colour by default**: orange, with ink and grey as the other two fills. The
  customiser still takes three colours.
- **Grounds never follow the palette.** `--bg-gradient` and `--skill-bg` leave it.
- **Text shades are derived by measurement**: moved in lightness until each clears 4.5:1 on
  the grounds it can land on. Saved palettes are derived again (`version: 2`).
- **Geist** sets the portfolio and `/privacy`. The app shelf keeps Plus Jakarta Sans
  (since ADR-041 each app carries a face of its own, and only World Cup uses it).
- **The header has the corners of the cards**, and is light in the light theme.
- **The layout is packed, not redrawn.** Figures in a row are one card with dividers. On a
  wide screen the Activity report is a three-column board, Experience puts who and when beside
  the work, and the app shelf stands in two rows. On a phone the chat button is 48px and in the
  corner.

### Rationale
| Decision | Alternative rejected | Why |
| :--- | :--- | :--- |
| Change what the tokens hold | New token names | About 150 references would move for no visible gain, and the old names would live on in specs and tests |
| Neutral grounds | A tint of the picked colour, as before | A ground that moves cannot be measured once |
| Move the text shade, keep the fill | Reject or alter a picked colour | The colour a visitor picks is the one they see |
| Mirror a neutral that would vanish in the dark | A second set of picks for the dark theme | The customiser stays three colours |

### Consequences
- About 1,300 lines of CSS went, with the fallbacks that translucency needed.
- A palette shows less of its secondary and highlight colours: they mark data, not
  decoration.
- The standalone apps, the e-mails, the install icons and the social cards keep the older
  colours. Changing them is a separate decision.
- **Amended 2026-12-29 — Admin.** The owner chose this look for Admin too
  (`apps/admin/`, `.claude/specs/2026-12-29-admin-instrument.md`). It has tokens of its
  own, since the apps share no UI (ADR-039). Hunter and Quant keep theirs.
- `site-backdrop.*` and the two scripts for it are unused and still in the tree.

---

## ADR-041: The app shelf in React: one package, a prerendered page for each app, no network

**Status**: Accepted (amends ADR-001 for the pages of the Apps section; extends ADR-039)

### Context
The Apps section leads to seven pages: Cron & Regex, Crypto, JSON, Diff, Arcade,
Champions League and World Cup. Each was its own vanilla page with its own colours,
header and copies of the same helpers. The owner asked for all seven to be redesigned
from scratch in React, chose a design for each from mock-ups, and left it open whether a
page should be all React or a mix.

### Decision
- **One package, `apps/shelf/`, and one HTML page for each app** at the address it always
  had (`/cron`, `/crypto`, …). A page loads its own app and the frame, never another app.
- **A mix.** React draws the page and holds its state. What computes (cron, regular
  expressions, digests, tokens, time) is plain TypeScript in `src/engines/`, which knows
  nothing of React or the page and is tested without either.
- **Every page is written out at build time and then taken over by React**, so it can be
  read before its script runs and without it.
- **No network.** The policy says `connect-src 'none'`. There is no `style` attribute, no
  inline script, no raw HTML and no `eval`. `react` and `react-dom` are the only packages
  a visitor downloads.
- **Each page has a worker of its own** (`/shelf-sw.js`, scope `/cron`, `/crypto`, …), so
  it opens offline. The portfolio's worker leaves these addresses alone.
- **What a visitor writes to be run is run off the page.** A regular expression can take
  years and cannot be interrupted, and a link can carry one, so it runs in a web worker that
  is ended after a second.
- **Pages move in three releases**: Cron and Crypto; JSON and Diff; the two predictors and
  the Arcade. A page's old files leave `frontend/` in the release that replaces it. The
  deploy copies `apps/shelf/dist/` over the portfolio's build and refuses a file name both
  hold.

### Rationale
| Decision | Alternative rejected | Why |
| :--- | :--- | :--- |
| One package with a page each | A package for each app | Seven lockfiles and CI jobs for pages that share a frame, a build and a policy |
| One page for each app | One single-page app with a router | An app would carry the others' code, and the addresses are already separate pages |
| Engines without React | Hooks and components that compute | The old page's tests could be carried over and prove the results are the same |
| Prerender and hydrate | A client-only shell | First paint, search metadata and reading without scripts are what the old pages had |
| CSS Modules and custom properties | Tailwind, as in Admin and Quant | Each page has a look of its own, so shared utility classes would share little |
| A worker for each page | The portfolio's own worker | Its list is written by the portfolio's build, which no longer holds these pages |

### Consequences
- A page's script grows from 10-13 KiB to 86-90 KiB gzipped, most of it React. The
  budget is 110 KiB a page, and the page is readable before any of it arrives.
- Links, storage keys and addresses of the old pages keep working; tests hold a list of
  them taken from the old code.
- Since the third release all seven are here, and `app-shared.css`, `js/app-shared/` and
  `js/arcade/` are gone from `frontend/`. A test checks that no app has a page in both.
- **No page of the site loads an asset from another host any more.** The two predictors were
  the exception to ADR-016 (Google Fonts, cdnjs, FlagCDN). Their React pages carry their own
  font and flags, and the hooks that let those hosts through for them no longer do.
