# Technical Specification: Admin panel UI/UX polish and saved custom themes

**Status:** Approved 2026-11-03 — in progress
**Related Intent**: `.claude/intents/2026-11-03-admin-uiux-and-theme-presets.md`
**Target Audience**: Owner (primary), Work Sample

---

## Requirements & Acceptance Criteria

Widths below are CSS px of the viewport. "Browser check" means the orchestrator's one
evidence check per AGENTS.md §6 against the static frontend with the API mocked; every
R-ID also has a deterministic test or gate in §6.

### A. Admin layout polish (frontend)

- **R1 — Tab underline sits on the hairline at every width.** `.admin-nav` has no
  `border-bottom`; `.admin-tabs` carries `border-bottom: 1px solid var(--border)` and
  grows to fill its line (`flex: 1 1 auto`). Test: CSS-text assertion in
  `frontend/tests/admin-layout.test.js`. Browser check: Theme tab at 1200px, the
  selected tab's bottom edge equals `.admin-tabs`' bottom edge (±1px).
- **R2 — Phone reporting window stays inside the gutter.** In the `(width <= 768px),
  (orientation: portrait)` block `.admin-window` and `.admin-window-btn` get
  `min-width: 0`; `.admin-window-btn` padding drops to `0 var(--space-2xs)`; a
  `(width <= 480px)` block sets `.admin-window-btn` to `font-size: var(--text-xs)`.
  Test: CSS assertion. Browser check: Overview at 360px, `#admin-window`'s left ≥
  `.admin-shell`'s left.
- **R3 — No blank controls band on phones.** In the same phone block,
  `.admin-window--concealed { display: none; }` and
  `.admin-controls:not(:has(> .admin-refresh)) { display: none; }`. Desktop keeps
  `visibility: hidden` (no row shift). Test: CSS assertion.
- **R4 — Users filters never wrap their value.** `.admin-combo-value` gets
  `white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0`; in a
  `(width <= 480px)` block `.admin-toolbar > .admin-field` takes `flex-basis: 100%`.
  Test: CSS assertion.
- **R5 — Users table fits a 1280px viewport.** `.admin-table th` wraps
  (`white-space: normal`) and, in a `(width <= 1280px)` block, `.admin-table th,
  .admin-table td` horizontal padding is `var(--space-sm)` (outer edges keep
  `--space-lg`). Below 1280 the existing in-card scroll stays the fallback until the
  640px card reflow. Test: CSS assertion. Browser check: Users at 1280px with five
  long-email accounts, `.admin-table-wrap` `scrollWidth <= clientWidth`.
- **R6 — Theme editor is two columns on desktop.** At `(width >= 1024px)` the editor
  grid is `.admin-theme-editor` with fields and preview side by side; the preview is
  `position: sticky` with `top: calc(var(--header-height) + var(--space-lg))`. Below
  1024 it is one column, preview after the colours. Test: CSS assertion + DOM test
  that `.admin-theme-preview` is inside `.admin-theme-editor`.
- **R7 — Theme actions on phones.** In `(width <= 640px)`, `.admin-theme-actions` is
  a two-column grid; the Save button spans both columns and is first
  (`order: -1`); Randomize and Reset share the next row; every action keeps
  `min-height: var(--min-touch-target)`. Test: CSS assertion.
- **R8 — Phone tab bar keeps the uncommitted fix.** In the phone block `.admin-tab`
  is `flex: 1 1 0; flex-direction: column; min-width: 0; min-height:
  var(--min-touch-target)` and `.admin-tab > span` ellipsises. Test: CSS assertion.

### B. Saved themes — backend

- **R9 — Table and migration.** `SiteThemePreset` (`public.site_theme_preset`) as in
  §3; Alembic revision `e1f2a3b4c5d6` with `down_revision = 'd0e1f2a3b4c5'`, reversible
  `upgrade`/`downgrade`; single head. Gates: `alembic check` in CI; pytest
  `test_preset_table_shape` asserts columns, `uq_site_theme_preset_name_key`,
  `ck_site_theme_preset_mode`, and the `created_by` FK's `ondelete="SET NULL"`.
- **R10 — List.** `GET /api/admin/theme/presets` as admin → 200
  `{"items": [...], "limit": 24}`, oldest `created_at` first. Anonymous → 401; `user`
  and `superuser` → 403. Test: `test_site_theme_presets.py::test_list_*`.
