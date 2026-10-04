"""Hunter Job Posting Processing and JD Extraction Service (R18)."""
from datetime import datetime, timezone
import hashlib
import re
from typing import Any, Dict, List, Optional
import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.hunter.posting import Posting
from server.models.hunter.profile import Profile
from server.services.hunter.fit import calculate_fit


def extract_details(
    jd_text: str,
    raw_data: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Deterministically extract structured metadata from JD and raw ATS data."""
    extracted: Dict[str, Any] = {
        "title": None,
        "company": None,
        "locations": [],
        "workplace_type": None,
        "employment_type": None,
        "salary_min": None,
        "salary_max": None,
        "salary_currency": None,
        "form_schema": None,
    }

    # 1. From raw ATS API JSON
    if raw_data and isinstance(raw_data, dict):
        # Greenhouse
        if "content" in raw_data and "title" in raw_data:
            extracted["title"] = raw_data.get("title")
            loc = raw_data.get("location", {})
            if isinstance(loc, dict) and loc.get("name"):
                extracted["locations"] = [loc["name"]]
            if "questions" in raw_data:
                extracted["form_schema"] = raw_data["questions"]

        # Lever
        elif "text" in raw_data and "categories" in raw_data:
            extracted["title"] = raw_data.get("text")
            cats = raw_data.get("categories", {})
            if isinstance(cats, dict):
                if cats.get("location"):
                    extracted["locations"] = [cats["location"]]
                if cats.get("commitment"):
                    comm = cats["commitment"].lower()
                    if "full" in comm:
                        extracted["employment_type"] = "full_time"
                    elif "part" in comm:
                        extracted["employment_type"] = "part_time"
                    elif "contract" in comm:
                        extracted["employment_type"] = "contract"
                    elif "intern" in comm:
                        extracted["employment_type"] = "internship"
                if cats.get("workplaceType"):
                    wpt = cats["workplaceType"].lower()
                    if "remote" in wpt:
                        extracted["workplace_type"] = "remote"
                    elif "hybrid" in wpt:
                        extracted["workplace_type"] = "hybrid"
                    else:
                        extracted["workplace_type"] = "on_site"

        # Ashby
        elif "jobPosting" in raw_data and isinstance(raw_data["jobPosting"], dict):
            jp = raw_data["jobPosting"]
            extracted["title"] = jp.get("title")
            if jp.get("locationName"):
                extracted["locations"] = [jp["locationName"]]
            if jp.get("secondaryLocations"):
                extracted["locations"].extend(
                    [loc_item.get("locationName") for loc_item in jp["secondaryLocations"] if isinstance(loc_item, dict) and loc_item.get("locationName")]
                )
            if jp.get("isRemote"):
                extracted["workplace_type"] = "remote"

    # 2. Text heuristics for workplace type
    if not extracted["workplace_type"] and jd_text:
        text_lower = jd_text.lower()
        if re.search(r"\b(fully remote|100% remote|remote-first|remote eligible|work from anywhere)\b", text_lower):
            extracted["workplace_type"] = "remote"
        elif re.search(r"\b(hybrid|flexible remote|days in office)\b", text_lower):
            extracted["workplace_type"] = "hybrid"
        elif re.search(r"\b(on-site|in-office|onsite)\b", text_lower):
            extracted["workplace_type"] = "on_site"

    # 3. Text heuristics for employment type
    if not extracted["employment_type"] and jd_text:
        text_lower = jd_text.lower()
        if re.search(r"\b(full-time|full time|permanent)\b", text_lower):
            extracted["employment_type"] = "full_time"
        elif re.search(r"\b(contract|contractor|c2c|w2 contract)\b", text_lower):
            extracted["employment_type"] = "contract"
        elif re.search(r"\b(intern|internship|co-op)\b", text_lower):
            extracted["employment_type"] = "internship"
        elif re.search(r"\b(part-time|part time)\b", text_lower):
            extracted["employment_type"] = "part_time"

    # 4. Text heuristics for salary
    if jd_text:
        # e.g. $140,000 - $190,000 or $140k - $190k
        sal_match = re.search(
            r"([$€£])\s*([0-9]{2,3}(?:,[0-9]{3})*|[0-9]{2,3}k)\s*(?:-|to)\s*([$€£]?)\s*([0-9]{2,3}(?:,[0-9]{3})*|[0-9]{2,3}k)",
            jd_text,
            re.IGNORECASE,
        )
        if sal_match:
            curr_sym = sal_match.group(1)
            currencies = {"$": "USD", "€": "EUR", "£": "GBP"}
            extracted["salary_currency"] = currencies.get(curr_sym, "USD")

            def parse_num(s: str) -> float:
                s = s.lower().replace(",", "")
                if "k" in s:
                    return float(s.replace("k", "")) * 1000
                return float(s)

            try:
                min_val = parse_num(sal_match.group(2))
                max_val = parse_num(sal_match.group(4))
                if 20_000 <= min_val <= 1_500_000:
                    extracted["salary_min"] = min_val
                if 20_000 <= max_val <= 1_500_000:
                    extracted["salary_max"] = max_val
            except Exception:
                pass

    return extracted


async def update_posting_jd(
    session: AsyncSession,
    posting: Posting,
    jd_text: str,
    *,
    jd_source: str = "web_fetch",
    raw_data: Optional[Dict[str, Any]] = None,
    profile: Optional[Profile] = None,
) -> Posting:
    """Update posting with JD text, compute hash, extract metadata, and calculate fit (R18)."""
    posting.jd_text = jd_text
    posting.jd_sha256 = hashlib.sha256(jd_text.encode("utf-8")).hexdigest()
    posting.jd_source = jd_source
    posting.jd_fetched_at = datetime.now(timezone.utc)

    extracted = extract_details(jd_text, raw_data=raw_data)
    posting.extracted = extracted

    if extracted.get("title") and (not posting.title or posting.title == "Unknown Role"):
        posting.title = str(extracted["title"])[:255]
    if extracted.get("locations") and not posting.locations:
        posting.locations = extracted["locations"]
    if extracted.get("workplace_type") and not posting.workplace_type:
        posting.workplace_type = extracted["workplace_type"]
    if extracted.get("employment_type") and not posting.employment_type:
        posting.employment_type = extracted["employment_type"]
    if extracted.get("salary_min") and not posting.salary_min:
        posting.salary_min = extracted["salary_min"]
    if extracted.get("salary_max") and not posting.salary_max:
        posting.salary_max = extracted["salary_max"]
    if extracted.get("salary_currency") and not posting.salary_currency:
        posting.salary_currency = extracted["salary_currency"]

    if extracted.get("form_schema"):
        posting.form_schema = extracted["form_schema"]
        schema_str = str(extracted["form_schema"])
        posting.form_schema_sha256 = hashlib.sha256(schema_str.encode("utf-8")).hexdigest()

    # Calculate fit if profile is available
    if profile is None:
        p_res = await session.execute(select(Profile).where(Profile.user_id == posting.user_id))
        profile = p_res.scalar_one_or_none()

    if profile:
        fit_score, fit_detail = calculate_fit(
            candidate_title=profile.current_title or "Software Engineer",
            skills_inventory=profile.skills_inventory or [],
            candidate_regions=profile.regions or [],
            posting_title=posting.title,
            jd_text=jd_text,
            workplace_type=posting.workplace_type,
            posting_locations=posting.locations or [],
        )
        posting.fit_score = fit_score
        posting.fit_detail = fit_detail

    await session.flush()
    return posting


async def get_user_postings(
    session: AsyncSession,
    user_id: uuid.UUID,
    limit: int = 50,
) -> List[Posting]:
    """List postings owned by user ordered by most recent."""
    stmt = (
        select(Posting)
        .where(Posting.user_id == user_id)
        .order_by(Posting.first_seen_at.desc())
        .limit(limit)
    )
    res = await session.execute(stmt)
    return list(res.scalars().all())
