"""Quant's research and paper-trading worker (ADR-035, spec R3-R7).

A separate process under its own systemd unit (`deploy/quant-worker.service`)
and its own database role, `quant_worker` (`server/db/quant_worker_grants.py`).
It drains the `quant.jobs` queue, each job in its own child process under a
memory cap (`child.py`), writes its heartbeat from a thread of its own, and
holds the numerics stack (Polars, DuckDB, NumPy) that the API never loads.

It reads its own `EnvironmentFile`, never the API's `.env`, and refuses to start
with exit code 78 if a credential of the API's reaches it (`guard.py`): the JWT
secret, an AWS credential, a Hunter KMS key id, the SMTP password, the JSearch
key. Alerts go to the `alerts` table; the API's watcher emails them.

What it may import is fixed (R4) and held by an AST scan in
`tests/backend/quant/test_quant_worker_guard.py`: the standard library,
SQLAlchemy, asyncpg, httpx, Polars, DuckDB, NumPy, `server.db.database`,
`server.db.schemas`, `server.db.types`, `server.db.quant_worker_grants`,
`server.models.quant`, `server.config.env` and this package. Never
`server.config.settings`, boto3 or botocore, nor any API service.

Exit codes (`guard.py`): 0 a clean stop; 78 refused to start (a forbidden
credential, bad configuration, or a database role the guards do not bind) -
restarting would only repeat it; 75 another worker holds the advisory lock;
69 the lock's connection was lost while running.
"""

VERSION = "0.2.0"