- **R11 — Create.** `POST /api/admin/theme/presets` → 201 `PresetOut`; colours stored
  lower-case; name stripped. 422 for a bad hex, an empty/whitespace name, a name
  > 40 chars, or a name containing a control character. 409 for a case-insensitive
  duplicate name (`detail` names it), and 409 when 24 already exist. Writes
  `admin_theme_preset_created` audit event with `{"name", "preset_id"}`. Non-admin
  → 403. Tests: `test_create_*`.
- **R12 — Replace.** `PUT /api/admin/theme/presets/{preset_id}` (UUID) → 200, replaces
  name, mode and colours, bumps `updated_at`. Unknown id → 404. Name equal to another
  preset's (case-insensitive) → 409; changing only the case of its own name → 200.
  Audit `admin_theme_preset_updated`. Non-admin → 403. Tests: `test_replace_*`.
- **R13 — Delete.** `DELETE /api/admin/theme/presets/{preset_id}` → 204 whether or
  not it existed; audit `admin_theme_preset_deleted` only when a row was removed.
  Non-admin → 403. Tests: `test_delete_*`.
- **R14 — Published default untouched.** After creating presets, `GET /api/theme`
  returns the same body and `Cache-Control` as before, and creating/deleting a preset
  never changes `site_theme`. Test: `test_presets_do_not_touch_the_published_theme`.

### C. Saved themes — frontend

- **R15 — Library card.** The Theme tab renders a second card, "Saved themes"
  (`#admin-theme-library`), from `GET /admin/theme/presets`: one item per preset with
  its name (via `textContent`), three swatches, its mode label (System/Light/Dark),
  and a "Live" badge when mode and colours equal the published default. Empty state:
  "No saved themes yet." Load failure: `failureCard` with Retry; the editor card
  still works. Count meta reads "n of 24". Tests in `admin-theme.test.js`.
- **R16 — Save as theme.** The editor has a labelled name input
  (`#admin-theme-preset-name`, `maxlength=40`) and a "Save as theme" button. Submitting
  validates all three hexes (same rule as Save), POSTs the editor's mode + colours,
  and inserts the new item without a reload. On 409 for a duplicate,
  `confirmAction({title: 'Replace "<name>"?'})` → `PUT` to the existing id; on 409 for
  the limit, an error toast with the server's `detail`. Empty name → inline error,
  focus the input, no request. Tests.
- **R17 — Load into editor.** Each item's "Load" button sets the mode combobox, the
  three hex inputs and pickers, re-validates, repaints the preview, and announces
  `Loaded "<name>" — Save to publish it.` in `#admin-theme-status`. It makes no
  request to `/admin/theme`. Test asserts `fetch` was not called with `PUT`.
- **R18 — Delete.** Each item's "Delete" button opens a destructive `confirmAction`;
  on confirm it DELETEs and removes the item; focus moves to the next item's Load
  button, else the previous, else the name input. Cancel returns focus to Delete.
  Tests.
- **R19 — Denied.** A 401/403 from any preset call clears the tab and calls
  `onDenied` (same as the editor). Test.
- **R20 — Safe output.** Preset colours reach `style` only after `isHexColor`; names
  only through `textContent`. `admin-theme.js` and `admin-theme-library.js` contain
  no `innerHTML`/`insertAdjacentHTML`. Test: module-text assertion.

### D. Docs and gates

- **R21 — Docs.** `docs/API.md` documents the four endpoints; `docs/DATABASE.md` the
  table; `docs/ADR.md` ADR-033 gains a dated "Amended" note for presets;
  `docs/JAVASCRIPT.md` the new module; `docs/BACKEND.md` the routes; `README.md` the
  revision count/head line. Gate: `python3 scripts/check_docs.py` passes.
- **R22 — Gates green.** `ruff check server tests`, `PYTHONPATH=. pytest`,
  `npm run lint`, `npm test` (bundle budget, with a dated note in `scripts/build.mjs`
  if a ceiling is raised), `python3 scripts/check_ui_standards.py`,
  `python3 scripts/check_csp_hashes.py`.

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Frontend (`frontend/admin.css`, `frontend/js/admin-theme.js`, new
    `frontend/js/admin-theme-library.js`) — admin-only, no `index.html` change
  - [x] Backend API (`server/routes/theme_routes.py`, `server/schemas/theme.py`)
  - [x] Database Schema (`server/models/site_theme.py`, `server/models/__init__.py`,
    new `server/alembic/versions/e1f2a3b4c5d6_site_theme_presets.py`)
  - [ ] CI/CD & Deploy

