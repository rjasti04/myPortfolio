# Technical Specification: Hunter Autonomous Mode, Profile UX and the Site Default Theme

**Related Intent**: `.claude/intents/2026-10-27-hunter-autonomy-and-site-theme.md`
**Target Audience**: Owner (Hunter, Admin) and Visitor (default theme)
Status: Draft

---

## Requirements & Acceptance Criteria

### A. Hunter backend

- **R1 - The `autonomous` apply mode exists.**
  - Where it is added:
    - `server/models/hunter/_base.py` `APPLY_MODES`;
    - `server/schemas/hunter.py` `ApplyMode`;
    - `leases.AUTO_MODES`.
  - `available_modes` lists it wherever it lists the other auto modes.
  - Turning it on needs the same step-up and consent as `auto_strong` and `auto_all` (R60).
  - One Alembic revision (down: `z9c0d1e2f3a4`) widens `ck_hunter_profiles_apply_mode` and `ck_hunter_searches_apply_mode`.
  - Its downgrade first rewrites `autonomous` to `auto_strong`, in both `hunter.profiles.apply_mode` and `hunter.searches.apply_mode_override`.
  - Checks:
    - `PUT /api/hunter/profile` with `apply_mode: "autonomous"` follows the same step-up path as `auto_all` (test);
    - `alembic upgrade head`, `downgrade -1` and `upgrade head` run clean in the migration test suite. CI runs `alembic check`.

- **R2 - Autonomous bypasses only the claim brakes, and only on fit.**
  - In `autopilot.auto_approve_reason`, under `autonomous` mode:
    - `unverified_claims`, `rewrite_level` (> 2) and `verification` (status ≠ `pass`) do not block;
    - a document whose status is `rejected` still blocks;
    - `fit_score` must be not None and at least `profile.auto_min_fit_score`, else the reason is `fit_below_minimum` (or the existing `auto_strong` reason name, if one exists).
  - Every other reason is unchanged: mode, consent, pause, warm-up, `answers_unresolved`, executor, and the caps and backlog.
  - Under `auto_strong` and `auto_all`, behaviour is unchanged.
  - Checks, as tests:
    - an L3 application with claims, status `flagged` and fit ≥ the minimum gives `None` under `autonomous`, and `unverified_claims` under `auto_all`;
    - with fit < the minimum it gives the fit reason;
    - with no fit score it gives the fit reason;
    - with status `rejected` it gives `verification`.

- **R3 - Every claim an autonomous approval sends is logged.**
  - When `auto_approve` approves under `autonomous`, its `auto_approved` event's `details` add:
    - `"autonomous": true`;
    - `"unconfirmed_claims"`: the application's `unverified_claims`, as a list of `{id, text, reason}`, capped at 200 entries, each text capped at 500 characters.
  - The application detail exposes these through the event timeline it already returns.
  - Check: a test runs `auto_approve` on the R2 application and asserts the event details.

- **R4 - Email-alert capture can be 0.**
  - `jobs_per_day_alerts` accepts 0-50 (`ge=0`).
  - With 0, `mail_sync` captures no new postings from job-alert mail.
  - Checks:
    - `PUT /api/hunter/profile` with `jobs_per_day_alerts: 0` returns 200 and the value round-trips;
    - a `mail_sync` test captures 0 postings at cap 0.

### B. Site default theme (backend)

- **R5 - The `site_theme` record.**
  - A model in `server/models/` (public schema) holds a single-row table `site_theme` with:
    - `id` (primary key, fixed at 1, enforced with a check constraint);
    - `mode` (nullable `light` | `dark`, enforced with a check constraint);
    - `primary_hex`, `secondary_hex`, `accent_hex` (`String(7)`, not null);
    - `updated_at`;
    - `updated_by` (FK `users.id`, `ON DELETE SET NULL`, nullable).
  - It is created in the same Alembic revision as R1. `docs/DATABASE.md` describes it.
  - Check: the migration round-trip, plus `alembic check` in CI.

- **R6 - `GET /api/theme` is anonymous and read-only.**
  - It is deliberately anonymous, with no auth dependency.
  - It returns `{"mode": "light"|"dark"|null, "primary": "#rrggbb", "secondary": "#rrggbb", "accent": "#rrggbb", "updated_at": iso}` when a record exists, and `{"theme": null}` with 200 when none does.
  - It sets `Cache-Control: public, max-age=300` and is covered by the general per-IP rate limit.
  - Checks, as tests:
    - unauthenticated before a save gives `{"theme": null}`;
    - after a save, the fields come back;
    - the header is present.

