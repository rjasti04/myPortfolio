# Technical Specification: Admin in React, redesigned

**Date**: 2026-12-24
**Status**: Approved (owner, 2026-12-24); steps A and B merged (#409, #410), step C in progress
**Related Intent**: `.claude/intents/2026-12-24-admin-react.md`
**Target Audience**: Owner, Work Sample

---

## Requirements & Acceptance Criteria

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R1 | Every capability of the live page is in the inventory (section 4) with its new place and step | Section 4 covers `frontend/admin.html` and every `frontend/js/admin*.js` module |
| R2 | Production output is unchanged | `git diff origin/main -- frontend server quant extension scripts/build.mjs .github/workflows/deploy.yml` is empty |
| R3 | `apps/admin` installs, type-checks, lints, tests and builds on its own, with base `/admin/` | Its npm scripts pass; the built page names only `/admin/` files |
| R4 | It imports only its own files, `shared/` and npm packages: never `apps/hunter/`, `quant/` or `frontend/` JavaScript | `check:boundaries` |
| R5 | The page's policy is the live Admin page's without the local API addresses, with no inline script or style element | `tests/built/page.test.ts` on the built page; E2E fails on any console error |
| R6 | No `/admin` request before `/auth/me` admits the account. Signed out, refused and unreachable each have their own state. A superuser holding none of owner analytics, the client error report or visitor IP activity gets "nothing here" with links to the pages they do hold. A refusal from an admin route asks `/auth/me` again and ends in "no access" without looping | `session.test.tsx` |
| R7 | Signing out, signing in as somebody else (this tab or another) or losing access removes everything that was on the page and drops late answers | `session.test.tsx`, with an answer that arrives after the change |
| R8 | Nothing the page shows is written to web storage: only the theme and the session are stored | `private.test.tsx` fails on any other write |
| R9 | The labels and sentences are the live ones: the permission names and descriptions equal `js/permissions.js`'s `PERMISSION_INFO`, the tab, role, status and level labels equal the live modules', and each action's failure sentence ("Could not save the theme. Try again.") is the live one. The general request-failure sentences in `src/api/messages.ts` are new: the live page has none | `tests/backend/unit/test_admin_app_labels_contract.py` |
| R10 | Every API path the app calls is one the live page calls, and is served | `tests/backend/integration/test_frontend_api_contract.py`, admin app part |
| R11 | Tabs follow ADR-037 as the live page does: Overview for owner analytics or the client error report, with only the panels each holds; Visitors for visitor IP activity; Users, Inbox, Theme and Logs for the admin alone. A tab or panel not shown is never requested. The first tab is the first one allowed | `tabs.test.tsx`, a case per role and permission set |
| R12 | Old addresses work: `admin.html`, `admin.html#overview`, `#visitors`, `#users`, `#inbox`, `#theme`, `#logs` and `#logs?…` with its filters. A tab the account may not open goes to the first allowed one | `addresses.test.tsx` |
| R13 | The header shows the tab's "Updated" time and Refresh, and Overview and Visitors share one window: 7, 30 or 90 days, a year, or a custom range with the start no later than the end. Only the latest window's answers paint | `window.test.tsx` |
| R14 | Overview reads as the live report: four headline figures (Sessions, Distinct IPs, Live now, Events), each but Live now with its change against the previous window; events over time, daily and weekly past 90 days, beside the device split, both drawn as DOM from tokens; what visitors did; visitors by city for every window, with the live sentence when the server refuses a window shorter than 7 days or a custom range; client errors (client error report holders and the admin), paged 5 to a card; AI use by model (turns and tokens, as the live page shows). One panel failing leaves the others, and its Retry asks again for that panel | `overview.test.tsx`, `overview-domain.test.ts` (the live `formatDelta` and `eventSeries` cases), `window-domain.test.ts` (`toWindowQuery`) |
| R15 | Visitors has one row per IP that opened a session in the window, 25 to a page, with the live sorts and columns (address in full, location, events, sign-ins, devices) and the live caveats. Nothing links an address to an account | `visitors.test.tsx` |
| R16 | Users lists every account, 50 to a page, with the live search and the role, status and access filters, and one chip per held permission. Opening an account shows its details and five permission switches; Save sends the whole set (empty revokes superuser, the first grants it). The configured admin and an unverified, inactive or deleted account have their switches disabled with the reason, and a 409 says why. At 1024 px and below the panel is a full-screen modal sheet with the page behind it inert and its scroll locked; above, it sits beside the table, which stays usable | `users.test.tsx` |
| R17 | Inbox lists the contact messages, 50 to a page, each with its sender, a 90-character preview, date and email status (Emailed, Sending, Email failed), "Show archived", Archive and Delete (asked first), and a reply link `mailto:` with the address and the subject "Re: your message on rjasti.com" encoded. Every visitor-typed field is text, and an open message stays open across a repaint | `inbox.test.tsx` |
| R18 | Theme edits the site default palette (primary, secondary, accent) and mode, checks each colour against `^#[0-9a-fA-F]{6}$` while typing with the live message, previews only colours that pass, publishes with Save, and resets the default after a question | `theme.test.tsx` |
| R19 | Saved themes lists up to 24 named palettes (names 1 to 40 characters), saves the editor's draft under a name (replacing one of the same name after a question), loads one into the editor without publishing, marks the one equal to the published default, and deletes after a question. A preset whose colours fail the check is not drawn | `theme-library.test.tsx` |
| R20 | Logs filters by service, level, search (up to 200 characters, after a 300 ms pause) and request id (`^[A-Za-z0-9-]{1,64}$`), shows 100 rows a page up to 1,000 with "Load older", tails live every 3 s and backs off 3, 6, 12 and 30 s on failure, and expands a row into its drawer. The toolbar is never rebuilt, so the focus stays in the search box while rows repaint. The filters live in the address's query, and an old `#logs?…` address carries them over. Every log string is text | `logs.test.tsx` (the live cases) |
| R21 | Keyboard and screen reader: one `h1` a page, focus after every action goes somewhere useful, results are announced, no serious axe finding in both themes | E2E on every tab |
| R22 | Works from 360 px up without sideways scrolling of the page; wide tables scroll inside their own region | E2E, phone and 360 px |
| R23 | First load stays bounded (360 KiB of JS, 32 KiB of CSS, 2 KiB of HTML), each tab loads when first opened and costs at most 40 KiB more, nothing of a tab is preloaded, and the menus' library loads on first use. A tab's words and pieces live in modules the first load does not import | `check:budget`; `test:dist` |
| R24 | A design of its own: the app's colours, sizes and type come from tokens defined in `apps/admin/src/styles/`, in light and dark; no colour literal appears in `src/` or `index.html` outside that folder (the icon in `public/` is a picture, not styling) | `tokens.test.ts`; E2E in both themes |
| R25 | CI builds and tests the app only when it, `shared/` or the live modules its tests read change, and required checks still report | `ci.yml` job; `tests/tooling` |
| R26 | Guard rails know the new paths | Risk paths, lockfile guard, session start, autopilot policy, Dependabot; tooling tests |
| R27 | Documentation matches | `check_docs.py`, `check_agent_config.py` |

---

## 1. Structure

```text
apps/admin/
  index.html          head and policy; a prepaint script sets the theme
  public/             .htaccess (own fallback and headers), prepaint, icon
  scripts/            size budget, boundaries
  src/app/            session gate, shell, tabs by permission, addresses, theme, window, notices, questions
  src/api/            requests, error sentences, wire types, queries
  src/domain/         labels, permissions, window and series helpers, colour check: no React
  src/styles/         tokens (light and dark) and the base layer: the only place colours are written
  src/ui/             buttons, panels, tables, dialogs and sheets, switches, tags, charts, states
  src/tabs/           one folder per tab, loaded when first opened
  tests/unit  tests/built  e2e
```

**Session.** As `apps/hunter/`: `SessionGate` asks `/auth/me`, then renders the admitted part
with a `QueryClient` of its own, keyed by the admission. When the session ends or changes it
is unmounted, and the client, the window, the notices and every open panel go with it.

**Requests.** `request(path, …)` over `shared/`'s `authenticatedFetch`. It throws an
`AdminError` with the status, the server's code and a sentence for the reader. A 401 or 403
goes to the gate. A 401 whose renewal only failed for want of a connection is not a refusal.

**Permissions.** `src/domain/permissions.ts` ports `js/permissions.js` (`PERMISSIONS`,
`PERMISSION_INFO`, `ADMIN_PAGE_PERMISSIONS`, the admin-holds-all rule). R9's contract test
holds it to the live file.

## 2. API Contract & Schemas

None added or changed. The app calls only routes the live page calls:

| Tab | Routes | Server guard |
| :--- | :--- | :--- |
| Gate | `GET /auth/me` | `get_current_user` |
| Overview | `GET /admin/analytics/overview` (`compare=true`), `funnel`, `locations`, `llm`, `errors`, each with the window | `require_permission` (owner analytics; errors: client error report) |
| Visitors | `GET /admin/analytics/ip-activity` | `require_permission` (visitor IP activity) |
| Users | `GET /admin/users`, `PUT /admin/users/{id}/permissions` | `require_admin` |
| Inbox | `GET /admin/contact`, `PATCH` and `DELETE /admin/contact/{id}` | `require_admin` |
| Theme | `GET /theme`, `GET`, `PUT` and `DELETE /admin/theme`; `GET` and `POST /admin/theme/presets`, `PUT` and `DELETE /admin/theme/presets/{id}` | `require_admin` (`GET /theme` is public, ADR-033) |
| Logs | `GET /admin/logs` | `require_admin` |

Every id in a path is `encodeURIComponent`'d. No server change and no new npm package
beyond `apps/hunter/`'s set.

## 3. Database Schema & Migration Plan

None.

## 4. Feature inventory

| Live module | What it does | New place | Step |
| :--- | :--- | :--- | :--- |
| `admin.html`, `admin.js` | Gate by role and permission, tabs per permission, `#tab` addresses, the shared window for Overview and Visitors, "Updated" and Refresh, the account menu, the SPA header copy | `src/app/` | A |
| `admin-ui.js` | Cards, badges, empty and failure states, skeletons, selects, search fields | `src/ui/` (redesigned) | A |
| `admin-overview.js` | Headline figures with change, events over time, devices, funnel, cities, client errors, AI use by model | `src/tabs/overview/` | A |
| `admin-visitors.js` | IP rows, sorts, columns, caveats, pages | `src/tabs/visitors/` | A |
| `admin-users.js` | Accounts table, filters, permission chips, the side panel and sheet, switches, save | `src/tabs/users/` | B |
| `admin-inbox.js` | Messages, previews, statuses, archived, archive, delete, reply link | `src/tabs/inbox/` | B |
| `admin-theme.js` | Palette and mode editor, live hex check, preview, publish, reset | `src/tabs/theme/` | C |
| `admin-theme-library.js` | Saved themes: list, save, replace, load, delete | `src/tabs/theme/` | C |
| `admin-logs.js` | Filters, search, request id, pages, Load older, live tail with backoff, drawers | `src/tabs/logs/` | C |
| `js/permissions.js` (part) | Permission names, descriptions and the admin-page rule | `src/domain/permissions.ts` | A |

### Changed on purpose

| Live page | New app |
| :--- | :--- |
| Wears a copy of the SPA header with the visitor palette customiser | Its own header: the account menu, light and dark, a link back to the site |
| A design shared with the SPA (`styles.css`, `admin.css`) | A design of its own (section 5) |
| Tabs are ARIA tabs addressed as `#tab`, and Logs keeps its filters after the name | Each tab has its own address (`/admin/visitors`), as links in a `nav` with `aria-current`; every old `#tab` address, `admin.html#…` and `#logs?…` included, is replaced by it, with Logs' filters in the query |
| The custom range is a calendar popover | A dialog with two date fields, From and To, under the same rules (no day after today, at most 365 days, start no later than end) |
| "No access" and "nothing here" have the SPA header's account menu | They carry their own Logout; "Couldn't check access" retries in place |
| The window picker is hidden but kept in the layout on tabs without a window | It is left out there |
| Overview paints once, under one skeleton | Each panel loads, fails and retries on its own; the region is busy while any is out |
| Narrow tables turn into cards (`data-label`) | Tables scroll inside their own region (R22) |
| A `theme-color` meta tag | None, so no colour is written outside `src/styles/` |
| A failed request with no sentence of its own shows the server's detail or a fixed card | A sentence by kind of failure (unreachable, session not renewed, no access, not found, changed meanwhile, not valid, too many, other), from `src/api/messages.ts` |
| Toasts | Notices in the app's own region; a failure waits to be read, and focus goes back to the control that failed |
| A 403 on a write clears the tab | The gate's "No access", as for every other request |
| Users' filters and Theme's Mode are comboboxes, Users' switches checkboxes, the held reason on each switch | Styled native selects; `role="switch"` buttons, with one held reason on the Access fieldset; Save with nothing to save is `aria-disabled`, so focus stays on it |
| Inbox's Delete is a red button on every row, beside "Show archived" in a toolbar row | Delete uses the plain look and its question's confirm the danger one; "Show archived" is a pressed toggle in the page head |
| Theme writes the new default to `rj_theme_default` after a load, save or reset, so the admin's open SPA tabs repaint through the `storage` event | No write: the admin page never wears the site palette, and the SPA asks `GET /theme` itself. An open SPA tab in the same browser picks the change up on its next load, and may first paint the default it cached |
| Theme's preview derives the SPA's whole palette (`getDerivedPalette`) in the page's mode, under "As it looks in light/dark mode" | Three fills, Primary action, Secondary and Highlight, each in the colour that passed with black or white ink, whichever reads better, and no caption: the derived palette is colour literals and SPA tokens the app does not have (R24) |

Two things for the cutover. The build writes `dist/.vite/manifest.json` for the budget check; the
copy that ships leaves `.vite/` out. And `/admin.html` lies outside `/admin/`: the server has to redirect it to
`/admin/`, which keeps the fragment, and the app then reads the old `#tab` address.

Bugs found in the live page while porting are listed here and told to the owner. The live
page is not changed.

## 5. Design

An operator console, built for reading figures and scanning tables, not a marketing page:

- **Surfaces**: a neutral, slightly cool base in both modes, one raised level for panels, a
  hairline border, no shadows beyond the sheet and dialogs.
- **Accent**: one accent for the current tab, focus and primary actions. Status uses
  separate good, warn and bad tones, never the accent.
- **Type**: the system UI stack (no font download), tabular numerals for every figure and
  table column, a compact size scale.
- **Layout**: a top bar with the tabs as a horizontal list (a menu at phone width), the
  window picker and "Updated" on the right; content in a 12-column grid that falls to one
  column below 768 px; tables in their own scroll region.
- **Charts**: DOM bars and columns coloured from tokens, each with a text equivalent, as the
  live page draws them.
- **Motion**: none but focus and the sheet, off under `prefers-reduced-motion`.

`docs/` gains no new design document; `apps/admin/README.md` names the tokens.

## 6. Security & Rate Limiting Review

- [x] No raw HTML: ESLint refuses it, and React writes text. Inbox fields and log lines are
      visitor- and system-supplied.
- [x] The reply link's scheme is fixed `mailto:`, the address and subject encoded.
- [x] Colours reach `style` only after the hex check.
- [x] Session contract unchanged; the server's guards are the boundary.
- [x] Same request rate as the live page: Logs' live tail at 3 s with backoff, nothing else
      polls. A return to the tab refreshes data older than a minute.
- [x] `security-reviewer` on each step.

## 7. Verification Map

| ID | Test / gate | Command |
| :--- | :--- | :--- |
| R1 | Section 4 | Review |
| R2 | Empty diff | as in the table |
| R3, R6–R8, R11–R20, R24 | Vitest, `tsc`, ESLint | `npm --prefix apps/admin run typecheck && npm --prefix apps/admin run lint && npm --prefix apps/admin test` |
| R4, R23 | Boundaries, budget | `npm --prefix apps/admin run check:boundaries && npm --prefix apps/admin run check:budget` |
| R5 | Built page | `npm --prefix apps/admin run build && npm --prefix apps/admin run test:dist` |
| R9, R10, R25, R26 | Backend and tooling tests | `PYTHONPATH=. pytest tests/tooling tests/backend/unit/test_admin_app_labels_contract.py tests/backend/integration/test_frontend_api_contract.py` |
| R21, R22, R24 | Playwright | `CHROMIUM_PATH=/opt/pw-browsers/chromium npm --prefix apps/admin run test:e2e -- --trace off` |
| R27 | Docs | `python3 scripts/check_docs.py && python3 scripts/check_agent_config.py` |

The verifier's hook does not run `npm --prefix apps/admin`; as for `apps/hunter` (#408),
CI's Admin job is that evidence unless the owner decides otherwise.

## 8. Delivery Plan

One draft pull request per step. Each is verified against the requirements it closes, and
R2–R12, R21–R27 for what exists by then.

| Step | Delivers | Closes |
| :--- | :--- | :--- |
| A | Package, design system, gate, shell, tabs by permission, addresses, window, Overview, Visitors, CI and guard rails | R1–R15, R21–R27 |
| B | Users and Inbox | R16, R17 |
| C | Theme with saved themes, and Logs | R18–R20 |
| Then | The cutover, its own pull request. Merging it is the owner's approval | – |

**Step A, in order.**

1. The package: `apps/admin/{package.json,package-lock.json,index.html,vite.config.ts,
   vitest.config.ts,playwright.config.ts,tsconfig.json,eslint.config.js,README.md}`,
   `public/`, `scripts/{check-budget,check-boundaries}.mjs`, modelled on `apps/hunter/`'s.
   `src/styles/` (tokens, light and dark) and `src/ui/`. Owner: `frontend-implementer`.
   R3–R5, R24.
2. `src/app/` (gate, shell, tabs by permission, addresses, theme, window, notices,
   questions), `src/api/`, `src/domain/` (labels, permissions, window and series helpers),
   and stub tabs for Users, Inbox, Theme and Logs that say they are still to come and link
   to the live tab. Owner: the step 1 `frontend-implementer`. R6–R8, R11–R13.
3. `src/tabs/overview/` and `src/tabs/visitors/` with their tests ported from the live
   ones. Owner: `frontend-implementer`, after step 2. R14, R15.
4. `tests/unit/{session,private,tabs,addresses,window,tokens}.test.tsx`, `tests/built/`,
   `e2e/` (both themes, axe, 360 px). Owner: the step 1 `frontend-implementer`, after
   step 3. R5–R8, R11–R13, R21–R24.
5. Contract tests: `tests/backend/unit/test_admin_app_labels_contract.py` and the admin app
   part of `tests/backend/integration/test_frontend_api_contract.py`. Owner:
   `backend-implementer`, beside steps 3 and 4. R9, R10.
6. CI and guard rails, the orchestrator's: `.github/workflows/ci.yml` (an Admin job,
   path-filtered, reporting when skipped), `.claude/hooks/_risk_paths.py`,
   `.claude/hooks/protect-lockfiles.py`, `.claude/hooks/session-start.sh`,
   `.github/pr-autopilot.json`, `.github/dependabot.yml`, `.prettierignore`,
   `.claude/rules/apps-migration.md`, `.claude/agents/verifier.md`, and their tests in
   `tests/tooling/`. These are approval paths: the owner's Go on this plan covers them,
   and the pull request names each one. R25, R26.
