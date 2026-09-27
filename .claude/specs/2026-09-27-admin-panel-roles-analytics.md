# Admin Panel Roles and Analytics Technical Spec

Date: 2026-09-27
Status: Implemented. Partly superseded on 2026-09-27 - the per-IP contract, the user-list fields and filters, the grant refusals and the page layout are now as `docs/API.md` and ADR-026 describe.
Intent: `.claude/intents/2026-09-27-admin-panel-roles-analytics.md`

## Scope

Use existing role and analytics data to update the admin page, add admin-only account management and IP analytics APIs, and change the owner analytics composition. No model/schema migration is planned.

## Authorization Matrix

| Capability | Configured admin | Delegated superuser | Regular user |
| :--- | :--- | :--- | :--- |
| Existing aggregate analytics | Allow | Allow | Deny |
| Registered-user list/search | Allow | Deny | Deny |
| Grant/revoke superuser | Allow, except configured admin and deleted targets | Deny | Deny |
| Raw per-IP anonymous visitor analytics | Allow | Deny | Deny |

Resolve role on each request using the existing live user row and `ADMIN_EMAIL` fail-closed behavior. Frontend role checks are presentation only; every sensitive route has a server-side guard.

## API Contracts

### Aggregate analytics

Keep existing response shapes and the 1-365 day reporting window. Change the aggregate analytics guard from admin-only `require_owner` to `require_superuser`, preserving the configured admin and admitting delegated superusers.

### User listing

Add an admin-only route under `/admin/users` with bounded query, page, and page-size parameters. Search case-insensitively over email and username; return deterministic ordering and pagination metadata. Include only `id`, `email`, `username`, `created_at`, `last_login`, `email_verified_at` (or a derived verified flag), `is_active`, `deleted_at` (or a derived deleted flag), and effective `role`.

Never serialize the ORM model directly. Exclude password hashes, TOTP secrets/counters, lockout internals, tokens, and unrelated personal/security data. Include soft-deleted rows but mark them; disable their role action.

### Superuser grant/revoke

Add an admin-only operation keyed by target user ID. Grant sets `superuser_granted_at` to the current UTC time; revoke sets it to null. Reject attempts to modify the configured admin or grant a soft-deleted account. Treat an already-matching state as an idempotent no-op. Commit the user update and audit record transactionally. Record the acting admin, target, action, and timestamp in the existing audit-event mechanism. Role changes take effect immediately because role resolution reads the live database row.

### Per-IP activity

Add an admin-only route under `/admin/analytics`, reusing the 1-365 day window and adding bounded pagination/limit for IP rows. Restrict sessions to anonymous rows (`user_sessions.user_id IS NULL`) and join events by `session_id`; filter events by `created_at` in the selected window. Group by session IP, returning IP, latest qualifying event timestamp, event count, and `event_count / total_qualifying_events` as a share. The denominator covers all qualifying anonymous-session events in the window, not just returned page rows. Empty data returns total zero and an empty list without division errors. Do not return user agents, account identity, or sign-in records.

## Frontend Behavior

- Apply saved/system theme and saved custom palette before first paint using same-origin code; include the shared site backdrop and match the main header while preserving the sign-out action.
- After `/auth/me`, admit `admin` and `superuser`. Deny other roles before protected content requests.
- Both privileged roles see the aggregate dashboard. Only `admin` mounts the user manager and IP card and requests their endpoints. A 403 or sign-out clears any sensitive DOM/data.
- User manager provides labeled email/username search, pagination, loading/empty/error states, and a clear grant/revoke control with confirmation/feedback. Render user-controlled text as text, not HTML. Configured admin and deleted rows have disabled controls.
- IP card participates in the selected reporting window and shows IP, latest event, count, and formatted share. It is never requested/rendered for superusers.
- Layout places Reach, Devices, and Bedrock usage in a stacked rail; Event mix, visitor paths, and Terminal commands in a three-column area on wide layouts. At tablet/mobile widths, columns collapse while maintaining readable card content and no horizontal overflow. Cards size to content rather than forced identical height.
- Maintain keyboard access, visible focus, semantic table/search controls, labeled actions, and announced loading/status/error changes.

## Data and Migration

Use existing `users.superuser_granted_at`, `user_sessions.ip_address/user_id/last_active_at`, `user_activity_events.session_id/created_at`, and audit-event fields. No Alembic migration is needed unless implementation demonstrates a missing persisted field or required index. Raw IP exposure remains restricted to the configured admin.

## Tests

Backend tests cover role guards for aggregate, user, mutation, and IP routes; configured-admin and deleted-target protections; allowlisted user output; case-insensitive search, stable pagination; idempotent grant/revoke and audit transaction behavior; IP event grouping, anonymous-session filtering, date bounds, total denominator, pagination, and empty data.

Frontend tests cover role-specific requests and visibility, admin/superuser access to aggregates, user list rendering/search/paging/actions/error states, IP visibility only for admins, and analytics card order/layout hooks. Existing API contract tests must recognize every new frontend request.

## Documentation and Gates

Update `docs/API.md` and the owner analytics/security guidance in `docs/SECURITY.md`. Run `npm test`, `npm run lint`, `PYTHONPATH=. pytest`, and `ruff check server tests`. After Markdown changes, run `python3 scripts/check_docs.py --fix --show-tokens`. Run CSP hash validation if any inline script in `frontend/index.html` changes.