- **R7 - The admin writes the theme.**
  - `PUT /api/admin/theme` (`require_admin`) takes `{mode: "light"|"dark"|null, primary, secondary, accent}`. Each colour must match `^#[0-9a-fA-F]{6}$`, and the server stores it lower-cased. It upserts row 1 and sets `updated_by`.
  - `DELETE /api/admin/theme` (`require_admin`) removes the row (204).
  - Checks, as tests:
    - an anonymous caller gets 401;
    - a superuser who is not the admin gets 403;
    - the admin gets 200 or 204;
    - a bad hex (`"red"`, `"#12345"`, `"#1234567"`, `"#12345g"`) gets 422;
    - a bad mode gets 422.

### C. Site default theme (frontend)

- **R8 - The client fetches and caches the default.**
  - A new `frontend/js/site-theme.js` exports `loadSiteTheme()`.
  - After `DOMContentLoaded` it runs `GET {API_BASE}/theme`, without blocking. `API_BASE` comes from `analytics.js`.
  - It validates every field: hex by the regex, mode in `{light, dark, null}`.
  - It derives the light and dark palettes with the customiser's existing palette derivation. Export it as a named function if it is not exported yet.
  - It stores `{mode, raw, palette, updated_at}` in `localStorage["rj_theme_default"]`, or removes the key on `{"theme": null}`.
  - A network or parse failure leaves the cache untouched and is silent.
  - It is called by every page that runs `initTheme`: the SPA, `admin.html` and `hunter.html`.
  - Check: `node --test` with jsdom covers:
    - success stores the cache;
    - a null result clears it;
    - a malformed hex is rejected and not stored;
    - a fetch rejection leaves the cache unchanged.

- **R9 - Precedence, before and after first paint.**
  - `theme-bootstrap.js` (an external script, so no CSP hash):
    - if `localStorage.theme` is unset and `rj_theme_default.mode` is set, it applies that mode: the `dark-theme` class plus `documentElement.style.colorScheme`;
    - if `rj_theme_palette` is unset, it applies `rj_theme_default.palette` for the active mode, plus the `theme-color` meta.
  - `theme.js` `readThemeMode` resolves in this order: the saved `theme`, then the default mode, then the OS preference.
  - `theme-customizer.js` palette reads fall back to the default palette when the visitor has none.
  - The customiser's "Reset" removes the visitor's palette, so the default applies.
  - A visitor's own choices always win.
  - When `loadSiteTheme` changes the cache and the visitor has no own palette, it re-applies live, with no reload.
  - Checks, as tests:
    - bootstrap with only the default sets the mode and properties;
    - with the visitor's own `theme`/`rj_theme_palette`, the default is ignored;
    - `readThemeMode` precedence;
    - Reset falls back to the default.

- **R10 - The admin "Theme" tab.**
  - Where it goes:
    - a fourth tab `theme` in `admin.html` and `admin.js` `TABS`;
    - admin-only, through `ADMIN_ONLY_TABS`;
    - not windowed.
  - The panel (`frontend/js/admin-theme.js`) loads `GET /api/theme` and shows:
    - a mode control: a custom combobox (System, Light, Dark), never a bare `<select>`;
    - three colour inputs: primary, secondary and accent, each a hex text field validated live plus a swatch or colour picker;
    - a live preview area;
    - **Save**, which sends `PUT /api/admin/theme`;
    - **Reset to built-in**, which sends `DELETE` after a confirm.
  - Success and error are announced through the admin UI helpers.
  - All text is set through `textContent`.
  - Controls are at least 44px and labelled.
  - Check: a jsdom test renders the tab and covers:
    - an invalid hex blocks Save and marks the field `aria-invalid`;
    - Save sends the right body;
    - Reset sends `DELETE`;
    - a non-admin role does not see the tab.

### D. Hunter frontend

- **R11 - The skills inventory editor.**
  - The Profile tab gets a "Skills inventory" section with editable rows:
    - name: a text input, required, at most 80 characters;
    - years: a number input, 0-60, step 0.5, optional;
    - level: a custom combobox through `select()` with options —, familiar, proficient and expert.
  - Each row has a remove button, and there is an "Add skill" button. The list holds at most 200 rows; Add disables at 200.
  - Save sends `skills_inventory` as `[{name, years?, level?}]`, dropping blank rows.
  - Check: `frontend/tests/hunter-profile*.test.js` covers rendering an existing inventory, add and remove, the payload shape, and the cap.