7. Docs: `docs/MIGRATION.md` (Phase 5 in progress, Admin progress table),
   `docs/ARCHITECTURE.md`, `docs/TESTING.md`, `docs/OPERATIONS.md` by `docs-implementer`;
   `README.md` by `readme-implementer`; `check_docs.py --fix`. R27.
8. Gates (section 7), `performance-reviewer` (a new bundle), `security-reviewer` (the gate,
   permissions, user-controlled output), then `verifier` on R1–R15, R21–R27.

**Step B, in order.** Built on step A's tree while #409 is in review, and pushed when it merges.

1. Users (R16): `src/tabs/users/`, `src/domain/users.ts` (the live `PAGE_SIZE`, `COLUMNS`, filters
   and the switch rules), the words with a live twin in `src/domain/labels/users.ts` (the rest in `src/domain/users.ts`, checked against the live module by `users-domain.test.ts`), and `PERMISSION_INFO` moved out
   of `src/domain/permissions.ts` (which the first load imports) into `src/domain/labels/`. Its wire
   types sit beside it, not in `src/api/types.ts`. Tests ported from `frontend/tests/admin-users.test.js`
   and the sheet's part of `admin-layout.test.js`, and `e2e/users.spec.ts`. Owner: `frontend-implementer`.
   R16, R21–R24.
