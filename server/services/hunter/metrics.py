"""The user's own funnel and response rates (R25), from `application_events`
alone.

Every figure is a count of distinct applications that made a transition in
the window. Response rates are grouped by what the "submitted" event recorded
at the time - the apply mode, rewrite level, source and master resume - so a
setting changed later does not rewrite history. "Ghosted" is derived: submitted,
no response of any kind since, and older than the user's `ghost_after_days`.
"""

from collections import defaultdict
from datetime import timedelta
from typing import Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.hunter import HunterApplicationEvent, HunterDocument
from server.models.user import User
from server.schemas.hunter import FunnelOut, MetricsOut, RateRow
from server.services.hunter import profile as profile_service
from server.services.hunter.common import as_utc, utcnow
from server.services.hunter.pipeline import RESPONSE_STATES

GROUPS = (
    ("by_apply_mode", "apply_mode"),
    ("by_rewrite_level", "rewrite_level"),
    ("by_source", "source"),
    ("by_master_variant", "master_document_id"),
)


def _rate(submitted: int, responded: int) -> float:
    return round(responded / submitted, 4) if submitted else 0.0


def _variant_label(labels: dict[str, str], group: str) -> Optional[str]:
    """The master's label, else its filename, else "Deleted resume". None for
    the `unknown` bucket, which names no master."""
    if group == "unknown":
        return None
    return labels.get(group) or "Deleted resume"


async def metrics(db: AsyncSession, user: User, days: int) -> MetricsOut:
    now = utcnow()
    since = now - timedelta(days=days)
    profile = await profile_service.get_or_create(db, user)
    rows = (
        await db.execute(
            select(
                HunterApplicationEvent.application_id,
                HunterApplicationEvent.to_status,
                HunterApplicationEvent.details,
                HunterApplicationEvent.created_at,
            ).where(
                HunterApplicationEvent.user_id == user.id,
                HunterApplicationEvent.event_type == "transition",
            )
        )
    ).all()

    in_window = defaultdict(set)
    submitted_at: dict = {}
    submitted_details: dict = {}
    responded_ever: set = set()
    for application_id, to_status, details, created_at in rows:
        created = as_utc(created_at)
        if to_status in RESPONSE_STATES:
            responded_ever.add(application_id)
        if created < since:
            continue
        in_window[to_status].add(application_id)
        if to_status == "submitted":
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
        days=days,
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
