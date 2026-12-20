"""Quant's alert watcher (ADR-035, intent §11 "Alerts" and §16, spec Q12 / R72).

A lifespan task in the API (`server/main.py`, only while `QUANT_ENABLED`), never
the worker: the worker writes `quant.alerts` rows through `db.raise_alert`
under `worker:` keys and has no SMTP credential. Each tick:

1. **Heartbeat** - during NYSE regular hours (09:30-16:00 New York on a session
   day), a newest `worker_heartbeats.beat_at` older than two minutes, or none,
   opens or bumps the `api:heartbeat` P1 (`source = 'api'`), the same
   `ON CONFLICT` upsert `raise_alert` uses on the open-incident index.
   Outside those hours, a newest beat more than ten minutes old opens or bumps
   the `api:heartbeat_gap` P2 instead (R132). A worker that has never beaten
   is left to the in-hours P1: an empty table is a fresh install, not a gap.
2. **P1** - every unacknowledged P1 is emailed at once, then again whenever its
   last email is 30 minutes old, until the owner acknowledges it.
3. **P2** - every unacknowledged P2 that was never emailed, once.
4. **P3** - one digest per New York date once it is 18:00 there: the latest
   account NAV, the day's order and fill counts, the open allocation proposals
   and the P3 alerts not yet emailed. De-duplicated by an `events` row
   (`kind = 'alert_digest_sent'`, `payload = {"date": "YYYY-MM-DD"}`) looked
   up before sending and written after a successful send. A day with no P3
   alert, no order, no fill and no NAV for that date sends nothing.

Each step reads in its own session and closes it before any mail goes out; each
email's bookkeeping (`last_emailed_at`, `email_count + 1`) is its own commit, so
a crash re-sends at most the one message in flight, never a batch. A failed
send changes nothing and the next tick retries it. At most
`MAX_EMAILS_PER_TICK` sends are attempted a tick, P1 first.

What goes in a mail: an alert's severity, title, kind, counts and times, and
the digest's figures - never `detail` (the owner reads that on the page), a
credential or a broker account identifier. Titles are the worker's text and
`send_quant_alert` escapes them.

Single instance, like the rest of the API's loops (ADR-012): two watchers would
each email the same incident.
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta, timezone
from typing import Any, Optional

import structlog
from sqlalchemy import func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.quant import (
    QuantAccountNavDaily,
    QuantAlert,
    QuantEvent,
    QuantFill,
    QuantOrder,
    QuantRiskEvent,
    QuantWorkerHeartbeat,
)
# Standard library only: the holiday rule the worker's staleness check uses,
# shared rather than copied. The API never loads the worker's numerics (R4).
from server.quant_worker.data.calendar import MARKET_TZ, is_session_day
from server.services import notification_service
from server.services.hunter.common import dialect_insert
from server.services.quant.common import as_utc, utcnow

logger = structlog.get_logger(__name__)

WATCH_INTERVAL_SECONDS = 60
HEARTBEAT_STALE = timedelta(minutes=2)
HEARTBEAT_GAP = timedelta(minutes=10)  # outside regular hours (R132)
P1_REPEAT = timedelta(minutes=30)
DIGEST_AFTER = time(18, 0)  # New York
MAX_EMAILS_PER_TICK = 20
# A digest names at most this many P3 alerts; the rest wait for the next one.
DIGEST_MAX_ALERTS = 50
# One send's ceiling on top of the SMTP client's own connect timeout.
SEND_TIMEOUT_SECONDS = 30

REGULAR_OPEN = time(9, 30)
REGULAR_CLOSE = time(16, 0)

# The API's incident keys; the alert guard keeps the worker off this prefix.
API_INCIDENT_PREFIX = "api:"
HEARTBEAT_INCIDENT = "api:heartbeat"
HEARTBEAT_KIND = "heartbeat_missed"
HEARTBEAT_TITLE = "Quant worker heartbeat missed during market hours"
HEARTBEAT_GAP_INCIDENT = "api:heartbeat_gap"
HEARTBEAT_GAP_KIND = "heartbeat_gap"
HEARTBEAT_GAP_TITLE = "Quant worker heartbeat silent for over 10 minutes outside market hours"
# The phases `jobs.WorkerStatus.state` writes. The worker writes the heartbeat row, and an `api:`
# incident's detail is the API's: anything else is recorded as unknown, not copied.
WORKER_PHASES = frozenset({"running", "idle", "stopped"})
DIGEST_EVENT = "alert_digest_sent"

Sender = Callable[[str, Sequence[str]], Awaitable[bool]]
SessionFactory = Callable[[], Any]


@dataclass
class TickReport:
    """What one tick did, for the loop's log line and for the tests."""

    heartbeat_alert: bool = False
    heartbeat_gap_alert: bool = False
    emailed: list[uuid.UUID] = field(default_factory=list)
    failed: list[uuid.UUID] = field(default_factory=list)
    digest_sent: bool = False
    digest_alerts: list[uuid.UUID] = field(default_factory=list)
    attempts: int = 0
    errors: list[str] = field(default_factory=list)

    @property
    def busy(self) -> bool:
        return bool(self.heartbeat_alert or self.heartbeat_gap_alert or self.attempts or self.errors)