2. Inbox (R17): `src/tabs/inbox/`, `src/domain/inbox.ts` (the live `PAGE_SIZE`, `PREVIEW_CHARS`,
   `REPLY_SUBJECT`, `replyHref`, and its sentences as `INBOX_WORDS`, each held to `admin-inbox.js` by the labels contract test); `src/domain/labels/inbox.ts` keeps `INBOX_STATUSES`. Tests ported from
   `frontend/tests/admin-inbox.test.js`, and `e2e/inbox.spec.ts`. Owner: a second
   `frontend-implementer`, beside step 1; the two share no file but `e2e/support.ts` and
   `tests/answers.ts`, which step 1 owns and step 2 asks for. R17, R21–R24.
3. Contract tests: the labels test reads `PERMISSION_INFO` in `src/domain/labels/permissions.ts` and holds
   `INBOX_WORDS` to the live module; `ADMIN_APP_FLOOR` gains the Users and Inbox calls, writes included. Owner: the orchestrator. R9, R10.
4. Docs: `docs/MIGRATION.md`'s Admin table, `docs/TESTING.md`'s Admin suite table. Owner:
   `docs-implementer`. R27.
5. Gates, `security-reviewer` (permission changes, visitor-typed text, the reply link), then
   `verifier` on R16, R17 and R2–R12, R21–R27.

