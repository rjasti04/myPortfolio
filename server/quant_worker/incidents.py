"""The worker's own incidents (spec R129-R131): what fails without anyone watching.

Each is raised through `db.raise_alert` (an upsert on the open incident with the same key,
`worker:` keys only, the insert and bump columns only) and is best effort: a write that fails
is logged and swallowed, so the job's outcome, the snapshot row and the start-up stand
whether or not the alert lands. Nothing here acknowledges anything; only the owner does
(`POST /quant/alerts/{alert_id}/ack`).

- `worker:snapshot:<kind>` - a snapshot that did not pass (R129), from the ingest job and
  the CLI alike: P1 while a deployment is in the paper book (a failed latest snapshot
  blocks its signals), else P2.
- `worker:restart` - a start that found the last heartbeat not `stopped` or jobs left
  running (R130): P2.
- `worker:job_failed:<kind>[:<deployment id>]` - a job that failed, abandoned ones included
  (R131): P1 for a trading cycle, else P2. A refusal (`JobRejected`, the payload was not
  runnable) is `worker:job_refused:<kind>[:<deployment id>]`: P3, or P2 for a trading cycle
  (that day's paper cycle did not run). An open incident keeps the severity and the title it
  opened with - a bump writes only `detail`, `last_seen_at` and `occurrences` - so a refusal
  must not share a key with a crash, and a title that names a deployment needs a key that
  does too. An ingest whose snapshot failed is the snapshot's incident, not a second one.

Database only: the worker loop imports this without the numerics stack.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Mapping, Optional, Sequence

from sqlalchemy import select

from server.models.quant import QuantDeployment, QuantJob, QuantWorkerHeartbeat
from server.quant_worker import db
from server.quant_worker.jobs import ERROR_MAX_CHARS, ORPHAN_ERROR, utcnow

logger = logging.getLogger("quant_worker")

PREFIX = db.WORKER_INCIDENT_PREFIX
SNAPSHOT_KIND = "snapshot_failed"
RESTART_INCIDENT = PREFIX + "restart"
RESTART_KIND = "worker_restarted"
JOB_FAILED_KIND = "job_failed"
JOB_REFUSED_KIND = "job_refused"
# `child.classify` writes "<type>: <detail>"; a refusal's type is JobRejected, a failed
# snapshot's IngestFailed (its own incident).
REFUSED_PREFIX = "JobRejected:"
SNAPSHOT_FAILED_PREFIX = "IngestFailed:"
CYCLE_KIND = "trading_cycle"
STOPPED_PHASE = "stopped"
MAX_JOB_IDS = 50  # a restart names at most this many abandoned jobs


async def _raise(factory, *, incident_key: str, severity: str, kind: str, title: str, detail: Mapping[str, Any],
                 now: Optional[datetime]) -> bool:
    try:
        async with factory() as session:
            await db.raise_alert(session, incident_key=incident_key[:128], severity=severity, kind=kind[:64],
                                 title=title, detail=dict(detail), now=now or utcnow())
        return True
    except Exception as exc:  # never the outcome of what raised it
        logger.error("quant_worker_alert_failed incident=%s error=%s", incident_key, type(exc).__name__)
        return False


# --- R129: snapshots -------------------------------------------------------------------------


async def snapshot_failed(factory, result, *, now: Optional[datetime] = None) -> bool:
    """`result` is an `ingest.IngestResult` whose status is not passed."""
    from server.quant_worker.scheduler import paper_book_running

    out = result.as_dict()
    try:
        async with factory() as session:
            paper = await paper_book_running(session)
    except Exception as exc:
        logger.error("quant_worker_alert_failed incident=snapshot error=%s", type(exc).__name__)
        paper = True  # unknown: the louder severity
    blocking = out["blocking"]
    title = (f"The {out['kind']} data snapshot for {out['session_date']} did not pass"
             + (f" ({', '.join(blocking)})" if blocking else ""))
    detail = {"snapshot_id": out["snapshot_id"], "kind": out["kind"], "session_date": out["session_date"],
              "status": out["status"], "blocking": blocking, "issues": out["issues"], "paper_book": paper}
    return await _raise(factory, incident_key=f"{PREFIX}snapshot:{out['kind']}", severity="P1" if paper else "P2",
                        kind=SNAPSHOT_KIND, title=title, detail=detail, now=now)


# --- R130 and R131: a start after an unclean stop, and failed jobs -----------------------------


@dataclass(frozen=True)
class Abandoned:
    id: Any
    kind: str
    deployment_id: Any = None
    deployment_name: Optional[str] = None


@dataclass(frozen=True)
class PreviousRun:
    """What the last worker left: its newest heartbeat and the jobs still `running`."""

    worker_id: Optional[str] = None
    started_at: Optional[datetime] = None
    beat_at: Optional[datetime] = None
    phase: Optional[str] = None
    abandoned: Sequence[Abandoned] = field(default_factory=tuple)

    @property
    def unclean(self) -> bool:
        return bool(self.abandoned) or (self.beat_at is not None and self.phase != STOPPED_PHASE)


async def previous_run(factory) -> Optional[PreviousRun]:
    """Read before `jobs.fail_orphans` and before this worker's first beat, in a session of its
    own: a read that fails is logged and answers None (nothing raised), and leaves no aborted
    transaction behind for the start-up's own writes."""
    try:
        async with factory() as session:
            beat = (await session.execute(
                select(QuantWorkerHeartbeat.worker_id, QuantWorkerHeartbeat.started_at, QuantWorkerHeartbeat.beat_at,
                       QuantWorkerHeartbeat.state)
                .order_by(QuantWorkerHeartbeat.beat_at.desc()).limit(1)
            )).first()
            running = (await session.execute(
                select(QuantJob.id, QuantJob.kind, QuantJob.deployment_id, QuantDeployment.name)
                .outerjoin(QuantDeployment, QuantDeployment.id == QuantJob.deployment_id)
                .where(QuantJob.status == "running").order_by(QuantJob.started_at)
            )).all()
    except Exception as exc:
        logger.error("quant_worker_alert_failed incident=%s error=%s", RESTART_INCIDENT, type(exc).__name__)
        return None
    abandoned = tuple(Abandoned(id_, kind, dep, name) for id_, kind, dep, name in running)
    if beat is None:
        return PreviousRun(abandoned=abandoned)
    state = beat.state if isinstance(beat.state, Mapping) else {}
    phase = state.get("phase")
    return PreviousRun(worker_id=beat.worker_id, started_at=beat.started_at, beat_at=beat.beat_at,
                       phase=phase if isinstance(phase, str) else None, abandoned=abandoned)


