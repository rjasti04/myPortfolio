# Technical Specification: Staff pages UI/UX fixes (Admin + Hunter)

**Related Intent**: `.claude/intents/2026-10-21-staff-uiux-fixes.md`
**Target Audience**: Owner

---

## Requirements & Acceptance Criteria

### Admin
| ID | Finding | Requirement | Check |
| :--- | :--- | :--- | :--- |
| R1 | A1 | `GET /admin/analytics/overview` `active_sessions` counts only sessions with `is_active` true **and** `last_active_at` within the last `LIVE_WINDOW_SECONDS = 180`. A session whose last heartbeat is older is not counted. | pytest: seed one fresh and one stale active session -> `active_sessions == 1` |
| R2 | A1 | `GET /admin/analytics/ip-activity` `live` uses the same predicate (one shared helper in `analytics_routes.py`). | pytest: an IP whose only active session is stale -> `live is False` |
| R3 | A1 | Overview "Distinct IPs" tile hint names its population ("All sessions, signed in or not"); the Visitors card meta reads "N addresses · anonymous sessions only · M events". The `ip_activity` docstring no longer claims the two totals agree. | `admin-overview.test.js`, `admin-visitors.test.js` assert the text; grep docstring |
| R4 | A2 | The grant button uses `admin-btn--quiet` (not `--accent`) and reads "Make superuser…"; Revoke keeps `--danger`. The existing `confirmAction` still runs before any request. | `admin-users.test.js`: class assertion; existing confirm tests still pass |
| R5 | A3 | The Users column `devices` is labelled "Signed-in devices"; a value of 0 renders "—" (with `aria-label="None"`), non-zero renders the number. | `admin-users.test.js` |
| R6 | A4 | `admin.html` and `hunter.html` primary nav lists exactly: Dashboard (`/admin`), Hunter (`/hunter`), View site (`/`). The current page's link carries `aria-current="page"`. The public section links (About, Experience, …) are gone from both pages. | `admin.test.js`, `hunter-gate.test.js` (or `hunter-home.test.js`) parse the HTML |
| R7 | A5 | `GET /admin/analytics/overview?compare=true` adds `previous: {sessions, distinct_ips, events}` for the window of equal length ending where the current one starts. Without `compare` the payload has no `previous` key (public twin unchanged). | pytest both cases |
| R8 | A5 | Admin Overview requests `compare=true` and the Sessions, Distinct IPs and Events tiles show a delta line ("+12% vs previous 30 days" / "No change" / "New" when previous is 0). Live now shows none. | `admin-overview.test.js` |
| R9 | A5 | When the Visitors tab is allowed for the viewer, the Distinct IPs tile is a button that switches to the Visitors tab; otherwise it is not interactive. | `admin-overview.test.js` / `admin.test.js` |
| R10 | A6 | `is_new` is true only when `first_seen_at >= max(since, now - 7 days)`. | pytest: an IP first seen 26 days ago in a 30-day window -> `is_new is False`; 2 days ago -> `True` |
| R11 | A6 | Account emails on Users truncate to one line with an ellipsis and carry the full address in `title`. The reporting-window control is visually hidden on Users with `visibility:hidden` + `inert` (keeps its space), not `hidden`. | `admin-users.test.js` (title attr), `admin.test.js` (inert / class); CSS grep |

### Hunter Home
| ID | Finding | Requirement | Check |
| :--- | :--- | :--- | :--- |
| R12 | H1 | "Needs attention" = attention-status applications + pending suggestions + due follow-ups. `createFollowups().load()` resolves to the due count (number) on success. The Home tab badge uses the same total. | `hunter-home.test.js`, `hunter-followups.test.js` |
| R13 | H1 | The hardcoded "AI Status" tile (`kpi-budget`) is removed from markup and from `hunter.js` / `hunter-pipeline.js`. Three tiles remain. | test + `grep -rn kpi-budget frontend` returns nothing |
| R14 | H2 | Home renders in this order: add-job row, review host, setup, inbox (next steps + suggestions), follow-ups, status board. The add-job row is a single compact form (input + Paste + Add) without the card hint paragraph; the "Add from your phone or another site" disclosure stays beneath it. | `hunter-home.test.js` asserts child order |
| R15 | H3 | The tablist order is Home, Insights, Network, Prep, then Resumes, Profile, Answers, Searches, Email, Vault. The first setup tab carries `data-group-start="setup"` and CSS draws a divider + "Setup" label before it. The mobile `<select>` uses `<optgroup label="Daily">` and `<optgroup label="Setup">`. Arrow-key navigation follows the new order. | `hunter-home.test.js` (or the tab test that exists) |
| R16 | H4 | List view renders a full-width `<table>` (caption "Applications") with columns Role, Company, Status, Age, Fit, one row per application, the Role cell a button opening the review. The Closed group stays a `<details>` whose summary shows a chevron that rotates when open. Board (kanban) view unchanged. | `hunter-board.test.js` / `hunter-home.test.js` |
| R17 | H5 | The fit badge reads `Fit N/100`, has `title` and accessible text "Fit score N out of 100 - how closely the posting matches your profile", tone `ok` at ≥70, `info` 40-69, `muted` <40. Used in tiles and the table. | test on the three bands |
| R18 | H6 | When there are no next steps and no pending suggestions (and suggestions did not error), the inbox renders one line "You're all caught up." instead of two cards. | `hunter-home.test.js` |
| R19 | H7 | At ≤600px the add-job input takes a full row with Paste/Add below it, and KPI tiles render as a compact 3-column strip (label above a smaller value). | CSS grep under the mobile media query; one Playwright check at 390px |

