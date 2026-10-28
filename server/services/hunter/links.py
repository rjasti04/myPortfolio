"""Shared-link intake: normalise, classify, dedupe (R14).

A link arrives pasted, through the PWA share target or from the bookmarklet.
Each one gets a canonical key, so the same job shared twice - with different
tracking parameters, from a different page of the same board, through a
LinkedIn redirect - lands on the posting Hunter already has:

    greenhouse:{token}:{id}        lever:{site}:{uuid}      ashby:{org}:{uuid}
    workday:{tenant}:{site}:{req}  linkedin:{id}            indeed:{jk}
    icims:{tenant}:{id}            successfactors:{company}:{req}
    taleo:{tenant}:{section}:{job} oracle:{pod}:{site}:{id}
    url:{sha256 of the normalised URL}   for everything else
"""

import hashlib
import re
from dataclasses import dataclass
from typing import Optional
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from server.services.hunter import portal_vendors

# Query parameters that only say where a click came from.
TRACKING_PARAMS = frozenset({
    "gclid", "fbclid", "msclkid", "mc_cid", "mc_eid", "ref", "refid", "ref_src", "src", "source",
    "trk", "trkinfo", "trackingid", "lever-source", "lever-origin", "gh_src", "_hsenc", "_hsmi",
    "ebp", "lipi", "originalsubdomain",
})
_UUID = r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
_LOCALE = re.compile(r"^[a-z]{2}-[A-Z]{2}$|^[a-z]{2}$")
# `schemas.hunter.BOARD_TOKEN_PATTERN`, restated: a board-root URL names its
# board only when the segment could be a search's board token.
_BOARD_TOKEN = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,99}")


def _board_root(segments: list[str]) -> Optional[str]:
    """The token of a board's own page (`/{token}`), or None (spec 2026-10-28, R2)."""
    if len(segments) == 1 and segments[0].lower() != "embed" and _BOARD_TOKEN.fullmatch(segments[0]):
        return segments[0]
    return None


@dataclass(frozen=True)
class ParsedLink:
    target: str
    canonical_key: str
    canonical_url: str
    external_id: Optional[str] = None
    board: Optional[str] = None
    site: Optional[str] = None
    region: Optional[str] = None


def _on(host: str, domain: str) -> bool:
    return host == domain or host.endswith("." + domain)


def normalise_url(url: str) -> str:
    """https, a lower-cased host without `www.`, no port, fragment or tracking
    parameters, the remaining parameters sorted."""
    parts = urlsplit(url.strip())
    host = (parts.hostname or "").lower().rstrip(".")
    if host.startswith("www."):
        host = host[4:]
    query = sorted(
        (key, value)
        for key, value in parse_qsl(parts.query, keep_blank_values=False)
        if key.lower() not in TRACKING_PARAMS and not key.lower().startswith("utm_")
    )
    path = re.sub(r"/{2,}", "/", parts.path or "/").rstrip("/") or "/"
    return urlunsplit(("https", host, path, urlencode(query), ""))


def url_key(url: str) -> str:
    return "url:" + hashlib.sha256(normalise_url(url).encode("utf-8")).hexdigest()


