---
paths:
  - server/quant_worker/**
  - server/services/quant/**
  - server/routes/quant_routes.py
  - frontend/js/quant/**
  - docs/QUANT.md
  - docs/quant-deployments.md
---

# Quant Research & Paper-Trading Worker Invariants (ADR-035)

Admin-only, and all four PRs shipped dark: the data layer, the strategy catalog, the
backtest engine and validation protocol, the `/api/quant` research API with its
standalone `/quant.html` page, and the daily shadow and Alpaca paper cycle.
`docs/QUANT.md` explains the strategy templates; `docs/quant-deployments.md` the deployments.

## Switches
- `QUANT_ENABLED` off: every `/api/quant` route answers 404.
- `QUANT_PAPER_TRADING_ENABLED` must be set for **both** the API and the worker before
  the paper cycle sends anything to Alpaca.

## Process boundary
1. **Its own process and environment.** `quant-worker.service`
   (`server/quant_worker/deploy/quant-worker.service`) reads `/etc/quant-worker/worker.env`.
   The worker never imports `server.config.settings` or boto3. Polars, DuckDB and NumPy are
   imported nowhere outside `server/quant_worker/`; the API never imports Polars or DuckDB.
2. **Exit codes** (`server/quant_worker/guard.py`): `78` refused to start (a forbidden
   variable, a bad setting, a role the guard triggers do not bind, or an ingest without
   `NASDAQ_DATA_LINK_API_KEY`; the unit sets `RestartPreventExitStatus=78`), `75` another
   worker holds the PostgreSQL advisory lock, `69` the lock's connection was lost mid-run.
3. **Forbidden variables:** `FORBIDDEN_VARIABLES` plus `FORBIDDEN_PATTERN` (every
   `HUNTER_*KMS_KEY_ID`) in `guard.py`: Hunter's list (AWS credentials, `JWT_SECRET`, the
   JSearch key) plus `SMTP_PASSWORD` and the OAuth client secrets. Read the tuple; do not
   restate it.
4. **Database:** the `quant_worker` role through `QUANT_DATABASE_URL`, USAGE on `quant` and
   nothing on `public` or `hunter` (`server/db/quant_worker_grants.py`; CI runs
   `scripts/check_quant_worker_grants.py`). Sessions come from `db.session_factory(...)`,
   never the API's `AsyncSessionLocal`.

## Egress
- Sharadar point-in-time data from Nasdaq Data Link: `data.nasdaq.com` and its bulk-export
  host `aws-gis-link-pro-us-east-1-datahub.s3.amazonaws.com`, the whole of `ALLOWED_HOSTS`
  in `server/quant_worker/data/fetch.py`: https on 443 only, every redirect re-checked, the
  key sent as `api_key` and never logged.
- Alpaca **paper** only (`server/quant_worker/broker/`): `BrokerHost` has one member,
  `paper-api.alpaca.markets`, and a string host is a `TypeError`. Keys are
  `QUANT_ALPACA_KEY_ID`/`QUANT_ALPACA_SECRET_KEY` from the worker's environment file. Live
  trading is out of scope.
- The unit's `IPAddressDeny` refuses private, loopback and link-local ranges.

## Data and alerts
- Parquet lake and DuckDB scratch under `QUANT_DATA_DIR` (`/var/lib/quant` in the unit).
- Alerts are emailed to the admin by the API's `quant-alert-watcher` lifespan task
  (`server/services/quant/alerts.py`); the worker sends no mail.
