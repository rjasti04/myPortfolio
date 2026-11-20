# Technical Specification: Review Follow-ups (4 phases)

**Related Intent**: `.claude/intents/2026-11-19-review-followups.md`
**Target Audience**: Visitor / Work Sample / Owner (per phase, see intent)
Status: Approved 2026-11-19 — P1 64dd8ba, P2 a68a9e7, P3 ab7b430 committed; Phase 4 in progress

Each phase is a separate verification unit. The verifier checks the current phase's
R-IDs, plus every earlier phase's §6 gates, which must stay green.

---

## Requirements & Acceptance Criteria

### Phase 1 — Quick wins, lazy theme editor, critical-path budget
| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R1 | `frontend/sitemap.xml` arcade `image:title` reads "Six games in vanilla JavaScript" | `grep -c "Six games" frontend/sitemap.xml` = 1, and "Four games" = 0 |
| R2 | `persona.siteFacts` gains one fact naming the four Dev Tools (`/cron`, `/crypto`, `/json`, `/diff`) with one clause each, all client-side, and the Activity section's public app-activity view (visitors by city). The generated `ABOUT_THIS_SITE` is regenerated | `npm run check:resume` passes; new pytest `test_about_this_site_lists_the_dev_tools_and_public_activity` asserts all four paths and "city" appear in `ABOUT_THIS_SITE` |
| R3 | The limiter's sweep deletes an expired `_username_hits` bucket (PF2 already fixed; test only). `docs/review/routine/20261109.md` marks 20261109-PF2 Fixed | New pytest forces the sweep (patch `random.random` → 0) and asserts the key is gone; grep for the PF2 status row |
| R4 | Skills-carousel dots use roving tabindex: active dot `tabindex="0"`, the rest `-1`. ArrowLeft/ArrowRight wrap, Home/End jump, and each moves focus and selection. Every `goTo` keeps the tabindex in sync | New `frontend/tests/skills-carousel.test.js` (jsdom) |
| R5 | `docs/design-system.md`: each of Z-1, Z-2, BTN-1, A11Y-1, A11Y-2, MOD-1 whose fix is confirmed in the tree gets the house "**done 2026-11-19**: <evidence>" suffix in its Direction cell. An unconfirmed one stays open and is listed in the phase report | grep each ID row; the verifier spot-checks the cited evidence |
| R6 | New `frontend/js/theme-palette.js` owns every non-UI export now in `theme-customizer.js` (`DEFAULT_COLORS`, `randomPalette`, `getDerivedPalette`, `SITE_THEME_KEY`, `isHexColor`, `readSiteDefault`, `syncThemeColorMeta`, `reapplyCustomTheme`, `applyRandomTheme`, `THEME_LIBRARY_LIMIT`, `THEME_NAME_MAX`, `readThemeLibrary`, `saveTheme`, `deleteTheme`, `initHomeThemeShuffle`) and their private helpers. `theme-customizer.js` keeps only `initThemeCustomizer` and its UI helpers, imports from `theme-palette.js`, and re-exports those names so existing tests keep working. `theme.js`, `site-theme.js`, `admin-theme.js`, `admin-theme-library.js` and `main.js` import from `theme-palette.js` | `grep -n "theme-customizer.js" frontend/js/{theme,site-theme,admin-theme,admin-theme-library,main}.js` returns nothing except `main.js`'s dynamic `import()`; all existing theme tests pass unchanged |
| R7 | `main.js` no longer statically imports `theme-customizer.js`. It loads it through `loadThemeCustomizer()` (same memoised idiom as `loadChatModule`): a prefetch on `pointerenter`/`focus` of `#palette-toggle`, and a load on first `click`. A click that arrives before the module has loaded still ends with the panel open and populated: `initThemeCustomizer({ openNow: true })` runs the open-populate step once after binding | New jsdom test: dispatch a click on `#palette-toggle` with the module unloaded, await the load, assert the panel inputs hold the active palette; a second click goes through the bound handler only (no double init) |
| R8 | In built `dist/`, the SPA entry chunk plus its static-import closure contains no popover-only identifier (the `'theme-customizer-apply'` id string), and that string exists in a separate lazy chunk | New assertion in `scripts/tests/build.test.js` that reads the esbuild metafile closure |
| R9 | `build.mjs` adds a **critical-path** budget group (`CRITICAL_BUDGETS_KIB`) measured over the generated service-worker precache shell: every script and stylesheet a first load fetches eagerly (`main` and `auth-ui` entries plus their static-import closure, `app-logic.js`, `theme-bootstrap.js`, the two vendored libraries; `styles.css`, `auth-modal.css`, `fonts.css`). It is printed by `npm run build` and enforced next to the existing groups. Ceiling = measured value plus ≤2% headroom, with the measurement in a comment in the file's existing style. The existing totals are unchanged. *(Amended 2026-11-19 after Phase 1 verification: the first draft said "`main` entry plus its imports" only, which would miss a lazy module turning eager through `auth-ui.js`, the regression this budget exists to catch.)* | `scripts/tests/build.test.js`: the critical group exists and holds; a breach of it alone fails the build |

