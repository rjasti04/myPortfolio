# Intent: Superuser access as explicit, per-area permissions

**Date**: 2026-12-12
**Status**: Approved
**Companion spec**: `.claude/specs/2026-12-12-superuser-permissions.md`

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter (Priority: First paint, mobile responsiveness, accessibility, intuitive UX)
  - [x] 2. Portfolio as a Work Sample (Priority: Architectural discipline, vanilla ES modules, clean code)
  - [x] 3. Owner (Priority: Analytics dashboard, Bedrock chat demo, personal utility)
- **Problem Statement**:
  Superuser is one switch today (`users.superuser_granted_at`, one `require_superuser`
  guard). Granting it hands over everything staff can see at once: the owner
  analytics, the client-error report, every anonymous visitor's full IP address,
  and Hunter. Quant can't be shared at all, because ADR-035 makes it admin-only. The
  owner can't give someone Hunter without also showing them visitors' IP addresses,
  or show them analytics without Hunter. The Users tab has only one
  "Make superuser… / Revoke" button per row, so the access model has no visible
  place to live.

## 2. Goal
A superuser holds an explicit set of permissions, chosen by the admin from exactly
five: **Owner analytics**, **Client error report**, **Visitor IP activity**,
**Hunter** and **Quant**. Every server guard, background job, page gate and menu
link asks "does this account hold *this* permission?" instead of "is this account
staff?". The admin manages the set from a redesigned Users tab: the table shows
each account's access at a glance, and a side panel edits it. Quant becomes
grantable as research access only. Trading controls on the owner's single Alpaca
paper account stay the admin's alone.

