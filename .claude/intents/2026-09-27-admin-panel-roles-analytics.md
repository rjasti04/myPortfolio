# Admin Panel Roles and Analytics Intent

Date: 2026-09-27
Status: Implemented. Partly superseded on 2026-09-27: the IP view now also reports first seen, sessions, sign-ins and devices, and `ADMIN_EMAIL` defaults to `inboxtorj@gmail.com`, per `.claude/intents/2026-09-25-admin-panel.md` (see ADR-026).

## Audience

Primary audience: the site owner, who administers registered accounts and reviews portfolio visitor activity. Delegated superusers need the existing aggregate dashboard, but not account administration or raw visitor IPs.

## Core Need

The admin page currently looks and behaves differently from the portfolio's main pages, and the configured admin has no in-app way to inspect registered users or delegate superuser access. The owner also needs a focused per-IP view of anonymous visitor activity.

## Goals

- Make `/admin` use the portfolio's saved/system theme, custom palette, backdrop, and header treatment.
- Improve the analytics layout: Reach, Devices, and Bedrock usage form a one-column rail; Event mix, visitor paths, and Terminal commands use three columns on wide screens and reflow at smaller sizes.
- Let only the configured admin search registered users and grant/revoke superuser access.
- Let the configured admin inspect anonymous visitor IP, latest tracked activity, tracked-event count, and share of all tracked events within the selected date window.
- Keep role enforcement and sensitive-data access on the server, not merely in frontend visibility.

## Non-Goals

- No first-login history or account-created timestamp in the IP activity view.
- No account-level login IP history, visitor-to-account identity linking, or change to anonymous session creation.
- No ability to promote another account to configured admin, alter the configured admin, or grant roles to deleted accounts.
- No broader account-security console, display of secrets/credential fields, new third-party assets, or frontend framework.
- No database schema change unless implementation discovers an unavoidable requirement.

## Acceptance Criteria

1. `/admin` reflects the same selected light/dark/system theme, custom palette, backdrop, and header styling as the main site, while retaining admin sign-out.
2. The aggregate analytics dashboard remains available to the configured admin and delegated superusers.
3. Only the configured admin can retrieve the user list, mutate superuser grants, or retrieve raw per-IP visitor activity; API requests from other roles receive 403.
4. User search matches email and username, results are paginated, deleted accounts are visibly identified, and the response omits password hashes, TOTP secrets, tokens, and lockout internals.
5. The configured admin cannot be demoted or altered through user management; deleted accounts cannot receive a superuser grant. Grant/revoke changes are auditable.
6. The IP view reports anonymous visitor activity only, with last event time, event count, and a percentage whose denominator is all qualifying tracked events in the selected reporting window.
7. The analytics layout uses the requested asymmetric rail and three-column group on wide screens and reflows without horizontal overflow on narrow screens.
8. Frontend and backend tests cover role visibility/enforcement, user-list filtering and allowlisting, grant/revoke behavior, audit recording, and IP aggregation/window/percentage behavior.

## Assumptions

- `superuser_granted_at` is the existing source of delegated role state; effective roles are resolved from the current database row per request.
- The IP panel groups `user_activity_events` through anonymous `user_sessions` (`user_id IS NULL`), using event timestamps for the reporting window and latest activity.
- Soft-deleted user rows remain searchable/listed for completeness, but are marked and cannot be granted a role.
- Search is limited to email and username. User details are limited to identity and account-status fields needed by the admin workflow.