@dataclass(frozen=True)
class _Pending:
    """An alert read in one session and mailed after it closed."""

    id: uuid.UUID
    severity: str
    kind: str
    title: str
    occurrences: int
    email_count: int
    first_seen_at: Optional[datetime]
    last_seen_at: Optional[datetime]

    @classmethod
    def of(cls, row: QuantAlert) -> "_Pending":
        return cls(id=row.id, severity=row.severity, kind=row.kind, title=row.title or "",
                   occurrences=int(row.occurrences or 1), email_count=int(row.email_count or 0),
                   first_seen_at=as_utc(row.first_seen_at), last_seen_at=as_utc(row.last_seen_at))


# --- time ----------------------------------------------------------------------------------------


def _aware(now: datetime) -> datetime:
    return now if now.tzinfo else now.replace(tzinfo=timezone.utc)


def in_regular_hours(now: datetime) -> bool:
    """09:30 <= New York time < 16:00 on an NYSE session day (weekends and the
    regular full-day holidays excluded)."""
    local = _aware(now).astimezone(MARKET_TZ)
    return is_session_day(local.date()) and REGULAR_OPEN <= local.time() < REGULAR_CLOSE


def _day_bounds(day: date) -> tuple[datetime, datetime]:
    """A New York calendar date as a half-open UTC interval."""
    start = datetime.combine(day, time(0, 0), tzinfo=MARKET_TZ)
    end = datetime.combine(day + timedelta(days=1), time(0, 0), tzinfo=MARKET_TZ)
    return start.astimezone(timezone.utc), end.astimezone(timezone.utc)


def _when(value: Optional[datetime]) -> str:
    if value is None:
        return "unknown"
    value = _aware(value)
    local = value.astimezone(MARKET_TZ)
    return f"{value.astimezone(timezone.utc):%Y-%m-%d %H:%M} UTC ({local:%H:%M} New York)"


# --- step 1: the heartbeat -----------------------------------------------------------------------


async def raise_api_alert(
    db: AsyncSession,
    *,
    incident_key: str,
    severity: str,
    kind: str,
    title: str,
    detail: Optional[dict] = None,
    now: datetime,
) -> None:
    """Open an API incident, or bump the open one with this key, and commit:
    `server/quant_worker/db.py::raise_alert`'s upsert, with `source = 'api'`."""
    if not incident_key.startswith(API_INCIDENT_PREFIX):
        raise ValueError(f"an API incident key must start with {API_INCIDENT_PREFIX!r}")
    table = QuantAlert.__table__
    insert = dialect_insert(db)(table).values(
        incident_key=incident_key, severity=severity, kind=kind, source="api", title=title[:200],
        detail=detail, first_seen_at=now, last_seen_at=now,
    )
    statement = insert.on_conflict_do_update(
        index_elements=[table.c.incident_key],
        index_where=table.c.acknowledged_at.is_(None),
        set_={
            "detail": insert.excluded.detail,
            "last_seen_at": insert.excluded.last_seen_at,
            "occurrences": table.c.occurrences + 1,
            "updated_at": func.now(),
        },
    )
    await db.execute(statement)
    await db.commit()


