# Intent: Staff pages UI/UX fixes (Admin + Hunter)

Status: Approved 2026-10-21 - in implementation

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter
  - [ ] 2. Portfolio as a Work Sample
  - [x] 3. Owner (Priority: Analytics dashboard, Hunter as a daily tool)
- **Problem Statement**:
  The 2026-10-21 UI/UX review of `/admin` and `/hunter` (run live against the local
  API, signed in as admin) found figures that contradict each other, a risky action
  styled as the most clickable one, and layouts that bury what the owner opens the
  page for. Findings A1-A6 (Admin), H1-H7 (Hunter Home) and X1-X4 (across Hunter's
  tabs) are fixed by this work.

## Goal
Every figure on the staff pages is either consistent with the figures beside it or
labelled so the difference is clear; the dangerous action is quiet; and each Hunter
view leads with what the owner checks every visit (what needs them, then the
pipeline), with setup screens and explanatory notes out of the way.

## Scope
**In** - exactly the review's IDs:
- A1 "Live now" counts sessions with a recent heartbeat, not every session never
  explicitly ended; Overview vs Visitors IP totals are labelled with their population.
- A2 "Make superuser" becomes a quiet button (confirmation dialog already exists).
- A3 Users "Signed in" column renamed to what it counts; 0 renders as "—".
- A4 Staff pages get their own nav: Dashboard · Hunter · View site.
- A5 Admin Overview adds a previous-period comparison and a drill-down to Visitors.
- A6 Email ellipsis, "New" = first seen within 7 days, window control keeps its space.
- H1 "Needs attention" includes due follow-ups; the hardcoded "AI Status: Ready" tile goes.
- H2 Home order: compact add-job row, then what needs you, then the status board.
- H3 Tabs grouped: daily (Home, Insights, Network, Prep) then Setup (the rest).
- H4 List view is a full-width table; Closed group shows a disclosure chevron.
- H5 Fit badge reads "Fit N/100", is explained, and is toned by band.
- H6 Empty Next steps + Suggestions collapse to one "all caught up" line.
- H7 Mobile: add-job input on its own line; KPI tiles compact.
- X1 KPI tiles on Home only.
- X2 Explanatory notes (Resumes, Searches, Network, Prep) dismissible per browser.
- X3 One add-form pattern for Searches, Network, Vault.
- X4 One primary action per view (Answers, Resumes).

**Out (non-goals)**:
- The per-tab findings not given an ID: Profile regions grid / time zone default /
  sticky save, Answers <-> Profile field duplication, Insights response-rate and
  "3 vs 2 sent", Searches H-1B filter and placeholders, Email unavailable options,
  Prep preselect, the `/hunter/documents` 401-then-retry. Reported, not fixed here.
- The portfolio (SPA) findings from the first review.
- No change to who may do what: guards, roles and the superuser endpoint are untouched.
- No schema change, no migration.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**: ADR-001 (vanilla ES modules), ADR-016 (no third-party
  asset origin), ADR-023 (n/a - no chat change), ADR-015 (an account is never joined to
  its browsing - Visitors stays anonymous-only).
- `docs/SECURITY.md` "vault and mail screens show `operator_access_notice` before
  anything is saved": the Email and Vault operator-access notices stay always visible
  and are **not** part of X2.

## Decisions
| Decision | Alternative rejected | Why |
| :--- | :--- | :--- |
| A1 live = `is_active AND last_active_at >= now - 180 s` (3 missed 60 s heartbeats), one shared helper used by Overview and Visitors | A sweeper job that flips `is_active` | No new background task; the read is correct the moment the tab dies |
| A1 IP totals: label the population (Overview "all sessions", Visitors "anonymous sessions only") | Make Overview anonymous-only | Would change the public Activity tile's meaning and make Sessions vs IPs disagree instead; ADR-015 forbids the other direction |
| A2 quiet button + existing confirm | Row `⋯` menu | Same safety, far less code; the confirm already names the account |
| A5 `compare=true` query param on `/overview` returning a `previous` block | Frontend fetches a second custom date range | Custom ranges are date-granular while rolling windows are timestamp-based, so the two would not line up |
| A6 `is_new` = first seen within the last 7 days (and inside the window) in the API | Recompute client-side | One definition, documented in `docs/API.md` |
| H1 drop the "AI Status" tile (3 tiles) | Feed it real data | No endpoint exposes today's AI spend; a tile that always says "Ready" is worse than none |
| H3 reorder one tablist + visual group divider; `<optgroup>`s in the mobile select | A "Settings ▾" dropdown menu | A menu inside `role="tablist"` breaks the tabs' keyboard model |
| X2 dismissal in `localStorage`, wrapped in try/catch | Server-side preference | Per-browser convenience; the page renders correctly without it |
| X4 Answers: Save is quiet and enabled only when that row changed | Autosave on blur | Autosave turns every blur into a write of possibly sensitive answers; explicit save stays |

## Assumptions
- The 59-vs-3 IP gap is the anonymous-only filter on Visitors (Overview counts all
  sessions). The implementer confirms this with a test before relying on it.
- ~~Superusers can reach Overview but not Visitors~~ - corrected during implementation:
  `ADMIN_ONLY_TABS = {"users"}`, so superusers do get Visitors. The A5 drill-down is
  gated generically on `allowedTabs()` and is therefore live for superusers too.
- R11 deviation accepted: the `≤768px` rule that collapsed `#admin-controls` on Users
  was removed, because R11 asks the window control to keep its space at every width.
- R21 narrows the Hunter "stores nothing in web storage" invariant
  (`hunter-gate.test.js`) to exactly one non-secret key, `hunter.notes.dismissed`, in
  `hunter-ui.js`; the 2026-10-03 Hunter spec's rule is "nothing secret", which holds.

## 3. Impacted Layer Matrix & Quality Gates
- [x] **Frontend**: `npm run lint` && `npm test`
- [x] **Backend**: `ruff check server tests` && `PYTHONPATH=. pytest`
- [ ] **Database**: none - no model change
- [x] **Docs / Hashes**: `python3 scripts/check_docs.py` (`docs/API.md`, `docs/JAVASCRIPT.md`/`docs/TESTING.md` counts); no inline-script change, so `check_csp_hashes.py` is a no-op check

## 4. Risks & Mitigations
- **Performance**: `compare=true` adds one aggregate over the previous window, admin
  route only (the public twin never passes it). The live predicate adds a column
  comparison to an existing scan.
- **API Cost**: none (no Bedrock).
- **Security**: no guard changes. The admin-users action keeps its confirm; the
  operator-access disclosures stay. `security-reviewer` runs because user-controlled
  output (emails in `title` attributes, job names in the table) is rendered.
