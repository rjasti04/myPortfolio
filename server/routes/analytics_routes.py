"""Aggregate analytics for the site owner.

Every read the Activity dashboard performs is scoped to one `session_id`, and
every route serving it is shaped `/sessions/{session_id}/...`. Meanwhile
`user_activity_events` has been accumulating nine event types with no way to
ask a question across sessions: how many people reached Contact this month,
which terminal commands anyone actually runs, what the chat has cost.

The per-session funnel algorithm below is the one from `event_controller`
with the session filter removed and a date window in its place - the same
single window-function pass, so the transition edges stay computable in the
database rather than by pulling every event into the process. Steps,
transitions and the total are three branches of one statement over that pass.

The visitor-facing Session activity tab is deliberately untouched. It is a
live demo of the ingest pipeline, not a report, and the two audiences want
different things from the same table.

The four aggregate reports - overview, funnel, commands, llm - are served twice.
Under `/admin/analytics` they take `require_superuser`, as the admin page always
has. Under `/analytics/app` they take any signed-in account, for the SPA's App
activity tab: the same function and the same payload, so the two can never
drift. Only the gate differs, and it is a route dependency rather than a
parameter so one handler can carry either. `ip-activity` has no such twin: IP
addresses stay with the admin.
"""

import ipaddress
from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, Query
from sqlalchemy import BigInteger, case, cast, desc, func, literal_column, null, select, union_all
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.dependencies import get_current_user, require_admin, require_superuser
from server.db.database import get_db
from server.models.audit_event import AuditEvent
from server.models.event import UserActivityEvent
from server.models.session import UserSession
from server.models.user import User
from server.schemas.admin import IpActivityItem, IpActivityResponse

router = APIRouter(prefix="/admin/analytics", tags=["Owner analytics"])
# The same totals for any signed-in account. Kept off /admin on purpose:
# test_admin_management.py holds every /admin route to a staff role.
app_router = APIRouter(prefix="/analytics/app", tags=["App activity"])

STAFF = [Depends(require_superuser)]
SIGNED_IN = [Depends(get_current_user)]

# A year is the longest window offered. `ix_events_created_type` and
# `ix_user_sessions_started_at` let every panel skip what falls before the
# window, but a year-long window is still a year-long scan of a table that
# never shrinks, and an unbounded range is the query that eventually times out.
MAX_WINDOW_DAYS = 365


def _since(days: int) -> datetime:
    return datetime.now(timezone.utc) - timedelta(days=days)


def _window(days: int = Query(default=30, ge=1, le=MAX_WINDOW_DAYS)) -> int:
    """Shared date window, so every panel on the dashboard reports the same span."""
    return days


@router.get("/overview", summary="Sessions, visitors and event mix over a window", dependencies=STAFF)
@app_router.get("/overview", summary="Sessions, visitors and event mix over a window", dependencies=SIGNED_IN)
async def overview(
    days: int = Depends(_window),
    db: AsyncSession = Depends(get_db),
):
    since = _since(days)

    sessions = (
        await db.execute(
            select(
                func.count(UserSession.session_id).label("sessions"),
                func.count(func.distinct(UserSession.ip_address)).label("visitors"),
                func.sum(case((UserSession.is_active.is_(True), 1), else_=0)).label("active"),
            ).where(UserSession.started_at >= since)
        )
    ).one()

    devices = (
        await db.execute(
            select(UserSession.device_type, func.count().label("count"))
            .where(UserSession.started_at >= since)
            .group_by(UserSession.device_type)
            .order_by(desc("count"))
        )
    ).all()

    event_types = (
        await db.execute(
            select(UserActivityEvent.event_type, func.count().label("count"))
            .where(UserActivityEvent.created_at >= since)
            .group_by(UserActivityEvent.event_type)
            .order_by(desc("count"))
        )
    ).all()

    daily = (
        await db.execute(
            select(
                func.date(UserActivityEvent.created_at).label("day"),
                func.count().label("count"),
            )
            .where(UserActivityEvent.created_at >= since)
            .group_by("day")
            .order_by("day")
        )
    ).all()

    return {
        "window_days": days,
        "sessions": sessions.sessions or 0,
        # Distinct IPs, which is a floor on people, not a count of them: one
        # office NATs to one address and one phone roams across several.
        "distinct_ips": sessions.visitors or 0,
        "active_sessions": int(sessions.active or 0),
        "devices": [{"device": row.device_type or "unknown", "count": row.count} for row in devices],
        "event_types": [{"type": row.event_type, "count": row.count} for row in event_types],
        "daily_events": [{"day": str(row.day), "count": row.count} for row in daily],
    }


