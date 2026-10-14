"""Hunter, the job-application copilot for staff users (ADR-027).

Every route that reaches these services is behind `require_superuser`, and every
query they run is scoped to the caller's `user_id`.
"""
