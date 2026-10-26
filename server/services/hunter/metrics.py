"""The user's own funnel and response rates (R25), from `application_events`
alone.

Every figure is a count of distinct applications that made a transition in
the window. Response rates are grouped by what the "submitted" event recorded
at the time - the apply mode, rewrite level, source and master resume - so a
setting changed later does not rewrite history. "Ghosted" is derived: submitted,
no response of any kind since, and older than the user's `ghost_after_days`.

The ledger is replayed in `(created_at, id)` order into an effective path per
application, so a board correction (spec 2026-10-22, R12) takes back what it
corrects: a correction truncates the path to the last time the application
was in the status it returns to, or, when it never was, replaces the last
step. With no correction in the ledger the figures are exactly those of
counting every event.
"""

from collections import defaultdict
from datetime import date, datetime, time as dt_time, timedelta, timezone
from typing import Optional

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.hunter import HunterApplicationEvent, HunterDocument
from server.models.user import User
from server.schemas.hunter import FunnelOut, MetricsOut, RateRow
from server.services.hunter import profile as profile_service
from server.services.hunter.common import as_utc, utcnow
from server.services.hunter.pipeline import RESPONSE_STATES
from server.services.hunter.states import POST_SUBMISSION, TRANSITIONS

GROUPS = (
    ("by_apply_mode", "apply_mode"),
    ("by_rewrite_level", "rewrite_level"),
    ("by_source", "source"),
    ("by_master_variant", "master_document_id"),
)


def _rate(submitted: int, responded: int) -> float:
    return round(responded / submitted, 4) if submitted else 0.0


def _is_correction(from_status: Optional[str], to_status: Optional[str]) -> bool:
    return from_status in POST_SUBMISSION and to_status not in TRANSITIONS.get(from_status, frozenset())


def effective_paths(rows) -> dict:
    """`{application_id: [(status, created, details, real), ...]}` from
    `(application_id, from_status, to_status, details, created_at)` rows in
    ledger order. `real` is False for a step a correction put in place of
    another: it records no event that entered that status in the normal flow."""
    paths: dict = defaultdict(list)
    for application_id, from_status, to_status, details, created_at in rows:
        path = paths[application_id]
        step = (to_status, as_utc(created_at), details, True)
        if not _is_correction(from_status, to_status):
            path.append(step)
            continue
        last = next((index for index in range(len(path) - 1, -1, -1) if path[index][0] == to_status), None)
        if last is not None:
            del path[last + 1:]
        elif path:
            path[-1] = (to_status, step[1], details, False)
        else:
            path.append((to_status, step[1], details, False))
    return paths


def _variant_label(labels: dict[str, str], group: str) -> Optional[str]:
    """The master's label, else its filename, else "Deleted resume". None for
    the `unknown` bucket, which names no master."""
    if group == "unknown":
        return None
    return labels.get(group) or "Deleted resume"


def _resolve_window(
    days: int,
    start_date: Optional[date],
    end_date: Optional[date],
) -> tuple[datetime, datetime, int]:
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
        today_utc = utcnow().date()
        if end_date > today_utc:
            raise HTTPException(
                status_code=422,
                detail="end_date cannot be in the future",
            )
        span = (end_date - start_date).days + 1
        if span > 366:
            raise HTTPException(
                status_code=422,
                detail="Date range cannot exceed 366 days",
            )
        since = datetime.combine(start_date, dt_time.min, tzinfo=timezone.utc)
        until = datetime.combine(end_date, dt_time.max, tzinfo=timezone.utc)
        return since, until, span

    now = utcnow()
    since = now - timedelta(days=days)
    return since, now, days


async def metrics(
    db: AsyncSession,
    user: User,
    days: int = 30,
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
) -> MetricsOut:
    now = utcnow()
    since, until, span_days = _resolve_window(days, start_date, end_date)
    profile = await profile_service.get_or_create(db, user)

    active_app_ids = (
        select(HunterApplicationEvent.application_id)
        .where(
            HunterApplicationEvent.user_id == user.id,
            HunterApplicationEvent.event_type == "transition",
            HunterApplicationEvent.created_at >= since,
        )
        .distinct()
        .scalar_subquery()
    )

    rows = (
        await db.execute(
            select(
                HunterApplicationEvent.application_id,
                HunterApplicationEvent.from_status,
                HunterApplicationEvent.to_status,
                HunterApplicationEvent.details,
                HunterApplicationEvent.created_at,
            )
            .where(
                HunterApplicationEvent.user_id == user.id,
                HunterApplicationEvent.event_type == "transition",
                HunterApplicationEvent.application_id.in_(active_app_ids),
            )
            .order_by(HunterApplicationEvent.created_at, HunterApplicationEvent.id)
        )
    ).all()

    in_window = defaultdict(set)
    submitted_at: dict = {}
    submitted_details: dict = {}
    responded_ever: set = set()
    for application_id, path in effective_paths(rows).items():
        for to_status, created, details, real in path:
            if to_status in RESPONSE_STATES:
                responded_ever.add(application_id)
            if created < since or created > until:
                continue
            in_window[to_status].add(application_id)
            if to_status == "submitted" and real:
                submitted_at[application_id] = created
                submitted_details[application_id] = details or {}

    submitted = set(submitted_at)
    responded_in_window = set().union(*(in_window[state] for state in RESPONSE_STATES))
    ghost_after = timedelta(days=profile.ghost_after_days)
    ghosted = {app for app in submitted if app not in responded_ever and now - submitted_at[app] > ghost_after}

    labels = {
        str(document_id): (label.strip() if label and label.strip() else filename)
        for document_id, label, filename in (
            await db.execute(
                select(HunterDocument.id, HunterDocument.label, HunterDocument.filename).where(
                    HunterDocument.user_id == user.id, HunterDocument.kind == "master_resume"
                )
            )
        ).all()
    }
    groups: dict[str, list[RateRow]] = {}
    for name, key in GROUPS:
        tally: dict[str, list[int]] = defaultdict(lambda: [0, 0])
        for app in submitted:
            value = submitted_details[app].get(key)
            bucket = tally["unknown" if value in (None, "") else str(value)]
            bucket[0] += 1
            bucket[1] += app in responded_ever
        groups[name] = [
            RateRow(
                key=group, submitted=counts[0], responded=counts[1], response_rate=_rate(*counts),
                # Variant rows stay keyed by the master's id, so two resumes
                # sharing a label stay two rows; the label is for display.
                label=_variant_label(labels, group) if key == "master_document_id" else None,
            )
            for group, counts in sorted(tally.items())
        ]

    responded_of_submitted = len(submitted & responded_ever)
    return MetricsOut(
        days=span_days,
        start_date=start_date.isoformat() if start_date else None,
        end_date=end_date.isoformat() if end_date else None,
        funnel=FunnelOut(
            tailored=len(in_window["ready_for_review"]),
            submitted=len(submitted),
            responded=len(responded_in_window),
            interviewing=len(in_window["interviewing"]),
            offer=len(in_window["offer"]),
            rejected=len(in_window["rejected"]),
            ghosted=len(ghosted),
        ),
        response_rate=_rate(len(submitted), responded_of_submitted),
        **groups,
    )