### Across Hunter tabs
| ID | Finding | Requirement | Check |
| :--- | :--- | :--- | :--- |
| R20 | X1 | `#hunter-kpi-bar` is hidden on every tab except Home and shown again on returning to Home. | `hunter-home.test.js` |
| R21 | X2 | The explanatory notes on Resumes, Searches, Network and Prep have a "Dismiss" button (`aria-label="Hide this note"`); dismissal is remembered per note key in `localStorage` (`hunter.notes.dismissed`), every access in try/catch, and the page renders normally when storage throws. The Email and Vault operator-access notices are unchanged and not dismissible. | tests for dismiss + storage-throws; grep the mail/vault notices untouched |
| R22 | X3 | Searches ("New search"), Network ("Add a contact") and Vault ("Add a portal account") use one pattern: the add form is a `<details>` directly after its list card, **closed by default**; when the list is empty its empty state has an "Add …" button that opens the details and focuses the first field. | `hunter-searches/network/vault.test.js` |
| R23 | X3 | Vault hides "Export CSV" when there are no accounts; Network hides its filter row when there are no contacts and no filter is active. | vault / network tests |
| R24 | X4 | Answers: each row's Save is the quiet variant and disabled until that row's value differs from the saved value; it re-disables after a successful save. | `hunter-answers.test.js` |
| R25 | X4 | Resumes: Upload is the only primary button; Translate and Write LinkedIn text use the outline variant. | `hunter-resumes.test.js` / `hunter-translate.test.js` |

### Gates
| ID | Requirement | Check |
| :--- | :--- | :--- |
| R26 | All gates green after the last edit | `npm run lint`, `npm test`, `ruff check server tests`, `PYTHONPATH=. pytest`, `python3 scripts/check_docs.py`, `python3 scripts/check_csp_hashes.py` |
| R27 | Docs match: `docs/API.md` overview (`compare`, `previous`), ip-activity (`is_new` 7-day rule, live window); `docs/JAVASCRIPT.md`/`docs/TESTING.md` counts via `check_docs.py` | grep + `check_docs.py` |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Frontend (`frontend/admin.html`, `frontend/hunter.html`, `frontend/admin.css`, `frontend/hunter.css`, `frontend/js/admin*.js`, `frontend/js/hunter/*.js`)
  - [x] Backend API (`server/routes/analytics_routes.py` only)
  - [ ] Database Schema - none
  - [ ] CI/CD - none

## 2. API Contract & Schemas
- `GET /admin/analytics/overview` and `GET /analytics/app/overview`
  - **Auth**: unchanged (`STAFF` on `/admin`; the public twin stays anonymous and cached).
  - **New query**: `compare: bool = False`. Only the admin frontend sends it.
  - **Response addition** when `compare=true`: `"previous": {"sessions": int, "distinct_ips": int, "events": int}` over `[since - (until - since), since)`.
  - `active_sessions`: semantics narrowed per R1.
- `GET /admin/analytics/ip-activity` - **Auth** unchanged (STAFF). `live` per R2, `is_new` per R10. No schema shape change.

## 3. Database Schema & Migration Plan
None. `user_sessions.last_active_at` already exists and is written by every heartbeat.

## 4. Frontend Implementation & DOM Contract
- Vanilla ES modules; reuse `admin-ui.js` helpers (`el`, `card`, `badge`, `dataTable`, `statTile`) - extend `statTile` with an optional `delta` and `onClick` only in step 2.
- All user-controlled strings (emails, job titles, companies) go in via `textContent` / `el()` - no `innerHTML`.
- `localStorage` for X2 only, every access in try/catch.
- Tokens from `docs/DESIGN.md`; no new colours.

