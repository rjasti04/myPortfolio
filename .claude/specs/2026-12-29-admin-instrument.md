# Technical Specification: Admin in the Site's Own Look (Instrument)

**Date**: 2026-12-29
**Status**: Implemented (approved by the owner, 2026-12-29)
**Related Intent**: `.claude/intents/2026-12-29-admin-instrument.md`
**Target Audience**: Owner / Work Sample

---

## Requirements & Acceptance Criteria

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R1 | Every feature, tab, permission rule, label, request and address is as before | The Admin unit suite, changed only as R14 lists; `test_admin_app_labels_contract.py`; `test_frontend_api_contract.py` |
| R2 | Only Admin, docs and the review agents' command guard change | `git diff --stat origin/main -- frontend server shared apps/hunter apps/quant apps/portfolio .github deploy apps/admin/src/api apps/admin/package.json apps/admin/package-lock.json` is empty |
| R3 | Colours live in `src/styles/` alone; the light and dark sets name the same tokens | `tokens.test.ts` |
| R4 | Text is at least 4.5:1 and control edges and data marks at least 3:1, in both themes; no serious axe finding on any tab, panel, question or sheet | axe in `test:e2e` and `test:visual`; the ratios are in the head of `tokens.css` |
| R5 | The typeface is Geist, the site's own file, served by the app; no other font is; no `<style>` element | `tests/built/page.test.ts`; `test:visual` reads `document.fonts` |
| R6 | From 1024 px the tabs run across the top, the open one marked; below, all the account's tabs are in the bottom bar with icon and word. There is no "More" | `tabs.test.tsx`, `frame.test.tsx`, `e2e/tabs.spec.ts` |
| R7 | The page's title, the window, "Updated" and Refresh are together at the head of the tab | `window.test.tsx`; screenshots |
| R8 | Overview reads: four figures, Traffic, Client errors, Event mix, Devices, Where visitors go, Visitors by city, AI usage, and the page order is the order on screen at every width. AI usage is a table | `overview.test.tsx` |
| R9 | Users has one column per permission, named Analytics, Errors, IPs, Hunter and Quant. A held one is a filled mark read as "Yes", any other a dash read as "No"; IPs keeps its warning colour | `users.test.tsx`, `users-domain.test.ts` |
| R10 | Lists line up: a log entry's time, service, level and message, and an inbox message's sender, text, status and actions, are each in one column from 1024 px; no time in a table wraps | Screenshots at 1280 px |
| R11 | One filled orange action at most in a tab's view, its panel or its question | `grep -rn 'look="primary"' apps/admin/src` and screenshots |
| R12 | No sideways page scroll at 360 px; wide tables scroll in their own region with the first column held; what is pressed is 24 px at least, 44 px to a finger | `e2e/*.spec.ts` at 360 px; `test:visual` |
| R13 | Under reduced motion nothing moves | The rule in `app.css`; `test:visual` runs with it on |
| R14 | Tests change only where they assert markup this replaces, as listed in §4 | `git diff origin/main -- apps/admin/tests apps/admin/e2e` |
| R15 | Budgets: JS 360, CSS 40, HTML 2 and each tab 40 KiB stay; fonts fall from 160 to 40 KiB | `check:budget` |
| R16 | The app imports only itself, `shared/` and npm packages; no new package | `check:boundaries`; R2 |
| R17 | The 24 screenshots pass their checks and are shown to the owner | `test:visual` |
| R18 | README, `docs/` and formatting are true and clean | `check_docs.py`, `npm run format:check`, `check_ui_standards.py`, `check_agent_config.py` |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [ ] Frontend SPA
  - [ ] Backend API
  - [ ] Database Schema
  - [ ] Hunter worker or extension
  - [ ] CI/CD & Deploy
  - [x] Docs & README (`docs/`, `apps/admin/README.md`)
  - [ ] Agent config
  - [x] Admin app (`apps/admin/`)
