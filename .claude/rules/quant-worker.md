---
trigger: glob
globs: "server/quant_worker/**, server/services/quant/**, server/routes/quant_routes.py, server/db/quant_worker_grants.py"
description: "Quant's worker and API: exit codes, import boundaries, role grants and paper trading only."
paths:
  - server/quant_worker/**
  - server/services/quant/**
  - server/routes/quant_routes.py
  - server/db/quant_worker_grants.py
---

# Quant Worker and API Invariants

The worker (`server/quant_worker/`, ADR-035) runs research and the daily shadow
and paper cycle. The API reads and writes the same `quant` schema and never does
the numerics. `docs/QUANT.md` explains the model, `docs/BACKEND.md` the modules.

## Exit codes (`guard.py`)

| Code | Meaning | systemd |
| ---: | :--- | :--- |
| 78 | Refused to start: a forbidden variable, a bad setting, or a database role the guard triggers do not bind | Does not restart |
| 75 | Another worker holds the PostgreSQL advisory lock | Restarts |
| 69 | The connection holding the lock was lost | Restarts |

- `FORBIDDEN_VARIABLES` covers `JWT_SECRET`, the AWS credentials, the SMTP
  password, the JSearch key and the mail OAuth secrets. `FORBIDDEN_PATTERN` covers
  every Hunter KMS key id. The check runs before any database import, for every
  subcommand, and reports names only, never values.

## Import boundaries (`tests/backend/quant/test_quant_worker_guard.py`)

- The worker never imports `server.config.settings`, boto3, botocore or an API
  service.
- Nothing outside `server/quant_worker/` imports Polars, DuckDB or NumPy. The test
  exempts one offline script, `scripts/generate_profile_cutout.py`.
- The API imports only the worker modules listed in that test's
  `API_WORKER_MODULES`: pure code with no numerics, broker or database access.

## Database role (`server/db/quant_worker_grants.py`)

- `quant_worker` has USAGE on `quant` and nothing on `public` or `hunter`. It never
  gets DELETE, and never INSERT or UPDATE on a column that names an account.
- What the owner sets is read-only to it: limits, risk budgets, versions. It can
  engage the kill switch and cannot release it.
- A new table goes in this module, in a **new** Alembic revision, and in
  `GRANTED_LATER`. Editing a constant changes nothing where the revision has already
  run. `test_quant_grants.py` and `scripts/check_quant_worker_grants.py` check it.

## Trading and access

- **Paper only.** `BrokerHost` (`broker/base.py`) has one member,
  `paper-api.alpaca.markets`. Adding another is an ADR-035 change.
- No order is sent unless `QUANT_PAPER_TRADING_ENABLED` is set for both the API and
  the worker. `/api/quant` answers 404 while `QUANT_ENABLED` is off.
- `require_quant` guards the whole router: the admin, or a superuser granted Quant
  (ADR-037). A route that can move money, or change a limit or the kill switch, also
  takes `require_admin`. Whatever raises risk needs step-up: activating, raising a
  limit, allocation or budget, loosening a threshold, releasing the kill switch,
  liquidating now. Whatever lowers it never does.
