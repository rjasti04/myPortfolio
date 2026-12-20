"""The job kinds this build runs, one function each, called in the job's own process (`child.py`).

`ingest` (PR 1), `backtest` and `sensitivity_grid` (PR 2), `trading_cycle` and `monitoring` (PR 4),
`broker_check` (R138).
Each is `await handler(job, cfg, factory)` with the child's `ChildJob`, the worker's configuration
and a session factory on the child's own engine, and imports its module lazily, so a child loads
only the code its kind needs.
"""

from __future__ import annotations

from typing import Optional

from server.quant_worker import VERSION


async def ingest(job, cfg, factory) -> Optional[dict]:
    from server.quant_worker.data import ingest as data_ingest

    return await data_ingest.run_job(job.payload or {}, data_dir=cfg.data_dir, api_key=cfg.nasdaq_api_key,
                                     session_factory=factory, code_version=VERSION)


async def backtest(job, cfg, factory) -> Optional[dict]:
    from server.quant_worker.engine import research

    return await research.run_backtest_job(job.payload or {}, data_dir=cfg.data_dir, session_factory=factory,
                                           code_version=VERSION, job_id=job.id)


async def sensitivity_grid(job, cfg, factory) -> Optional[dict]:
    from server.quant_worker.engine import research

    return await research.run_sensitivity_job(job.payload or {}, data_dir=cfg.data_dir, session_factory=factory,
                                              job_id=job.id)


async def trading_cycle(job, cfg, factory) -> Optional[dict]:
    from server.quant_worker.cycle import runner

    return await runner.run_cycle_job(job.payload or {}, cfg=cfg, session_factory=factory, code_version=VERSION,
                                      job_id=job.id)


async def monitoring(job, cfg, factory) -> Optional[dict]:
    from server.quant_worker.monitor import job as monitoring_job

    return await monitoring_job.run_monitoring_job(job.payload or {}, session_factory=factory, code_version=VERSION,
                                                   job_id=job.id)


async def broker_check(job, cfg, factory) -> Optional[dict]:
    from server.quant_worker import broker_check as check

    return await check.run_broker_check_job(job.payload or {}, cfg=cfg, session_factory=factory)