def classify(url: str) -> ParsedLink:
    parts = urlsplit(url.strip())
    host = (parts.hostname or "").lower().rstrip(".")
    segments = [segment for segment in parts.path.split("/") if segment]
    query = {key.lower(): value for key, value in parse_qsl(parts.query)}
    canonical = normalise_url(url)

    # Greenhouse job boards: /{token}/jobs/{id}, or the embed form.
    if host in ("boards.greenhouse.io", "job-boards.greenhouse.io", "boards.eu.greenhouse.io",
                "job-boards.eu.greenhouse.io"):
        region = "eu" if ".eu." in host else None
        if len(segments) >= 3 and segments[1] == "jobs" and segments[2].isdigit():
            token, job_id = segments[0].lower(), segments[2]
        elif segments[:2] == ["embed", "job_app"] and query.get("for") and query.get("token", "").isdigit():
            token, job_id = query["for"].lower(), query["token"]
        else:
            # A board's own page keeps its URL key, and names the board (R2).
            root = _board_root(segments)
            return ParsedLink("greenhouse", url_key(url), canonical, board=root.lower() if root else None,
                              region=region if root else None)
        return ParsedLink(
            "greenhouse", f"greenhouse:{token}:{job_id}", f"https://{host}/{token}/jobs/{job_id}",
            external_id=job_id, board=token, region=region,
        )

    # Lever: jobs.lever.co/{site}/{uuid}[/apply]
    if host in ("jobs.lever.co", "jobs.eu.lever.co"):
        if len(segments) >= 2 and re.fullmatch(_UUID, segments[1]):
            site, posting = segments[0].lower(), segments[1].lower()
            return ParsedLink(
                "lever", f"lever:{site}:{posting}", f"https://{host}/{site}/{posting}",
                external_id=posting, board=site, region="eu" if ".eu." in host else None,
            )
        root = _board_root(segments)
        return ParsedLink("lever", url_key(url), canonical, board=root.lower() if root else None,
                          region=("eu" if ".eu." in host else None) if root else None)

    # Ashby: jobs.ashbyhq.com/{org}/{uuid}[/application]
    if host == "jobs.ashbyhq.com":
        if len(segments) >= 2 and re.fullmatch(_UUID, segments[1]):
            org, posting = segments[0], segments[1].lower()
            return ParsedLink(
                "ashby", f"ashby:{org.lower()}:{posting}", f"https://{host}/{org}/{posting}",
                external_id=posting, board=org,
            )
        return ParsedLink("ashby", url_key(url), canonical, board=_board_root(segments))

    # Workday: {tenant}.wdN.myworkdayjobs.com/[locale/]{site}/(job|details)/.../{slug}_{req}
    # and wdN.myworkdaysite.com/[locale/]recruiting/{tenant}/{site}/(job|details)/...
    if _on(host, "myworkdayjobs.com") or _on(host, "myworkdaysite.com"):
        parsed = _workday(host, segments)
        if parsed:
            tenant, site, req = parsed
            return ParsedLink(
                "workday", f"workday:{tenant}:{site}:{req}", canonical, external_id=req, board=tenant, site=site,
            )
        # A career site's own page keeps its URL key, and names its tenant and site (R26).
        root = _workday_root(host, segments)
        return ParsedLink("workday", url_key(url), canonical, board=root[0] if root else None,
                          site=root[1] if root else None)

    # LinkedIn: /jobs/view/{id} or /jobs/view/{slug}-{id}, or currentJobId=.
    if _on(host, "linkedin.com"):
        job_id = query.get("currentjobid") if (query.get("currentjobid") or "").isdigit() else None
        if job_id is None and len(segments) >= 3 and segments[:2] == ["jobs", "view"]:
            match = re.search(r"(\d{6,})$", segments[2])
            job_id = match.group(1) if match else None
        if job_id:
            return ParsedLink(
                "linkedin", f"linkedin:{job_id}", f"https://www.linkedin.com/jobs/view/{job_id}",
                external_id=job_id,
            )
        return ParsedLink("linkedin", url_key(url), canonical)

    # Indeed (any country): jk= or vjk= carries the job key. Never fetched.
    if _on(host, "indeed.com") or re.search(r"(^|\.)indeed\.[a-z.]{2,6}$", host):
        jk = (query.get("jk") or query.get("vjk") or "").lower()
        if re.fullmatch(r"[0-9a-f]{16}", jk):
            return ParsedLink("indeed", f"indeed:{jk}", f"https://www.indeed.com/viewjob?jk={jk}", external_id=jk)
        return ParsedLink("indeed", url_key(url), canonical)

    portal = portal_vendors.vendor_for_host(host)
    # iCIMS: careers-{tenant}.icims.com/jobs/{id}/{slug}/job
    if _on(host, "icims.com"):
        if portal == "icims" and len(segments) >= 2 and segments[0].lower() == "jobs" and segments[1].isdigit():
            tenant = host.split(".")[0]
            return ParsedLink(
                "icims", f"icims:{tenant}:{segments[1]}", canonical, external_id=segments[1], board=tenant,
            )
        return ParsedLink("icims", url_key(url), canonical)

    # SuccessFactors: careerN.(successfactors|sapsf).(com|eu)/career?company=...&career_job_req_id=...
    if portal == "successfactors":
        company, req = query.get("company", "").lower(), query.get("career_job_req_id", "")
        if re.fullmatch(r"[a-z0-9_-]{1,80}", company) and req.isdigit():
            return ParsedLink(
                "successfactors", f"successfactors:{company}:{req}", canonical, external_id=req, board=company,
            )
        return ParsedLink("successfactors", url_key(url), canonical)

    # Taleo: {tenant}.taleo.net/careersection/{section}/jobdetail.ftl?job={job}
    if _on(host, "taleo.net"):
        job = query.get("job", "")
        lowered = [segment.lower() for segment in segments]
        if (
            portal == "taleo" and len(lowered) >= 3 and lowered[0] == "careersection"
            and lowered[2] == "jobdetail.ftl" and re.fullmatch(r"[A-Za-z0-9_-]{1,40}", job)
        ):
            tenant, section = host.split(".")[0], lowered[1]
            return ParsedLink(
                "taleo", f"taleo:{tenant}:{section}:{job}", canonical, external_id=job, board=tenant, site=section,
            )
        return ParsedLink("taleo", url_key(url), canonical)

    # Oracle Recruiting Cloud: {pod}.fa.{region}.oraclecloud.com/hcmUI/CandidateExperience/[locale/]
    # sites/{site}/job/{id} or .../sites/{site}/requisitions/preview/{id}. The registry's rule
    # decides (tenant host shape, path prefix): any other Oracle Cloud host or page - Object
    # Storage included - is `other`, never an Oracle job.
    if portal_vendors.vendor_for_host(host, parts.path) == "oracle":
        parsed = _oracle(segments)
        if parsed:
            site, job_id = parsed
            pod = host[: -len(".oraclecloud.com")]
            return ParsedLink(
                "oracle", f"oracle:{pod}:{site}:{job_id}", canonical, external_id=job_id, board=pod, site=site,
            )
        return ParsedLink("oracle", url_key(url), canonical)
    if host in ("jobs.smartrecruiters.com", "careers.smartrecruiters.com") and len(segments) >= 2:
        return ParsedLink(
            "smartrecruiters", url_key(url), canonical, external_id=segments[1].split("-", 1)[0],
            board=segments[0],
        )
    return ParsedLink("other", url_key(url), canonical)


