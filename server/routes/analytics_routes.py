"""Aggregate analytics for the site owner.

Every read the Activity dashboard performs is scoped to one `session_id`, and
every route serving it is shaped `/sessions/{session_id}/...`. Meanwhile
`user_activity_events` has been accumulating nine event types with no way to
ask a question across sessions: how many people reached Contact this month,
where the site's visitors are, what the chat has cost.

The per-session funnel algorithm below is the one from `event_controller`
with the session filter removed and a date window in its place - the same
single window-function pass, so the transition edges stay computable in the
database rather than by pulling every event into the process. Steps,
transitions and the total are three branches of one statement over that pass.

The visitor-facing Session activity tab is deliberately untouched. It is a
live demo of the ingest pipeline, not a report, and the two audiences want
different things from the same table.

The four aggregate reports - overview, funnel, locations, llm - are served twice.
Under `/admin/analytics` they take `require_permission(Permission.OWNER_ANALYTICS)`
(ADR-037): the admin, or a superuser granted Owner analytics. Under
`/analytics/app` they are served without authentication, for the SPA's App
activity tab: the same function and the same payload, so the two can never
drift. Only the gate differs - and, being public, the app route answers from a
one-minute cache (see APP_CACHE_TTL_SECONDS). Two twins are narrower than their
report: overview's never compares, and locations' refuses a window shorter than
a week. `ip-activity` takes its own permission, Visitor IP activity, and has no
such twin: IP addresses stay on the admin page, and holding the aggregate
reports does not show them. `locations` is the one report built from them, and
it returns places and counts, never an address. `errors` takes Client error
report: a visitor's stack traces and paths are diagnostics, not an aggregate
for the App activity tab.
"""

import asyncio
import functools
import ipaddress
import time
from datetime import date, datetime, time as dt_time, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import (
    BigInteger,
    String,
    and_,
    case,
    cast,
    desc,
    func,
    literal_column,
    null,
    select,
    union_all,
)
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.dependencies import require_permission
from server.auth.permissions import Permission
from server.db.database import get_db
from server.models.audit_event import AuditEvent
from server.models.event import UserActivityEvent
from server.models.ip_location import IpLocation as IpLocationRecord
from server.models.session import UserSession
from server.schemas.admin import (
    ClientErrorGroup,
    ClientErrorReport,
    IpActivityItem,
    IpActivityResponse,
    VisitorLocationsResponse,
)
from server.services import geoip_service

router = APIRouter(prefix="/admin/analytics", tags=["Owner analytics"])
# The same totals without authentication. Kept off /admin on purpose:
# test_admin_management.py holds every /admin route to the admin or a permission.
app_router = APIRouter(prefix="/analytics/app", tags=["App activity"])

# One guard list per permission (ADR-037). Every route on `router` takes
# exactly one of these; test_admin_management.py checks the mapping.
OWNER_ANALYTICS = [Depends(require_permission(Permission.OWNER_ANALYTICS))]
CLIENT_ERRORS = [Depends(require_permission(Permission.CLIENT_ERRORS))]
VISITOR_IPS = [Depends(require_permission(Permission.VISITOR_IPS))]

# A year is the longest window offered. `ix_events_created_type` and
# `ix_user_sessions_started_at` let every panel skip what falls before the
# window, but a year-long window is still a year-long scan of a table that
# never shrinks, and an unbounded range is the query that eventually times out.
MAX_WINDOW_DAYS = 365

# A session counts as live while its heartbeat is recent, not merely while its
# `is_active` flag is set: a tab that is closed without `/end` reaching the
# server leaves the flag true for good. The SPA beats every 60 s
# (`HEARTBEAT_INTERVAL_MS` in `frontend/js/analytics.js`), so three missed
# beats is the cut-off.
LIVE_WINDOW_SECONDS = 180

# An address is "new" only if it was first seen this recently - or inside the
# window, if the window is shorter. Measured against the window alone, a
# 30-day view called a 26-day-old visitor new.
NEW_IP_DAYS = 7

