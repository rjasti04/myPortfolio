"""Fill in LinkedIn jobs that wait in `needs_input` for a description (spec
2026-10-28, R16).

A LinkedIn job from an alert or a paste has no description: intake never
sends an alert's job to LinkedIn, and a paste's one guest GET may have been
refused. This module makes that GET later, for a job the employer match did
not already move to the employer's own ATS:

- only through `postings.fetch_description`, so through `fetch.guarded_get`
  with Hunter's own `fetch.USER_AGENT` - never a browser's;
- at most once per job, ever: an application with `enrich_attempts >= 1` is
  never tried again (`enrich_next_at` and the profile's
  `enrich_retry_minutes` are no longer read or written);
- at most `HUNTER_ENRICH_PER_HOUR` attempts an hour across every user,
  counted from the `enrich_attempted` events each attempt records;
- the first refusal that looks like throttling (999, 429 or 403) ends the
  sweep, so a blocked address is not pressed further.

A title or company the page does not give stays NULL: nothing is invented.
Transitions are the system's. The sweep runs from `discovery.run_pass`,
after the employer match, for owners `discovery.interests` would poll -
active users holding Hunter whose profile is neither paused nor suspended and
whose job checking is on - who also turned auto-fill on. `POST /hunter/enrich` and
`scripts/enrich_hunter_jobs.py` run the same batch for one user.
"""

from __future__ import annotations

import asyncio
import re
from datetime import datetime, timedelta
from typing import Callable, Optional
from uuid import UUID

import structlog
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.dependencies import has_permission
from server.auth.permissions import Permission
from server.config import settings
from server.models.hunter import HunterApplication, HunterApplicationEvent, HunterPosting, HunterProfile
from server.models.user import User
from server.services.hunter import board_registry, links, pipeline, postings

logger = structlog.get_logger(__name__)

# The ledger row every attempt writes; the hourly budget counts these.
ENRICH_EVENT = "enrich_attempted"
# A guest GET answered with one of these is LinkedIn refusing us: stop.
THROTTLE_STATUSES = frozenset({403, 429, 999})
# The job is gone: close the posting.
GONE_STATUSES = frozenset({404, 410})

_user_locks: dict[UUID, asyncio.Lock] = {}


def _get_user_lock(user_id: UUID) -> asyncio.Lock:
    if user_id not in _user_locks:
        _user_locks[user_id] = asyncio.Lock()
    return _user_locks[user_id]


def extract_linkedin_job_id(posting: HunterPosting) -> Optional[str]:
    """Resolve numeric LinkedIn job ID from external_id or URLs."""
    if posting.external_id and posting.external_id.isdigit():
        return posting.external_id
    for url in (posting.canonical_url, posting.shared_url, posting.apply_url):
        if not url:
            continue
        m = re.search(r"/(?:view|jobs/view|jobPosting)/(\d+)", url)
        if m:
            return m.group(1)
        m = re.search(r"currentJobId=(\d+)", url)
        if m:
            return m.group(1)
    return None


def linkedin_link(posting: HunterPosting) -> Optional[links.ParsedLink]:
    """The posting's LinkedIn job as `links.classify` keys it, or None."""
    job_id = extract_linkedin_job_id(posting)
    if not job_id:
        return None
    link = links.classify(f"https://www.linkedin.com/jobs/view/{job_id}")
    return link if link.target == "linkedin" and link.external_id else None


async def attempts_in_last_hour(db: AsyncSession, now: Optional[datetime] = None) -> int:
    """Enrichment attempts in the last hour, every user's: LinkedIn sees one
    address, not one user."""
    now = now or postings.utcnow()
    return (
        await db.execute(
            select(func.count())
            .select_from(HunterApplicationEvent)
            .where(
                HunterApplicationEvent.event_type == ENRICH_EVENT,
                HunterApplicationEvent.created_at >= now - timedelta(hours=1),
            )
        )
    ).scalar_one()