**Step C, in order.** Step B merged as #410.

1. Theme and saved themes (R18, R19): `src/tabs/theme/`, `src/domain/theme.ts` (the colour check,
   the live limits of 24 palettes and 1 to 40 characters a name, the wire types, the preview
   rules), its sentences beside them and held to `admin-theme.js` and `admin-theme-library.js` by
   the labels contract test; words with a live twin in `src/domain/labels/`. The preview writes
   only custom properties on the preview's own element, from colours that passed the check.
   Tests ported from `frontend/tests/admin-theme.test.js`, and `e2e/theme.spec.ts`. Owner:
   `frontend-implementer`. R18, R19, R21–R24.
2. Logs (R20): `src/tabs/logs/`, `src/domain/logs.ts` (the live page size, cap, filters and
   their checks, the tail and back-off times, the query and the old `#logs?…` address), its
   sentences beside them. Tests ported from `frontend/tests/admin-logs.test.js`, and
   `e2e/logs.spec.ts`. Owner: a second `frontend-implementer`, beside step 1; step 1 owns
   `tests/answers.ts`, `e2e/support.ts` and the `StillToCome` placeholder's removal, and adds the
   stand-in answers step 2 needs. R20–R24.
3. Contract tests: `ADMIN_APP_FLOOR` gains the Theme, saved-theme and Logs calls; the labels test
   holds the new sentences to the live modules; the tests that used Theme as their placeholder
   tab use none. CI's Admin filter gains any live module an app test reads. Owner: the
   orchestrator. R9, R10, R25.
4. Docs: `docs/MIGRATION.md`'s Admin table, `docs/TESTING.md`, `docs/ARCHITECTURE.md`. Owner:
   `docs-implementer`. R27.
5. Gates, `security-reviewer` (the colour check and the preview, every log string as text, the
   reply of the saved-theme routes), then `verifier` on R18–R20 and R2–R12, R21–R27.

For step B: `PERMISSION_INFO` sits in `src/domain/permissions.ts`, which the first load imports.
When Users uses its descriptions they would join the first load, and `test:dist` fails; move it
beside the Users words then, and point the labels contract test at it.