- **R12 - "Where you apply" is a searchable multi-select.**
  - It replaces the checkbox grid with a custom multi-select combobox:
    - the trigger shows chips for the selected codes, each with a remove control;
    - the listbox has `aria-multiselectable="true"` and a search input that filters by name or code;
    - region groups (`REGION_GROUPS`) come first, then countries by name;
    - keyboard navigation follows `design-system.md` §2.
  - At most 20 selections; further items are disabled with a hint.
  - The stored codes and the PUT payload (`regions`) are unchanged.
  - Check: tests cover filtering, select and deselect, chip removal, the 20 cap, the payload, and the keyboard (Enter/Space toggles, Escape closes).

- **R13 - Autonomous in the UI, and the claims it sent.**
  - `hunter-labels.js` `APPLY_MODES` gains `autonomous`:
    - label "Autonomous (even unconfirmed claims)";
    - description "Submits fits at or above your auto minimum, even with unconfirmed L3 claims. Every claim sent is logged on the application.";
    - phase 2.
  - The review card shows "Sent with N unconfirmed claims" with the list (`textContent`) when the application's events include `auto_approved` with `details.autonomous`.
  - Check: tests cover the mode row rendering, and the claim list rendering with an XSS term as literal text.

- **R14 - Hunter dropdowns are opaque.**
  - Every Hunter dropdown or popover container uses an opaque surface, defined with light and `body.dark-theme` values if no opaque token exists, and has no `backdrop-filter`. That includes `.hunter-select-menu` and any other Hunter listbox, menu or popover, among them R12's.
  - `.claude/rules/design-system.md` §1 and §2 are amended to say Hunter dropdowns are opaque.
  - Check: a test or Stylelint-level grep shows the Hunter dropdown rules have no `backdrop-filter` and an opaque background token. `npm run lint` passes.

- **R15 - Inline validation.**
  - One helper in `hunter-api.js` validates a control on `input` and `blur` against its own constraints (`required`, `min`, `max`, `step`, `minlength`, `maxlength`, `pattern`, `type=email`/`url`/`number`). When invalid, it:
    - sets `aria-invalid="true"`;
    - applies the error border (`--control-error-border` / `--color-error`);
    - shows a message in an element linked by `aria-describedby`;
    - clears all three when the value is valid again.
  - Every Hunter form built with `field()`/`number()`/the input factories uses it.
  - Save is blocked while any field is invalid, and focus moves to the first invalid one.
  - Example: `pace_min_interval_minutes` (min 15) with 1 typed shows "Must be at least 15." before Save.
  - Check: tests cover a min violation shown on input, its clearance, Save blocked with focus on the field, and a required empty field.

- **R16 - The alerts field accepts 0.**
  - The Profile "Jobs per day from email alerts" input has min 0, and the hint reads "0 to 50; 0 turns alert capture off."
  - Check: a test shows 0 is valid under R15 and is sent.

### E. Verifier follow-ups

- **R17 - The 2FA test's TOTP codes are independent of the DST offset.**
  - `tests/backend/integration/test_auth.py` `_totp_current` builds the code from a timezone-aware UTC datetime: `pyotp.TOTP(secret).at(datetime.fromtimestamp(t, timezone.utc))`.
  - Check: the auth tests pass.

- **R18 - The exact-limit test covers incompressible data and raw deflate.**
  - `test_a_stream_exactly_at_the_limit_is_kept` adds a `random.Random(0).randbytes(size)` payload and a `-zlib.MAX_WBITS` (raw deflate) case.
  - Check: the test passes. If it fails, the `_inflate` behaviour is revisited before anything is merged.

- **R19 - The stale drift row is annotated.**
  - `docs/design-system.md:618` notes that the DESIGN.md budget figures were corrected on 2026-10-27.
  - Check: `check_docs.py` passes.

### F. Docs, ADRs and gates

