"""R72: the API's alert watcher (spec Q12, intent §11 "Alerts" and §16).

`server/services/quant/alerts.py::tick` against the shared test database, with
the sender and the clock injected: no test opens an SMTP connection. Times are
New York wall-clock on chosen days - 2026-11-30 is a Monday session day,
2026-11-26 Thanksgiving, 2026-11-28 a Saturday - and `PRE_OPEN` (08:00 there)
is before both the heartbeat window and the digest, so a case about one step
does not set off the others.
"""

import asyncio
import inspect
import json
import types
import uuid
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from unittest.mock import AsyncMock, patch
from zoneinfo import ZoneInfo

import aiosmtplib
import pytest
import pytest_asyncio
from sqlalchemy import select, update
from structlog.testing import capture_logs

from server.models.quant import (
    QuantAccountNavDaily,
    QuantAlert,
    QuantEvent,
    QuantFill,
    QuantOrder,
    QuantRiskEvent,
    QuantWorkerHeartbeat,
)
from server.services import notification_service
from server.services.quant import alerts
from server.services.quant.common import as_utc
from tests.backend.hunter_helpers import db_session
from tests.backend.quant.quant_api_helpers import reset_quant

NY = ZoneInfo("America/New_York")
SESSION_DAY = date(2026, 11, 30)  # Monday
NEXT_SESSION_DAY = date(2026, 12, 1)
THANKSGIVING = date(2026, 11, 26)
SATURDAY = date(2026, 11, 28)
SUNDAY = date(2026, 11, 29)


def ny(day: date, hour: int, minute: int = 0, second: int = 0) -> datetime:
    return datetime(day.year, day.month, day.day, hour, minute, second, tzinfo=NY).astimezone(timezone.utc)


PRE_OPEN = ny(SESSION_DAY, 8)
MARKET = ny(SESSION_DAY, 10)
EVENING = ny(SESSION_DAY, 18, 5)


@pytest_asyncio.fixture(autouse=True)
async def _clean_quant(setup_db):
    await reset_quant()
    yield
    await reset_quant()


class Outbox:
    """An injected `send`: records each mail and answers from `results` (True once they run out)."""

    def __init__(self, results=()):
        self.sent: list[tuple[str, list[str]]] = []
        self.results = list(results)

    async def __call__(self, subject, lines):
        self.sent.append((subject, list(lines)))
        result = self.results.pop(0) if self.results else True
        if isinstance(result, Exception):
            raise result
        return result

    @property
    def subjects(self) -> list[str]:
        return [subject for subject, _ in self.sent]


async def _tick(outbox: Outbox, now: datetime) -> alerts.TickReport:
    report = await alerts.tick(db_session, now=now, send=outbox)
    assert report.errors == []
    return report


async def _alert(severity: str, title: str = "Order rejected for SPY", *, kind: str = "order_rejected",
                 seen: datetime = PRE_OPEN, **values) -> uuid.UUID:
    alert_id = uuid.uuid4()
    async with db_session() as db:
        db.add(QuantAlert(id=alert_id, incident_key=f"worker:test:{alert_id}", severity=severity, kind=kind,
                          source="worker", title=title, first_seen_at=seen, last_seen_at=seen, **values))
        await db.commit()
    return alert_id


async def _alerts(severity: str, count: int, *, start: datetime = PRE_OPEN) -> list[uuid.UUID]:
    """`count` alerts, first seen a second apart so their order is fixed."""
    ids = []
    for i in range(count):
        ids.append(await _alert(severity, f"{severity} incident {i}", seen=start + timedelta(seconds=i)))
    return ids


async def _row(alert_id: uuid.UUID) -> QuantAlert:
    async with db_session() as db:
        return (await db.execute(
            select(QuantAlert).where(QuantAlert.id == alert_id).execution_options(populate_existing=True)
        )).scalar_one()


async def _acknowledge(alert_id: uuid.UUID, at: datetime) -> None:
    async with db_session() as db:
        await db.execute(update(QuantAlert).where(QuantAlert.id == alert_id).values(acknowledged_at=at))
        await db.commit()


async def _heartbeat(beat_at: datetime) -> None:
    async with db_session() as db:
        db.add(QuantWorkerHeartbeat(worker_id=f"worker-{uuid.uuid4().hex[:8]}", beat_at=beat_at,
                                    started_at=beat_at - timedelta(hours=1)))
        await db.commit()


