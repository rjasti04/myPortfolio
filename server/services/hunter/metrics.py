"""Hunter Metrics and Analytics Service (R25).

Calculates user funnel and response rates by apply mode, rewrite level,
source, and master document variant from application_events and applications.
"""
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List
import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.hunter.application import Application, ApplicationEvent
from server.models.hunter.document import Document
from server.models.hunter.posting import Posting
from server.models.hunter.profile import Profile


async def get_user_metrics(
    session: AsyncSession,
    user_id: uuid.UUID,
    days: int = 30,
) -> Dict[str, Any]:
    """Calculate user funnel and segmented response rates for given day window (R25)."""
    if days < 1 or days > 365:
        days = 30

    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(days=days)

    # 1. Fetch user profile for ghost_after_days
    p_stmt = select(Profile).where(Profile.user_id == user_id)
    p_res = await session.execute(p_stmt)
    profile = p_res.scalar_one_or_none()
    ghost_days = profile.ghost_after_days if profile and profile.ghost_after_days else 30
    ghost_cutoff = now - timedelta(days=ghost_days)

    # 2. Get distinct applications that had activity in this window
    ev_stmt = (
        select(ApplicationEvent)
        .where(
            ApplicationEvent.user_id == user_id,
            ApplicationEvent.created_at >= cutoff,
        )
        .order_by(ApplicationEvent.created_at.asc())
    )
    ev_res = await session.execute(ev_stmt)
    events = list(ev_res.scalars().all())

    # Map events by application_id
    app_events: Dict[uuid.UUID, List[ApplicationEvent]] = {}
    for ev in events:
        app_events.setdefault(ev.application_id, []).append(ev)

    # Funnel distinct application counters
    tailored_apps: set[uuid.UUID] = set()
    submitted_apps: set[uuid.UUID] = set()
    responded_apps: set[uuid.UUID] = set()
    interviewing_apps: set[uuid.UUID] = set()
    offer_apps: set[uuid.UUID] = set()
    rejected_apps: set[uuid.UUID] = set()

    for app_id, ev_list in app_events.items():
        statuses = {e.to_status for e in ev_list}
        if "ready_for_review" in statuses or "awaiting_submission" in statuses or "submitted" in statuses:
            tailored_apps.add(app_id)
        if "submitted" in statuses:
            submitted_apps.add(app_id)
        if "responded" in statuses:
            responded_apps.add(app_id)
        if "interviewing" in statuses:
            interviewing_apps.add(app_id)
        if "offer" in statuses:
            offer_apps.add(app_id)
        if "rejected" in statuses:
            rejected_apps.add(app_id)

    # 3. Derive ghosted applications:
    # Applications in 'submitted' status with submitted_at <= ghost_cutoff and no subsequent response/outcome
    ghost_stmt = select(Application.id).where(
        Application.user_id == user_id,
        Application.status == "submitted",
        Application.submitted_at.is_not(None),
        Application.submitted_at <= ghost_cutoff,
        Application.responded_at.is_(None),
        Application.interviewing_at.is_(None),
        Application.offer_at.is_(None),
        Application.rejected_at.is_(None),
        Application.withdrawn_at.is_(None),
    )
    ghost_res = await session.execute(ghost_stmt)
    ghosted_count = len(list(ghost_res.scalars().all()))

    funnel = {
        "tailored": len(tailored_apps),
        "submitted": len(submitted_apps),
        "responded": len(responded_apps),
        "interviewing": len(interviewing_apps),
        "offer": len(offer_apps),
        "rejected": len(rejected_apps),
        "ghosted": ghosted_count,
    }

    # 4. Fetch details for submitted applications in this window to compute breakdowns
    # Join with Postings and Documents
    breakdown_stmt = (
        select(Application, Posting.source, Document.label)
        .join(Posting, Application.posting_id == Posting.id)
        .outerjoin(Document, Application.document_id == Document.id)
        .where(
            Application.user_id == user_id,
            Application.id.in_(submitted_apps) if submitted_apps else False,
        )
    )
    breakdowns = {
        "by_apply_mode": {},
        "by_rewrite_level": {},
        "by_source": {},
        "by_master_variant": {},
    }

    if submitted_apps:
        b_res = await session.execute(breakdown_stmt)
        rows = list(b_res.all())

        for app_row, posting_source, doc_label in rows:
            mode = app_row.apply_mode_at_decision or "unknown"
            rw_level = f"L{app_row.rewrite_level}" if app_row.rewrite_level is not None else "unspecified"
            src = posting_source or "unknown"
            variant = doc_label or "default"

            # Check if this app got any response (responded, interviewing, offer)
            has_response = (
                app_row.id in responded_apps
                or app_row.id in interviewing_apps
                or app_row.id in offer_apps
                or app_row.responded_at is not None
                or app_row.interviewing_at is not None
                or app_row.offer_at is not None
            )

            for key, cat in [
                ("by_apply_mode", mode),
                ("by_rewrite_level", rw_level),
                ("by_source", src),
                ("by_master_variant", variant),
            ]:
                stat = breakdowns[key].setdefault(cat, {"submitted": 0, "responses": 0, "response_rate": 0.0})
                stat["submitted"] += 1
                if has_response:
                    stat["responses"] += 1
                stat["response_rate"] = round(stat["responses"] / stat["submitted"], 3) if stat["submitted"] else 0.0

    # Overall response rate
    total_sub = len(submitted_apps)
    total_resp = len(responded_apps | interviewing_apps | offer_apps)
    overall_response_rate = round(total_resp / total_sub, 3) if total_sub > 0 else 0.0

    return {
        "days": days,
        "funnel": funnel,
        "overall_response_rate": overall_response_rate,
        "breakdowns": breakdowns,
    }
