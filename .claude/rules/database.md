---
trigger: glob
globs: "server/models/**, server/alembic/**, docs/DATABASE.md"
description: "PostgreSQL schemas, Alembic invariants and the worker role grants."
paths:
  - server/models/**
  - server/alembic/**
  - docs/DATABASE.md
---

# Database Schema & Migration Invariants

Guidelines and schema expectations for PostgreSQL and Alembic in `rjWebApp`.

## Schema Structure

1. **Public Schema Tables**:
   - `users`: Core user accounts and authentication credentials, plus the superuser grant (`superuser_granted_at`) and its five permission columns (`perm_owner_analytics`, `perm_client_errors`, `perm_visitor_ips`, `perm_hunter`, `perm_quant`); CHECK `ck_users_superuser_permissions` holds a superuser to at least one and a non-superuser to none (ADR-037).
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
   - 27 tables defined under `server/models/hunter/` representing job applications, ATS syncs, message threads, credentials, and company tracking.
   - Authoritative reference is `docs/DATABASE.md` (wins if models and docs disagree).

3. **Dedicated `quant` Schema** (ADR-035):
   - 28 tables defined under `server/models/quant/`: deployments and their immutable versions, limits, risk budgets, the kill switch (`controls`), worker jobs and heartbeats, data snapshots, the `instruments` ticker reference, backtest results, orders, fills, sub-ledgers, NAVs and alerts. The admin's workspace (research readable and writable by a superuser granted Quant, ADR-037); created by revision `c5d6e7f8a9b0`, plus `instruments` and the two `deployments` activation columns by `d6e7f8a9b0c1`. A table added in a later revision is granted to `quant_worker` by that revision (`GRANTED_LATER` in `server/db/quant_worker_grants.py`), never by re-rendering the first one.

## Migration Invariants (ADR-014)

- **Alembic is the Only Path**:
  - Migrations live under `server/alembic/versions/`. Raw SQL migration scripts are prohibited.
  - CI runs `alembic check` against Postgres to ensure all models have matching migrations before deployment.
- **Cross-Schema Comparison**:
  - Alembic inspects the `public`, `hunter` and `quant` schemas via `server/db/schemas.py::include_name`.
  - SQLite test suite maps the `hunter` and `quant` schemas onto the primary in-memory database, so table, index and constraint names must be unique across all three.
- **Least Privilege Grants**:
  - The browser worker connects strictly as its own least-privilege `hunter_worker` role (`server/db/worker_grants.py`), with no access to public auth tables.
  - The Quant worker connects as `quant_worker` (`server/db/quant_worker_grants.py`): USAGE on `quant` only, column grants, no DELETE, and guard triggers that let it pause a deployment and engage the kill switch but never release it; `scripts/check_quant_worker_grants.py` asserts it in CI.