def _workday(host: str, segments: list[str]) -> Optional[tuple[str, str, str]]:
    path = list(segments)
    if path and _LOCALE.match(path[0]):
        path = path[1:]
    if _on(host, "myworkdaysite.com"):
        if len(path) < 3 or path[0] != "recruiting":
            return None
        tenant, path = path[1].lower(), path[2:]
    else:
        tenant = host.split(".")[0]
    if len(path) < 3 or path[1] not in ("job", "details"):
        return None
    site = path[0].lower()
    last = path[-1]
    if "_" not in last:
        return None
    req = last.rsplit("_", 1)[1].upper()
    if not re.fullmatch(r"[A-Z0-9][A-Z0-9-]{1,40}", req):
        return None
    return tenant, site, req


_WORKDAY_SITE = re.compile(r"[A-Za-z0-9_-]{1,100}")
_WORKDAY_NOT_A_SITE = frozenset({"wday", "job", "details", "recruiting", "login"})


def _workday_root(host: str, segments: list[str]) -> Optional[tuple[str, str]]:
    """`(tenant, site)` of a Workday career site's own page -
    `{tenant}.wdN.myworkdayjobs.com/[locale/]{site}` or
    `wdN.myworkdaysite.com/[locale/]recruiting/{tenant}/{site}` - or None."""
    path = list(segments)
    if path and _LOCALE.match(path[0]):
        path = path[1:]
    if _on(host, "myworkdaysite.com"):
        if len(path) != 3 or path[0] != "recruiting":
            return None
        tenant, site = path[1].lower(), path[2]
    else:
        if len(path) != 1:
            return None
        tenant, site = host.split(".")[0], path[0]
    if not (_WORKDAY_SITE.fullmatch(tenant) and _WORKDAY_SITE.fullmatch(site)) or site.lower() in _WORKDAY_NOT_A_SITE:
        return None
    return tenant, site.lower()


def _oracle(segments: list[str]) -> Optional[tuple[str, str]]:
    lowered = [segment.lower() for segment in segments]
    if "sites" not in lowered:
        return None
    index = lowered.index("sites")
    rest = lowered[index + 1:]
    if not rest or not re.fullmatch(r"[a-z0-9_-]{1,80}", rest[0]):
        return None
    site, rest = rest[0], rest[1:]
    if len(rest) >= 2 and rest[0] == "job":
        job_id = rest[1]
    elif len(rest) >= 3 and rest[:2] == ["requisitions", "preview"]:
        job_id = rest[2]
    else:
        return None
    return (site, job_id) if re.fullmatch(r"[0-9]{1,20}", job_id) else None


def company_key(name: Optional[str]) -> Optional[str]:
    """`Acme, Inc.` -> `acme`: the key per-company caps and answers use."""
    if not name:
        return None
    lowered = name.lower()
    lowered = re.sub(r"\b(inc|llc|ltd|limited|corp|corporation|co|gmbh|plc|sa|ag|bv)\b\.?", " ", lowered)
    key = re.sub(r"[^a-z0-9]+", "-", lowered).strip("-")
    return key[:120] or None


def first_https_url(*candidates: Optional[str]) -> Optional[str]:
    """The first https URL in the share target's url, text or title."""
    for candidate in candidates:
        for match in re.finditer(r"https://[^\s<>\"']+", candidate or ""):
            return match.group(0).rstrip(".,);]")
    return None
