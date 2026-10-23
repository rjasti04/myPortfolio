"""Enrich Hunter jobs stuck in needs_input with missing title/description.

Specifically targets LinkedIn postings where bot protections prevented server-side
fetch during alert ingestion. Queries LinkedIn guest endpoints locally using standard
browser headers, extracts title, company, and description, re-scores fit, and moves
applications to the queued state.
"""

from __future__ import annotations

import asyncio
import html
import re
from typing import Optional
from uuid import UUID

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
import structlog

from server.models.hunter import HunterApplication, HunterPosting
from server.models.user import User
from server.services.hunter import links, pipeline, postings

logger = structlog.get_logger(__name__)

USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36"
)

HEADERS = {
    "User-Agent": USER_AGENT,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "Cache-Control": "max-age=0",
}


def clean_html(raw_html: str) -> str:
    """Strip tags and format line breaks cleanly from HTML text."""
    if not raw_html:
        return ""
    # Convert breaks and paragraphs to newlines
    text = re.sub(r"<(?:br\s*/?|/p|/li|/h\d)>", "\n", raw_html, flags=re.I)
    # Strip remaining tags
    text = re.sub(r"<[^>]+>", "", text)
    # Decode HTML entities
    text = html.unescape(text)
    # Normalize multiple newlines/spaces
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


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


async def fetch_linkedin_job(client: httpx.AsyncClient, job_id: str) -> Optional[dict]:
    """Fetch public job posting data from LinkedIn's guest API."""
    url = f"https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/{job_id}"
    try:
        resp = await client.get(url, headers=HEADERS, timeout=12.0)
    except Exception as exc:
        logger.warning("linkedin_guest_fetch_failed", job_id=job_id, error=str(exc))
        return None

    if resp.status_code in (404, 410):
        logger.info("linkedin_job_expired", job_id=job_id, status_code=resp.status_code)
        return {"status": "expired"}
    elif resp.status_code != 200:
        logger.warning("linkedin_guest_bad_status", job_id=job_id, status_code=resp.status_code)
        return None

    page = resp.text

    # Extract title
    title_m = re.search(
        r"<h2[^>]*top-card-layout__title[^>]*>(.*?)</h2>", page, re.DOTALL | re.I
    ) or re.search(r"<h1[^>]*>(.*?)</h1>", page, re.DOTALL | re.I)
    title = clean_html(title_m.group(1)) if title_m else None

    # Extract company
    comp_m = re.search(
        r"topcard__flavor\"[^>]*>\s*<a[^>]*>(.*?)</a>", page, re.DOTALL | re.I
    ) or re.search(r"topcard__org-name-link[^>]*>(.*?)</a>", page, re.DOTALL | re.I)
    company = clean_html(comp_m.group(1)) if comp_m else None

    # Extract description
    desc_m = re.search(
        r"show-more-less-html__markup[^>]*>(.*?)</div>", page, re.DOTALL | re.I
    ) or re.search(r"description__text[^>]*>(.*?)</div>", page, re.DOTALL | re.I)
    jd_text = clean_html(desc_m.group(1)) if desc_m else None

    # Extract workplace type
    workplace_type = None
    page_lower = page.lower()
    if "remote" in page_lower:
        workplace_type = "remote"
    elif "hybrid" in page_lower:
        workplace_type = "hybrid"
    elif "on-site" in page_lower or "onsite" in page_lower:
        workplace_type = "onsite"

    # Location
    loc_m = re.search(r"topcard__flavor--bullet[^>]*>(.*?)</span>", page, re.DOTALL | re.I)
    location = clean_html(loc_m.group(1)) if loc_m else None
    locations = [location] if location else []

    if not title and not jd_text:
        return None

    return {
        "status": "active",
        "title": title,
        "company": company,
        "jd_text": jd_text,
        "workplace_type": workplace_type,
        "locations": locations,
    }


async def enrich_application(
    db: AsyncSession,
    user: User,
    app: HunterApplication,
    posting: HunterPosting,
    client: httpx.AsyncClient,
) -> bool:
    """Enrich a single application and move it to queued if successful."""
    ext_id = extract_linkedin_job_id(posting)
    if not ext_id:
        logger.info("enrich_skip_no_linkedin_id", application_id=str(app.id))
        return False

    data = await fetch_linkedin_job(client, ext_id)
    if not data:
        return False

    if data.get("status") == "expired":
        posting.closed_at = postings.utcnow()
        await db.commit()
        return False

    title = data.get("title") or posting.title or f"Job at {posting.company or 'LinkedIn'}"
    company = data.get("company") or posting.company or "Unknown Company"
    jd_text = data.get("jd_text")

    if title:
        posting.title = title[:300]
    if company:
        posting.company = company[:200]
        posting.company_key = links.company_key(company)
        app.company_key = posting.company_key

    if data.get("workplace_type") and not posting.workplace_type:
        posting.workplace_type = data["workplace_type"]
    if data.get("locations") and not posting.locations:
        posting.locations = data["locations"]

    if jd_text:
        postings.set_jd(posting, jd_text, "page")
        posting.resolution_state = "resolved"

    # Re-score application fit
    await postings.score_fit(db, user, posting, app)

    # Transition out of needs_input to queued
    if app.status == "needs_input":
        await pipeline.transition(
            db,
            app,
            "queued",
            actor="user",
            details={"via": "enrich_hunter_jobs", "fit_score": app.fit_score},
        )
        app.block_reason = None

    await db.commit()
    return True


async def enrich_batch(
    db: AsyncSession,
    user: User,
    app_id: Optional[UUID] = None,
    limit: int = 20,
    delay: float = 0.5,
) -> dict:
    """Enrich pending LinkedIn applications for the user."""
    query = (
        select(HunterApplication, HunterPosting)
        .join(HunterPosting, HunterApplication.posting_id == HunterPosting.id)
        .where(
            HunterApplication.user_id == user.id,
            HunterPosting.target == "linkedin",
        )
    )

    if app_id:
        query = query.where(HunterApplication.id == app_id)
    else:
        query = query.where(HunterApplication.status == "needs_input")

    query = query.order_by(HunterApplication.created_at.asc()).limit(limit)
    rows = (await db.execute(query)).all()

    total = len(rows)
    if total == 0:
        return {
            "processed": 0,
            "enriched": 0,
            "failed": 0,
            "message": "No pending applications to enrich.",
        }

    enriched = 0
    failed = 0

    async with httpx.AsyncClient(follow_redirects=True) as client:
        for idx, (app, posting) in enumerate(rows, 1):
            success = await enrich_application(db, user, app, posting, client)
            if success:
                enriched += 1
            else:
                failed += 1

            if idx < total and delay > 0:
                await asyncio.sleep(delay)

    return {
        "processed": total,
        "enriched": enriched,
        "failed": failed,
        "message": f"Enriched {enriched} of {total} application(s).",
    }