### Phase 2 — Client-error triage
| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R10 | `GET /admin/analytics/errors` with the `/overview` window parameters (`_window` / `_resolve_window`), guard `STAFF` (`require_superuser`). It groups `event_type='client_error'` rows in the window by (`name`, `message`, `path`) from `event_data` and returns ≤50 groups sorted by count desc, then `last_seen` desc: `{name, message, path, count, sessions (distinct session_id), last_seen, stack_head (from the newest row)}` plus `total`. Server-side caps: name 100, message 300, path 256, stack_head 1000 chars | pytest: anon → 401; plain user → 403; superuser → 200 with the correct grouping, counts, distinct sessions, ordering and window exclusion; non-error events excluded; over-long fields truncated |
| R11 | `/admin` Overview shows a "Client errors" card: the top groups as rows (message, name · path, count, sessions, relative last-seen) with a `<details>` revealing `stack_head` in `<pre>`, an empty state, and an error state, following the other Overview cards' idiom. All strings go through `textContent`. **Staff only:** `admin-overview.js` also renders the public App activity view (`app-activity.js` passes its own `panels`, the `/analytics/app` twins), so the card is driven by an `errors` entry added to the admin `PANELS` list only and renders only when that panel is present. No `/analytics/app/errors` twin exists, and the public view neither fetches nor draws it *(amended 2026-11-19 before Phase 2 dispatch)* | `frontend/tests/admin-overview.test.js` new cases: renders groups; an `<img onerror>` payload in `message` stays text (no element created); empty state; `createOverview` with the public panel list makes no `/errors` request and draws no card |

### Phase 3 — Durable contact inbox
| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R12 | New model `ContactMessage` (`server/models/contact_message.py`, table `contact_messages`): `id` UUID pk, `name` String(100), `email` String(320), `message` Text, `status` String(16) NOT NULL (`pending`/`sent`/`failed`), `created_at` tz NOT NULL server_default now(), `delivered_at` tz NULL, `archived_at` tz NULL; index on `created_at`. Alembic revision with `down_revision = "e1f2a3b4c5d6"` | `alembic check` clean; upgrade → downgrade -1 → upgrade succeeds; single head |
| R13 | `POST /contact`: after the honeypot check, insert a `pending` row and commit, then send. On success set `sent` + `delivered_at`; on failure set `failed`. Response contract unchanged (200 / 502). Honeypot submissions write no row. A DB error on insert is logged (`contact_persist_failed`, no PII) and the email is still attempted | pytest: success → one `sent` row; SMTP failure → `failed` row + 502; honeypot → zero rows; DB insert raising → email still sent, 200 |
| R14 | `GET /admin/contact?include_archived=false&limit=50&offset=0` → `{items[], total}` newest first; `PATCH /admin/contact/{id}` `{archived: bool}` → updated item; `DELETE /admin/contact/{id}` → 204. All `require_admin`; unknown id → 404 | pytest: anon 401, superuser 403, admin 200/204; archive hides from the default list; delete removes the row |
| R15 | `run_contact_retention()` deletes rows older than `CONTACT_RETENTION_DAYS = 365`, at start and then daily, started from the lifespan like `run_account_purger`; a failed run is logged and retried | pytest of `purge_old_contact_messages(session, now)`: a 366-day-old row deleted, a 364-day-old row kept |
| R16 | `/admin` gains an admin-only **Inbox** tab (`ADMIN_ONLY_TABS`, markup in `admin.html`, module `admin-inbox.js`): list (name, email, date, status badge), expandable message, a `mailto:` reply link (`encodeURIComponent`), archive/unarchive, and delete through the existing confirm dialog. `textContent` only | New `frontend/tests/admin-inbox.test.js`: renders, a script payload stays text, archive calls PATCH, delete confirms then DELETEs; a superuser does not see the tab |
| R17 | `frontend/privacy.html` states that contact submissions are stored, readable by the site owner only, and deleted after 365 days | grep |