- **Components**:
  - `src/styles/`: `tokens.css` holds the look, light and dark; `app.css` names it for Tailwind.
  - `src/ui/`: the parts. New: `Panel` (a card with its title, count and controls on one line),
    `Segments` (one choice of a few), `Brand`, `box` (a field's box), and `Status` (a dot and a
    word) beside `Tag`. Gone: `Layout` and `Mark`.
  - `src/app/Shell.tsx`: the top bar, the bottom bar, the footer. `src/app/PageHead.tsx` (new):
    a tab's title with the window, "Updated" and Refresh, moved from the frame.
    `src/app/desktop.ts` (new): the 1024 px both ask about.
  - `src/tabs/`: each tab's markup. Its state, queries, focus rules and words stay.

---

## 2. API Contract & Schemas
None. No request changes.

---

## 3. Database Schema & Migration Plan
None.

---

## 4. Frontend Implementation & DOM Contract

**The rules of the look** (what a reviewer holds a screen to):

1. A dotted grey ground; opaque cards with one hairline and 10 px corners. A card holds no card.
2. Orange means *here, now or press*: the open tab, the picked choice, the main action, the
   busiest day, what is live. It is never decoration. Data is ink and greys. A solid fill is
   for one thing at a time; what is merely on (the open tab, a filter, a pressed button) is a tint. A switch that is on
   is solid, because the fill is what says so, and so is the picked reporting window, because every
   figure on the tab depends on it.
3. A state is a dot and its word. Only a state that needs attention is coloured text.
4. A mark never stands alone where a word fits; an icon button has a name and a tooltip.
5. A panel's title, its count and its controls share one line.
6. Sentence case, Geist, 14 px text, nothing under 12 px. Figures are tabular.

**Tokens**: `canvas`, `dot`, `surface`, `sunken`, `hover`, `line`, `edge`, `fg`, `fg-soft`,
`accent` (+ `-strong`, `-fg`, `-tint`, `on-accent`), `good`, `warn` (+ `-tint`), `bad`
(+ `-strong`, `-fg`, `-tint`, `on-bad`), `bar`, `series-1…4`, `on-pale`, `on-deep`, `scrim`,
`lift`, `card-shadow`. The Traffic panel sets `data-theme="dark"` on itself and so takes the dark
set in both themes; no second palette is written.

**Kept as they are**: element roles, names, `data-*` hooks, ids, live regions, focus order and
focus return, the words in `domain/`, the lazily loaded menu, `[data-theme]` and the `theme` key.

**What moves besides R8**: Visitors' "How to read these figures" is the last line of its card, after
the figures it explains; Theme's saved themes stand beside the editor on a desktop.

**Tests that change, and why**

| File | Asserted | Becomes |
| :--- | :--- | :--- |
| `tests/unit/tabs.test.tsx` | The phone's "More" button and dialog | All six links in the bottom bar |
| `e2e/tabs.spec.ts` | The same, in a browser | The same |
| `tests/unit/overview.test.tsx` | The panels' order; "100 in · 50 out" under each model's bar | The order of R8; the two figures in their own cells |
| `tests/unit/users.test.tsx` | Six columns; access as a list of chips | Ten columns; Yes or No under each permission |
| `tests/unit/users-domain.test.ts` | `COLUMNS`; `accessLabel`, the chip list's name | The ten columns; `accessLabel` goes with the list it named |
| `tests/built/page.test.ts` | A comment that names IBM Plex | Geist |

`scripts/visual-capture.mjs` looks for Geist, and `scripts/check-budget.mjs` holds fonts to 40 KiB.