async def _api_incidents() -> list[QuantAlert]:
    async with db_session() as db:
        return list((await db.execute(
            select(QuantAlert).where(QuantAlert.incident_key == alerts.HEARTBEAT_INCIDENT)
            .order_by(QuantAlert.first_seen_at).execution_options(populate_existing=True)
        )).scalars().all())


async def _digest_events() -> list[dict]:
    async with db_session() as db:
        return list((await db.execute(
            select(QuantEvent.payload).where(QuantEvent.kind == alerts.DIGEST_EVENT).order_by(QuantEvent.occurred_at)
        )).scalars().all())


async def _seed_trading_day(day: date) -> None:
    """A NAV for `day`, one order and one fill that day, one order the day before,
    and one allocation proposal awaiting the owner."""
    async with db_session() as db:
        db.add(QuantAccountNavDaily(session_date=day, equity=Decimal("100000.00"), cash=Decimal("2500.00"),
                                    gross_exposure=Decimal("97500.00"), daily_return=0.0123, drawdown=-0.02))
        for created, suffix in ((ny(day, 15, 45), "today"), (ny(day, 15, 45) - timedelta(days=1), "before")):
            db.add(QuantOrder(cycle_id=f"cycle-{suffix}", client_order_id=f"coid-{suffix}-{uuid.uuid4().hex[:8]}",
                              permaticker=199059, symbol="SPY", side="buy", order_type="market", intent="rebalance",
                              quantity=Decimal("3"), created_at=created))
        db.add(QuantFill(source="internal_cross", permaticker=199059, symbol="SPY", side="buy", quantity=Decimal("3"),
                         price=Decimal("600.00"), filled_at=ny(day, 16), session_date=day))
        db.add(QuantRiskEvent(scope="allocation", kind="kill_criteria_halve", action="propose"))
        await db.commit()


# --- the cases ---------------------------------------------------------------------------------------------


async def case_p1_immediate():
    alert_id = await _alert("P1")
    outbox = Outbox()
    report = await _tick(outbox, PRE_OPEN)
    assert report.emailed == [alert_id] and report.failed == [] and not report.heartbeat_alert
    assert outbox.subjects == ["P1: Order rejected for SPY"]
    assert "P1 alert: Order rejected for SPY" in outbox.sent[0][1]
    row = await _row(alert_id)
    assert row.email_count == 1 and as_utc(row.last_emailed_at) == PRE_OPEN


async def case_p1_repeats_after_30_min():
    alert_id = await _alert("P1")
    outbox = Outbox()
    await _tick(outbox, PRE_OPEN)
    report = await _tick(outbox, PRE_OPEN + alerts.P1_REPEAT)
    assert report.emailed == [alert_id] and len(outbox.sent) == 2
    assert any("This is reminder 1." in line for line in outbox.sent[1][1])
    row = await _row(alert_id)
    assert row.email_count == 2 and as_utc(row.last_emailed_at) == PRE_OPEN + alerts.P1_REPEAT


async def case_p1_not_before_30_min():
    alert_id = await _alert("P1")
    outbox = Outbox()
    await _tick(outbox, PRE_OPEN)
    report = await _tick(outbox, PRE_OPEN + alerts.P1_REPEAT - timedelta(seconds=1))
    assert report.emailed == [] and report.attempts == 0 and len(outbox.sent) == 1
    assert (await _row(alert_id)).email_count == 1


async def case_p1_stops_after_ack():
    alert_id = await _alert("P1")
    outbox = Outbox()
    await _tick(outbox, PRE_OPEN)
    await _acknowledge(alert_id, PRE_OPEN + timedelta(minutes=5))
    for minutes in (30, 60, 89):  # 09:29 New York, before the heartbeat window opens
        assert (await _tick(outbox, PRE_OPEN + timedelta(minutes=minutes))).emailed == []
    assert len(outbox.sent) == 1 and (await _row(alert_id)).email_count == 1


async def case_p2_once():
    alert_id = await _alert("P2", "Fill slippage above model for QQQ", kind="slippage")
    outbox = Outbox()
    first = await _tick(outbox, PRE_OPEN)
    later = [await _tick(outbox, PRE_OPEN + timedelta(minutes=m)) for m in (1, 30, 60)]
    assert first.emailed == [alert_id] and all(r.emailed == [] for r in later)
    assert outbox.subjects == ["P2: Fill slippage above model for QQQ"]
    assert "A P2 is emailed once." in outbox.sent[0][1]
    assert (await _row(alert_id)).email_count == 1