### Phase 4 — 2FA recovery codes
| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R18 | New model `UserRecoveryCode` (`user_recovery_codes`): `id` UUID pk, `user_id` FK `users.id` ON DELETE CASCADE (indexed), `code_hash` String(64) NOT NULL, `used_at` tz NULL, `created_at` tz NOT NULL. Alembic revision on the P3 head | `alembic check`; up/down/up |
| R19 | Codes: 10 per set, each 10 chars from the Crockford base32 lowercase alphabet (`secrets`), displayed `xxxxx-xxxxx`. Input is normalised by stripping whitespace and `-`, lowercasing, and mapping `o→0`, `i/l→1`. Stored as `hmac_sha256(key, normalised)` hex, with `key = HMAC(JWT_SECRET, b"2fa-recovery-codes-v1")`. The plaintext never touches the DB or logs | pytest: stored hashes ≠ codes; no code substring in captured logs; normalisation cases |
| R20 | `POST /auth/2fa/enable` success response adds `recovery_codes: list[str]` (10 codes), generated in the same commit that sets `is_totp_enabled` | pytest |
| R21 | `Verify2FARequest.code` and `Disable2FARequest.code` accept either `^\d{6}$` or a recovery code (≤16 chars raw that normalises to 10 alphabet chars); anything else → 422. A 6-digit code goes through `consume_totp`; a recovery code goes through `consume_recovery_code`, a conditional UPDATE `SET used_at=now WHERE user_id=… AND code_hash=… AND used_at IS NULL` that succeeds only if rowcount == 1. Both paths share `reserve_attempt` / `record_failure` on `CODE_TALLY` | pytest: a recovery code signs in once; reuse → 400 and the tally is incremented; a wrong code counts toward lockout; a locked account rejects even a valid recovery code; a malformed code → 422; existing TOTP tests unchanged |
| R22 | A successful recovery-code use queues `send_recovery_code_used_notification(email, user_id, remaining)` (new, in `notification_service.py`, same pattern as `send_2fa_change_notification`) | pytest asserts the background task is queued with the correct `remaining` |
| R23 | `disable_2fa` deletes the user's recovery codes in the same commit | pytest |
| R24 | `POST /auth/2fa/recovery-codes` (`get_current_user`), body `{current_password, code (6-digit TOTP only)}`, re-authenticates the same way as disable (password check + tally + `consume_totp`), replaces the set, and returns `{recovery_codes}`. 400 if 2FA is off. Path added to `AUTH_RATE_LIMITED_PATHS` | pytest: anon 401; wrong password 400; old codes rejected after regeneration; new codes work |
| R25 | Frontend: after enabling, the setup panel shows the 10 codes once, with Copy, Download `.txt` (Blob, no network) and an "I've saved these" button that dismisses them. The verify and disable code inputs accept a recovery code (label "6-digit code or recovery code", `maxlength="11"`, `autocomplete="one-time-code"` kept, client-side validation matching R21). The account security area gains "Regenerate recovery codes" (password + TOTP form → shows the new set the same way) | New `frontend/tests/auth-recovery-codes.test.js`: codes rendered via `textContent` and hidden after dismissal; a recovery-format value passes the verify form's client check |
| R26 | Docs: `docs/SECURITY.md` drops the "No 2FA recovery codes" limitation, describes the scheme, and notes that rotating `JWT_SECRET` voids codes; `docs/API.md` covers the new/changed endpoints across P2–P4; `docs/DATABASE.md` covers both tables; `docs/CONFIGURATION.md` notes the `JWT_SECRET` coupling | grep; `check_docs.py` passes |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Frontend SPA: `js/theme-palette.js` (new), `js/theme-customizer.js`, `js/main.js`, `js/theme.js`, `js/site-theme.js`, `js/admin-theme.js`, `js/admin-theme-library.js`, `js/skills-carousel.js`, `js/admin-overview.js`, `js/admin-inbox.js` (new), `js/admin.js`, `admin.html`, `js/auth.js`, `js/auth-ui.js`, `index.html` (markup only), `sitemap.xml`, `privacy.html`, CSS for the new cards/panels
  - [x] Backend API: `routes/analytics_routes.py`, `routes/contact_routes.py`, new `routes/admin_contact_routes.py`, `routes/auth_routes.py`, `services/auth_service.py`, new `services/recovery_codes.py`, new `services/contact_service.py`, `services/notification_service.py`, `schemas/{analytics?,contact,auth}.py`, `middlewares/rate_limit.py` (path set only), `main.py` (router + retention task)
  - [x] Database: `models/contact_message.py`, `models/recovery_code.py`, two Alembic revisions
  - [ ] CI/CD & Deploy: none
- Content: `content/resume.json` → `scripts/generate_resume.py` → `server/config/resume_context.py`

