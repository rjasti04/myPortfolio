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

Admin-only; all four PRs shipped dark: data layer, strategy catalog, backtest engine and
validation protocol, the `/api/quant` research API with its standalone `/quant.html` page, and
the daily shadow and Alpaca paper cycle. `docs/QUANT.md` covers the strategy templates,
`docs/quant-deployments.md` the deployments. With `QUANT_ENABLED` off every `/api/quant` route
is a 404; the paper cycle sends nothing to Alpaca until `QUANT_PAPER_TRADING_ENABLED` is set
for **both** API and worker.

## Process boundary
1. **Own process and environment.** `server/quant_worker/deploy/quant-worker.service` reads
   `/etc/quant-worker/worker.env`; the worker never imports `server.config.settings` or boto3.
   Polars, DuckDB and NumPy are imported nowhere outside `server/quant_worker/`.
2. **Exit codes** (`server/quant_worker/guard.py`): `78` refused to start (a forbidden
   variable, a bad setting, a role the guard triggers do not bind, or an ingest without
   `NASDAQ_DATA_LINK_API_KEY`; the unit sets `RestartPreventExitStatus=78`), `75` another
   worker holds the PostgreSQL advisory lock, `69` the lock's connection was lost mid-run.
3. **Forbidden variables:** read, never restate, `FORBIDDEN_VARIABLES` and `FORBIDDEN_PATTERN`
   in `guard.py`: Hunter's list plus `SMTP_PASSWORD` and the OAuth client secrets.
4. **Database:** role `quant_worker` (`QUANT_DATABASE_URL`): USAGE on `quant`, nothing on `public`
   or `hunter` (`server/db/quant_worker_grants.py`; CI runs `scripts/check_quant_worker_grants.py`).
   Sessions come from `db.session_factory(...)`, never the API's `AsyncSessionLocal`.

## Egress and data
- Nasdaq Data Link (Sharadar, point-in-time): `ALLOWED_HOSTS` in `server/quant_worker/data/fetch.py`
  is `data.nasdaq.com` plus bulk-export host `aws-gis-link-pro-us-east-1-datahub.s3.amazonaws.com`;
  https on 443 only, every redirect re-checked, the key sent as `api_key` and never logged. The
  unit's `IPAddressDeny` refuses private, loopback and link-local ranges.
- Alpaca **paper** only (`server/quant_worker/broker/`): `BrokerHost`'s one member is
  `paper-api.alpaca.markets` and a string host is a `TypeError`; `QUANT_ALPACA_KEY_ID` and
  `QUANT_ALPACA_SECRET_KEY` come from the worker's environment file. No live trading.
- `QUANT_DATA_DIR` (`/var/lib/quant` in the unit) holds the Parquet lake and DuckDB scratch.
  The API's `quant-alert-watcher` lifespan task (`server/services/quant/alerts.py`) emails
  alerts to the admin; the worker sends no mail.