## 5. Security & Rate Limiting Review
- [x] No guard, role or endpoint-permission change; superuser grant keeps its confirm.
- [x] No secrets in payloads; `previous` is aggregate counts.
- [x] Operator-access disclosures (Email, Vault) untouched (`docs/SECURITY.md`).
- [x] No inline script change -> CSP hashes unaffected.
- `security-reviewer` pass on the diff (user-controlled output rendered in new table/title attributes).

## 6. Verification & Test Plan
| R-IDs | Proof |
| :--- | :--- |
| R1, R2, R7, R10 | `tests/backend/integration/test_owner_analytics.py` new cases; `PYTHONPATH=. pytest` |
| R3, R8, R9 | `frontend/tests/admin-overview.test.js`, `admin-visitors.test.js` |
| R4, R5, R11 | `frontend/tests/admin-users.test.js`, `admin.test.js` |
| R6 | `frontend/tests/admin.test.js` + a Hunter page test reading `hunter.html` |
| R12-R18, R20 | `frontend/tests/hunter-home.test.js`, `hunter-followups.test.js`, `hunter-board.test.js` |
| R19 | CSS grep + one 390px Playwright check by the orchestrator |
| R21 | tests in the four affected tab test files |
| R22, R23 | `hunter-searches.test.js`, `hunter-network.test.js`, `hunter-vault.test.js` |
| R24, R25 | `hunter-answers.test.js`, `hunter-resumes.test.js` / `hunter-translate.test.js` |
| R26 | all gates |
| R27 | `docs/API.md` grep, `check_docs.py` |

```bash
npm run lint && npm test
ruff check server tests && PYTHONPATH=. pytest
python3 scripts/check_csp_hashes.py && python3 scripts/check_docs.py
```

## Delivery plan
| Step | Owner | Files | Closes |
| :--- | :--- | :--- | :--- |
| 1 | `backend-implementer` | `server/routes/analytics_routes.py`, `tests/backend/integration/test_owner_analytics.py` | R1, R2, R7, R10 (+ R3 docstring) |
| 1b | orchestrator (amendment) | `tests/backend/integration/test_admin_management.py` - address B (first seen 10 days ago) now asserts `is_new is False` under R10 | R10 |
| 2 | `frontend-implementer` (Admin) - parallel with 3 | `frontend/admin.html`, `frontend/admin.css`, `frontend/js/admin.js`, `frontend/js/admin-overview.js`, `frontend/js/admin-users.js`, `frontend/js/admin-visitors.js`, `frontend/js/admin-ui.js`, `frontend/tests/admin*.test.js` | R3-R6 (admin half), R8, R9, R11 |
| 3 | `frontend-implementer` (Hunter) - parallel with 2; must not edit step 2's files | `frontend/hunter.html`, `frontend/hunter.css`, `frontend/js/hunter/*.js`, `frontend/tests/hunter-*.test.js` | R6 (hunter half), R12-R25 |
| 3b | orchestrator (amendment) | `scripts/build.mjs` - `HUNTER_BUDGETS_KIB` 258/38 -> 264/42 by the file's own rule (measured 258.9 JS / 37.9 CSS, next 2 KiB + 4 KiB); Hunter-only, SPA budget untouched | R26 |
| 4 | `docs-implementer` | `docs/API.md`, `docs/JAVASCRIPT.md`, `docs/FRONTEND.md` if it describes these pages | R27 |
| 5 | orchestrator | gates, `check_docs.py --fix`, 390px check | R19, R26 |
| 6 | `security-reviewer`, then `verify` | read-only | all |
| 6b | orchestrator (security-review fixes) | `server/routes/analytics_routes.py` (public twin `app_overview` never compares; R7 amended: the public twin ignores `compare` and never returns `previous`), `tests/backend/integration/test_owner_analytics.py`, `docs/API.md`; `frontend/js/admin-users.js` grant dialog states superusers see full visitor IPs and Hunter (pre-existing Medium, amplified by R9), pinned in `frontend/tests/admin-users.test.js`; `frontend/tests/hunter-gate.test.js` storage guard also rejects bracket/alias access and non-literal note keys | R7, R4, R21 |

Step 2 and 3 interface: step 3 may need `statTile`-free markup only; if step 3 needs a new shared helper it adds it inside `frontend/js/hunter/` rather than `admin-ui.js`. Step 2 depends on step 1's `previous` shape as fixed in §2.