def _linkedin_apply(posting: HunterPosting) -> bool:
    """The posting's apply link is still LinkedIn's own (nobody gave one)."""
    return not posting.apply_url or links.classify(posting.apply_url).target == "linkedin"


async def enrich_application(
    db: AsyncSession,
    user: User,
    app: HunterApplication,
    posting: HunterPosting,
    *,
    now: Optional[datetime] = None,
    transport=None,
    resolver=None,
) -> str:
    """One attempt for one application, committed. Returns the outcome:
    `enriched`, `jd_text_required`, `throttled`, `closed`, or `skipped` (no
    attempt: already tried, closed, or not a LinkedIn job)."""
    now = now or postings.utcnow()
    if posting.closed_at is not None or (app.enrich_attempts or 0) >= 1 or posting.target != "linkedin":
        return "skipped"
    app.enrich_attempts = (app.enrich_attempts or 0) + 1
    link = linkedin_link(posting)
    if link is None:
        logger.info("enrich_skip_no_linkedin_id", application_id=str(app.id))
        pipeline.record_event(db, app, ENRICH_EVENT, actor="system", details={"outcome": "jd_text_required"})
        await db.commit()
        return "jd_text_required"

    description = await postings.fetch_description(link, transport=transport, resolver=resolver)
    if description.apply_url and _linkedin_apply(posting):
        # The employer's own apply link, by intake's rule (spec 2026-10-28, R9).
        posting.apply_url = postings._apply_url(posting.shared_url or link.canonical_url, link, description.apply_url)[:2048]
        app.apply_url = posting.apply_url
        await board_registry.harvest(db, user, links.classify(description.apply_url), now=now)

    if description.block_reason is not None:
        if description.fetch_status in GONE_STATUSES:
            posting.closed_at = now
            outcome = "closed"
        elif description.fetch_status in THROTTLE_STATUSES:
            logger.warning("linkedin_guest_throttled", status_code=description.fetch_status)
            outcome = "throttled"
        else:
            outcome = "jd_text_required"
        pipeline.record_event(db, app, ENRICH_EVENT, actor="system", details={"outcome": outcome})
        await db.commit()
        return outcome

    # What the page gives replaces nothing with a guess: a missing title or
    # company stays as it was, NULL included.
    if description.title:
        posting.title = description.title[:300]
    if description.company:
        posting.company = description.company[:200]
        posting.company_key = links.company_key(posting.company)
        app.company_key = posting.company_key
    if description.locations and not posting.locations:
        posting.locations = [str(place)[:200] for place in description.locations if place][:20]
    postings.set_jd(posting, description.jd_text, description.jd_source or "page")
    posting.resolution_state = "resolved"
    await postings.score_fit(db, user, posting, app)
    pipeline.record_event(db, app, ENRICH_EVENT, actor="system", details={"outcome": "enriched"})
    if app.status == "needs_input":
        await pipeline.transition(db, app, "queued", actor="system", details={"fit_score": app.fit_score})
        app.block_reason = None
    await db.commit()
    return "enriched"


def _summary(processed: int, enriched: int, failed: int, throttled: bool, message: str) -> dict:
    return {"processed": processed, "enriched": enriched, "failed": failed, "throttled": throttled, "message": message}