def _iso(value: Optional[datetime]) -> Optional[str]:
    return value.isoformat() if isinstance(value, datetime) else None


async def after_restart(factory, previous: Optional[PreviousRun], *, worker_id: str,
                        now: Optional[datetime] = None) -> bool:
    """R130, and R131 for each abandoned job. False (nothing raised) after a clean stop, or when
    the previous run could not be read."""
    if previous is None or not previous.unclean:
        return False
    ids = [str(job.id) for job in previous.abandoned]
    detail = {"worker_id": worker_id, "previous_worker_id": previous.worker_id,
              "previous_started_at": _iso(previous.started_at), "last_beat_at": _iso(previous.beat_at),
              "last_phase": previous.phase, "abandoned_jobs": len(ids), "abandoned_job_ids": ids[:MAX_JOB_IDS]}
    title = ("The Quant worker restarted after an unclean stop"
             + (f"; {len(ids)} job(s) it was running were failed" if ids else ""))
    raised = await _raise(factory, incident_key=RESTART_INCIDENT, severity="P2", kind=RESTART_KIND, title=title,
                          detail=detail, now=now)
    for job in previous.abandoned:
        await job_failed(factory, job_id=job.id, kind=job.kind, deployment_id=job.deployment_id,
                         deployment_name=job.deployment_name, error=ORPHAN_ERROR, now=now)
    return raised


async def job_failed(factory, *, job_id, kind: str, error: Optional[str], deployment_id=None,
                     deployment_name: Optional[str] = None, attempts: Optional[int] = None,
                     now: Optional[datetime] = None) -> bool:
    """R131. `error` is the job's stored error: already a fixed, redacted sentence (`child.classify`,
    R117's cap and kill sentences, `jobs.ORPHAN_ERROR`). False when nothing is raised for it."""
    text = (error or "")[:ERROR_MAX_CHARS]
    if text.startswith(SNAPSHOT_FAILED_PREFIX):
        return False  # the snapshot's own incident says it (R129)
    cycle = kind == CYCLE_KIND
    if text.startswith(REFUSED_PREFIX):
        key, alert_kind, verb = f"{PREFIX}job_refused:{kind}", JOB_REFUSED_KIND, "was refused"
        severity = "P2" if cycle else "P3"
    else:
        key, alert_kind, verb = f"{PREFIX}job_failed:{kind}", JOB_FAILED_KIND, "failed"
        severity = "P1" if cycle else "P2"
    if deployment_id is not None:
        key += f":{deployment_id}"  # the title names the deployment, and a bump keeps the title
    where = f" for {deployment_name}" if deployment_name else ""
    detail = {"job_id": str(job_id), "kind": kind,
              "deployment_id": None if deployment_id is None else str(deployment_id),
              "deployment_name": deployment_name, "attempts": attempts, "error": text or None}
    return await _raise(factory, incident_key=key, severity=severity, kind=alert_kind,
                        title=f"A {kind} job{where} {verb}", detail=detail, now=now)