- **R20 - ADRs and docs.**
  - `docs/ADR.md` gains:
    - **ADR-032**, "Autonomous mode may auto-submit unverified L3 claims, logged". It amends ADR-027 for this mode only;
    - **ADR-033**, "The site default theme lives in the database and reaches clients through a cached anonymous GET".
  - The status table is updated.
  - `docs/API.md` covers the three theme routes, `autonomous` and the alerts minimum.
  - `docs/DATABASE.md` covers `site_theme` and the widened constraints.
  - `docs/BACKEND.md` and `docs/JAVASCRIPT.md` cover the new modules and behaviours, and `docs/FRONTEND.md` covers the theme precedence.
  - `docs/SECURITY.md` lists `GET /api/theme` among the deliberately anonymous endpoints.
  - The `AGENTS.md` Non-Goals row about anonymous endpoints is updated to mention `GET /api/theme`.
  - Check: `check_docs.py` passes.

- **R21 - Gates.**
  - These all pass:
    - `ruff check server tests`;
    - `PYTHONPATH=. pytest -n auto --dist worksteal --cov=server --cov-fail-under=55`;
    - `npm run lint`;
    - `npm test`;
    - `python3 scripts/check_ui_standards.py`;
    - `python3 scripts/check_csp_hashes.py`;
    - `python3 scripts/check_docs.py`.
  - `security-reviewer` reports no open Critical or High finding.

### Readings fixed during implementation (backend)

- **Migration parent.** The real head was `d4e5f6a7b8c9`, not `z9c0d1e2f3a4`: four revisions landed after the spec was drafted. The revision is `e5f6a7b8c9d0`, with `down_revision = "d4e5f6a7b8c9"`, and it is a single head. This supersedes the `down_revision` in R1 and §3.
- **R4 needs a database change too.** The same revision widens `ck_hunter_profiles_jobs_per_day_alerts` to `BETWEEN 0 AND 50`. Its downgrade first rewrites 0 to 1.
- **R3, event details.**
  - `states.EVENT_DETAIL_KEYS` gains `autonomous` and `unconfirmed_claims`.
  - The new `STRUCTURED_DETAIL_KEYS = {"unconfirmed_claims"}` keeps that value a list instead of a string.
  - Claim `reason` is capped at 500 characters, like `text`.
  - `ApplicationEventOut` gains `details: Optional[dict]`, filled only for `auto_approved` events. R13 reads `events[].details`.
- **R2.**
  - Under `autonomous` the verification status must be `pass` or `flagged`. It fails closed: a missing or unverified document still gives `verification`.
  - A paused profile gives `not_auto_mode`, as it already does under every auto mode.
- **Scheduling.** `applications.SCHEDULING_MODES` gains `autonomous`.
- **R6 and R7.**
  - The theme writes add the audit events `admin_theme_updated` and `admin_theme_reset`.
  - `DELETE` with no theme still returns 204.
  - `Cache-Control` is set on the `{"theme": null}` answer too.
- **`mail_sync.py` is unchanged.** The existing remaining-count check already captures nothing at a cap of 0.
- **Not run:** an `alembic` round trip against a live Postgres. The only database configured is the root `.env`'s real one. The revision's upgrade and downgrade are replayed in `test_hunter_schema.py`, and CI's migration job does the real round trip.

### Readings fixed during implementation (frontend)

- **R8-R10:**
  - A `theme` key counts as "unset" only when it is absent.
  - `reapplyCustomTheme` clears the custom colours when neither the visitor nor the site has a palette, so removing the default takes effect without a reload.
  - The bootstrap pattern-checks the cached palette values. The JS reader re-derives them from the validated hex.
  - The bootstrap also sets `<html data-theme>` on the admin and Hunter pages.
  - The preview shows the page's current mode only.
  - The Theme tab reads with `no-store`. A DELETE answered 404 counts as success.
  - The customiser's Reset toast says "Colors reset to the site default." when a default exists.
  - `admin.js` passes the reporting window to the windowed tabs only.
- **R11:** a skill name is required only once its row holds anything, so a blank row is dropped, not blocked.
- **R14:**
  - Opaque via `var(--glass-solid)`, which has light and dark values.
  - Covers `.hunter-select-menu`, `.hunter-section-menu`, the multi-select popover, and the Hunter page's account dropdown, `.nav-user-dropdown-container`, overridden in `hunter.css`.
  - Site chrome and modal backdrops are excluded.
  - `--surface-overlay` and `--control-error-border` are not defined anywhere. The error border uses `var(--control-error-border, var(--color-error))`.
