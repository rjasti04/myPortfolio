# Technical Specification: Four-application architecture, Portfolio first

**Date**: 2026-12-22
**Status**: Approved
**Related Intent**: `.claude/intents/2026-12-22-four-app-architecture.md`
**Target Audience**: Visitor / Recruiter, Work Sample

---

## Requirements & Acceptance Criteria

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R1 | The audit covers the current architecture, a feature inventory for all four apps, a dependency map, risks, the target and the plan | `docs/MIGRATION.md` has a section for each |
| R2 | Production output is unchanged | `git diff origin/main -- frontend server quant scripts/build.mjs .github/workflows/deploy.yml` is empty |
| R3 | `apps/portfolio` installs, type-checks, lints, tests and builds on its own | Its npm scripts pass with no root `node_modules` in the import graph |
| R4 | `shared/` is framework-free, and no app imports another or `frontend/` | `check-boundaries` fails on a React import in `shared/` and on a cross-app import |
| R5 | The prerendered page has the live page's structure: same elements, ids, classes, ARIA, text and links | `tests/built/parity.test.ts` compares it with `frontend/index.html`; every allowed difference is listed with its reason |
| R6 | Title, description, Open Graph, Twitter, canonical, icons, manifest and JSON-LD match the live page | Same test, head part |
| R7 | The CSP is the live policy and the three inline scripts are byte-identical | Same test recomputes the hashes on the built page |
| R8 | Hash routes, titles, canonical, announcer, shortcuts, swipe, back and forward and direct loads behave as today, except for the corrections in section 4 | `navigation` tests; E2E deep link and reload for all eight sections |
| R9 | Theme, palette, site default and the pre-paint bootstrap behave as today with the same storage keys | `theme` tests; E2E reload in dark |
| R10 | Token keys, the `rj-auth-refresh` lock, refresh rotation and rejection rules match `frontend/js/auth.js` | `shared/auth` tests, including two concurrent refreshes and a network failure that keeps the session |
| R11 | Every account flow works: register, verify, resend, log in, 2FA, recovery codes, magic link with confirmation, forgot and reset, username, password, sessions, delete, log out | `account` tests, one per flow |
| R12 | Chat keeps its two surfaces, streaming and stop, history merge, summaries, cap, actions and sanitising | `chat` tests, including script, form and class-spoofing payloads |
| R13 | Activity keeps its strip, filters, pages, live stream, failure states and the App activity tab | `activity` tests |
| R14 | Contact sends first-party, falls back only when the API is unreachable or answers 502, and never sends twice on a timeout | `contact` tests |
| R15 | Terminal, palette, carousel, app filter, experience groups, resume dialog, reveal, stats, pull to refresh and the hero behave as today | A test per module |
| R16 | The service worker keeps its URL, cache-name scheme, strategies, `/api/` and `/quant` bypasses and update banner | `sw` test on the built worker |
| R17 | Size stays bounded | `check-budget` fails above the recorded limits |
| R18 | CI builds and tests the app only when it, `shared/` or its reference page changes, and required checks still report | `ci.yml` job; `tests/tooling` pass; actionlint |
| R19 | Guard rails know the new paths | Risk paths, lockfile guard, autopilot policy and Dependabot list them; tooling tests |
| R20 | E2E passes on desktop and phone with no console error, broken asset or serious axe finding | `npm run test:e2e` |
| R21 | Each section looks the same as the live page | Pixel comparison of both builds, both themes, two widths, reported with numbers |
| R22 | Documentation matches | `check_docs.py`, `check_agent_config.py`, `docs-reviewer` or verifier read |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [ ] Frontend SPA (`frontend/`): read only
  - [x] `apps/portfolio/`, `shared/` (new)
  - [ ] Backend API, Database Schema, Hunter worker
  - [x] CI (`.github/workflows/ci.yml`); not `deploy.yml`
  - [x] Docs & README
  - [x] Agent config
- **Components**:

