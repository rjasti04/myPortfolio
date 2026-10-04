"""Hunter Link Intake and URL Canonicalization Service (R14)."""
from datetime import datetime, timedelta, timezone
import hashlib
import re
from typing import Any, Dict, Tuple
import urllib.parse
import uuid

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.hunter.application import Application, ApplicationEvent
from server.models.hunter.posting import Posting
from server.schemas.hunter import LinkIn

LINK_HOURLY_LIMIT = 60
TRACKING_PARAMS = {
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_term",
    "utm_content",
    "fbclid",
    "gclid",
    "msclkid",
    "mc_cid",
    "mc_eid",
    "ref",
    "source",
}


def canonicalize_job_url(raw_url: str) -> Tuple[str, str, Dict[str, str]]:
    """Parse and normalize a job posting URL into canonical key and source kind (R14).

    Returns (canonical_key, source_kind, metadata).
    """
    parsed = urllib.parse.urlparse(raw_url.strip())
    netloc = parsed.netloc.lower()
    path = parsed.path
    qs = urllib.parse.parse_qs(parsed.query)

    # 1. Greenhouse
    # Pattern: boards.greenhouse.io/{token}/jobs/{id} or job-boards.greenhouse.io/{token}/jobs/{id}
    # or ?gh_jid={id}
    if "greenhouse.io" in netloc:
        m = re.search(r"/([^/]+)/jobs/(\d+)", path)
        if m:
            token, job_id = m.group(1).lower(), m.group(2)
            return f"greenhouse:{token}:{job_id}", "greenhouse", {"token": token, "id": job_id}
        if "gh_jid" in qs:
            job_id = qs["gh_jid"][0]
            token = path.strip("/").split("/")[0].lower() if path.strip("/") else netloc.split(".")[0]
            return f"greenhouse:{token}:{job_id}", "greenhouse", {"token": token, "id": job_id}
    elif "gh_jid" in qs:
        job_id = qs["gh_jid"][0]
        token = netloc.split(".")[0]
        return f"greenhouse:{token}:{job_id}", "greenhouse", {"token": token, "id": job_id}

    # 2. Lever
    # Pattern: jobs.lever.co/{site}/{uuid}
    if "lever.co" in netloc:
        m = re.search(r"/([^/]+)/([a-zA-Z0-9_-]+)", path)
        if m:
            site, job_uuid = m.group(1).lower(), m.group(2).lower()
            return f"lever:{site}:{job_uuid}", "lever", {"site": site, "uuid": job_uuid}

    # 3. Ashby
    # Pattern: jobs.ashbyhq.com/{org}/{uuid}
    if "ashbyhq.com" in netloc:
        m = re.search(r"/([^/]+)/([a-zA-Z0-9_-]+)", path)
        if m:
            org, job_uuid = m.group(1).lower(), m.group(2).lower()
            return f"ashby:{org}:{job_uuid}", "ashby", {"org": org, "uuid": job_uuid}

    # 4. Workday
    # Pattern A: {tenant}.{optional_env.}myworkdayjobs.com/{locale}/{site}/job/{path}/{req}
    # Pattern B: myworkdaysite.com/recruiting/{tenant}/{site}/job/{req}
    if "myworkdayjobs.com" in netloc:
        tenant = netloc.split(".")[0].lower()
        # Find site and req from path
        # e.g. /en-US/CareerSite/job/Location/Title_R12345
        parts = [p for p in path.split("/") if p]
        site = "site"
        req = "req"
        if "job" in parts:
            idx = parts.index("job")
            if idx > 0:
                site = parts[idx - 1]
            if len(parts) > idx + 1:
                last_segment = parts[-1]
                req = last_segment.split("_")[-1] if "_" in last_segment else last_segment
        return f"workday:{tenant}:{site}:{req}", "workday", {"tenant": tenant, "site": site, "req": req}

    if "myworkdaysite.com" in netloc and "recruiting" in path:
        parts = [p for p in path.split("/") if p]
        # /recruiting/{tenant}/{site}/job/...
        try:
            r_idx = parts.index("recruiting")
            tenant = parts[r_idx + 1].lower()
            site = parts[r_idx + 2]
            req = parts[-1].split("_")[-1] if "_" in parts[-1] else parts[-1]
            return f"workday:{tenant}:{site}:{req}", "workday", {"tenant": tenant, "site": site, "req": req}
        except (ValueError, IndexError):
            pass

    # 5. LinkedIn
    # Pattern: linkedin.com/jobs/view/{id} or ?currentJobId={id}
    if "linkedin.com" in netloc:
        m = re.search(r"/jobs/(?:view|api/jobPosting)/(\d+)", path)
        if m:
            job_id = m.group(1)
            return f"linkedin:{job_id}", "linkedin", {"id": job_id}
        if "currentJobId" in qs:
            job_id = qs["currentJobId"][0]
            return f"linkedin:{job_id}", "linkedin", {"id": job_id}

    # 6. Indeed
    # Pattern: indeed.com/viewjob?jk={jk} or ?jk={jk}
    if "indeed.com" in netloc:
        if "jk" in qs:
            jk = qs["jk"][0].lower()
            return f"indeed:{jk}", "indeed", {"jk": jk}
        m = re.search(r"-([a-f0-9]{16})(?:[/?#]|$)", path)
        if m:
            jk = m.group(1).lower()
            return f"indeed:{jk}", "indeed", {"jk": jk}

    # 7. Generic Fallback: url:{sha}
    # Strip tracking parameters and lower-case scheme/netloc
    cleaned_params = {k: v for k, v in qs.items() if k.lower() not in TRACKING_PARAMS}
    cleaned_query = urllib.parse.urlencode(cleaned_params, doseq=True)
    cleaned_url = urllib.parse.urlunparse(
        (parsed.scheme.lower(), netloc, path.rstrip("/"), "", cleaned_query, "")
    )
    url_sha = hashlib.sha256(cleaned_url.encode("utf-8")).hexdigest()
    return f"url:{url_sha}", "url", {"url": cleaned_url}


