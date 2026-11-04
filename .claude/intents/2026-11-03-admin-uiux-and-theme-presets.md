# Intent: Admin panel UI/UX polish and saved custom themes

**Status:** Approved 2026-11-03 — in progress

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter
  - [x] 2. Portfolio as a Work Sample (the admin page is demoed; layout defects read as carelessness)
  - [x] 3. Owner (primary: the admin uses this page on phone and desktop)
- **Problem Statement**:
  A review of `admin.html` rendered at 390px and 1200–1440px (API mocked in a local
  browser) found layout defects on both form factors, and the Theme tab can hold
  only one palette — the live site default. The owner has to re-type hex values to
  go back to a palette they liked, and cannot keep several to choose from.

  Review findings this intent addresses:
  - **Desktop:** when the reporting controls wrap below the tabs (≈1100–1300px, and
    on Theme/Users at any width where the concealed picker still takes room), the
    hairline sits under the controls row, so the selected tab's underline floats
    ~50px above it. At 1280px the Users table scrolls sideways inside its card and
    clips the "Superuser access" column. The Theme editor stretches one column
    across ~1100px with the preview below the fold.
  - **Phone:** the reporting-window pill is wider than the row at 384–390px and
    overflows the left gutter ("7 days" touches the screen edge). On Users, the
    controls row is empty but keeps its height, leaving a ~56px blank band under the
    tabs. The Status filter's value wraps to two lines inside its pill. The Theme
    tab's actions wrap so Save sits alone on a second line, right-aligned.
  - The uncommitted `admin.css` change (equal-width stacked icon+label tabs on
    phones) is a good fix and is kept.

## Goal
The admin page reads cleanly at phone and desktop widths — no clipped controls, no
detached tab underline, no blank bands, no sideways-scrolling Users table at
1280px — and the Theme tab gains a server-side library of named palettes the admin
can save, load into the editor, overwrite and delete, from any device.

## Scope
In:
- CSS/markup polish to the admin shell, tab bar, controls row, Users toolbar and
  table, and the Theme tab (desktop two-column editor; phone action layout).
- New `public.site_theme_preset` table, Alembic revision, and four `require_admin`
  endpoints under `/api/admin/theme/presets`, audited.
- A "Saved themes" card in the Theme tab plus "Save as theme" in the editor.
- Tests, docs and bundle-budget notes for the above.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001: vanilla ES modules; reuse `admin-ui.js` helpers and `confirm-dialog.js`.
  - ADR-016: no third-party asset; no inline-script change, so no CSP hash change.
  - ADR-014: Alembic is the only schema path; one head.
  - ADR-033: `GET /theme` stays anonymous, cacheable and unchanged in shape.
- **Explicit Non-Goals**:
  - Showing saved themes to visitors (no change to `GET /theme` or the header
    customizer; the visitor's own `rj_theme_library` stays separate).
  - Restructuring navigation (no sidebar or bottom bar) — polish in place only.
  - Changing Overview/Visitors/Logs data, charts or behaviour.
  - Superuser access to presets: the Theme tab is admin-only today and stays so.
  - Rename as a separate action (overwrite-by-name and delete cover it).

## Decisions
- **Server-stored presets, admin-only** (owner's choice). Rejected: reusing the
  browser-only `rj_theme_library` — it lives in one browser and is a visitor feature.
- **Separate table, not a JSON column on `site_theme`.** Rows give a DB-enforced
  case-insensitive unique name and race-free limits; `site_theme` stays the single
  published row ADR-033 describes.
- **Loading a preset fills the editor; only Save publishes.** Rejected: a one-click
  "Apply" that PUTs `/admin/theme` directly — publishing to every visitor should
  stay the one deliberate Save, and the preview shows the result first.
- **Case-insensitive unique name via a stored `name_key` column** (lower-cased),
  not a functional index — portable to SQLite tests and plain for `alembic check`.
- **Save-as with an existing name asks to replace** (confirm dialog → `PUT`),
  matching the visitor library's overwrite-not-duplicate rule.
- **Limit of 24 presets**, enforced by the server (409), so the card stays scannable.
- **Nav hairline moves from `.admin-nav` to `.admin-tabs`** (which grows to fill its
  line): the underline always sits on it whether or not the controls wrap.
  Breakpoint-free, so it holds at every width.
- **ADR-033 is amended, not superseded:** presets are admin-only drafts and do not
  touch the published default's contract.

## Assumptions
- Admin presets carry the same four fields as the site default (mode + three hex).
- `DELETE` is idempotent (204 whether or not the row existed), matching
  `DELETE /admin/theme`.
- The general per-IP rate limit and `require_admin` are sufficient guards for four
  admin-only endpoints; no new limiter.

## 3. Impacted Layer Matrix & Quality Gates
- [x] **Frontend**: `npm run lint` && `npm test` (builds `dist/`, enforces budget) && `python3 scripts/check_ui_standards.py`
- [x] **Backend**: `ruff check server tests` && `PYTHONPATH=. pytest`
- [x] **Database**: `alembic check` (CI against Postgres)
- [x] **Docs / Hashes**: `python3 scripts/check_csp_hashes.py` && `python3 scripts/check_docs.py`

## 4. Risks & Mitigations
- **Performance / Asset Size**: +~6 KiB JS and +~1.5 KiB CSS, admin-only (loads on
  `/admin` alone). Budget raised with a dated note in `scripts/build.mjs` if needed.
- **API Cost / Rate Limits**: four admin-only endpoints, single-row reads/writes; no
  Bedrock cost; no effect on the anonymous `GET /theme` cache.
- **Security / Authentication**: every new route takes `require_admin`; names are
  admin-controlled text rendered via `textContent` only; colours pass
  `^#[0-9a-fA-F]{6}$` server-side and `isHexColor` client-side before reaching CSS.
  `security-reviewer` runs (new endpoints + user-controlled output).