## 2. API Contract & Schemas
All four routes live on the existing `admin_router` (`/admin/theme`), so they are
mounted at `/api/admin/theme/presets…`. **Guard tier: `require_admin`** on every one.
Rate limit: the general per-IP limiter (unchanged).

```python
PresetName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]
# + field_validator rejecting any char where unicodedata.category(c) starts with "C"

class PresetIn(BaseModel):
    name: PresetName
    mode: Optional[ThemeMode] = None
    primary: Hex
    secondary: Hex
    accent: Hex          # lower-cased by validator, as SiteThemeIn

class PresetOut(BaseModel):
    id: UUID
    name: str
    mode: Optional[ThemeMode]
    primary: str
    secondary: str
    accent: str
    created_at: datetime
    updated_at: datetime

class PresetList(BaseModel):
    items: list[PresetOut]
    limit: int           # PRESET_LIMIT = 24
```

| Route | Success | Errors |
| :--- | :--- | :--- |
| `GET /api/admin/theme/presets` | 200 `PresetList` | 401, 403 |
| `POST /api/admin/theme/presets` | 201 `PresetOut` | 401, 403, 409 (duplicate / full), 422 |
| `PUT /api/admin/theme/presets/{preset_id}` | 200 `PresetOut` | 401, 403, 404, 409 (duplicate), 422 |
| `DELETE /api/admin/theme/presets/{preset_id}` | 204 | 401, 403, 422 (bad UUID) |

409 bodies: `{"detail": "A saved theme named \"<name>\" already exists.", "code": "preset_exists", "preset_id": "<uuid>"}`
— via `JSONResponse`, so the client can PUT without a second lookup — and
`{"detail": "You can keep up to 24 saved themes. Delete one first.", "code": "preset_limit"}`.
A duplicate that slips past the pre-check raises `IntegrityError` on
`uq_site_theme_preset_name_key`; the route rolls back and returns the same 409.

`GET /api/theme` and `PUT`/`DELETE /api/admin/theme` are unchanged.

## 3. Database Schema & Migration Plan
- Table `site_theme_preset` in `server/models/site_theme.py` (beside `SiteTheme`):
  - `id` UUID PK, `default=uuid.uuid4`
  - `name` String(40) NOT NULL
  - `name_key` String(40) NOT NULL — `name.lower()`, set by the route;
    `UniqueConstraint("name_key", name="uq_site_theme_preset_name_key")`
  - `mode` String(5) NULL, `CheckConstraint("mode IS NULL OR mode IN ('light', 'dark')", name="ck_site_theme_preset_mode")`
  - `primary_hex`, `secondary_hex`, `accent_hex` String(7) NOT NULL
  - `created_at`, `updated_at` DateTime(tz) NOT NULL, `server_default=func.now()`
  - `created_by` UUID NULL FK `users.id` `ON DELETE SET NULL`
- Revision `e1f2a3b4c5d6_site_theme_presets.py`, `down_revision='d0e1f2a3b4c5'`:
  `create_table` in `upgrade`, `drop_table` in `downgrade`. New table only, so the
  previous code runs against the new schema (rollback-safe). Exported from
  `server/models/__init__.py` so `alembic check` sees it.