async def check_intake_rate_limit(session: AsyncSession, user_id: uuid.UUID) -> None:
    """Enforce per-user link intake rate limit of 60 links per hour (R14)."""
    one_hour_ago = datetime.now(timezone.utc) - timedelta(hours=1)
    stmt = (
        select(func.count(Posting.id))
        .where(Posting.user_id == user_id)
        .where(Posting.first_seen_at >= one_hour_ago)
        .where(Posting.source == "link_intake")
    )
    res = await session.execute(stmt)
    count = res.scalar() or 0
    if count >= LINK_HOURLY_LIMIT:
        raise HTTPException(
            status_code=429,
            detail=f"Link intake rate limit exceeded: maximum {LINK_HOURLY_LIMIT} links per hour",
        )


async def ingest_link(
    session: AsyncSession,
    user_id: uuid.UUID,
    link_in: LinkIn,
) -> Dict[str, Any]:
    """Ingest a job link, canonicalize, deduplicate, and create or return application (R14)."""
    raw_url = str(link_in.url)
    canonical_key, source_kind, meta = canonicalize_job_url(raw_url)

    # 1. Check for existing posting with this canonical key
    stmt = select(Posting).where(
        Posting.user_id == user_id,
        Posting.canonical_key == canonical_key,
    )
    res = await session.execute(stmt)
    existing_posting = res.scalar_one_or_none()

    if existing_posting:
        # Repeat link: return existing application (200 + status)
        app_stmt = select(Application).where(
            Application.user_id == user_id,
            Application.posting_id == existing_posting.id,
        )
        app_res = await session.execute(app_stmt)
        existing_app = app_res.scalar_one_or_none()
        if existing_app:
            return {
                "status": existing_app.status,
                "application_id": str(existing_app.id),
                "posting_id": str(existing_posting.id),
                "canonical_key": canonical_key,
                "is_repeat": True,
            }

    # 2. Check rate limit before creating a new posting
    await check_intake_rate_limit(session, user_id)

    # 3. Create Posting
    posting_id = uuid.uuid4()
    title = link_in.title or meta.get("title") or "Unknown Role"
    company = meta.get("org") or meta.get("site") or meta.get("tenant") or "Unknown Company"

    posting = Posting(
        id=posting_id,
        user_id=user_id,
        canonical_key=canonical_key,
        source="link_intake",
        source_kind=source_kind,
        title=title,
        company=company,
        shared_url=raw_url,
        canonical_url=meta.get("url") or raw_url,
        apply_url=str(link_in.apply_href) if link_in.apply_href else raw_url,
        jd_text=link_in.text,
        first_seen_at=datetime.now(timezone.utc),
    )
    session.add(posting)

    # 4. Create initial Application in discovered status
    app_id = uuid.uuid4()
    application = Application(
        id=app_id,
        user_id=user_id,
        posting_id=posting_id,
        status="discovered",
        status_changed_at=datetime.now(timezone.utc),
        version=1,
    )
    session.add(application)

    # 5. Ledger event
    event = ApplicationEvent(
        application_id=app_id,
        user_id=user_id,
        event_type="discovered",
        to_status="discovered",
        actor="user",
        details={"via": link_in.via, "canonical_key": canonical_key},
    )
    session.add(event)

    await session.flush()
    return {
        "status": "discovered",
        "application_id": str(app_id),
        "posting_id": str(posting_id),
        "canonical_key": canonical_key,
        "is_repeat": False,
    }