async def case_p3_digest_once_per_day():
    await _seed_trading_day(SESSION_DAY)
    first_p3 = await _alert("P3", "Rebalance drift on TLT", kind="drift", seen=ny(SESSION_DAY, 11))
    acked_p3 = await _alert("P3", "Already handled", kind="drift", seen=ny(SESSION_DAY, 11),
                            acknowledged_at=ny(SESSION_DAY, 12))
    outbox = Outbox()

    report = await _tick(outbox, EVENING)
    assert report.digest_sent and report.digest_alerts == [first_p3]
    assert outbox.subjects == ["P3 digest for 2026-11-30"]
    lines = outbox.sent[0][1]
    assert lines[0] == "Daily digest for 2026-11-30 (New York)."
    assert "Account at the 2026-11-30 close: equity 100,000.00; day return +1.23%; drawdown -2.00%." in lines
    assert "Today: 1 order, 1 fill." in lines
    assert "Open risk events (allocation proposals awaiting a decision): 1." in lines
    assert any(line.startswith("- Rebalance drift on TLT [drift]") for line in lines)
    assert not any("Already handled" in line for line in lines)
    assert (await _row(first_p3)).email_count == 1 and (await _row(acked_p3)).email_count == 0
    assert await _digest_events() == [{"date": "2026-11-30"}]

    # A P3 raised after the day's digest waits for the next one.
    second_p3 = await _alert("P3", "Rebalance drift on GLD", kind="drift", seen=EVENING + timedelta(minutes=10))
    for minutes in (25, 120, 300):
        assert not (await _tick(outbox, EVENING + timedelta(minutes=minutes))).digest_sent
    assert len(outbox.sent) == 1 and (await _row(second_p3)).email_count == 0

    report = await _tick(outbox, ny(NEXT_SESSION_DAY, 18))
    assert report.digest_sent and report.digest_alerts == [second_p3]
    assert outbox.subjects[-1] == "P3 digest for 2026-12-01"
    assert not any("Rebalance drift on TLT" in line for line in outbox.sent[-1][1])
    assert await _digest_events() == [{"date": "2026-11-30"}, {"date": "2026-12-01"}]


async def case_p3_not_before_18h():
    alert_id = await _alert("P3", "Rebalance drift on TLT", kind="drift", seen=ny(SESSION_DAY, 11))
    outbox = Outbox()
    for now in (ny(SESSION_DAY, 16, 30), ny(SESSION_DAY, 17, 59, 59)):
        assert not (await _tick(outbox, now)).digest_sent
    assert outbox.sent == [] and await _digest_events() == []
    report = await _tick(outbox, ny(SESSION_DAY, 18))
    assert report.digest_sent and report.digest_alerts == [alert_id]


async def case_p3_quiet_day_sends_nothing():
    # No P3, no order, no fill and no NAV for the day: no mail and no event, so a
    # P3 raised later that evening still gets that day's digest.
    outbox = Outbox()
    assert not (await _tick(outbox, EVENING)).digest_sent
    assert outbox.sent == [] and await _digest_events() == []
    alert_id = await _alert("P3", "Late drift", kind="drift", seen=EVENING + timedelta(minutes=30))
    report = await _tick(outbox, EVENING + timedelta(minutes=31))
    assert report.digest_sent and report.digest_alerts == [alert_id]
    assert "Account: no NAV recorded yet." in outbox.sent[0][1]


async def case_heartbeat_missed_in_market_hours():
    await _heartbeat(MARKET - alerts.HEARTBEAT_STALE)
    outbox = Outbox()
    assert not (await _tick(outbox, MARKET)).heartbeat_alert  # exactly two minutes old: still fresh
    assert await _api_incidents() == [] and outbox.sent == []

    later = MARKET + timedelta(seconds=1)
    report = await _tick(outbox, later)
    assert report.heartbeat_alert
    [incident] = await _api_incidents()
    assert (incident.severity, incident.source, incident.kind, incident.occurrences) == ("P1", "api", "heartbeat_missed", 1)
    assert incident.detail == {"last_beat_at": (MARKET - alerts.HEARTBEAT_STALE).isoformat(), "age_seconds": 121}
    # Raised and emailed in the same tick: a P1 goes out at once.
    assert report.emailed == [incident.id]
    assert outbox.subjects == [f"P1: {alerts.HEARTBEAT_TITLE}"]