async def check_heartbeat(session_factory: SessionFactory, now: datetime) -> bool:
    """True when the `api:heartbeat` P1 was opened or bumped."""
    if not in_regular_hours(now):
        return False
    async with session_factory() as db:
        newest = (await db.execute(
            select(QuantWorkerHeartbeat.beat_at).order_by(QuantWorkerHeartbeat.beat_at.desc()).limit(1)
        )).scalar_one_or_none()
        newest = as_utc(newest)
        if newest is not None and now - newest <= HEARTBEAT_STALE:
            return False
        detail = {
            "last_beat_at": None if newest is None else newest.isoformat(),
            "age_seconds": None if newest is None else int((now - newest).total_seconds()),
        }
        await raise_api_alert(db, incident_key=HEARTBEAT_INCIDENT, severity="P1", kind=HEARTBEAT_KIND,
                              title=HEARTBEAT_TITLE, detail=detail, now=now)
    return True


async def check_heartbeat_gap(session_factory: SessionFactory, now: datetime) -> bool:
    """True when the `api:heartbeat_gap` P2 was opened or bumped (R132): outside
    regular hours, the newest beat is more than `HEARTBEAT_GAP` old. A clean stop
    counts too - nothing runs the evening ingest while the worker is down - and
    the detail says which it was."""
    if in_regular_hours(now):
        return False
    async with session_factory() as db:
        newest = (await db.execute(
            select(QuantWorkerHeartbeat.beat_at, QuantWorkerHeartbeat.state)
            .order_by(QuantWorkerHeartbeat.beat_at.desc()).limit(1)
        )).first()
        if newest is None:
            return False
        beat_at = as_utc(newest.beat_at)
        if beat_at is None or now - beat_at <= HEARTBEAT_GAP:
            return False
        state = newest.state if isinstance(newest.state, dict) else {}
        phase = state.get("phase")
        detail = {
            "last_beat_at": beat_at.isoformat(),
            "age_seconds": int((now - beat_at).total_seconds()),
            "last_phase": phase if isinstance(phase, str) and phase in WORKER_PHASES else None,
        }
        await raise_api_alert(db, incident_key=HEARTBEAT_GAP_INCIDENT, severity="P2", kind=HEARTBEAT_GAP_KIND,
                              title=HEARTBEAT_GAP_TITLE, detail=detail, now=now)
    return True


async def _heartbeat_step(session_factory: SessionFactory, now: datetime, _send: Sender, report: TickReport) -> None:
    report.heartbeat_alert = await check_heartbeat(session_factory, now)
    report.heartbeat_gap_alert = await check_heartbeat_gap(session_factory, now)


# --- steps 2 and 3: P1 and P2 --------------------------------------------------------------------


async def _due(session_factory: SessionFactory, now: datetime, limit: int) -> list[_Pending]:
    """P1s due (never mailed, or last mailed 30 minutes ago or more), then P2s never mailed."""
    if limit <= 0:
        return []
    open_ = QuantAlert.acknowledged_at.is_(None)
    async with session_factory() as db:
        p1 = (await db.execute(
            select(QuantAlert)
            .where(open_, QuantAlert.severity == "P1",
                   or_(QuantAlert.last_emailed_at.is_(None), QuantAlert.last_emailed_at <= now - P1_REPEAT))
            .order_by(QuantAlert.last_emailed_at.is_not(None), QuantAlert.last_emailed_at, QuantAlert.first_seen_at,
                      QuantAlert.id)
            .limit(limit)
        )).scalars().all()
        due = [_Pending.of(row) for row in p1]
        if len(due) < limit:
            p2 = (await db.execute(
                select(QuantAlert)
                .where(open_, QuantAlert.severity == "P2", QuantAlert.email_count == 0)
                .order_by(QuantAlert.first_seen_at, QuantAlert.id)
                .limit(limit - len(due))
            )).scalars().all()
            due.extend(_Pending.of(row) for row in p2)
    return due