## 2. API Contract & Schemas
| Route | Guard | Request | Response | Errors |
| :--- | :--- | :--- | :--- | :--- |
| `GET /admin/analytics/errors` | `require_superuser` (STAFF) | the `/overview` window: `days` via `_window`, or `start_date`/`end_date` via `_resolve_window` | `ClientErrorReport{total:int, groups: list[ClientErrorGroup{name,message,path,count,sessions,last_seen:datetime,stack_head}]}` | 401, 403, 422 |
| `POST /contact` | anonymous (unchanged) | unchanged | unchanged | unchanged |
| `GET /admin/contact` | `require_admin` | `include_archived:bool=False, limit:int[1..100]=50, offset:int≥0` | `ContactMessageList{total, items: list[ContactMessageOut{id,name,email,message,status,created_at,delivered_at,archived_at}]}` | 401, 403 |
| `PATCH /admin/contact/{id}` | `require_admin` | `{archived: bool}` | `ContactMessageOut` | 401, 403, 404, 422 |
| `DELETE /admin/contact/{id}` | `require_admin` | none | 204 | 401, 403, 404 |
| `POST /auth/2fa/enable` | `get_current_user` (unchanged) | unchanged | `{message, recovery_codes: list[str]}` | unchanged |
| `POST /auth/2fa/verify` | anonymous pre-auth (unchanged) | `code`: TOTP or recovery | unchanged | + 422 on bad format |
| `POST /auth/2fa/disable` | `get_current_user` (unchanged) | `code`: TOTP or recovery | unchanged | + 422 |
| `POST /auth/2fa/recovery-codes` | `get_current_user`, auth rate-limited | `{current_password, code: ^\d{6}$}` | `{recovery_codes: list[str]}` | 400, 401, 422, 429 |

The error aggregate extracts JSON fields portably through SQLAlchemy's `event_data["name"].as_string()` (works on PostgreSQL JSONB and on SQLite JSON). If grouping on those expressions misbehaves on either dialect, fall back to Python aggregation over the newest ≤5,000 matching rows in the window, and say so in the code comment.

## 3. Database Schema & Migration Plan
- **P3**: `contact_messages` as in R12, in revision `<rev>_contact_messages.py`, `down_revision = "e1f2a3b4c5d6"`.
- **P4**: `user_recovery_codes` as in R18, in revision `<rev>_user_recovery_codes.py`, `down_revision` = the P3 revision.
- Both migrations are purely additive and backward-compatible with the previous code (old code ignores the new tables), so a production code rollback is safe without a downgrade. `downgrade()` drops the table and its index. Owned by `backend-implementer` under the `alembic-guard` skill.

## 4. Frontend Implementation & DOM Contract
- New modules follow the `admin-*.js` idiom (`el()` helpers from `admin-ui.js`, `textContent` only, no `innerHTML` for data).
- `loadThemeCustomizer()` follows `loadChatModule()`: memoised promise, and a `STALE_BUILD_EVENT` dispatch on chunk-load failure, as the existing lazy loaders do.
- Carousel: keyboard handler on the dots container; no new CSS beyond `:focus-visible` if it is missing.
- Recovery-code display: `<ol>` of `<code>` items, Download builds a `Blob` and a temporary object-URL `<a download>` (allowed by the current CSP: no network, `blob:` navigation only for download). The implementer confirms the CSP does not block the `blob:` download; if it does, Copy is the only path and this is reported as a spec gap.
- `index.html`: markup edits only, no inline `<script>` edits. `check_csp_hashes.py` still runs.

## 5. Security & Rate Limiting Review
- [x] Rate limits: `/auth/2fa/recovery-codes` is added to `AUTH_RATE_LIMITED_PATHS`. Recovery codes share `CODE_TALLY` lockout with TOTP. Admin routes go through the global limiter.
- [x] No secrets logged or returned: recovery-code plaintext appears only in the enable/regenerate response bodies. Contact PII is never logged (only id/status). Error aggregate fields are capped.
- [x] Inline scripts: none edited; the CSP-hash check runs every phase.
- [x] Guard tiers named per route (§2). P3 = `require_admin`; P2 = STAFF; P4 = `get_current_user` / pre-auth.
- [x] `security-reviewer` runs on P1 (limiter test only: skip), P2 (user-controlled output), P3 (PII, new admin routes, anonymous write path) and P4 (auth).
- [x] Run the `docs/SECURITY.md` pre-merge checklist for P3 and P4.

