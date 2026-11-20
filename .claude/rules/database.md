---
paths:
  - server/models/**
  - server/alembic/**
  - docs/DATABASE.md
---

# Database Schema & Migration Invariants

Guidelines and schema expectations for PostgreSQL and Alembic in `rjWebApp`.

## Schema Structure

1. **Public Schema Tables**:
   - `users`: Core user accounts and authentication credentials.
   - `refresh_tokens`: Active hashed JWT refresh tokens with rotation.
   - `one_time_tokens`: Temporary tokens for password resets and verification.
   - `password_history`: Historical password hashes for reuse prevention.
   - `user_sessions`: Persistent session tracking.
   - `user_activity_events`: High-throughput visitor telemetry and analytics.
   - `ai_conversations`: Multi-turn chat session logs with Bedrock.
   - `audit_events`: Security and operational audit trail.
   - `user_recovery_codes`: Single-use 2FA recovery codes, HMAC-SHA256 hashes only (key derived from `JWT_SECRET`), cascade-deleted with the user.
   - `contact_messages`: Contact-form submissions (third-party PII: no IP, no session or user link), read by the admin only, purged after 365 days by `contact-retention`.

2. **Dedicated `hunter` Schema** (ADR-027):
   - 31 tables defined under `server/models/hunter/` representing job applications, ATS syncs, message threads, credentials, and company tracking.
   - Authoritative reference is `docs/DATABASE.md` (wins if models and docs disagree).

## Migration Invariants (ADR-014)

- **Alembic is the Only Path**:
  - Migrations live under `server/alembic/versions/`. Raw SQL migration scripts are prohibited.
  - CI runs `alembic check` against Postgres to ensure all models have matching migrations before deployment.
- **Cross-Schema Comparison**:
  - Alembic inspects both `public` and `hunter` schemas via `server/db/schemas.py::include_name`.
  - SQLite test suite maps the `hunter` schema onto the primary in-memory database.
- **Least Privilege Grants**:
  - The browser worker connects strictly as its own least-privilege `hunter_worker` role (`server/db/worker_grants.py`), with no access to public auth tables.