## 3. Scope
- **In scope**:
  - A permission model (five named permissions) stored on `users`, with a database
    constraint that a superuser holds at least one and a non-superuser holds none.
  - `has_permission` / `require_permission` in `server/auth/dependencies.py`,
    replacing `require_superuser` on every route, the Hunter step-up gate and every
    Hunter background job.
  - Admin API: the user list exposes and filters by permissions, and
    `PUT /admin/users/{id}/permissions` replaces `PATCH /admin/users/{id}/superuser`.
  - `/auth/me` (every `UserResponse`) carries `permissions`.
  - Quant opened to superusers holding `quant`: reads plus research writes; every
    trading control stays `require_admin`.
  - The Hunter lifecycle (pause, unschedule, Gmail revoke) runs when Hunter is
    removed and lifts when it is granted again, as a revoke and a re-grant do today.
  - Migration: existing superusers start with nothing (the owner's choice). Their
    grants are cleared and audited, and an operator CLI runs the Hunter lifecycle
    for anyone left holding Hunter state without the permission.
  - Users tab redesign: an Access column, a permission filter, and a side panel
    with five switches (full-screen on phones).
  - Admin, Hunter, Quant and SPA account-menu gates and links, driven by
    `permissions`.
  - Docs: ADR-037 (amends ADR-026 and ADR-035), SECURITY, API, DATABASE, BACKEND,
    JAVASCRIPT, QUANT, OPERATIONS, the `/privacy` page, and `AGENTS.md`'s Quant
    "admin-only" wording.
- **Explicit Non-Goals**:
  - No permission for the admin-only tabs (Users, Inbox, Theme, Logs), contact
    inbox or user management. Those stay `require_admin`.
  - No Quant trading for superusers: no activate, pause, stop, limits, budgets,
    kill switch, alert acknowledgement or step-up.
  - No per-user Quant workspaces. A superuser with Quant works in the owner's one
    shared workspace.
  - No change to the public `/analytics/app/*` twins, which stay anonymous.
  - No custom roles, permission groups or expiry dates.
  - No restoring of the cleared superuser grants on downgrade.

## 4. Constraints
- **Standing decisions**:
  - ADR-001 (no framework): the Users-tab redesign stays vanilla ES modules built
    from `admin-ui.js` factories.
  - ADR-014 (Alembic only): one revision on head `d6e7f8a9b0c1`, single head,
    `alembic check` clean.
  - ADR-016 (no third-party asset origin): no new library and no new origin. The
    switches and drawer are first-party CSS in `admin.css`.
  - ADR-026 (role model): the admin is still identified by a verified
    `ADMIN_EMAIL`, and roles are still read from the live row, never a JWT claim.
    The empty-`ADMIN_EMAIL` kill switch still denies the admin and every superuser,
    and permissions are kept but ignored. ADR-037 amends what "superuser" means.
  - ADR-027/028 (Hunter): per-user scoping, composite foreign keys and the broker's
    live re-read are unchanged. Only the predicate changes, from "staff" to "holds
    Hunter".
  - ADR-035 (Quant admin-only): amended by ADR-037. Superusers with `quant` get
    research access. Activation keeps `require_step_up(..., gate=require_admin)`,
    and the worker, broker enum and paper-only rules are untouched.
  - The `AGENTS.md` rule that anything reading a user's own data takes
    `get_current_user`: every new guard builds on it.
- **Other constraints**: Hunter worker secret isolation (ADR-028) is untouched:
  `hunter_worker` has no grant on `public.users`, and this change adds none.

## 5. Decisions
| Decision | Alternative rejected | Reason / ADR weighed |
| :--- | :--- | :--- |
| Five `NOT NULL DEFAULT false` boolean columns on `users`, plus a CHECK tying them to `superuser_granted_at` | A `user_permissions` table; a JSON list; an integer bitmask | Hunter's background jobs call `resolve_role` synchronously on loaded `User` rows. Columns need no extra query or eager loader on every request. The CHECK makes "superuser with nothing" and "user with a permission" impossible in the database itself. A table can't enforce that invariant across rows; JSON can't be validated or filtered portably; a bitmask is opaque |
| Keep `superuser_granted_at` as the role marker and the "since" date | Derive the role from the permission columns alone | `role_condition`, the user-list filter and the UI's "since" all read it today; the CHECK keeps it and the columns in step |
| Existing superusers start with **nothing**: the migration clears their grant and writes an audit row | Carry over the four areas they see today | The owner's choice in the interview. With "at least one permission", nothing means they become users |
| Hunter clean-up for migrated users runs through an **operator CLI** (`reconcile`) | An automatic start-up sweep | A start-up sweep under a mistyped `ADMIN_EMAIL` would pause the owner's own Hunter profile and revoke his Gmail grant at Google. Until the CLI runs, every Hunter route, job and broker call already refuses these users |
| `PUT /admin/users/{id}/permissions` with the whole set (empty list = revoke) | Keep `PATCH …/superuser` and add per-permission PATCHes | One request, one transaction, one audit row; the panel saves the set it shows. The old route has one caller, the admin UI, which ships in the same change |
| Quant for superusers = reads + research writes; trading controls stay route-level `require_admin` | Read-only; full control | The owner's choice. Shadow never starts from `paper`, and an edit never moves a paper deployment's pinned `active_version`, so research writes can't change trading |
| 403 body unchanged (`"Not permitted."`) whichever permission is missing | Name the missing permission | It doesn't tell a probing account which areas exist |
| Side panel (drawer) beside the table, full-screen sheet ≤ 1024 px | Inline checkbox matrix; modal dialog | The owner's choice in the interview. It stays legible on phones and has room to explain what each permission exposes |

## 6. Assumptions
- Holding Visitor IP activity alone gives the Visitors tab only. The Overview tab
  appears for Owner analytics or Client error report, and shows only the cards the
  account holds.
- A superuser holding only Hunter and/or Quant who opens `/admin` sees a short
  "nothing on this page for your account" state with links to what they hold,
  instead of a denial.
- The holdout run (`POST /quant/backtests/{id}/holdout`) counts as research. It is
  single-use, so a superuser can spend the owner's holdout. It is audited under
  their id, and the risk is listed below.
- Alert e-mails stay addressed to the admin alone.

## 7. Impacted Layer Matrix & Quality Gates
- [x] **Frontend SPA** (`frontend/`): `npm run lint` && `npm test`
- [x] **Backend API** (`server/`): `ruff check server tests` && `PYTHONPATH=. pytest --cov=server --cov-report=term-missing --cov-fail-under=55`
- [x] **Database** (`server/models/`, `server/alembic/`): `PYTHONPATH=. alembic check` (from `server/`)
- [x] **Hunter worker / extension**: backend gates above (services under `server/services/hunter/`; `server/hunter_worker/` itself is untouched)
- [ ] **CI/CD** (`.github/workflows/`)
- [x] **Agent config** (`AGENTS.md`, `.claude/rules/database.md`): `python3 scripts/check_agent_config.py`
- [x] **Docs / Hashes**: `python3 scripts/check_csp_hashes.py` && `python3 scripts/check_docs.py`

## 8. Risks & Mitigations
- **Performance / Asset Size Impact**: the drawer and switches add a little CSS to
  `admin.css` and JS to `admin-users.js`; both are off the SPA's critical path. The
  size budget is enforced by `npm test`.
- **API Cost / Rate Limits**: none. No new external call; one PUT per save.
- **Security / Authentication**: this is a change to who may do what. Mitigations:
  generated auth matrices for every `/admin`, `/hunter` and `/quant` route against
  each single-permission superuser; a database CHECK on the invariant; the
  kill-switch tests extended to permissions; `security-reviewer` runs before
  verification.
- **Data / Rollback**: the migration clears existing superuser grants. That is
  deliberate, audited, and not restored on downgrade. Rolling the code back without
  a downgrade reads safely: the old code reads `superuser_granted_at`, which is NULL
  for everyone the migration touched, and it ignores the new columns. Its grant
  route cannot write, though: it sets `superuser_granted_at` with no permission
  column, which the CHECK refuses, so a grant fails closed (an error, never a
  privilege) until the code rolls forward.
  Quant: a superuser can spend a deployment's single-use holdout. It is audited,
  and the owner can revoke Quant. The security review (2026-12-13) also accepted two exposures, recorded in
  `docs/SECURITY.md` Known limitations: a Quant superuser can queue backtests
  without a per-account cap, and editing a live deployment still rewrites its
  research-only `universe_kind`/`universe_preset` fields. It found one gap, now
  closed: shadow from `paused` resumed the deployment, so it is admin-only (R9).