```text
shared/api-client   base address, JSON request, readable errors
shared/auth         token store, claims, refresh with the lock, auth events
shared/types        wire types
shared/utils        clipboard, timing
apps/portfolio/
  index.html        head, CSP, pinned inline scripts, <div id="root">
  public/           static files, including .htaccess
  scripts/          prerender, service worker, budget, boundaries
  src/entry-*.tsx   client (hydrate) and server (prerender)
  src/app/          shell: header, router, theme, dialogs, toasts
  src/sections/     one folder per section
  src/features/     account, chat, activity, terminal, contact
  src/lib/          app-only TypeScript
  (styles, fonts and images are read from frontend/ through the @site alias until cutover)
```

`#root` is `display: contents`, so `body` and `main > section` rules keep
applying. The page hydrates in the state it was prerendered in (Home), then moves
to the hash.

---

## 2. API Contract & Schemas
None. No endpoint is added or changed. The app calls the endpoints
`frontend/js/` calls today, with the same guards.

---

## 3. Database Schema & Migration Plan
None.

---

## 4. Frontend Implementation & DOM Contract
- **State**: React state and small external stores (`useSyncExternalStore`) for the
  route, theme, auth and toasts. No state library.
- **Sanitisation**: React text by default. One component may set HTML, the chat
  reply, and only from `DOMPurify` output; ESLint bans it elsewhere.
- **Styling**: the existing stylesheets and class names.
- **Accessibility**: same roles, focus order and live regions; axe in E2E.
- **On demand**: account dialog, chat, activity, customiser, command palette.

---

### Corrections to the live behaviour

Found while porting. The live page has these as bugs, so the port does the right
thing instead of repeating them. Any other difference in behaviour is a bug in the
port. `frontend/` is not changed: the owner is told about each.

