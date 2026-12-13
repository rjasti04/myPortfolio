# Technical Specification: Superuser access as explicit, per-area permissions

**Date**: 2026-12-12
**Status**: Approved
**Related Intent**: `.claude/intents/2026-12-12-superuser-permissions.md`
**Target Audience**: Owner, Work Sample

---

## Requirements & Acceptance Criteria
Each R-ID is one observable outcome with a deterministic check. "Single-permission
superuser *P*" means a verified, active superuser whose only permission is *P*.

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R1 | `server/auth/permissions.py` defines `Permission` (`StrEnum`) with exactly `owner_analytics`, `client_errors`, `visitor_ips`, `hunter`, `quant`, in that canonical order, plus the map from each value to its `users` column | Unit test asserts the values, their order and the column map |
| R2 | `has_permission(user, p)`: the admin holds all five; a superuser holds exactly the permissions whose column is true; a user holds none; with `ADMIN_EMAIL` empty nobody holds any, and the columns are left as they are. `permissions_of(user)` returns the held set in canonical order | Parametrized unit test over role × permission × kill switch, plus a check that `permissions_of` agrees with `has_permission` |
| R3 | The database rejects a superuser with no permission and a non-superuser with one (CHECK `ck_users_superuser_permissions`) | Integration test: both violating writes raise `IntegrityError` |
| R4 | New revision on `d6e7f8a9b0c1`. It adds five `NOT NULL` boolean columns (`server_default false()`). For every user with `superuser_granted_at` set it writes one `audit_events` row (`admin_superuser_revoked`, actor NULL, subject the user, `details` `{"previous_role":"superuser","new_role":"user","reason":"permissions_migration"}`) and clears the grant. Then it adds the CHECK. `downgrade` drops the CHECK and the columns. The data step is a module-level function | `alembic heads` = 1; `alembic check` clean in CI; unit test runs the data step on SQLite (as `test_narrative_anchor_cleanup.py` does) and asserts cleared grants plus one audit row each, with non-superusers untouched |
| R5 | `require_permission(p)` returns 401 without a valid token. It returns 403 `{"detail":"Not permitted."}` for a user, a superuser lacking *p*, and everyone under the kill switch. It passes the admin and a superuser holding *p*. `require_superuser` no longer exists in `server/` | Unit tests; `grep -rn "require_superuser" server --include=*.py` returns nothing |
| R6 | `/admin/analytics/{overview,funnel,locations,llm}` require `owner_analytics`, `/admin/analytics/errors` requires `client_errors`, `/admin/analytics/ip-activity` requires `visitor_ips`. Every other `/admin` route stays `require_admin` | `test_admin_management.py` matrix built from every `/admin` route in OpenAPI × {anonymous 401, user 403, admin 2xx, each single-permission superuser: 2xx iff the route maps to that permission, else 403} |
| R7 | Every `/hunter` route requires `hunter`; `require_step_up`'s default gate is `require_permission(Permission.HUNTER)` | `test_hunter_access.py` matrix from OpenAPI: a superuser holding the four other permissions gets 403 on every route; a single-permission superuser `hunter` never gets 403 |
| R8 | Hunter background work and the broker act only for accounts where `has_permission(user, HUNTER)`: discovery, mail sync (both checks), enrichment, employer match, broker, mail connect (both checks) | `grep -rn "resolve_role" server/services/hunter` returns nothing; per-module tests show a superuser without `hunter` is skipped or refused |
| R9 | `/quant` takes router-level `quant_enabled` then `require_permission(QUANT)`. These keep route-level `require_admin`: `POST /step-up`, `POST /deployments/{id}/activate` (via its `require_step_up(..., gate=require_admin)`), `POST …/pause`, `POST …/stop`, `PUT …/limits`, `PUT …/risk`, `PUT /limits`, `PUT /portfolio-limits`, `PUT /budgets`, `POST /kill-switch`, `POST /alerts/{id}/ack`. Resuming is a trading control too: `POST …/shadow` on a `paused` deployment answers 403 `"Not permitted."` to anyone but the admin, leaving the pause record intact, and research mode draws no Shadow button on a paused deployment (security review, 2026-12-13) | `test_quant_routes.py` matrices from OpenAPI, plus `test_a_research_superuser_cannot_resume_a_paused_deployment`, `test_a_research_superuser_may_start_shadow_from_research`; `quant-page.test.js` "offers no shadow on a paused deployment"; single-permission superuser `quant` gets 403 on exactly that set and never on the others; a superuser with the other four gets 403 everywhere; `QUANT_ENABLED` off gives 404 to every caller before auth |
| R10 | `GET /admin/users` items carry `permissions` (canonical order: the admin all five, a user `[]`). The new `permission` query filter returns accounts holding it, the admin included; an unknown value gives 422 | Integration tests |
| R11 | `PUT /admin/users/{id}/permissions` `{ "permissions": [...] }` (`require_admin`). Unknown or duplicate value → 422; unknown id → 404; target is the configured admin → 409; a non-empty set for an unverified, inactive or deleted account → 409 (today's messages); an empty set is always allowed for a non-admin. Unchanged set → `changed:false`, no audit row. None→some sets `superuser_granted_at` and audits `admin_superuser_granted`; some→other some keeps `superuser_granted_at` and audits `admin_superuser_permissions_changed`; some→none clears it and audits `admin_superuser_revoked`. Every audit row records actor, subject, IP, user agent and `details` `{previous_role,new_role,previous_permissions,new_permissions}`, in the same transaction. Response `{user_id, role, superuser_granted_at, permissions, changed}` | Integration tests, one per branch |
| R12 | After the PUT commits, removing `hunter` runs `lifecycle.on_account_inactive` and adding it runs `lifecycle.on_account_active`. Any other change runs neither. `on_account_active` re-reads the live row and lifts nothing unless the account still holds Hunter, so a grant hook running after a later removal's cannot unpause it (security review, 2026-12-13) | Integration test with a Hunter profile: pause set and lifted; untouched when only `quant` changes; `test_a_late_grant_hook_does_not_unpause_an_account_without_hunter` |
| R13 | `PATCH /admin/users/{id}/superuser` is gone | Test asserts the path is absent from OpenAPI |
| R14 | `GET /auth/me` (every `UserResponse`) carries `permissions` (= `permissions_of`; `[]` under the kill switch). The login response carries no user object, so it is unchanged (implementation note, 2026-12-13) | Integration tests |
| R15 | Account deletion clears `superuser_granted_at` and all five columns in one write; its audit row adds `previous_permissions` | Integration test (the CHECK also fails the write if a column is missed) |
| R16 | `python -m server.services.hunter.lifecycle reconcile [--dry-run]` exits non-zero (3) without acting when `ADMIN_EMAIL` is empty. Otherwise it runs `on_account_inactive` for every account whose address is not `ADMIN_EMAIL` (verified or not - stricter than the role, so a run can never touch the owner) whose stored columns lack `hunter` and that still has an unpaused Hunter profile, a `scheduled` application or a mail connection. It prints one line per account (id only) and a total; `--dry-run` acts on nothing; a second run finds nobody | Unit/integration test of the reconcile function and the CLI exit codes |
| R17 | Users tab table columns: Account, Role, Access, Status, 2FA, Last sign-in. Access shows one icon chip per held permission, each with an accessible name ("All access" for the admin, "None" for a user). Filters: search, role, status and a new Permission combobox (`selectField`) that adds `permission=` to the request | `frontend/tests/admin-users.test.js` |
| R18 | Each row's account cell is a button (`aria-controls`, `aria-expanded`) that opens a side panel: heading (name / e-mail), details (role, status, superuser since, 2FA, signed-in devices, joined, last sign-in), and an "Access" fieldset with five `input[type=checkbox][role=switch]`, each labelled with the permission name and a one-line description of what it exposes. Opening moves focus into the panel; Escape or Close returns focus to the opener. At ≤ 1024 px the panel is a full-screen sheet | `admin-users.test.js` (DOM, focus, Escape) |
| R19 | Panel states. Admin: all on, disabled, "Set by ADMIN_EMAIL". Unverified, inactive or deleted non-superuser: all disabled with the reason. Otherwise editable. Save is disabled until the set differs from the saved one, and is labelled "Make superuser" (user → some), "Revoke superuser" (some → none, destructive) or "Save access". Every save asks `confirmAction` with the added and removed permissions (Visitor IP activity named as exposing full IP addresses). The PUT body is the selection in canonical order. 401/403 → the tab's denied state; another failure → error toast with the server's `detail`, keeping the edits; success → toast, list refreshed, panel showing the saved state | `admin-users.test.js` (fetch stub asserts method, URL, body) |
| R20 | Closing the panel with unsaved changes asks to discard them. Cancelling keeps the panel and the edits | `admin-users.test.js` |
| R21 | `/admin` for a superuser shows Overview iff `owner_analytics` or `client_errors`, Visitors iff `visitor_ips`, and never an admin-only tab. Overview requests the four aggregate panels only with `owner_analytics` and the errors panel only with `client_errors`; no request is made for a panel the account lacks. With none of the three, a "Nothing on this page for your account" state links to Hunter / Quant as held. The Hunter link appears iff `hunter`, the Quant link iff `quant` | `admin.test.js`, `admin-overview.test.js` |
| R22 | `/hunter.html` admits the admin and a superuser holding `hunter`; everyone else gets the denied state; the Quant link appears iff `quant` | `hunter-gate.test.js` |
| R23 | SPA account menu: Admin iff the role is admin or the account holds one of `owner_analytics` / `client_errors` / `visitor_ips`; Hunter iff `hunter`; Quant iff `quant` | `auth-nav-session.test.js` |
| R24 | `/quant.html` admits the admin and a superuser holding `quant`. For that superuser the page shows a "Research access" notice, renders no Activate, Pause, Stop, kill-switch, limit, risk or budget edit control and no alert Acknowledge, and never opens step-up. The admin's page is unchanged | `quant-page.test.js` |
| R25 | New styles use tokens only, keep 44 px targets and pass the design gates. The desktop panel is a Tier A card; the phone sheet follows the Tier B scrim/sheet split | `npm run lint`, `python3 scripts/check_ui_standards.py`, `liquid-glass.test.js` |
| R26 | ADR-037 recorded (status table and section). ADR-026 and ADR-035 marked "amended by ADR-037" | `check_docs.py`; verifier reads `docs/ADR.md` |
| R27 | Docs describe the new model where the old one was stated: `SECURITY.md` (Owner analytics, Hunter access, Quant admin API, checklist), `API.md`, `DATABASE.md`, `BACKEND.md`, `JAVASCRIPT.md`, `QUANT.md`, `OPERATIONS.md` (the post-deploy `reconcile` step), `/privacy`, `AGENTS.md`, `.claude/rules/database.md` | `check_docs.py`, `check_agent_config.py`, `test_privacy_note.py`; `grep -rn "require_superuser" docs AGENTS.md` only in history/ADR text |
| R28 | All layer gates pass on the final tree | Commands in §6 |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Frontend SPA (`frontend/js/admin*.js`, `frontend/js/hunter/hunter.js`, `frontend/js/quant/*`, `frontend/js/auth-ui.js`, `frontend/admin.css`, `frontend/privacy.html`)
  - [x] Backend API (`server/auth/`, `server/routes/`, `server/services/`, `server/schemas/`)
  - [x] Database Schema (`server/models/user.py`, `server/alembic/versions/`)
  - [ ] Hunter worker (`server/hunter_worker/`) or extension: untouched
  - [ ] CI/CD & Deploy
  - [x] Docs & README (`docs/`; `README.md` only if the API/migration listing names the old route)
  - [x] Agent config (`AGENTS.md`, `.claude/rules/database.md`)
- **Components**:
  - `server/auth/permissions.py` (new): `Permission`, `PERMISSION_COLUMNS`, `ADMIN_PAGE_PERMISSIONS = {owner_analytics, client_errors, visitor_ips}`.
  - `server/auth/dependencies.py`: `resolve_role` unchanged; new `has_permission`, `permissions_of`, `require_permission(p)` (one cached dependency per permission, so router-level and route-level uses share identity); `role_condition` unchanged; new `permission_condition(p)` (SQL mirror, admin included). `require_superuser` deleted.
  - `server/routes/analytics_routes.py`: `STAFF` replaced by three per-permission dependency lists.
  - `server/routes/hunter_*.py` (11 routers): `require_superuser` → `require_permission(Permission.HUNTER)`.
  - `server/services/hunter/{step_up,discovery,mail_sync,enrichment,employer_match,broker,mail_connect}.py`: staff checks → `has_permission(..., HUNTER)`; `discovery.STAFF_ROLES` removed.
  - `server/services/hunter/lifecycle.py`: `reconcile(db, dry_run)` plus a `__main__` CLI.
  - `server/routes/quant_routes.py`: router gate `require_permission(QUANT)`; admin-only routes listed in R9 keep `Depends(require_admin)`.
  - `server/routes/admin_routes.py`, `server/schemas/admin.py`: list `permissions` + filter; `PUT …/permissions`; `PATCH …/superuser` removed.
  - `server/routes/auth_routes.py`, `server/schemas/auth.py`: `permissions` on `UserResponse`.
  - `server/services/auth_service.py`: deletion clears the columns.

---

## 2. API Contract & Schemas
- **Route**: `PUT /api/admin/users/{user_id}/permissions`
- **Authentication / guard tier**: `require_admin`
- **Request Model**:
  ```python
  class PermissionsUpdate(BaseModel):
      model_config = ConfigDict(extra="forbid")
      permissions: list[Permission] = Field(max_length=5)  # duplicates -> 422 (validator)
  ```
- **Response Model**:
  ```python
  class PermissionsUpdateResponse(BaseModel):
      user_id: UUID
      role: Role
      superuser_granted_at: datetime | None
      permissions: list[Permission]   # canonical order
      changed: bool
  ```
- **Changed**: `GET /api/admin/users`: `AdminUserItem.permissions: list[Permission]`; query `permission: Permission | None`. `GET /api/auth/me` (every `UserResponse`): `permissions: list[str] = []`.
- **Removed**: `PATCH /api/admin/users/{user_id}/superuser`.
- **Guard changes** (R6, R7, R9): `/admin/analytics/*` per permission; `/hunter/*` → `hunter`; `/quant/*` → `quant` with the admin-only set.
- **Error Responses**:
  - `401 Unauthorized`: missing or invalid token
  - `403 Forbidden`: `{"detail":"Not permitted."}`, whichever permission is missing
  - `404 Not Found`: unknown user id; every `/quant` route while `QUANT_ENABLED` is off
  - `409 Conflict`: configured admin as target; grant to an unverified, inactive or deleted account
  - `422 Unprocessable Entity`: unknown or duplicate permission, extra field
  - `429 Too Many Requests`: the existing general per-IP budget (no new limit)

---

## 3. Database Schema & Migration Plan
- **Model Modifications**:
  - Table: `users` in `server/models/user.py` (schema `public`).
  - Columns: `perm_owner_analytics`, `perm_client_errors`, `perm_visitor_ips`, `perm_hunter`, `perm_quant`: `Boolean, nullable=False, default=False, server_default=sa.false()`.
  - Constraint: `CheckConstraint("(superuser_granted_at IS NULL AND NOT (perm_owner_analytics OR perm_client_errors OR perm_visitor_ips OR perm_hunter OR perm_quant)) OR (superuser_granted_at IS NOT NULL AND (perm_owner_analytics OR perm_client_errors OR perm_visitor_ips OR perm_hunter OR perm_quant))", name="ck_users_superuser_permissions")`.
- **Migration Strategy** (`alembic-guard`):
  - One hand-checked revision, `down_revision = "d6e7f8a9b0c1"`: add the columns → `clear_superuser_grants(bind)` (audit rows + clear) → `create_check_constraint` (batch mode under SQLite).
  - Single head: `alembic heads` shows exactly one revision afterwards.
  - Reversibility: `upgrade head -> downgrade -1 -> upgrade head` in CI. Downgrade drops the constraint and the columns; cleared grants are not restored (intent §8).
  - Production rollback: the old code reads `superuser_granted_at` (NULL for every migrated account) and ignores the new columns, so it reads safely without a downgrade; its grant route fails on the CHECK (closed: an error, never a privilege) until the code rolls forward.
  - The `hunter_worker` and `quant_worker` roles get no new grant; `public.users` stays outside both.
  - Docs: `docs/DATABASE.md` and `.claude/rules/database.md` in the same change.

---

## 4. Frontend Implementation & DOM Contract
- **Module Structure**:
  - `frontend/js/permissions.js` (new, tiny): the five keys in canonical order, labels, descriptions and Font Awesome glyphs (already in the subset, or added to the subset build), plus `holds(user, key)` and `holdsAny(user, keys)`. One source for `admin*.js`, `hunter/hunter.js`, `quant/main.js` and `auth-ui.js`.
  - `frontend/js/admin-users.js`: table + drawer per R17–R20, built from `admin-ui.js` factories (`card`, `dataTable`, `badge`, `selectField`, `btn`, `el`, `icon`), with `confirmAction` for every save and discard.
  - `frontend/js/admin.js`, `admin-overview.js`, `admin-visitors.js`: tab and panel gating per R21.
  - `frontend/js/hunter/hunter.js`: gate per R22.
  - `frontend/js/quant/main.js` + the modules rendering trading controls (`deployments.js`, `overview.js`, `limits.js`, `alerts.js`, `paper.js` as found): a research flag per R24.
  - `frontend/js/auth-ui.js`: menu per R23 (navigate with the `grep -nE` map; never read it end-to-end).
- **State Management**: module-scoped state in `createUsers` (selected user, saved set, draft set).
- **DOM Sanitization**: every server string is set with `textContent` (`el()`); no `innerHTML` with data. `auth-ui.js`'s menu template interpolates only constants.
- **Styling**: `frontend/admin.css`: `.admin-users-layout` (table + aside grid ≥ 1025 px), `.admin-drawer` (Tier A card; ≤ 1024 px a fixed full-screen sheet with a scrim that owns the blur), `.admin-switch` (checkbox styled as a switch, 44 px target, `--focus-ring`, forced-colors safe), `.admin-perm-chip`. Tokens only; `body.dark-theme` values where a new colour is needed.
- **Accessibility**: switches are native checkboxes with `role="switch"` and labels; the drawer is `role="dialog"`, labelled by its heading, `aria-modal="true"` only in sheet mode; Escape closes it; focus returns to the opener; chips have text names; the table keeps its caption.

---

## 5. Security & Rate Limiting Review
- [x] Rate limits: no new limit. The PUT is admin-only, on the existing general budget.
- [x] No secrets logged or returned. The list keeps its explicit allowlist, and `permissions` adds no sensitive field.
- [x] No inline script in `index.html` changes, so the CSP hashes are unaffected (`check_csp_hashes.py` still runs).
- [x] `security-reviewer` scheduled: this change alters who may do what.

---

## 6. Verification Map

| ID | Test / gate | Command |
| :--- | :--- | :--- |
| R1, R2, R5 | `tests/backend/unit/test_auth_role_and_audit.py` (extended) | `PYTHONPATH=. pytest tests/backend/unit/test_auth_role_and_audit.py` |
| R3, R10, R11, R12, R13, R6 | `tests/backend/integration/test_admin_management.py` (matrix rebuilt per permission) | `PYTHONPATH=. pytest tests/backend/integration/test_admin_management.py` |
| R4 | `tests/backend/unit/test_superuser_permissions_migration.py` (new) + `alembic heads` | `PYTHONPATH=. pytest tests/backend/unit/test_superuser_permissions_migration.py`; `cd server && PYTHONPATH=.. alembic heads` |
| R6 | `tests/backend/test_admin_errors.py` (errors → `client_errors`) | `PYTHONPATH=. pytest tests/backend/test_admin_errors.py` |
| R7 | `tests/backend/integration/test_hunter_access.py` | `PYTHONPATH=. pytest tests/backend/integration/test_hunter_access.py` |
| R8 | Hunter discovery / broker / mail / enrich / employer-match tests (extended) + grep | `PYTHONPATH=. pytest tests/backend -k "hunter and (discovery or broker or mail or enrich or employer)"`; `grep -rn resolve_role server/services/hunter` |
| R9 | `tests/backend/quant/test_quant_routes.py`, `frontend/tests/quant-page.test.js` | `PYTHONPATH=. pytest tests/backend/quant/test_quant_routes.py`; `npm test` |
| R14 | `tests/backend/unit/test_auth_role_and_audit.py` / auth route tests | `PYTHONPATH=. pytest tests/backend -k "auth_me or permissions"` |
| R15 | account-deletion test (extended) | `PYTHONPATH=. pytest tests/backend -k "delete_account"` |
| R16 | `tests/backend/integration/test_hunter_lifecycle.py` (extended) | `PYTHONPATH=. pytest tests/backend/integration/test_hunter_lifecycle.py` |
| R17–R20 | `frontend/tests/admin-users.test.js` | `npm test` |
| R21 | `frontend/tests/admin.test.js`, `admin-overview.test.js` | `npm test` |
| R22 | `frontend/tests/hunter-gate.test.js` | `npm test` |
| R23 | `frontend/tests/auth-nav-session.test.js` | `npm test` |
| R24 | `frontend/tests/quant-page.test.js` | `npm test` |
| R25 | lint + UI standards + liquid glass | `npm run lint`; `python3 scripts/check_ui_standards.py` |
| R26, R27 | docs gates + privacy test | `python3 scripts/check_docs.py`; `python3 scripts/check_agent_config.py`; `PYTHONPATH=. pytest tests/backend/unit/test_privacy_note.py` |
| R28 | all layer gates | below |

Layer gates (run once, after the last edit):

```bash
npm run lint
npm test
ruff check server tests
PYTHONPATH=. pytest
(cd server && PYTHONPATH=.. alembic heads)
python3 scripts/check_agent_config.py
python3 scripts/check_csp_hashes.py
python3 scripts/check_docs.py
python3 scripts/check_ui_standards.py
```

---

## 7. Delivery Plan
Steps 1 and 2 run in parallel: their files are disjoint, and §2 fixes the
interface between them.

| Step | Files | Owner | Closes |
| :--- | :--- | :--- | :--- |
| 1 | `server/auth/{permissions,dependencies}.py`, `server/models/user.py`, new revision under `server/alembic/versions/`, `server/routes/{admin,analytics,auth,quant,hunter_*}_routes.py`, `server/schemas/{admin,auth}.py`, `server/services/auth_service.py`, `server/services/hunter/{step_up,discovery,mail_sync,enrichment,employer_match,broker,mail_connect,lifecycle,__init__}.py`, backend tests in §6 | `backend-implementer` | R1–R16 |
| 2 | `frontend/js/permissions.js` (new), `frontend/js/{admin,admin-users,admin-overview,admin-visitors,auth-ui}.js`, `frontend/js/hunter/hunter.js`, `frontend/js/quant/*.js`, `frontend/admin.css`, `frontend/admin.html` (if the tab needs a host element), `frontend/privacy.html` (who sees addresses, Hunter, Quant), frontend tests in §6 | `frontend-implementer` | R17–R25 |
| 3 | `docs/{ADR,SECURITY,API,DATABASE,BACKEND,JAVASCRIPT,QUANT,OPERATIONS,TESTING}.md` | `docs-implementer` | R26, R27 |
| 4 | `AGENTS.md`, `.claude/rules/database.md`, `README.md` if it names the old route | orchestrator / `readme-implementer` | R27 |
| 5 | gates in §6, `check_docs.py --fix` | orchestrator (`testing`) | R28 |
| 6 | — | `security-reviewer` (auth, user-controlled output) | — |
| 7 | — | `verify` → `verifier` until PASS | all |