async def enrich_batch(
    db: AsyncSession,
    user: User,
    app_id: Optional[UUID] = None,
    limit: Optional[int] = None,
    delay: float = 0.5,
    auto: bool = False,
    *,
    transport=None,
    resolver=None,
) -> dict:
    """Enrich the user's LinkedIn applications that were never tried, within
    the hourly budget. `auto` is the sweep's call; `POST /hunter/enrich`
    passes an application or a limit."""
    lock = _get_user_lock(user.id)
    try:
        await asyncio.wait_for(lock.acquire(), timeout=1.0)
    except (asyncio.TimeoutError, TimeoutError):
        return _summary(0, 0, 0, False, "Auto-fill is already running for your account.")

    try:
        from server.services.hunter import profile as profile_service

        profile = await profile_service.get_or_create(db, user)
        now = postings.utcnow()
        remaining = settings.HUNTER_ENRICH_PER_HOUR - await attempts_in_last_hour(db, now)
        if remaining <= 0:
            return _summary(0, 0, 0, False, "The hourly auto-fill limit is reached. Try again later.")

        query = (
            select(HunterApplication, HunterPosting)
            .join(HunterPosting, HunterApplication.posting_id == HunterPosting.id)
            .where(
                HunterApplication.user_id == user.id,
                HunterPosting.user_id == user.id,
                HunterPosting.target == "linkedin",
                HunterPosting.closed_at.is_(None),
                HunterPosting.duplicate_of_id.is_(None),
                or_(HunterApplication.enrich_attempts.is_(None), HunterApplication.enrich_attempts < 1),
            )
        )
        if app_id:
            query = query.where(HunterApplication.id == app_id)
        else:
            query = query.where(HunterApplication.status == "needs_input")
        effective_limit = limit if limit is not None else (profile.enrich_batch_size or 20)
        query = query.order_by(HunterApplication.created_at.asc(), HunterApplication.id).limit(
            max(0, min(effective_limit, remaining))
        )
        rows = (await db.execute(query)).all()
        if not rows:
            return _summary(0, 0, 0, False, "No pending applications to enrich.")

        enriched = failed = processed = 0
        throttled = False
        for idx, (app, posting) in enumerate(rows, 1):
            outcome = await enrich_application(
                db, user, app, posting, now=now, transport=transport, resolver=resolver
            )
            if outcome == "skipped":
                continue
            processed += 1
            if outcome == "enriched":
                enriched += 1
            else:
                failed += 1
            if outcome == "throttled":
                throttled = True
                break
            if idx < len(rows) and delay > 0:
                await asyncio.sleep(delay)

        if throttled:
            message = f"LinkedIn is throttling requests. Enriched {enriched} of {processed} processed application(s)."
        else:
            message = f"Enriched {enriched} of {processed} application(s)."
        return _summary(processed, enriched, failed, throttled, message)
    finally:
        lock.release()
        if not lock.locked():
            _user_locks.pop(user.id, None)


async def owners(db: AsyncSession) -> list[User]:
    """Users the sweep enriches for: auto-fill on, and filtered like
    `discovery.interests` - active, undeleted users holding Hunter whose profile is neither
    paused nor suspended and whose job checking is not off."""
    rows = (
        await db.execute(
            select(User, HunterProfile)
            .join(HunterProfile, HunterProfile.user_id == User.id)
            .where(
                HunterProfile.auto_enrich_enabled.is_(True),
                HunterProfile.paused_at.is_(None),
                HunterProfile.admin_suspended_at.is_(None),
                or_(HunterProfile.job_checking_enabled.is_(None), HunterProfile.job_checking_enabled.is_(True)),
                User.is_active.is_(True),
                User.deleted_at.is_(None),
            )
            .order_by(User.id)
        )
    ).all()
    return [user for user, _profile in rows if has_permission(user, Permission.HUNTER)]


async def auto_enrich_sweep(
    session_factory: Callable, *, transport=None, resolver=None, delay: float = 0.5
) -> dict:
    """One sweep, from `discovery.run_pass` after the employer match. A
    throttled answer ends it for every user."""
    tally = {"processed": 0, "enriched": 0, "failed": 0, "throttled": False}
    async with session_factory() as db:
        users = await owners(db)
    for user in users:
        try:
            async with session_factory() as db:
                result = await enrich_batch(db, user, auto=True, delay=delay, transport=transport, resolver=resolver)
        except Exception as exc:  # noqa: BLE001 - one user's failure must not end the sweep
            logger.error("auto_enrich_user_failed", user_id=str(user.id), error=type(exc).__name__)
            continue
        for key in ("processed", "enriched", "failed"):
            tally[key] += result[key]
        if result["throttled"]:
            tally["throttled"] = True
            break
    return tally