@router.get("/funnel", summary="Which paths visitors reach, and where they go next", dependencies=STAFF)
@app_router.get("/funnel", summary="Which paths visitors reach, and where they go next", dependencies=SIGNED_IN)
async def funnel(
    days: int = Depends(_window),
    limit: int = Query(default=10, ge=1, le=25),
    db: AsyncSession = Depends(get_db),
):
    since = _since(days)

    # LEAD partitioned BY session: without the partition the last event of one
    # session would pair with the first of the next, inventing a transition
    # nobody made. The per-session version has no partition because its WHERE
    # already guarantees one session.
    ordered = (
        select(
            UserActivityEvent.page_path.label("path"),
            func.lead(UserActivityEvent.page_path)
            .over(
                partition_by=UserActivityEvent.session_id,
                order_by=(UserActivityEvent.created_at, UserActivityEvent.event_id),
            )
            .label("next_path"),
            UserActivityEvent.session_id.label("session_id"),
        )
        .where(
            UserActivityEvent.created_at >= since,
            UserActivityEvent.page_path.isnot(None),
        )
        .cte("ordered")
    )

    # Steps, transitions and the total were three statements, and each re-ran
    # the window - a sort of the whole date window - from scratch. As branches
    # of one statement they share it: PostgreSQL materialises a CTE referenced
    # more than once. Each limited branch is a subquery because SQLite refuses
    # ORDER BY or LIMIT on a bare member of a UNION. The placeholder NULLs are
    # typed: PostgreSQL types a bare NULL in a subquery's output as text, which
    # the UNION then cannot match against the other branches' bigint.
    no_path = cast(null(), UserActivityEvent.page_path.type)
    no_count = cast(null(), BigInteger)
    step_branch = (
        select(
            literal_column("'step'").label("kind"),
            ordered.c.path.label("path"),
            no_path.label("next_path"),
            func.count().label("n"),
            func.count(func.distinct(ordered.c.session_id)).label("sessions"),
        )
        .group_by(ordered.c.path)
        .order_by(desc("n"))
        .limit(limit)
        .subquery()
    )
    edge_branch = (
        select(
            literal_column("'edge'").label("kind"),
            ordered.c.path.label("path"),
            ordered.c.next_path.label("next_path"),
            func.count().label("n"),
            no_count.label("sessions"),
        )
        .where(
            ordered.c.next_path.isnot(None),
            ordered.c.next_path != ordered.c.path,
        )
        .group_by(ordered.c.path, ordered.c.next_path)
        .order_by(desc("n"))
        .limit(limit * 2)
        .subquery()
    )
    # Over every path in the window, not just the `limit` rows returned. The sum
    # of the returned steps made `total_hits` under-report by whatever the LIMIT
    # cut, and made the shares add to 1.0 no matter how much was missing.
    total_branch = select(
        literal_column("'total'").label("kind"),
        no_path.label("path"),
        no_path.label("next_path"),
        func.count().label("n"),
        no_count.label("sessions"),
    ).select_from(ordered)

    rows = (
        await db.execute(union_all(select(step_branch), select(edge_branch), total_branch))
    ).all()
    # UNION ALL keeps no branch's order, so each kind is sorted again here.
    steps = sorted((r for r in rows if r.kind == "step"), key=lambda r: r.n, reverse=True)
    transitions = sorted((r for r in rows if r.kind == "edge"), key=lambda r: r.n, reverse=True)
    total = next((r.n for r in rows if r.kind == "total"), 0) or 0

    return {
        "window_days": days,
        "total_hits": total,
        "steps": [
            {
                "path": row.path,
                "hits": row.n,
                "sessions": row.sessions,
                "share": round(row.n / total, 4) if total else 0.0,
            }
            for row in steps
        ],
        "transitions": [
            {"from": row.path, "to": row.next_path, "weight": row.n}
            for row in transitions
        ],
    }


