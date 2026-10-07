"""Hunter's browser worker (R47-R49, R57, R58, R65-R68; ADR-028).

A separate process under its own systemd unit and database role. It drives
headless Chromium through employer-hosted application forms and nothing else,
so it holds nothing worth stealing from inside a browser: no AWS credential,
no JWT secret, no KMS key id, and no access to a secret table. Anything that
needs one - a special answer, the sealed snapshot, a mailed code - is a
broker operation on the API's Unix socket (`server/services/hunter/broker.py`),
bound to the job's live lease.

What it may import is fixed (R48) and held by an AST scan in
`tests/backend/unit/test_hunter_worker_isolation.py`: the standard library,
SQLAlchemy and asyncpg, Playwright, `server.db.database`, `server.models.hunter`,
`server.config.env`, and the four stdlib-only shared modules `states`, `pace`,
`executors` and `broker_protocol`. Never `server.config.settings`, boto3 or
botocore, nor any other API service.
"""

VERSION = "2.0.0"