async def case_heartbeat_ignored_out_of_hours():
    outbox = Outbox()  # no heartbeat at all
    for now in (ny(SESSION_DAY, 3), ny(SESSION_DAY, 9, 29, 59), ny(SESSION_DAY, 16), ny(SESSION_DAY, 17)):
        assert not alerts.in_regular_hours(now)
        assert not (await _tick(outbox, now)).heartbeat_alert
    assert await _api_incidents() == [] and outbox.sent == []
    assert (await _tick(outbox, ny(SESSION_DAY, 9, 30))).heartbeat_alert  # the open is in


async def case_heartbeat_ignored_on_holiday_or_weekend():
    outbox = Outbox()  # no heartbeat at all
    for day in (THANKSGIVING, SATURDAY, SUNDAY):
        now = ny(day, 11)
        assert not alerts.in_regular_hours(now)
        assert not (await _tick(outbox, now)).heartbeat_alert
    assert await _api_incidents() == [] and outbox.sent == []


async def case_dedupe_open_incident():
    outbox = Outbox()  # no heartbeat has ever been written
    first = await _tick(outbox, MARKET)
    second = await _tick(outbox, MARKET + timedelta(minutes=1))
    assert first.heartbeat_alert and second.heartbeat_alert
    [incident] = await _api_incidents()
    assert incident.occurrences == 2 and incident.detail == {"last_beat_at": None, "age_seconds": None}
    assert as_utc(incident.first_seen_at) == MARKET and as_utc(incident.last_seen_at) == MARKET + timedelta(minutes=1)
    assert len(outbox.sent) == 1 and second.emailed == []

    # Once acknowledged, the next missed beat is a new incident, mailed at once.
    await _acknowledge(incident.id, MARKET + timedelta(minutes=2))
    third = await _tick(outbox, MARKET + timedelta(minutes=3))
    old, new = await _api_incidents()
    assert old.id == incident.id and new.id != incident.id and new.occurrences == 1
    assert third.emailed == [new.id] and len(outbox.sent) == 2


async def case_failed_send_retries_next_tick():
    p1 = await _alert("P1")
    p2 = await _alert("P2", "Broker error streak", kind="broker_errors")
    p3 = await _alert("P3", "Rebalance drift on TLT", kind="drift")
    # The P1 send returns False, the P2 send raises, then the digest returns False.
    outbox = Outbox([False, RuntimeError("relay down"), False])
    report = await alerts.tick(db_session, now=EVENING, send=outbox)
    assert report.errors == [] and report.emailed == [] and not report.digest_sent
    assert report.failed == [p1, p2, p3] and report.attempts == 3
    for alert_id in (p1, p2, p3):
        row = await _row(alert_id)
        assert row.email_count == 0 and row.last_emailed_at is None
    assert await _digest_events() == []

    report = await _tick(outbox, EVENING + timedelta(minutes=1))
    assert report.emailed == [p1, p2] and report.digest_sent and report.digest_alerts == [p3]
    assert [(await _row(a)).email_count for a in (p1, p2, p3)] == [1, 1, 1]


async def case_cap_per_tick():
    p2s = await _alerts("P2", alerts.MAX_EMAILS_PER_TICK, start=PRE_OPEN)
    p1s = await _alerts("P1", 3, start=PRE_OPEN + timedelta(minutes=5))  # newer than every P2, still first
    p3 = await _alert("P3", "Rebalance drift on TLT", kind="drift")
    outbox = Outbox()
    now = ny(SESSION_DAY, 18)

    first = await _tick(outbox, now)
    assert first.attempts == alerts.MAX_EMAILS_PER_TICK == len(outbox.sent)
    assert first.emailed[:3] == p1s and first.emailed[3:] == p2s[:17]
    assert not first.digest_sent

    second = await _tick(outbox, now + timedelta(minutes=1))
    assert second.emailed == p2s[17:] and second.digest_sent and second.digest_alerts == [p3]
    assert second.attempts == 4


CASES = {
    name.removeprefix("case_"): fn for name, fn in dict(globals()).items() if name.startswith("case_")
}


@pytest.mark.asyncio
@pytest.mark.parametrize("case", list(CASES))
async def test_watcher(case):
    await CASES[case]()


def test_every_required_case_is_present():
    assert {
        "p1_immediate", "p1_repeats_after_30_min", "p1_not_before_30_min", "p1_stops_after_ack", "p2_once",
        "p3_digest_once_per_day", "p3_not_before_18h", "heartbeat_missed_in_market_hours",
        "heartbeat_ignored_out_of_hours", "heartbeat_ignored_on_holiday_or_weekend", "dedupe_open_incident",
        "failed_send_retries_next_tick", "cap_per_tick",
    } <= set(CASES)


