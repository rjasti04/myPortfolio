---
name: quant-worker
description: "Use when touching server/quant_worker/, server/services/quant/ or the quant schema: env scrub (exit 78), one worker, grants, paper only, memory caps."
---

# Quant Worker Protocol

How to change and prove Quant's research and paper-trading worker
(`server/quant_worker/`, ADR-035). The invariants themselves (exit codes, import
boundaries, the database role, who may trade) are in `.claude/rules/quant-worker.md`,
which loads with those files. Read it first. This file is the workflow.

## 1. Before Editing

1. Find which side owns the change. The **worker** does the numerics and holds the
   paper keys. The **API** (`server/services/quant/`, `server/routes/quant_routes.py`)
   validates, stores and enqueues. The **browser** (`apps/quant/`) is a separate product
   with its own rule, `.claude/rules/quant-frontend.md`.
2. Check whether it moves one of these lines. Each is a decision in ADR-035, not a
   detail, so stop and say so before you write code:
   - a second member in `BrokerHost` (`server/quant_worker/broker/base.py`), or any
     path to live trading;
   - an import of `server.config.settings`, boto3 or an API service in the worker;
   - Polars, DuckDB or NumPy anywhere in the API;
   - a wider grant for `quant_worker`, above all `DELETE` or a column that names an
     account or a limit.
3. For the module that holds a fact, use `docs/BACKEND.md`, "`quant_worker/`"; for
   what a template means, `docs/QUANT.md`.

## 2. By Kind of Change

| Change | Also needed |
| :--- | :--- |
| A worker setting | `READS` and `load()` in `server/quant_worker/config.py`; `docs/CONFIGURATION.md`, "The Quant worker's environment". It is read from the worker's own file, never the API's `.env` |
| A variable the worker must never see | `FORBIDDEN_VARIABLES` in `server/quant_worker/guard.py`, and a case in `REFUSED` in `tests/backend/quant/test_quant_worker_guard.py` |
| A table or column | A new Alembic revision (`alembic-guard`), a decision in `server/db/quant_worker_grants.py`, `GRANTED_LATER` for a new table, `docs/DATABASE.md` |
| A job kind | `JOB_KINDS` and `JOB_PRIORITIES` in `server/models/quant/_base.py`, with a new revision for the `kind` check constraint; `HANDLERS` and one of `HEAVY_KINDS` or `LIGHT_KINDS` in `server/quant_worker/child.py`; a function in `server/quant_worker/handlers.py` that imports its module inside the function |
| Engine, cost or metric arithmetic | A hand-computed expected value in the test, never one read back from the code. `golden_protocol.json` is recorded again only when the output is meant to change; the command is in `tests/backend/quant/test_quant_memory.py`, and the reason goes in the commit |
| An order, limit or risk rule | A case for the refusal as well as for the pass, and `security-reviewer` |
| An API route | `require_quant` comes from the router. Anything that moves money or changes a limit also takes `require_admin`; anything that raises risk takes step-up |

## 3. Memory

Each job runs in its own child process under a cap: `QUANT_JOB_MEMORY_MB` (1536) for
heavy kinds, `QUANT_LIGHT_JOB_MEMORY_MB` (256) for light ones. One heavy job runs at a
time by default. The unit's `MemoryMax=2G` has to hold the heavy caps, one light cap
and about 200 MB for the worker.

- Allocate wide arrays with `full` and `empty` from `server/quant_worker/engine/scratch.py`,
  which put them in file-backed scratch. The cap counts anonymous memory only.
- Keep queries lazy (`scan_parquet`, then `collect` once). Do not hold a panel for the
  whole universe across steps.
- `docs/OPERATIONS.md`, "Set up the Quant worker", has the sizing and what each failure
  message means.

## 4. Testing

```bash
# A forbidden variable: must print the name, never the value, and exit 78
JWT_SECRET=dummy python3 -m server.quant_worker; echo "exit $?"

# One area, then all of Quant's backend
PYTHONPATH=. pytest tests/backend/quant/test_quant_worker_guard.py tests/backend/quant/test_quant_grants.py
PYTHONPATH=. pytest tests/backend/quant
```

- Nothing in the suite leaves the process: vendor and broker traffic is an
  `httpx.MockTransport` or a `FakeBroker` (`server/quant_worker/broker/fake.py`).
- SQLite cannot show the role's grants, the triggers or the advisory lock. CI proves
  them with `scripts/check_quant_worker_grants.py`, which needs a migrated PostgreSQL
  and a role that may `SET ROLE quant_worker`. If you cannot run it, say so.
- Never run the worker against a real `QUANT_DATABASE_URL` or real keys to test a change.

## 5. Checklist

- [ ] The worker exits 78 for every forbidden variable, before it touches the database.
- [ ] The import tests pass: no settings or boto3 in the worker, no numerics in the API.
- [ ] Every new table and column has a grant decision, and `DELETE` is still granted nowhere.
- [ ] `BrokerHost` still has one member, and an order still needs `QUANT_PAPER_TRADING_ENABLED` on both sides.
- [ ] No key, account number or vendor response body in a log line, a `jobs.error` or an alert.
- [ ] `ruff check server tests` and `PYTHONPATH=. pytest tests/backend/quant` pass.
