"""Hunter, the job-application copilot (ADR-027), for the admin and superusers
granted the Hunter permission (ADR-037).

Every route that reaches these services is behind
`require_permission(Permission.HUNTER)`, every background pass re-checks
`has_permission(user, Permission.HUNTER)`, and every query they run is scoped
to the caller's `user_id`.
"""