# --- the sender --------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_an_alert_title_reaches_the_html_escaped():
    """Through the real `send_quant_alert`, with only the SMTP call patched: a worker-written
    title is untrusted text in the HTML part, and the subject stays one header line."""
    await _alert("P1", "Fill for <script>alert('x')</script> & BRK.B\r\nBcc: someone@example.com")
    send = AsyncMock(return_value=({}, "OK"))
    with patch.object(notification_service.aiosmtplib, "send", send), capture_logs() as logs:
        report = await alerts.tick(db_session, now=PRE_OPEN)  # the default sender
    assert report.errors == [] and len(report.emailed) == 1
    message = send.await_args.args[0]
    assert message["Subject"] == (
        "[Quant] P1: Fill for <script>alert('x')</script> & BRK.B Bcc: someone@example.com"
    )
    assert message["Bcc"] is None and message["To"] == notification_service.ADMIN_EMAIL
    html = message.get_body(("html",)).get_content()
    assert "<script>" not in html
    assert "Fill for &lt;script&gt;alert(&#x27;x&#x27;)&lt;/script&gt; &amp; BRK.B" in html
    plain = message.get_body(("plain",)).get_content()
    assert "P1 alert: Fill for <script>alert('x')</script> & BRK.B" in plain
    [entry] = [e for e in logs if e["event"].startswith("quant_alert_email_")]
    assert entry["event"] == "quant_alert_email_sent"
    assert notification_service.ADMIN_EMAIL not in json.dumps(logs, default=str)


@pytest.mark.asyncio
async def test_send_quant_alert_failure_returns_false_and_logs_no_address():
    recipient = f"owner-{uuid.uuid4().hex[:8]}@example.com"
    send = AsyncMock(side_effect=aiosmtplib.SMTPRecipientRefused(550, f"<{recipient}> refused", recipient))
    with patch.object(notification_service.aiosmtplib, "send", send), capture_logs() as logs:
        delivered = await notification_service.send_quant_alert("P2: x", ["line"], recipient=recipient)
    assert delivered is False
    [entry] = [e for e in logs if e["event"].startswith("quant_alert_email_")]
    assert entry["event"] == "quant_alert_email_send_failed"
    assert entry["error"] == "SMTPRecipientRefused" and entry["smtp_code"] == 550
    assert recipient not in json.dumps(logs, default=str)


# --- the loop and the lifespan -----------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_loop_survives_a_failed_tick_and_reraises_cancellation(monkeypatch):
    seen: list[datetime] = []
    third = asyncio.Event()

    async def fake_tick(session_factory, *, now, send=None):
        seen.append(now)
        if len(seen) == 1:
            raise RuntimeError("database away")
        if len(seen) == 3:
            third.set()
        return alerts.TickReport()

    monkeypatch.setattr(alerts, "tick", fake_tick)
    with capture_logs() as logs:
        task = asyncio.create_task(alerts.run_alert_watcher(interval=0, session_factory=object, clock=lambda: PRE_OPEN))
        await asyncio.wait_for(third.wait(), 5)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    assert seen[:3] == [PRE_OPEN] * 3
    events = [e["event"] for e in logs]
    assert "quant_alert_watcher_failed" in events and events[-1] == "quant_alert_watcher_cancelled"


@pytest.mark.asyncio
@pytest.mark.parametrize("enabled", [False, True])
async def test_lifespan_starts_the_watcher_only_when_enabled(monkeypatch, enabled):
    """`server.main.lifespan` outside TESTING, with task creation recorded rather than run."""
    from server import main

    loop = asyncio.get_running_loop()
    started: list[str] = []

    def create_task(coro, *, name=None):
        started.append(name)
        if inspect.iscoroutine(coro):
            coro.close()
        return loop.create_task(asyncio.sleep(3600), name=name)

    async def nothing():
        return None

    monkeypatch.setattr(main, "asyncio", types.SimpleNamespace(create_task=create_task, gather=asyncio.gather))
    monkeypatch.setenv("TESTING", "false")
    monkeypatch.setattr(main.settings, "QUANT_ENABLED", enabled)
    monkeypatch.setattr(main.kafka_stream, "save_batch", nothing)
    monkeypatch.setattr(main.kafka_stream, "drain_background_tasks", nothing)
    monkeypatch.setattr(main, "engine", types.SimpleNamespace(dispose=nothing))

    async with main.lifespan(main.app):
        pass

    assert "hunter-retention" in started  # the block TESTING skips did run
    assert ("quant-alert-watcher" in started) is enabled