| Requirement | Live page | Port |
| :--- | :--- | :--- |
| R8 | Back to `/` keeps the section that was open | Shows Home |
| R8 | The desktop navigation is `aria-hidden` after the first move between sections | Stays readable |
| R9 | The palette's hex field expands the first three digits typed, and then has no room for the rest. Left empty, it stays empty | Takes six digits, and shows the colour again when left |
| R9 | The theme button moves on from the stored mode. Where that is not the one on screen (changed in another tab, or storage is blocked) a press does nothing | Always switches what is on screen |
| R9 | With storage blocked, colours that were applied are lost at the next change between light and dark | They last until the page is closed |
| R15 | The first mouse press on a closed experience group does nothing: focus opens it and the click closes it | Opens at the first press. Reaching a heading with the Tab key still opens its group |
| R15 | The skills carousel's pause button is never visible, because `.js-only` hides it later in the cascade | Shown on phones, as WCAG 2.2.2 asks of anything that moves by itself |
| R15 | The carousel cuts a card off when About is not the first section opened, grows with every resize, and leaves cards invisible when the window widens again | As tall as its tallest card, and every card shows |
| R15 | The résumé preview's "taking longer than usual" note stays over a file that comes late | Goes away with the file |
| R15 | On a slow load the stylesheet shows the hero's name after 1.5 seconds. The script then blanks it and rolls it in | A name that already shows stays. Otherwise it rolls in as on the live page |
| R15 | Reveals start with the page's own script, before the first section is seen | They start after it shows, so what is already on screen stays instead of fading in again |
| R16 | A part whose file cannot load for want of a network is asked for again when the visitor next uses it | Asked for again as soon as there is a network |
| R13 | A recorded event or error report can hold the token of a mailed link: in the page's own address when the link is opened in a tab that already shows the site, or in the query string of the page before it or of a script's address | Recorded without those tokens and query strings |
| R13 | What a closing page sends does not count towards the 64 KiB a browser lets such requests have together. A page the visitor comes back to can then ask for more, and is refused | Counts until it is answered |
| R10 | A token refresh that is still out when somebody signs out stores the new pair when it is answered, which signs them in again | That pair is dropped, and ended on the server |
| R11 | A password stays in its hidden form after signing in with a second step, or when the second step or a change was given up, and after signing out. The next person at the screen can have it shown | Closing the dialog empties every password and code, and keeps the rest of a half-filled form. Signing in or out empties every account form |
| R11 | When the server ends the session under an open account panel, the panel stays open, filled in, with the server's own words as its error | The sign-in panel takes its place and says that the session has ended. Recovery codes that are on show stay |
| R11 | New recovery codes that arrive after the panel was closed are lost, though the server sends them only once | The panel opens again with them, for the account that asked |
| R11 | After signing out the page still counts as having an open menu: the header's other buttons stay dimmed, and ignore the next click | The menu closes with the session |
| R11 | A panel keeps some errors and buttons of an earlier visit, a late answer can write into a panel that was left, and the timer that closes a panel after its good news closes whichever is open | A panel starts fresh, and a late answer or timer finds it gone |
| R11 | The token of an older mailed link, in the query string, stays in the address bar until the server or the visitor has answered | Leaves at once |
| R15 | The résumé preview never takes the focus, nor does the question before something final from the second time on: they still count as hidden when the script tries | Every dialog takes the focus each time it opens |
| R14 | The browser's own check stops an incomplete form before the script sees it, so the form's own errors and "Fix the highlighted fields" never show on Send | They show, and the first wrong field is focused |
| R14 | The script adds a hidden `_next` field, for browsers that run it but have no `fetch` | Not there: such a browser cannot run the app, and submits the plain form |
| R15 | The command palette sorts a command that only mentions the word before the one named so: "ai" and Enter runs `help`, whose summary says "available" | The named one comes first |
| R15 | The page behind the palette can still be reached by a screen reader, though the palette says it is modal | It is inert, as behind every dialog |
| R15 | Ctrl+C in the prompt drops the line even where part of it is selected to be copied | Copies the selection |
| R15 | `stats` prints the numbers as they stand on the page, so while they count up it prints unfinished ones | Prints the final numbers |
| R12 | Enter sends a message that is over the token limit, though the Send button is off and the page says to shorten it | It stays in the field |
| R12 | The first question of a chat is stored without the account that asked it until the reply is there. If the page is closed or reloaded before that, signing out later leaves the question in the browser | Stored with the account from the start |
| R12 | When another account signs in while the list of saved chats is on its way, the new account gets the titles of the old one's | The late list is dropped |
| R12 | A saved chat that an older page stored without its account keeps that gap when its messages arrive. An account that signed in meanwhile can read them, and they stay in the browser after signing out | Stored with the account that loaded them, and dropped when another one is signed in by then |
| R12 | After the open chat is deleted, the next one can say "Loading this chat…" for ever, because nothing asks for it | It loads |
| R12 | A question asked in a saved chat before its messages are here, or after they could not be loaded, is sent alone. The server keeps it in place of the whole chat, whose earlier messages are lost | The chat takes no question until its messages are here. What was typed stays in the field, and the button to send says why it is off. An answer without messages counts as not loaded |
| R12 | Of two tabs, one that has only the title of a saved chat can take its messages out of the other | The messages stay |
| R12 | "Try again" on a chat that did not load shows the old error until the answer is there | Shows that it is loading |
| R12 | The note that the server could not delete the chats is written where the empty AI page hides it | Shows |
| R12 | The note about free messages stays after signing in | Goes away |
| R12 | A 401 to a visitor whose chat widget is closed opens the sign-in dialog and then the widget on top, which leaves the dialog out of reach | Only the dialog opens |
| R12 | A reply without a word does not open a closed widget, as every other failure does | Opens it too |
| R12 | Escape while renaming a chat saves what was typed, and on a phone closes the list as well | Leaves the old name, and the list open |
| R12 | Renaming or deleting a chat loses the keyboard focus, and a chat's menu button says "expanded" after a click elsewhere closed the menu | The focus goes to the renamed chat, or to "New chat". The button is right |
| R12 | A reply can hold video, audio, SVG and table backgrounds that name files elsewhere. Only the page's policy stops the requests | A reply holds what Markdown makes and a little plain HTML. Of anything else the text stays |
| R12 | A reply can hold a label for one of the page's own buttons. A click on its words presses that button: signs out, for one | Takes labels out, and every attribute that names or moves a part of the page |
| R13 | A selected bar of the timeline keeps its number while the bars move on with the time, so the list says that nothing matches, at once or after a while | The selection is a stretch of time, and keeps its events |
| R13 | Refresh, "Clear all", "Retry" and a paging button that has no further page lose the keyboard focus | It stays, or goes to the nearest button that works |
| R13 | "Retry" on a card empties the "Updated" time | Keeps it, and sets it when the answer is there |
| R13 | Where no visit could be started, Refresh never starts one: "No session yet." stays | Starts one |
| R13 | The calendar leaves the focus on its button, and Tab goes to the page behind it. It can reach past the window. To a screen reader it is a grid without rows | A dialog like the others, always inside the window. Each day is a button with its full date |
| R13 | The calendar takes a range of 366 days, which the server refuses | Days that would make more than 365 are off |
| R13 | "Clear all" within the 140 ms that a search waits for a pause in the typing does not stop that search | Stops it |
| R13 | A 401 or 403 for one part of the App activity report empties the whole tab, without a word and without "Retry" | That part says that it did not load, and offers "Retry" |
| R13 | The App activity report, which is public, is asked for with the token of a visitor who is signed in | Asked for without it |
| R13 | The latency's description says that the server's time is taken off, but the figure is the whole round trip | Says what it is |
| R13 | The list of events holds parts that are no list items, and on a phone the row of stages scrolls but not with the keyboard | A proper list, and the row takes the focus where it scrolls |

