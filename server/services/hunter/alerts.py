"""Job-alert mail: the job links in it, found without fetching anything (R78).

`mail_sync.process_message` hands a `job_alert` message's body here, in
memory, and stores none of it. `extract_links` returns at most `MAX_LINKS`
job links, each one that intake can key (spec R14):

- LinkedIn `/jobs/view/{id}` and `/comm/jobs/view/{id}`, as
  `https://www.linkedin.com/jobs/view/{id}`;
- Indeed `/viewjob` and `/rc/clk` carrying a `jk`, as `/viewjob?jk={jk}`;
- a posting on an allowlisted ATS that `links.classify` gives a real key
  (Greenhouse, Lever, Ashby, Workday) - not an `url:` fallback.

Click-tracking wrappers are unwrapped only where the destination is in the
link itself: a known redirector's `url=` / `q=` parameter, or the same on a
host of the sender's own domain. An opaque tracking id (a shortener, a
mail-service click id) would need a request to resolve and is dropped: Hunter
never follows a link from mail. HTML is read with the standard library's
forgiving parser, so a malformed body yields what it can.
"""

import html
import re
from html.parser import HTMLParser
from typing import Optional
from urllib.parse import parse_qsl, urlsplit

from server.services.hunter import links
from server.services.hunter.mail_auth import organizational_domain

MAX_LINKS = 25
# Hrefs and text URLs read per message, before any is kept: bounds the work a
# hostile message can cause.
MAX_CANDIDATES = 1000
MAX_UNWRAP_DEPTH = 3
MAX_URL_CHARS = 4096

# Hosts whose only job is to redirect to a URL carried in the query.
REDIRECTORS = {
    "linkedin.com": ("/redir/redirect",),
    "google.com": ("/url",),
    "safelinks.protection.outlook.com": ("/",),
}
WRAPPED_PARAMS = ("url", "q", "u", "dest", "destination", "redirect", "redirect_url", "target")
_TEXT_URL = re.compile(r"https?://[^\s<>\"'()]+", re.I)
_LINKEDIN_JOB = re.compile(r"^/(?:comm/)?jobs/view/(?:[^/]*?-)?(\d{6,})(?:/|$)")
_INDEED_PATHS = ("/viewjob", "/rc/clk", "/m/viewjob")
_JK = re.compile(r"^[0-9a-f]{16}$")


class _Hrefs(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.hrefs: list[str] = []

    def handle_starttag(self, tag, attrs):
        if tag in ("a", "area") and len(self.hrefs) < MAX_CANDIDATES:
            for name, value in attrs:
                if name == "href" and value:
                    self.hrefs.append(value.strip())


def _hrefs(body_html: Optional[str]) -> list[str]:
    if not body_html:
        return []
    parser = _Hrefs()
    try:
        parser.feed(body_html)
        parser.close()
    except Exception:  # noqa: BLE001 - a malformed body yields what was read
        pass
    return parser.hrefs


def _host(url: str) -> str:
    try:
        return (urlsplit(url).hostname or "").lower().rstrip(".")
    except ValueError:
        return ""


def _on(host: str, domain: str) -> bool:
    return host == domain or host.endswith("." + domain)


def _unwrap(url: str, sender_domain: str) -> str:
    """The destination a wrapper carries in its query, at most three deep."""
    for _ in range(MAX_UNWRAP_DEPTH):
        parts = urlsplit(url)
        host = (parts.hostname or "").lower()
        known = any(
            _on(host, domain) and any(parts.path.startswith(path) for path in paths)
            for domain, paths in REDIRECTORS.items()
        )
        own = bool(sender_domain) and _on(host, sender_domain) and not _on(host, "linkedin.com")
        if not (known or own):
            return url
        query = {key.lower(): value for key, value in parse_qsl(parts.query)}
        inner = next(
            (query[name] for name in WRAPPED_PARAMS if query.get(name, "").lower().startswith("https://")), None
        )
        if inner is None:
            return url
        url = inner
    return url


def job_link(url: str) -> Optional[str]:
    """`url` as the job link intake should see, or None if it is not one."""
    try:
        parts = urlsplit(url)
        host = (parts.hostname or "").lower().rstrip(".")
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not host:
        return None
    if _on(host, "linkedin.com"):
        found = _LINKEDIN_JOB.match(parts.path)
        return f"https://www.linkedin.com/jobs/view/{found.group(1)}" if found else None
    if _on(host, "indeed.com"):
        path = parts.path.rstrip("/") or "/"
        jk = {key.lower(): value for key, value in parse_qsl(parts.query)}.get("jk", "").lower()
        if path in _INDEED_PATHS and _JK.match(jk):
            return f"https://www.indeed.com/viewjob?jk={jk}"
        return None
    parsed = links.classify(url)
    if parsed.target in ("other", "linkedin", "indeed") or parsed.canonical_key.startswith("url:"):
        return None
    return parsed.canonical_url


def extract_links(body_html: Optional[str], body_text: Optional[str], from_domain: str) -> list[str]:
    """At most `MAX_LINKS` job links from an alert body, in order of first
    appearance and distinct by canonical key. Pure: nothing is fetched."""
    sender = organizational_domain(from_domain or "") if from_domain else ""
    candidates = _hrefs(body_html)
    candidates += [html.unescape(match) for match in _TEXT_URL.findall((body_text or "")[:500_000])]
    found: list[str] = []
    seen: set[str] = set()
    for raw in candidates[:MAX_CANDIDATES]:
        if len(raw) > MAX_URL_CHARS:
            continue
        try:
            url = job_link(_unwrap(raw.rstrip(".,);]"), sender))
        except ValueError:
            continue
        if url is None:
            continue
        key = links.classify(url).canonical_key
        if key in seen:
            continue
        seen.add(key)
        found.append(url)
        if len(found) == MAX_LINKS:
            break
    return found