# The public city report's bucket: it answers only for rolling windows of whole
# weeks, so no two of its windows differ by less than a week (see
# `app_locations`). `MIN_PLACE_WINDOW_DAYS` in `frontend/js/admin-overview.js`
# and `PLACE_WEEK_DAYS` in `frontend/js/app-activity.js` restate it.
APP_LOCATIONS_MIN_DAYS = 7


def _resolve_window(
    days: int,
    start_date: date | None,
    end_date: date | None,
) -> tuple[datetime, datetime, int]:
    """Resolves start/end boundaries and span days from either explicit dates or a rolling window."""
    if (start_date is None) != (end_date is None):
        raise HTTPException(
            status_code=422,
            detail="Both start_date and end_date must be provided for a custom date range",
        )
    if start_date is not None and end_date is not None:
        if start_date > end_date:
            raise HTTPException(
                status_code=422,
                detail="start_date must be before or equal to end_date",
            )
        today_utc = datetime.now(timezone.utc).date()
        if end_date > today_utc:
            raise HTTPException(
                status_code=422,
                detail="end_date cannot be in the future",
            )
        span = (end_date - start_date).days + 1
        if span > MAX_WINDOW_DAYS:
            raise HTTPException(
                status_code=422,
                detail=f"Date range cannot exceed {MAX_WINDOW_DAYS} days",
            )
        since = datetime.combine(start_date, dt_time.min, tzinfo=timezone.utc)
        until = datetime.combine(end_date, dt_time.max, tzinfo=timezone.utc)
        return since, until, span

    until = datetime.now(timezone.utc)
    since = until - timedelta(days=days)
    return since, until, days


def _is_live(now: datetime):
    """The one definition of a live session, shared by the overview and the
    Visitors table: flagged active *and* heard from within LIVE_WINDOW_SECONDS."""
    return UserSession.is_active.is_(True) & (
        UserSession.last_active_at >= now - timedelta(seconds=LIVE_WINDOW_SECONDS)
    )


def _since(days: int) -> datetime:
    return datetime.now(timezone.utc) - timedelta(days=days)


def _window(days: int = Query(default=30, ge=1, le=MAX_WINDOW_DAYS)) -> int:
    """Shared date window, so every panel on the dashboard reports the same span."""
    return days


# The public twins answer every caller the same and their figures move slowly,
# so each report is computed at most once a minute per (report, window, limit).
# Uncached, every request to /analytics/app/* was a fresh aggregate over up to
# a year of user_activity_events - anonymous, on the general 1,000-a-minute
# budget, against the one instance and its database (20261001-PF1). The /admin
# registrations stay live: the same handlers, without the cache. In process,
# like the rate limiter (ADR-012), and bounded: past APP_CACHE_MAX_ENTRIES the
# oldest answer goes.
APP_CACHE_TTL_SECONDS = 60
APP_CACHE_MAX_ENTRIES = 64
_app_cache: dict[tuple, tuple[float, object]] = {}
_app_pending: dict[tuple, asyncio.Lock] = {}


def clear_app_cache() -> None:
    """Forgets every cached public report."""
    _app_cache.clear()


def _cached_for_app(view):
    """`view` as the public twin serves it: from the cache while fresh, and
    computed once - not once per waiting request - when it is not. An error is
    never cached; the next request tries again."""

    @functools.wraps(view)
    async def cached(**params):
        key = (view.__name__, *sorted((name, value) for name, value in params.items() if name != "db"))
        hit = _app_cache.get(key)
        if hit and hit[0] > time.monotonic():
            return hit[1]
        lock = _app_pending.setdefault(key, asyncio.Lock())
        try:
            async with lock:
                hit = _app_cache.get(key)
                if hit and hit[0] > time.monotonic():
                    return hit[1]
                payload = await view(**params)
                _app_cache.pop(key, None)  # re-inserted last: eviction is oldest-first
                _app_cache[key] = (time.monotonic() + APP_CACHE_TTL_SECONDS, payload)
                while len(_app_cache) > APP_CACHE_MAX_ENTRIES:
                    del _app_cache[next(iter(_app_cache))]
                return payload
        finally:
            if _app_pending.get(key) is lock and not lock.locked():
                del _app_pending[key]

    return cached