def _alert_mail(alert: _Pending) -> tuple[str, list[str]]:
    lines = [
        f"{alert.severity} alert: {alert.title}",
        f"Kind: {alert.kind}",
        f"First seen: {_when(alert.first_seen_at)}",
        f"Last seen: {_when(alert.last_seen_at)} ({alert.occurrences} occurrence{'' if alert.occurrences == 1 else 's'})",
    ]
    if alert.severity == "P1":
        reminder = "" if alert.email_count == 0 else f" This is reminder {alert.email_count}."
        lines.append(f"A P1 is emailed again every 30 minutes until it is acknowledged.{reminder}")
    else:
        lines.append("A P2 is emailed once.")
    return f"{alert.severity}: {alert.title}", lines


async def _mark_emailed(session_factory: SessionFactory, ids: Sequence[uuid.UUID], now: datetime,
                        event: Optional[QuantEvent] = None) -> None:
    """One commit: the alerts' email bookkeeping, and the digest's event row with it."""
    async with session_factory() as db:
        if ids:
            await db.execute(
                update(QuantAlert).where(QuantAlert.id.in_(list(ids)))
                .values(last_emailed_at=now, email_count=QuantAlert.email_count + 1)
            )
        if event is not None:
            db.add(event)
        await db.commit()


async def _deliver(send: Sender, subject: str, lines: Sequence[str]) -> bool:
    """A send that cannot hang the tick and whose failure is a False, not an exception."""
    try:
        async with asyncio.timeout(SEND_TIMEOUT_SECONDS):
            return bool(await send(subject, lines))
    except asyncio.CancelledError:
        raise
    except Exception as exc:  # noqa: BLE001 - a broken send is a failed send; the next tick retries
        logger.error("quant_alert_send_raised", error=type(exc).__name__)
        return False


async def email_due(session_factory: SessionFactory, now: datetime, send: Sender, report: TickReport) -> None:
    for alert in await _due(session_factory, now, MAX_EMAILS_PER_TICK - report.attempts):
        subject, lines = _alert_mail(alert)
        report.attempts += 1
        if not await _deliver(send, subject, lines):
            report.failed.append(alert.id)
            continue
        await _mark_emailed(session_factory, [alert.id], now)
        report.emailed.append(alert.id)


# --- step 4: the P3 digest -----------------------------------------------------------------------


async def _digest_already_sent(db: AsyncSession, day: date, now: datetime) -> bool:
    """Looked up in Python rather than by a JSON path, which reads the same on
    PostgreSQL and SQLite; the window holds a day's rows or two."""
    rows = (await db.execute(
        select(QuantEvent.payload)
        .where(QuantEvent.kind == DIGEST_EVENT, QuantEvent.occurred_at >= now - timedelta(days=3))
    )).scalars().all()
    stamp = day.isoformat()
    return any(isinstance(payload, dict) and payload.get("date") == stamp for payload in rows)


def _pct(value: Optional[float]) -> str:
    return "n/a" if value is None else f"{float(value) * 100:+.2f}%"


async def _digest(db: AsyncSession, day: date) -> Optional[tuple[list[uuid.UUID], list[str]]]:
    """The digest's alert ids and lines, or None on a day with nothing to report."""
    start, end = _day_bounds(day)
    nav = (await db.execute(
        select(QuantAccountNavDaily).order_by(QuantAccountNavDaily.session_date.desc()).limit(1)
    )).scalar_one_or_none()
    orders = int(await db.scalar(
        select(func.count()).select_from(QuantOrder).where(QuantOrder.created_at >= start, QuantOrder.created_at < end)
    ) or 0)
    fills = int(await db.scalar(
        select(func.count()).select_from(QuantFill).where(QuantFill.session_date == day)
    ) or 0)
    proposals = int(await db.scalar(
        select(func.count()).select_from(QuantRiskEvent)
        .where(QuantRiskEvent.scope == "allocation", QuantRiskEvent.decision.is_(None))
    ) or 0)
    p3 = (await db.execute(
        select(QuantAlert)
        .where(QuantAlert.acknowledged_at.is_(None), QuantAlert.severity == "P3", QuantAlert.email_count == 0)
        .order_by(QuantAlert.first_seen_at, QuantAlert.id)
        .limit(DIGEST_MAX_ALERTS + 1)
    )).scalars().all()
    included, more = p3[:DIGEST_MAX_ALERTS], len(p3) > DIGEST_MAX_ALERTS
    traded_today = nav is not None and nav.session_date == day
    if not included and not orders and not fills and not traded_today:
        return None

    lines = [f"Daily digest for {day.isoformat()} (New York)."]
    if nav is None:
        lines.append("Account: no NAV recorded yet.")
    else:
        lines.append(
            f"Account at the {nav.session_date.isoformat()} close: equity {float(nav.equity):,.2f}; "
            f"day return {_pct(nav.daily_return)}; drawdown {_pct(nav.drawdown)}."
        )
    lines.append(f"Today: {orders} order{'' if orders == 1 else 's'}, {fills} fill{'' if fills == 1 else 's'}.")
    lines.append(f"Open risk events (allocation proposals awaiting a decision): {proposals}.")
    if included:
        lines.append(f"P3 alerts ({len(included)}{' shown; more follow in the next digest' if more else ''}):")
        for row in included:
            alert = _Pending.of(row)
            lines.append(f"- {alert.title} [{alert.kind}], last seen {_when(alert.last_seen_at)}, "
                         f"{alert.occurrences} occurrence{'' if alert.occurrences == 1 else 's'}")
    else:
        lines.append("No new P3 alerts.")
    return [row.id for row in included], lines