One difference comes with React. On the live page a section whose code throws keeps
its text and loses only that feature. React takes the section away, so the port shows
a line in its place that asks to reload. The rest of the page goes on in both, and
both report the error.

Not ported, because the server sends none of it: the chat's handling of plain-text and
`delta` frames, `[DONE]` and the mark for a reply that was cut off.

One shows only in development. On `localhost` the port's contact form first waits for
the check whether a local API answers. The live page sends to `localhost:8000` even
while that check is running.

## 5. Security & Rate Limiting Review
- [x] Rate limits: unchanged.
- [x] No secrets logged; tokens stay in the two existing keys.
- [x] Inline scripts byte-identical; hashes checked on the built page.
- [x] `security-reviewer` scheduled.

---

## 6. Verification Map

| ID | Test / gate | Command |
| :--- | :--- | :--- |
| R1, R22 | Docs checks | `python3 scripts/check_docs.py && python3 scripts/check_agent_config.py` |
| R2 | Empty diff | `git diff --stat origin/main -- frontend server quant scripts/build.mjs .github/workflows/deploy.yml` |
| R3, R9–R15 | Vitest, `tsc`, ESLint | `npm --prefix apps/portfolio run typecheck && npm --prefix apps/portfolio run lint && npm --prefix apps/portfolio test` |
| R4 | Boundaries | `npm --prefix apps/portfolio run check:boundaries` |
| R5–R7, R16 | Built-page tests | `npm --prefix apps/portfolio run build && npm --prefix apps/portfolio run test:dist` |
| R8, R20 | Playwright | `npm --prefix apps/portfolio run test:e2e` |
| R17 | Budget | `npm --prefix apps/portfolio run check:budget` |
| R18, R19 | Tooling tests | `PYTHONPATH=. pytest tests/tooling` |
| R21 | Pixel comparison | `npm --prefix apps/portfolio run test:visual` |

---

## 7. Delivery Plan

Each step is its own commit, verified against the requirements in its "Closes"
column. A requirement marked "part" stays open until a later step closes it. The
work is complete only when step 10 passes on all of them.

| Step | Files | Owner | Closes |
| :--- | :--- | :--- | :--- |
| 1 | `docs/MIGRATION.md`, `docs/ADR.md`, intent, spec | orchestrator | R1 |
| 2a | `shared/` with its tests, CI step, risk paths, autopilot policy, rules and docs | orchestrator | R10; R19 part (`shared/`), R22 part (`shared/`) |
| 2b | `apps/portfolio` scaffold | orchestrator | R3, R4 |
| 3 | Shell, static sections, router, theme, build scripts | orchestrator | R5–R9, R15–R17 |
| 4 | Contact, terminal, account | orchestrator | R11, R14, R15 |
| 5 | Chat | orchestrator | R12 |
| 6 | Activity | orchestrator | R13 |
| 7 | E2E and visual comparison | orchestrator | R20, R21 |
| 8 | `ci.yml`, autopilot policy, Dependabot, hooks, for the app | orchestrator | R18, R19 |
| 9 | `AGENTS.md`, `.claude/rules/`, docs, README | orchestrator / `docs-implementer` / `readme-implementer` | R22 |
| 10 | — | `security-reviewer`, `performance-reviewer`, then `verifier` | all |