## 4. Frontend Implementation & DOM Contract
- **`frontend/js/admin-theme-library.js`** (new) exports
  `createThemeLibrary({ getDraft, loadDraft, getPublished, onDenied })` →
  `{ node, saveAs, load(), clear(), markLive() }` (amended during implementation:
  `saveAs` is the "Save as theme" `<form>`, a sibling of the editor form so Enter in
  the name field never publishes; `markLive()` re-renders the Live badges after
  Save/Reset). With no saved site theme, the built-in palette in System mode counts
  as the published default for the Live badge. `getDraft()` returns `{mode, primary, secondary,
  accent}` or `null` if a hex is invalid (it calls the editor's `validate`);
  `loadDraft(preset)` fills the editor; `getPublished()` returns the saved default
  for the "Live" badge. Uses `card`, `el`, `icon`, `failureCard`, `skeleton` from
  `admin-ui.js`, `authenticatedFetch`, `confirmAction`, `showToast`.
- **`admin-theme.js`**: wraps fields + preview in `.admin-theme-editor`; adds the
  "Save as theme" row (`.admin-theme-saveas`) inside the editor card, below the
  actions; renders the library card after the editor card in the same root; calls
  `library.load()` after the editor builds; re-renders the Live badge after
  Save/Reset; `clear()` clears both.
- Names via `textContent`; swatch colours via `style.backgroundColor` after
  `isHexColor`. No `innerHTML`.
- **Styling** (`frontend/admin.css`, Theme tab block): `.admin-theme-editor`,
  `.admin-theme-saveas`, `.admin-theme-library`, `.admin-theme-preset` (a Tier A
  row inside the card: no `backdrop-filter`), swatch dots reuse
  `.admin-theme-swatch`, the Live badge reuses `.admin-badge`. The name input uses
  the `.admin-theme-hex` field look without the mono font, and keeps the 16px
  coarse-pointer floor. Tokens only; `scripts/check_ui_standards.py` passes.
- Library grid: `repeat(auto-fill, minmax(min(100%, 240px), 1fr))`.

## 5. Security & Rate Limiting Review
- [x] `require_admin` on all four routes; tests cover anonymous, user, superuser.
- [x] No secrets returned; `created_by` is not exposed.
- [x] Hex pattern server-side; `isHexColor` before CSS client-side; names
  `textContent` only, control characters refused server-side.
- [x] No inline-script change → CSP hashes unchanged.
- [x] `security-reviewer` dispatched before `verify` (new endpoints + user-controlled output).

## 6. Verification & Test Plan

| R-ID | Proof |
| :--- | :--- |
| R1–R5, R7, R8 | `frontend/tests/admin-layout.test.js` (CSS-text assertions); browser checks for R1, R2, R5 |
| R6 | `admin-layout.test.js` (CSS) + `admin-theme.test.js` (DOM nesting) |
| R9 | `tests/backend/integration/test_site_theme_presets.py::test_preset_table_shape`; CI `alembic check` |
| R10–R14 | `tests/backend/integration/test_site_theme_presets.py` |
| R15–R20 | `frontend/tests/admin-theme.test.js` (new cases) |
| R21 | `python3 scripts/check_docs.py` + doc diff |
| R22 | every gate listed in R22 |

```bash
ruff check server tests
PYTHONPATH=. pytest
npm run lint
npm test
python3 scripts/check_ui_standards.py
python3 scripts/check_csp_hashes.py
python3 scripts/check_docs.py --fix --show-tokens
```

## Delivery plan

| # | Step | Owner | Files | Closes |
| :--- | :--- | :--- | :--- | :--- |
| 1 | Model, schema, routes, migration, backend tests | `backend-implementer` | `server/models/site_theme.py`, `server/models/__init__.py`, `server/schemas/theme.py`, `server/routes/theme_routes.py`, `server/alembic/versions/e1f2a3b4c5d6_site_theme_presets.py`, `tests/backend/integration/test_site_theme_presets.py` | R9–R14 |
| 2 | Layout polish, library module, Theme tab wiring, frontend tests (parallel with 1: the §2 contract is fixed) | `frontend-implementer` | `frontend/admin.css`, `frontend/js/admin-theme.js`, `frontend/js/admin-theme-library.js`, `frontend/tests/admin-theme.test.js`, `frontend/tests/admin-layout.test.js` | R1–R8, R15–R20 |
| 3 | Gates; bundle budget note if needed; browser evidence for R1, R2, R5 | orchestrator | `scripts/build.mjs` (only if a ceiling moves) | R22 |
| 4 | Docs | `docs-implementer` | `docs/API.md`, `docs/DATABASE.md`, `docs/ADR.md`, `docs/BACKEND.md`, `docs/JAVASCRIPT.md`, `docs/TESTING.md` | R21 |
| 5 | README revision line | `readme-implementer` | `README.md` | R21 |
| 6 | `check_docs.py --fix`, `security-reviewer`, then `verify` until PASS | orchestrator | generated counts only | all |