@router.get("/commands", summary="Which terminal commands visitors actually run", dependencies=STAFF)
@app_router.get("/commands", summary="Which terminal commands visitors actually run", dependencies=SIGNED_IN)
async def commands(
    days: int = Depends(_window),
    limit: int = Query(default=25, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
):
    """The answer decides which commands are worth keeping.

    `ix_events_created_type` narrows the scan to the window's terminal
    commands. The grouping key, `event_data->>'command'`, is read from each of
    those rows: `->>` extraction is not something GIN's `jsonb_ops` indexes,
    which is why the GIN index this docstring used to cite was dropped.
    SQLAlchemy renders the same access as `json_extract` under SQLite, which
    is what the test harness runs on.
    """
    since = _since(days)
    name = UserActivityEvent.event_data["command"].as_string()

    rows = (
        await db.execute(
            select(
                name.label("command"),
                func.count().label("runs"),
                func.count(func.distinct(UserActivityEvent.session_id)).label("sessions"),
                func.sum(
                    case(
                        (UserActivityEvent.event_data["ok"].as_boolean().is_(True), 1),
                        else_=0,
                    )
                ).label("recognised"),
            )
            .where(
                UserActivityEvent.event_type == "terminal_command",
                UserActivityEvent.created_at >= since,
                name.isnot(None),
            )
            .group_by(name)
            .order_by(desc("runs"))
            .limit(limit)
        )
    ).all()

    return {
        "window_days": days,
        "commands": [
            {
                "command": row.command,
                "runs": row.runs,
                "sessions": row.sessions,
                # A command typed but not recognised is a feature request in
                # disguise: someone expected it to exist.
                "recognised": int(row.recognised or 0),
            }
            for row in rows
        ],
    }


@router.get("/llm", summary="Bedrock token spend and cache efficiency", dependencies=STAFF)
@app_router.get("/llm", summary="Bedrock token spend and cache efficiency", dependencies=SIGNED_IN)
async def llm_usage(
    days: int = Depends(_window),
    db: AsyncSession = Depends(get_db),
):
    """`ai_llm_telemetry` events carry per-turn tokens, cache hits and latency.

    chat_routes has been writing them after every completed stream since the
    telemetry landed, and nothing has ever read them: the chat UI reports
    per-conversation totals from its own metrics frames, so the monthly figure
    existed only in this table.
    """
    since = _since(days)
    data = UserActivityEvent.event_data

    totals = (
        await db.execute(
            select(
                func.count().label("turns"),
                func.sum(data["input_tokens"].as_integer()).label("input_tokens"),
                func.sum(data["output_tokens"].as_integer()).label("output_tokens"),
                func.sum(data["cache_read_tokens"].as_integer()).label("cache_read_tokens"),
                func.sum(data["cache_creation_tokens"].as_integer()).label("cache_creation_tokens"),
                func.avg(data["latency_ms"].as_float()).label("mean_latency_ms"),
                func.sum(
                    case((data["cache_hit"].as_boolean().is_(True), 1), else_=0)
                ).label("cache_hits"),
            ).where(
                UserActivityEvent.event_type == "ai_llm_telemetry",
                UserActivityEvent.created_at >= since,
            )
        )
    ).one()

    by_model = (
        await db.execute(
            select(
                data["model_id"].as_string().label("model_id"),
                func.count().label("turns"),
                func.sum(data["input_tokens"].as_integer()).label("input_tokens"),
                func.sum(data["output_tokens"].as_integer()).label("output_tokens"),
            )
            .where(
                UserActivityEvent.event_type == "ai_llm_telemetry",
                UserActivityEvent.created_at >= since,
            )
            .group_by("model_id")
            .order_by(desc("turns"))
        )
    ).all()

    turns = totals.turns or 0
    return {
        "window_days": days,
        "turns": turns,
        "input_tokens": int(totals.input_tokens or 0),
        "output_tokens": int(totals.output_tokens or 0),
        "cache_read_tokens": int(totals.cache_read_tokens or 0),
        "cache_creation_tokens": int(totals.cache_creation_tokens or 0),
        "cache_hits": int(totals.cache_hits or 0),
        "cache_hit_rate": round((totals.cache_hits or 0) / turns, 4) if turns else 0.0,
        "mean_latency_ms": round(float(totals.mean_latency_ms), 1) if totals.mean_latency_ms else None,
        "by_model": [
            {
                "model_id": row.model_id,
                "turns": row.turns,
                "input_tokens": int(row.input_tokens or 0),
                "output_tokens": int(row.output_tokens or 0),
            }
            for row in by_model
        ],
    }


IpSort = Literal["last_seen", "first_seen", "sessions", "events"]


def _as_utc(value: datetime) -> datetime:
    """A naive timestamp from SQLite read as UTC; a tz-aware one left alone."""
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _is_loopback(address: str) -> bool:
    try:
        return ipaddress.ip_address(address).is_loopback
    except ValueError:
        return False


@router.get("/ip-activity", response_model=IpActivityResponse)
async def ip_activity(
    days: int = Depends(_window),
    q: str | None = Query(default=None, max_length=64, pattern=r"^[0-9A-Fa-f:.]+$"),
    sort: IpSort = Query(default="last_seen"),
    offset: int = Query(default=0, ge=0, le=1_000_000),
    limit: int = Query(default=25, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(require_admin),
):
    """One row per address that opened a session in the window.

    The same definition as the overview's "Distinct IPs", so the two totals
    agree. Only anonymous sessions count (`user_id IS NULL` - ADR-015): an
    account is never joined to its browsing. The sort and the page are one
    statement; devices and sign-ins are then read for the page's addresses
    only, so their cost does not grow with the window.
    """
    since = _since(days)
    anonymous = UserSession.user_id.is_(None)

    window_filters = [anonymous, UserSession.started_at >= since]
    if q:
        window_filters.append(UserSession.ip_address.startswith(q, autoescape=True))
    in_window = (
        select(
            UserSession.ip_address.label("ip_address"),
            func.count(UserSession.session_id).label("sessions"),
            func.max(UserSession.last_active_at).label("last_seen_at"),
            func.max(case((UserSession.is_active.is_(True), 1), else_=0)).label("live"),
        )
        .where(*window_filters)
        .group_by(UserSession.ip_address)
        .subquery("in_window")
    )
    # All time, so a returning address never looks new. Limited to the
    # window's addresses, and served by `ix_user_sessions_ip_started`.
    first_seen = (
        select(
            UserSession.ip_address.label("ip_address"),
            func.min(UserSession.started_at).label("first_seen_at"),
        )
        .where(anonymous, UserSession.ip_address.in_(select(in_window.c.ip_address)))
        .group_by(UserSession.ip_address)
        .subquery("first_seen")
    )
    events_by_ip = (
        select(
            UserSession.ip_address.label("ip_address"),
            func.count(UserActivityEvent.event_id).label("events"),
        )
        .join(UserActivityEvent, UserActivityEvent.session_id == UserSession.session_id)
        .where(anonymous, UserActivityEvent.created_at >= since)
        .group_by(UserSession.ip_address)
        .subquery("events_by_ip")
    )
    events = func.coalesce(events_by_ip.c.events, 0)
    order = {
        "last_seen": in_window.c.last_seen_at.desc(),
        "first_seen": first_seen.c.first_seen_at.desc(),
        "sessions": in_window.c.sessions.desc(),
        "events": events.desc(),
    }[sort]

    total_ips = await db.scalar(select(func.count()).select_from(in_window))
    # The share's denominator: every qualifying event in the window, not just
    # the ones behind the rows on this page, and not narrowed by the search.
    total_events = await db.scalar(
        select(func.count(UserActivityEvent.event_id))
        .join(UserSession, UserSession.session_id == UserActivityEvent.session_id)
        .where(anonymous, UserActivityEvent.created_at >= since)
    ) or 0
    rows = (
        await db.execute(
            select(
                in_window.c.ip_address,
                in_window.c.sessions,
                in_window.c.last_seen_at,
                in_window.c.live,
                first_seen.c.first_seen_at,
                events.label("events"),
            )
            .select_from(in_window)
            .join(first_seen, first_seen.c.ip_address == in_window.c.ip_address)
            .outerjoin(events_by_ip, events_by_ip.c.ip_address == in_window.c.ip_address)
            .order_by(order, in_window.c.ip_address)
            .offset(offset)
            .limit(limit)
        )
    ).all()

    addresses = [row.ip_address for row in rows]
    devices: dict[str, list[dict]] = {}
    sign_ins: dict[str, tuple[int, datetime | None]] = {}
    if addresses:
        device_rows = (
            await db.execute(
                select(
                    UserSession.ip_address,
                    UserSession.device_type,
                    func.count().label("count"),
                )
                .where(
                    anonymous,
                    UserSession.started_at >= since,
                    UserSession.ip_address.in_(addresses),
                )
                .group_by(UserSession.ip_address, UserSession.device_type)
                .order_by(desc("count"))
            )
        ).all()
        for row in device_rows:
            devices.setdefault(row.ip_address, []).append(
                {"device": row.device_type or "unknown", "count": row.count}
            )
        # Sign-ins from the audit table, which only records them from the day
        # it shipped. The count is in the window; the latest is all time.
        sign_in_rows = (
            await db.execute(
                select(
                    AuditEvent.ip_address,
                    func.sum(case((AuditEvent.created_at >= since, 1), else_=0)).label("count"),
                    func.max(AuditEvent.created_at).label("latest"),
                )
                .where(AuditEvent.event_type == "sign_in", AuditEvent.ip_address.in_(addresses))
                .group_by(AuditEvent.ip_address)
            )
        ).all()
        sign_ins = {row.ip_address: (int(row.count or 0), row.latest) for row in sign_in_rows}

    return IpActivityResponse(
        window_days=days,
        total_events=total_events,
        total_ips=total_ips or 0,
        offset=offset,
        limit=limit,
        sort=sort,
        items=[
            IpActivityItem(
                ip_address=row.ip_address,
                first_seen_at=row.first_seen_at,
                last_seen_at=row.last_seen_at,
                is_new=_as_utc(row.first_seen_at) >= since,
                sessions=row.sessions,
                live=bool(row.live),
                devices=devices.get(row.ip_address, []),
                events=row.events,
                share=round(row.events / total_events, 4) if total_events else 0.0,
                sign_ins=sign_ins.get(row.ip_address, (0, None))[0],
                last_sign_in_at=sign_ins.get(row.ip_address, (0, None))[1],
                is_loopback=_is_loopback(row.ip_address),
            )
            for row in rows
        ],
    )