## 6. Verification & Test Plan
| R-ID | Proof |
| :--- | :--- |
| R1 | grep `frontend/sitemap.xml` |
| R2 | `npm run check:resume`; `tests/backend/unit/test_resume_context.py::test_about_this_site_lists_the_dev_tools_and_public_activity` |
| R3 | `tests/backend/unit/test_security_wiring.py::test_the_sweep_deletes_expired_username_check_buckets`; grep audit row |
| R4 | `frontend/tests/skills-carousel.test.js` |
| R5 | grep `docs/design-system.md` IDs + verifier evidence spot-check |
| R6 | grep imports; existing `frontend/tests/theme-*.test.js` pass |
| R7 | `frontend/tests/theme-customizer-lazy.test.js` (also covers the eager `watchContrastPreference` boot added on performance review) |
| R8, R9 | `scripts/tests/build.test.js` (run by `npm test`) |
| R10 | `tests/backend/test_admin_errors.py` |
| R11 | `frontend/tests/admin-overview.test.js` |
| R12, R18 | `alembic check`; up/down/up (CI chain) |
| R13, R15 | `tests/backend/test_contact*.py` |
| R14 | `tests/backend/test_admin_contact.py` |
| R16 | `frontend/tests/admin-inbox.test.js` |
| R17, R26 | grep; `python3 scripts/check_docs.py` |
| R19–R24 | `tests/backend/test_recovery_codes.py` |
| R25 | `frontend/tests/auth-recovery-codes.test.js` |

Gates every phase: `npm run lint`, `npm test`, `ruff check server tests`, `PYTHONPATH=. pytest`, `python3 scripts/check_csp_hashes.py`, `python3 scripts/check_docs.py --fix --show-tokens`, `npm run check:resume`; P3/P4 add `alembic check`.

## Delivery plan
Phases run in order. Within a phase, the steps listed as parallel touch disjoint files.

**Phase 1**
1. Orchestrator: R1 (`sitemap.xml`), R2 (`content/resume.json` → `python3 scripts/generate_resume.py` → `server/config/resume_context.py` + new backend test), R3 (limiter test, audit row), R5 (`docs/design-system.md`, after checking each fix in the tree).
2. `frontend-implementer` (parallel with 1): R4, R6, R7: `skills-carousel.js`, `theme-palette.js`, `theme-customizer.js`, `main.js`, `theme.js`, `site-theme.js`, `admin-theme.js`, `admin-theme-library.js`, new tests.
3. Orchestrator after 2: R8, R9: `scripts/build.mjs`, `scripts/tests/build.test.js`; measure and set the critical ceilings.
4. `performance-reviewer` (bundle change) → gates → `verify` → commit.

**Phase 2**
5. `backend-implementer`: R10 (`analytics_routes.py`, schema, `tests/backend/test_admin_errors.py`).
6. `frontend-implementer` (parallel with 5; interface fixed in §2): R11 (`admin-overview.js`, its CSS, test).
7. `docs-implementer`: `docs/API.md` for R10. `security-reviewer` → gates → `verify` → commit.

**Phase 3**
8. `backend-implementer`: R12–R15 (model, migration, `contact_service.py`, `contact_routes.py`, `admin_contact_routes.py`, `main.py`, tests).
9. `frontend-implementer` (parallel with 8): R16, R17 (`admin.html`, `admin.js`, `admin-inbox.js`, CSS, `privacy.html`, test).
10. `docs-implementer` (`docs/API.md`, `docs/DATABASE.md`); `readme-implementer` (new migration, module). `security-reviewer` → gates → `verify` → commit.

**Phase 4**
11. `backend-implementer`: R18–R24 (model, migration, `recovery_codes.py`, `auth_service.py`, `auth_routes.py`, `schemas/auth.py`, `notification_service.py`, `rate_limit.py` path set, tests).
12. `frontend-implementer` (parallel with 11): R25 (`auth.js`, `auth-ui.js`, `index.html` markup, CSS, test).
13. `docs-implementer`: R26; `readme-implementer`. `security-reviewer` + the `docs/SECURITY.md` pre-merge checklist → gates → `verify` → commit.

## Plan review (§4 checklist)
- [x] Every intent problem (1–9) maps to R-IDs: 1→R2, 2→R1, 3→R6–R8, 4→R9, 5→R4, 6→R5, 7→R10–R11, 8→R12–R17, 9→R18–R26.
- [x] No R-ID contradicts a non-goal or an ADR (`/contact` stays anonymous; no third-party origin; no prompt-structure change).
- [x] Every R-ID has a §6 proof.
- [x] Every touched file appears in a step; parallel steps share no file (CSS: frontend-only steps; `docs/API.md` only in docs steps).
- [x] Every new or changed endpoint names its guard (§2).
- [x] Both model changes have a migration step plus a `docs/DATABASE.md` update.
- [x] `index.html`: markup only; the CSP-hash gate still runs.