async def send_digest(session_factory: SessionFactory, now: datetime, send: Sender, report: TickReport) -> None:
    if report.attempts >= MAX_EMAILS_PER_TICK:
        return
    local = _aware(now).astimezone(MARKET_TZ)
    if local.time() < DIGEST_AFTER:
        return
    day = local.date()
    async with session_factory() as db:
        if await _digest_already_sent(db, day, now):
            return
        built = await _digest(db, day)
    if built is None:
        return
    ids, lines = built
    report.attempts += 1
    if not await _deliver(send, f"P3 digest for {day.isoformat()}", lines):
        report.failed.extend(ids)
        return
    event = QuantEvent(kind=DIGEST_EVENT, occurred_at=now, payload={"date": day.isoformat()})
    await _mark_emailed(session_factory, ids, now, event=event)
    report.digest_sent = True
    report.digest_alerts.extend(ids)


# --- the tick and the loop -----------------------------------------------------------------------


async def tick(session_factory: SessionFactory, *, now: datetime, send: Optional[Sender] = None) -> TickReport:
    """One pass of the four steps. A step that raises is logged and skipped so
    the others still run: a heartbeat query that fails must not hold back a P1.
    `send` defaults to `notification_service.send_quant_alert`, looked up at
    call time."""
    send = send or notification_service.send_quant_alert
    # UTC throughout: SQLite stores a timestamp's wall-clock fields, not its offset.
    now = _aware(now).astimezone(timezone.utc)
    report = TickReport()
    for name, step in (("heartbeat", _heartbeat_step), ("email", email_due), ("digest", send_digest)):
        try:
            await step(session_factory, now, send, report)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 - one failed step must not end the tick
            report.errors.append(name)
            logger.error("quant_alert_step_failed", step=name, error=type(exc).__name__)
    return report


async def run_alert_watcher(
    *,
    interval: float = WATCH_INTERVAL_SECONDS,
    session_factory: Optional[SessionFactory] = None,
    clock: Optional[Callable[[], datetime]] = None,
    send: Optional[Sender] = None,
) -> None:
    """Started from the lifespan only while `QUANT_ENABLED`; skipped under TESTING."""
    from server.db.database import AsyncSessionLocal

    factory = session_factory or AsyncSessionLocal
    now = clock or utcnow
    logger.info("quant_alert_watcher_started", interval=interval)
    try:
        while True:
            try:
                report = await tick(factory, now=now(), send=send)
                if report.busy:
                    logger.info(
                        "quant_alert_watcher_tick", heartbeat_alert=report.heartbeat_alert,
                        heartbeat_gap_alert=report.heartbeat_gap_alert,
                        emailed=len(report.emailed), failed=len(report.failed), digest_sent=report.digest_sent,
                        errors=report.errors,
                    )
            except Exception as exc:  # noqa: BLE001 - one bad tick must not end the loop
                logger.error("quant_alert_watcher_failed", error=type(exc).__name__)
            await asyncio.sleep(interval)
    except asyncio.CancelledError:
        logger.info("quant_alert_watcher_cancelled")
        raise