def _public(route):
    """Registers a report on its anonymous twin through the cache, and hands the
    report itself on to the /admin registration stacked above."""

    def register(view):
        route(_cached_for_app(view))
        return view

    return register


@router.get("/overview", summary="Sessions, visitors and event mix over a window", dependencies=OWNER_ANALYTICS)
async def overview(
    days: int = Depends(_window),
    start_date: date | None = Query(default=None),
    end_date: date | None = Query(default=None),
    compare: bool = Query(default=False),
    db: AsyncSession = Depends(get_db),
):
    """With `compare`, adds `previous`: the same session, address and event
    totals over the window of equal length that ends where this one starts.
    Admin only: the public twin below never compares."""
    since, until, span_days = _resolve_window(days, start_date, end_date)
    live = _is_live(datetime.now(timezone.utc))

    sessions = (
        await db.execute(
            select(
                func.count(UserSession.session_id).label("sessions"),
                func.count(func.distinct(UserSession.ip_address)).label("visitors"),
                func.sum(case((live, 1), else_=0)).label("active"),
            ).where(UserSession.started_at >= since, UserSession.started_at <= until)
        )
    ).one()

    devices = (
        await db.execute(
            select(UserSession.device_type, func.count().label("count"))
            .where(UserSession.started_at >= since, UserSession.started_at <= until)
            .group_by(UserSession.device_type)
            .order_by(desc("count"))
        )
    ).all()

    event_types = (
        await db.execute(
            select(UserActivityEvent.event_type, func.count().label("count"))
            .where(UserActivityEvent.created_at >= since, UserActivityEvent.created_at <= until)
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
            .where(UserActivityEvent.created_at >= since, UserActivityEvent.created_at <= until)
            .group_by("day")
            .order_by("day")
        )
    ).all()

    payload = {
        "window_days": span_days,
        "start_date": start_date.isoformat() if start_date else None,
        "end_date": end_date.isoformat() if end_date else None,
        "sessions": sessions.sessions or 0,
        # Distinct IPs, which is a floor on people, not a count of them: one
        # office NATs to one address and one phone roams across several.
        "distinct_ips": sessions.visitors or 0,
        # Live now, so not bounded by the window's end - only by its sessions.
        "active_sessions": int(sessions.active or 0),
        "devices": [{"device": row.device_type or "unknown", "count": row.count} for row in devices],
        "event_types": [{"type": row.event_type, "count": row.count} for row in event_types],
        "daily_events": [{"day": str(row.day), "count": row.count} for row in daily],
    }

    if compare:
        # Half-open, so a row exactly at `since` is counted once - in the
        # current window, not in both.
        previous_since = since - (until - since)
        previous_sessions = (
            await db.execute(
                select(
                    func.count(UserSession.session_id).label("sessions"),
                    func.count(func.distinct(UserSession.ip_address)).label("visitors"),
                ).where(UserSession.started_at >= previous_since, UserSession.started_at < since)
            )
        ).one()
        previous_events = await db.scalar(
            select(func.count(UserActivityEvent.event_id)).where(
                UserActivityEvent.created_at >= previous_since,
                UserActivityEvent.created_at < since,
            )
        )
        payload["previous"] = {
            "sessions": previous_sessions.sessions or 0,
            "distinct_ips": previous_sessions.visitors or 0,
            "events": previous_events or 0,
        }

    return payload