**The command guard** (added with the owner's approval, 2026-12-29): `.claude/hooks/readonly-bash.py`
refused the Admin gates that `.claude/agents/verifier.md` lists, so no verifier could run them. It now
allows `npm --prefix apps/admin` the scripts that only check, and `CHROMIUM_PATH` as the installed
browser alone. `tests/tooling/test_readonly_bash_guard.py` holds both.

- **Accessibility**: WCAG 2.2 AA. One DOM order for every width: no panel is moved by CSS. On a
  phone a log entry's buttons sit beside its time, though they follow its message in the page: they
  act on the whole entry, and a line of their own would cost 44 px in each. The chart stays
  one keyboard stop with a text equivalent. The held first column of a table does not cover the
  focused cell. Below 1024 px a table with more to its right has a shade down that edge.

---

## 5. Security & Rate Limiting Review
- [x] Rate limits: not touched.
- [x] No secrets logged or returned.
- [x] No inline script; the policy in `index.html` does not change.
- [x] `security-reviewer` reads the diff: visitor-typed, log and third-party text moves into new
  markup. It stays React text; colours an admin types reach the page only through `paint()`.

---

## 6. Verification Map

| ID | Test / gate | Command |
| :--- | :--- | :--- |
| R1 | Unit suite; label and API contract tests | `npm --prefix apps/admin test`; `PYTHONPATH=. pytest tests/backend/unit/test_admin_app_labels_contract.py tests/backend/integration/test_frontend_api_contract.py` |
| R2 | The diff named in R2 | `git diff --stat origin/main -- …` |
| R3 | `tests/unit/tokens.test.ts` | `npm --prefix apps/admin test` |
| R4 | axe in both browser suites | `npm --prefix apps/admin run test:e2e`; `… run test:visual` |
| R5 | `tests/built/page.test.ts`; font check | `… run test:dist`; `… run test:visual` |
| R6 | `tabs.test.tsx`, `frame.test.tsx`, `e2e/tabs.spec.ts` | `… test`; `… run test:e2e` |
| R7 | `window.test.tsx`, screenshots | `… test`; `… run test:visual` |
| R8 | `overview.test.tsx` | `… test` |
| R9 | `users.test.tsx`, `users-domain.test.ts` | `… test` |
| R10, R11 | Screenshots, read by a person; the `grep` in R11 | `… run test:visual` |
| R12 | The 360 px cases | `… run test:e2e` |
| R13 | `app.css`; the visual run | `… run test:visual` |
| R14 | The diff named in R14, against §4 | `git diff origin/main -- apps/admin/tests apps/admin/e2e` |
| R15, R16 | Budget and boundaries | `… run check:budget`; `… run check:boundaries` |
| R17 | 24 screenshots | `… run test:visual` |
| R18 | Docs, format, UI and agent gates | `python3 scripts/check_docs.py`; `npm run format:check`; `python3 scripts/check_ui_standards.py`; `python3 scripts/check_agent_config.py` |

Layer gates also run `typecheck`, `lint` and `build` of `apps/admin`.

---

## 7. Delivery Plan

| Step | Files | Owner | Closes |
| :--- | :--- | :--- | :--- |
| 1 | `.claude/{intents,specs}/2026-12-29-admin-instrument.md`; the 2026-12-24 redesign pair's status | orchestrator | — |
| 2 | `src/styles/*`, `src/assets/fonts/*`, `public/icon.svg`, `scripts/{check-budget,visual-capture}.mjs` | orchestrator | R3, R5, R13, R15 |
| 3 | `src/ui/*` | orchestrator | R4, R12 |
| 4 | `src/app/`: `Shell`, `PageHead`, `desktop`, `window`, `Gate`, `notices`, `questions`, `ErrorBoundary`, `App` | orchestrator | R6, R7 |
| 5 | `src/tabs/**`, `src/domain/users.ts` | orchestrator | R1, R8–R11 |
| 6 | The tests in §4 | orchestrator | R14 |
| 7 | Every gate in §6; the screenshots read and shown | orchestrator | R1–R17 |
| 8 | `docs/ARCHITECTURE.md`, `docs/TESTING.md`, `docs/ADR.md` (a note on ADR-040) | `docs-implementer` | R18 |
| 9 | `apps/admin/README.md`; the root `README.md` where it describes Admin | orchestrator; `readme-implementer` | R18 |
| 10 | — | `security-reviewer`, `performance-reviewer`, `frontend-reviewer` | — |
| 11 | — | `verifier` | all |