- **R15:**
  - The Profile form validates itself (`data-validates="self"`), with its own alert.
  - Every other Hunter form is covered by `guardInvalidSubmits(document)`, a capture-phase submit listener installed in `hunter.js`. It blocks the submit and focuses the first invalid field before any form's own handler runs.
  - A number input with no `step` is checked against HTML's default step of 1.
- **R13:**
  - `hunter-automation.js` `AUTO_MODES` gains `autonomous`.
  - Its terms gain a line naming Autonomous as the one exception to "only what passes every check".
- **Bundle budgets (by `scripts/build.mjs`'s rule: round up to the next 2 KiB, then add 4 KiB):**
  - SPA JS 452.1 KiB, so the budget goes 442 to 458 KiB. Most of it is the admin-only Theme tab chunk.
  - Hunter JS 311.2 KiB, so the budget goes 302 to 316 KiB.
  - Both are recorded with dated comments.

### Security review fixes (2026-10-27)

- **High - Autonomous could be entered from another auto mode with no fresh terms and no step-up.**
  - `profile.update` treats entering `autonomous` from any other mode as an unlock. That requires the terms acknowledgement and spends a step-up.
  - `searches._check_mode_override` requires a step-up to move a search onto `autonomous`, even from another auto mode.
  - Tests: `test_entering_autonomous_from_another_auto_mode_is_its_own_unlock[auto_strong, auto_all]` and `test_a_search_moving_onto_autonomous_spends_a_step_up`.
- **Medium - a mode switch during a pass could send claims under a non-autonomous mode, unlogged.**
  - `auto_approve` re-runs `auto_approve_reason` on the refreshed profile before approving.
  - It logs `unconfirmed_claims` whenever the application carries any, whatever the mode.
  - Test: `test_leaving_autonomous_mid_pass_keeps_the_claim_brakes`.
- **Low - the claim-log `id` was unbounded.** It is now `str(...)[:64]`. Test: `test_the_claim_log_bounds_the_id`.
- **Low - `theme-bootstrap.js` let `url()`, `var()` and `env()` through, and accepted any custom property.**
  - Keys are allowlisted to the 13 that `getDerivedPalette` emits.
  - The only functions allowed are `hsl`, `hsla` and `radial-gradient`.
  - Test: `bootstrap refuses url() with no scheme and any key outside the palette`.

---

## 1. Architectural Impact & Component Overview
- [x] Frontend: SPA, admin and Hunter pages
- [x] Backend API: a new theme router, Hunter profile and autopilot
- [x] Database: `site_theme`, and the widened `apply_mode` checks
- [ ] CI/CD: unchanged

## 2. API Contract & Schemas
| Route | Guard | Request | Response |
| :--- | :--- | :--- | :--- |
| `GET /api/theme` | **Deliberately anonymous** (read-only, non-sensitive config) | none | 200 `SiteThemeOut` or `{"theme": null}`; `Cache-Control: public, max-age=300` |
| `PUT /api/admin/theme` | `require_admin` | `SiteThemeIn {mode: Literal["light","dark"] \| None, primary, secondary, accent: str matching ^#[0-9a-fA-F]{6}$}` | 200 `SiteThemeOut` |
| `DELETE /api/admin/theme` | `require_admin` | none | 204 |
| `PUT /api/hunter/profile` | unchanged (`require_superuser`) | `apply_mode` adds `"autonomous"`; `jobs_per_day_alerts` 0-50 | unchanged |

`SiteThemeOut = {mode, primary, secondary, accent, updated_at}`.

Errors: 401 (no token), 403 (not the admin) and 422 (validation), as usual.

## 3. Database Schema & Migration Plan
- **Revision:** one revision, `down_revision = "z9c0d1e2f3a4"`.
- **Upgrade:**
  1. Create `site_theme` (R5).
  2. Drop and recreate `ck_hunter_profiles_apply_mode` and `ck_hunter_searches_apply_mode` with `autonomous` added.
- **Downgrade:**
  1. `UPDATE` `autonomous` to `auto_strong` in both columns.
  2. Recreate the narrower checks.
  3. Drop `site_theme`.
- **Production:** backward compatible. The previous code never writes `autonomous` and ignores `site_theme`.

## 4. Frontend Implementation & DOM Contract
- **New modules:** `js/site-theme.js` and `js/admin-theme.js`, both vanilla ES modules.
- **Edited modules:** `theme-bootstrap.js` (external, run before paint), `theme.js`, `theme-customizer.js`, `admin.js` and `admin.html` (a new tab and panel, with no inline script).
- **Hunter edits:** `hunter-profile.js`, `hunter-api.js`, `hunter-labels.js`, `hunter-review.js` and `hunter.css`.
- **Text:** everything is set through `textContent`. Colours only reach `style.setProperty` after passing the hex regex.
- **localStorage keys:**
  - `rj_theme_default`: the new key;
  - `theme` and `rj_theme_palette`: the visitor's own choices, unchanged.

## 5. Security & Rate Limiting Review
- [x] There is a new anonymous read endpoint. It is listed in `docs/SECURITY.md` and `AGENTS.md`, and the general per-IP limit applies.
- [x] The admin writes use `require_admin`. They are tested for 401, 403 and 200.
- [x] The colours are strictly validated, on the server and the client, before they become CSS. No `innerHTML` is used.
- [x] Autonomous mode keeps the step-up, consent, pause and caps, and it logs every claim sent.
- [x] No inline script is edited, so the CSP hashes are unchanged.
- [x] `security-reviewer` is dispatched.

## 6. Verification & Test Plan
| R-ID | Proven by |
| :--- | :--- |
| R1 | profile step-up test; migration round-trip; `alembic check` (CI) |
| R2, R3 | autopilot unit and integration tests (`tests/backend/.../test_hunter_autopilot*.py`) |
| R4 | profile API test; `mail_sync` test |
| R5-R7 | new `tests/backend/integration/test_site_theme.py`; migration test |
| R8, R9 | new `frontend/tests/site-theme.test.js`; theme-bootstrap/theme tests |
| R10 | new `frontend/tests/admin-theme.test.js` |
| R11, R12, R15, R16 | `frontend/tests/hunter-profile*.test.js` and the `hunter-api` tests |
| R13 | the `hunter-profile`/`hunter-review` tests |
| R14 | Stylelint plus a CSS assertion test; `check_ui_standards.py` |
| R17 | `tests/backend/integration/test_auth.py` |
| R18 | `tests/backend/unit/test_hunter_pdf_extract.py` |
| R19, R20 | `check_docs.py` |
| R21 | all gates; the `security-reviewer` report |

## Delivery plan
1. **`backend-implementer`** (R1-R7):
   - Files:
     - `server/models/hunter/_base.py`;
     - `server/models/` (new site-theme model, registered in `server/models/__init__.py`);
     - `server/schemas/hunter.py`, plus a new or extended schema module for the theme;
     - `server/services/hunter/{leases,autopilot,profile,mail_sync}.py` as needed;
     - a new `server/routes/theme_routes.py`, wired in `server/main.py`;
     - the new Alembic revision.
   - Tests: under `tests/backend/`.
2. **`frontend-implementer` (site theme)** (R8-R10), in parallel with step 1. The contract is fixed in §2.
   - Files:
     - `frontend/js/site-theme.js` (new), `theme-bootstrap.js`, `theme.js`, `theme-customizer.js`;
     - `frontend/js/admin-theme.js` (new), `admin.js`, `admin.html`;
     - the admin page's stylesheet, as needed.
   - The SPA, Hunter and admin entry points that call `initTheme` also call `loadSiteTheme`.
   - Tests: the new tests under `frontend/tests/`.
   - Never edit an inline `<script>`.
3. **`frontend-implementer` (Hunter)** (R11-R16), in parallel with steps 1 and 2.
   - Files: `frontend/js/hunter/{hunter-profile,hunter-api,hunter-labels,hunter-review}.js`, `frontend/hunter.css`, and the Hunter tests.
   - Disjoint from step 2. If the Hunter entry point needs `loadSiteTheme`, step 2 owns that one line, in `hunter.js`.
4. **Orchestrator** (R17-R19, and the R14 rule amendment): `tests/backend/integration/test_auth.py`, `tests/backend/unit/test_hunter_pdf_extract.py`, `docs/design-system.md` row 618, `.claude/rules/design-system.md`.
5. **`docs-implementer`** (R20): `docs/{ADR,API,DATABASE,BACKEND,JAVASCRIPT,FRONTEND,SECURITY}.md`. The `AGENTS.md` row is the orchestrator's. **`readme-implementer`** if the layout or migration list in `README.md` changes. This step runs after steps 1-3.
6. **Orchestrator**: the gates and `check_docs.py --fix --show-tokens`, then `security-reviewer`, then `verify`.