@app_router.get("/overview", summary="Sessions, visitors and event mix over a window")
@_cached_for_app
async def app_overview(
    days: int = Depends(_window),
    start_date: date | None = Query(default=None),
    end_date: date | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
):
    """The anonymous twin of `overview`, without `compare`: a comparison would
    let any caller double the scan behind each cache miss, past the
    MAX_WINDOW_DAYS ceiling, and the App activity tab never asks for one."""
    return await overview(days=days, start_date=start_date, end_date=end_date, compare=False, db=db)


@router.get("/funnel", summary="Which paths visitors reach, and where they go next", dependencies=OWNER_ANALYTICS)
@_public(app_router.get("/funnel", summary="Which paths visitors reach, and where they go next"))
async def funnel(
    days: int = Depends(_window),
    start_date: date | None = Query(default=None),
    end_date: date | None = Query(default=None),
    limit: int = Query(default=10, ge=1, le=25),
    db: AsyncSession = Depends(get_db),
):
    since, until, span_days = _resolve_window(days, start_date, end_date)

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
            UserActivityEvent.created_at <= until,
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
        "window_days": span_days,
        "start_date": start_date.isoformat() if start_date else None,
        "end_date": end_date.isoformat() if end_date else None,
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


@router.get(
    "/locations",
    summary="How many visitors each city accounts for",
    response_model=VisitorLocationsResponse,
    dependencies=OWNER_ANALYTICS,
)
async def locations(
    days: int = Depends(_window),
    start_date: date | None = Query(default=None),
    end_date: date | None = Query(default=None),
    limit: int = Query(default=25, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
):
    """Distinct visitor addresses per stored place, and never the addresses.

    Reads `ip_locations` as it stands and asks GeoJS nothing: a location exists
    only for an address a member of staff has already seen on the Visitors tab
    (`ip_activity` below), so `located_visitors` can be well short of
    `total_visitors`, and the payload carries both so the report can say so.
    Anonymous sessions only, as on that tab (ADR-015): an account is never
    joined to a place, and no other session's address is ever looked up.

    A place is the whole `(city, region, country, country_code)`: two cities
    share a name across regions, and GeoJS often answers with a region and no
    city. A stored row with no country is GeoJS saying it has no location, and
    counts as not located. `ix_user_sessions_started_at` narrows the sessions
    to the window and `ip_locations` is joined by its primary key.
    """
    since, until, span_days = _resolve_window(days, start_date, end_date)
    in_window = (
        UserSession.user_id.is_(None),
        UserSession.started_at >= since,
        UserSession.started_at <= until,
    )
    visitors = func.count(func.distinct(UserSession.ip_address))
    place = (
        IpLocationRecord.city,
        IpLocationRecord.region,
        IpLocationRecord.country,
        IpLocationRecord.country_code,
    )

    rows = (
        await db.execute(
            select(
                *place,
                visitors.label("visitors"),
                func.count(UserSession.session_id).label("sessions"),
            )
            .join(IpLocationRecord, IpLocationRecord.ip_address == UserSession.ip_address)
            .where(*in_window, IpLocationRecord.country.isnot(None))
            .group_by(*place)
            # The place breaks a tie, so the rows a `limit` keeps do not change
            # from one request to the next.
            .order_by(
                desc("visitors"),
                desc("sessions"),
                IpLocationRecord.country,
                IpLocationRecord.region,
                IpLocationRecord.city,
            )
            .limit(limit)
        )
    ).all()
    # Over every address in the window, not just the `limit` rows returned.
    totals = (
        await db.execute(
            select(
                visitors.label("total"),
                func.count(
                    func.distinct(
                        case((IpLocationRecord.country.isnot(None), UserSession.ip_address))
                    )
                ).label("located"),
            )
            .select_from(UserSession)
            .outerjoin(IpLocationRecord, IpLocationRecord.ip_address == UserSession.ip_address)
            .where(*in_window)
        )
    ).one()

    return {
        "window_days": span_days,
        "start_date": start_date.isoformat() if start_date else None,
        "end_date": end_date.isoformat() if end_date else None,
        "total_visitors": totals.total or 0,
        "located_visitors": totals.located or 0,
        "locations": [
            {
                "city": row.city,
                "region": row.region,
                "country": row.country,
                "country_code": row.country_code,
                "visitors": row.visitors,
                "sessions": row.sessions,
            }
            for row in rows
        ],
    }


@app_router.get(
    "/locations",
    summary="How many visitors each city accounts for",
    response_model=VisitorLocationsResponse,
)
@_cached_for_app
async def app_locations(
    # Whole weeks, so a bare request is answered: the shared default is 30.
    days: int = Query(default=4 * APP_LOCATIONS_MIN_DAYS, ge=1, le=MAX_WINDOW_DAYS),
    start_date: date | None = Query(default=None),
    end_date: date | None = Query(default=None),
    limit: int = Query(default=25, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
):
    """The anonymous twin of `locations`, for rolling windows of whole weeks.

    Over one quiet day a place with a single visitor is that visitor's visit:
    their city, the date and how many sessions they opened. A floor of a week
    was not enough on its own, because the counts are additive: `days=8` minus
    `days=7`, or two custom ranges a day apart, rebuilt any single day (weekly
    audit 20261122-S1). So this twin takes no custom range and only a `days`
    that is a whole number of weeks: any two of its windows then differ by
    whole weeks. Polling the same window over time is the separate, accepted
    limitation in docs/SECURITY.md. The other public reports carry no location,
    so only this one is restricted; staff keep every window on the /admin
    route. The refusal is raised before the report runs and, being an error,
    is never cached.
    """
    if start_date is not None or end_date is not None:
        raise HTTPException(
            status_code=422,
            detail="City counts are public only for rolling windows of whole weeks, not a custom date range",
        )
    if days < APP_LOCATIONS_MIN_DAYS or days % APP_LOCATIONS_MIN_DAYS:
        raise HTTPException(
            status_code=422,
            detail=f"City counts need a window of whole weeks: a multiple of {APP_LOCATIONS_MIN_DAYS} days",
        )
    return await locations(days=days, start_date=None, end_date=None, limit=limit, db=db)


@router.get("/llm", summary="Bedrock token spend and cache efficiency", dependencies=OWNER_ANALYTICS)
@_public(app_router.get("/llm", summary="Bedrock token spend and cache efficiency"))
async def llm_usage(
    days: int = Depends(_window),
    start_date: date | None = Query(default=None),
    end_date: date | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
):
    """`ai_llm_telemetry` events carry per-turn tokens, cache hits and latency.

    chat_routes has been writing them after every completed stream since the
    telemetry landed, and nothing has ever read them: the chat UI reports
    per-conversation totals from its own metrics frames, so the monthly figure
    existed only in this table.
    """
    since, until, span_days = _resolve_window(days, start_date, end_date)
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
                UserActivityEvent.created_at <= until,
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
                UserActivityEvent.created_at <= until,
            )
            .group_by("model_id")
            .order_by(desc("turns"))
        )
    ).all()

    turns = totals.turns or 0
    return {
        "window_days": span_days,
        "start_date": start_date.isoformat() if start_date else None,
        "end_date": end_date.isoformat() if end_date else None,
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


@router.get("/ip-activity", response_model=IpActivityResponse, dependencies=VISITOR_IPS)
async def ip_activity(
    days: int = Depends(_window),
    start_date: date | None = Query(default=None),
    end_date: date | None = Query(default=None),
    q: str | None = Query(default=None, max_length=64, pattern=r"^[0-9A-Fa-f:.]+$"),
    sort: IpSort = Query(default="last_seen"),
    offset: int = Query(default=0, ge=0, le=1_000_000),
    limit: int = Query(default=25, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
):
    """One row per address that opened an anonymous session in the window.

    Only anonymous sessions count (`user_id IS NULL` - ADR-015): an account is
    never joined to its browsing. That is the difference from the overview's
    "Distinct IPs", which counts every session, signed in or not - so for
    the same window `total_ips` here can be lower than that figure, never
    higher. `live` is the overview's `active_sessions` test (`_is_live`), and
    `is_new` means first seen within NEW_IP_DAYS, or within the window if that
    is shorter. The sort and the page are one statement; devices and sign-ins
    are then read for the page's addresses only, so their cost does not grow
    with the window. So is `location`: stored rows from `ip_locations`, plus at
    most one GeoJS batch request for the page's unseen public addresses
    (`geoip_service`), whose failure leaves those locations null and never
    fails the page.
    """
    since, until, span_days = _resolve_window(days, start_date, end_date)
    now = datetime.now(timezone.utc)
    new_since = max(since, now - timedelta(days=NEW_IP_DAYS))
    anonymous = UserSession.user_id.is_(None)

    window_filters = [
        anonymous,
        UserSession.started_at >= since,
        UserSession.started_at <= until,
    ]
    if q:
        window_filters.append(UserSession.ip_address.startswith(q, autoescape=True))
    in_window = (
        select(
            UserSession.ip_address.label("ip_address"),
            func.count(UserSession.session_id).label("sessions"),
            func.max(UserSession.last_active_at).label("last_seen_at"),
            func.max(case((_is_live(now), 1), else_=0)).label("live"),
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
        .where(
            anonymous,
            UserActivityEvent.created_at >= since,
            UserActivityEvent.created_at <= until,
        )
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
        .where(
            anonymous,
            UserActivityEvent.created_at >= since,
            UserActivityEvent.created_at <= until,
        )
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
                    UserSession.started_at <= until,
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
                    func.sum(
                        case(
                            (
                                (AuditEvent.created_at >= since)
                                & (AuditEvent.created_at <= until),
                                1,
                            ),
                            else_=0,
                        )
                    ).label("count"),
                    func.max(AuditEvent.created_at).label("latest"),
                )
                .where(AuditEvent.event_type == "sign_in", AuditEvent.ip_address.in_(addresses))
                .group_by(AuditEvent.ip_address)
            )
        ).all()
        sign_ins = {row.ip_address: (int(row.count or 0), row.latest) for row in sign_in_rows}
    locations = await geoip_service.locations_for(db, addresses)

    return IpActivityResponse(
        window_days=span_days,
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
                is_new=_as_utc(row.first_seen_at) >= new_since,
                sessions=row.sessions,
                live=bool(row.live),
                devices=devices.get(row.ip_address, []),
                events=row.events,
                share=round(row.events / total_events, 4) if total_events else 0.0,
                sign_ins=sign_ins.get(row.ip_address, (0, None))[0],
                last_sign_in_at=sign_ins.get(row.ip_address, (0, None))[1],
                is_loopback=_is_loopback(row.ip_address),
                location=locations.get(row.ip_address),
            )
            for row in rows
        ],
    )


# Each field of a client_error report is the visitor's own text. error-handler.js
# already cuts name and message to these lengths, but nothing stops another
# caller of POST /events sending more, so the server cuts again - before
# grouping, so two reports that differ only past a cap are one group.
CLIENT_ERROR_CAPS = {"name": 100, "message": 300, "path": 256, "stack_head": 1000}
CLIENT_ERROR_MAX_GROUPS = 50


def _error_field(key: str):
    """`event_data[key]` as capped text, "" when absent. `as_string()` is
    `->>` on PostgreSQL's JSONB and `JSON_EXTRACT` on the test harness's
    SQLite, and `substr` and `coalesce` are common to both, so the grouping
    runs in the database on either."""
    return func.substr(
        func.coalesce(UserActivityEvent.event_data[key].as_string(), ""),
        1,
        CLIENT_ERROR_CAPS[key],
        type_=String,
    )


@router.get(
    "/errors",
    response_model=ClientErrorReport,
    summary="Client errors grouped by name, message and path",
    dependencies=CLIENT_ERRORS,
)
async def client_errors(
    days: int = Depends(_window),
    start_date: date | None = Query(default=None),
    end_date: date | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
):
    """The `client_error` events of the window, one group per distinct
    (name, message, path): how often, from how many sessions, how recently,
    and the head of the newest report's stack. The CLIENT_ERROR_MAX_GROUPS
    most frequent, the most recent first among equals.

    A count, then one statement, both bounded by the window like every report
    here. `ix_events_created_type` leads with `created_at`, so it serves the
    range and PostgreSQL filters `event_type = 'client_error'` from every event
    in the window - not a seek on the type (weekly audit 20261122-PF1; an
    `(event_type, created_at)` or partial index is a schema change for a later
    week, once EXPLAIN on production-sized data shows it is worth it). So the
    window's reports are a CTE: `error_groups` and `newest` both read it, and a
    CTE referenced twice is materialized once rather than inlined as two
    scans. A report writes at most a few rows per page load
    (MAX_REPORTS_PER_PAGE in `error-handler.js`), and only the capped groups
    leave the database. No public twin: stack traces and paths stay on the
    admin page.
    """
    since, until, _ = _resolve_window(days, start_date, end_date)
    in_window = (
        UserActivityEvent.event_type == "client_error",
        UserActivityEvent.created_at >= since,
        UserActivityEvent.created_at <= until,
    )

    total = await db.scalar(select(func.count(UserActivityEvent.event_id)).where(*in_window)) or 0
    if not total:
        return ClientErrorReport(total=0, groups=[])

    reports = (
        select(
            _error_field("name").label("name"),
            _error_field("message").label("message"),
            _error_field("path").label("path"),
            _error_field("stack_head").label("stack_head"),
            UserActivityEvent.session_id,
            UserActivityEvent.created_at,
            UserActivityEvent.event_id,
        )
        .where(*in_window)
        .cte("reports")
    )
    key = (reports.c.name, reports.c.message, reports.c.path)
    groups = (
        select(
            *key,
            func.count().label("hits"),
            func.count(func.distinct(reports.c.session_id)).label("sessions"),
            func.max(reports.c.created_at).label("last_seen"),
        )
        .group_by(*key)
        .order_by(desc("hits"), desc("last_seen"), *key)
        .limit(CLIENT_ERROR_MAX_GROUPS)
        .subquery("error_groups")
    )
    # The newest report of each group, for its stack. Joined to the capped
    # groups on `created_at == last_seen` first, so only each surviving
    # group's newest rows are ranked - never every row in the window, which
    # anyone can inflate through the anonymous event ingest. The ranking then
    # only breaks a timestamp tie, keeping exactly one row per group.
    newest = (
        select(
            *key,
            reports.c.stack_head,
            func.row_number()
            .over(partition_by=key, order_by=reports.c.event_id.desc())
            .label("recency"),
        )
        .join(
            groups,
            and_(
                reports.c.name == groups.c.name,
                reports.c.message == groups.c.message,
                reports.c.path == groups.c.path,
                reports.c.created_at == groups.c.last_seen,
            ),
        )
        .subquery("newest")
    )
    rows = (
        await db.execute(
            select(
                groups.c.name,
                groups.c.message,
                groups.c.path,
                groups.c.hits,
                groups.c.sessions,
                groups.c.last_seen,
                newest.c.stack_head,
            )
            .join(
                newest,
                and_(
                    newest.c.name == groups.c.name,
                    newest.c.message == groups.c.message,
                    newest.c.path == groups.c.path,
                    newest.c.recency == 1,
                ),
            )
            .order_by(
                groups.c.hits.desc(),
                groups.c.last_seen.desc(),
                groups.c.name,
                groups.c.message,
                groups.c.path,
            )
        )
    ).all()

    return ClientErrorReport(
        total=total,
        groups=[
            ClientErrorGroup(
                name=row.name,
                message=row.message,
                path=row.path,
                count=row.hits,
                sessions=row.sessions,
                last_seen=_as_utc(row.last_seen),
                stack_head=row.stack_head,
            )
            for row in rows
        ],
    )
