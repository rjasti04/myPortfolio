"""Job-alert mail: the job links in it, found without fetching anything (R78).

`mail_rules.parse` hands a message's body here, in memory, and stores none
of it. `extract_jobs` returns at most `MAX_LINKS` job links, each one that
intake can key (spec R14), with the title, company and location the alert
printed next to it (`JobHint`, spec 2026-10-28 R5):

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

Hints are read from the layout, never guessed:

- plain text: the non-empty lines just before the job URL (a leading
  "View job:" label on the URL's own line is dropped) - title, then
  "Company · Location" (or " - ") on one line, or company and location on two;
- HTML: the job anchor's text is the title, and the next one or two text
  blocks after it hold company and location.

Any other layout gives a URL-only hint. Values are bounded (title 300,
company and location 200 characters) and stripped of control characters.
"""

import html
import re
import unicodedata
from dataclasses import dataclass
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
# How much of a body is read at all, and how many text blocks of an HTML one.
MAX_BODY_CHARS = 500_000
MAX_TEXT_BLOCKS = 5000
TITLE_MAX = 300
FIELD_MAX = 200
# Lines read above a plain-text job URL: title, company, location.
HINT_LINES = 3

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


@dataclass(frozen=True)
class JobHint:
    """One job link from an alert and what the alert said about it. Every
    field but `url` may be None: a layout Hunter does not recognise gives the
    link alone."""

    url: str
    title: Optional[str] = None
    company: Optional[str] = None
    location: Optional[str] = None


# "Company · Location", "Company - Location", "Company | Location".
_SEPARATOR = re.compile(r"\s+[\u00b7\u2022|\u2013\u2014-]\s+")
# Text before a URL on its own line that only labels it ("View job:").
_LABEL = re.compile(r"^[^\W\d_][\w ]{0,30}:$")
# Anchor texts that name an action, not the job.
_ACTIONS = frozenset({
    "apply", "apply now", "easy apply", "view", "view job", "view details", "see job", "see more", "learn more",
    "details", "more", "open", "view all jobs", "see all jobs", "see more jobs",
})
_BLOCK_TAGS = frozenset({
    "p", "div", "td", "th", "tr", "li", "ul", "ol", "br", "table", "tbody", "thead", "section", "article",
    "header", "footer", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "center",
})
_SKIP_TAGS = frozenset({"style", "script", "head", "title"})


def clean_hint(value: Optional[str], limit: int) -> Optional[str]:
    """`value` with control and format characters removed, whitespace
    collapsed, and cut to `limit`; None when nothing is left."""
    if not value:
        return None
    text = "".join(
        " " if unicodedata.category(ch) in ("Cc", "Zl", "Zp") else "" if unicodedata.category(ch) == "Cf" else ch
        for ch in value[: limit * 4]
    )
    return " ".join(text.split())[:limit].strip() or None


def _split(line: str) -> tuple[Optional[str], Optional[str]]:
    """(company, location) from "Company · Location", else (line, None)."""
    parts = _SEPARATOR.split(line, maxsplit=1)
    return (parts[0], parts[1]) if len(parts) == 2 else (line, None)


class _Blocks(HTMLParser):
    """The body as a sequence of anchors `("a", href, text)` and text blocks
    `("text", text)` outside any anchor."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.events: list[tuple] = []
        self.anchors = 0
        self._href: Optional[str] = None
        self._anchor: list[str] = []
        self._text: list[str] = []
        self._skip = 0

    def handle_starttag(self, tag, attrs):
        if tag in _SKIP_TAGS:
            self._skip += 1
        elif tag in ("a", "area"):
            self._flush()
            self._close_anchor()
            href = next((value for name, value in attrs if name == "href" and value), None)
            if href and self.anchors < MAX_CANDIDATES:
                self.anchors += 1
                self._href = href.strip()
                if tag == "area":
                    self._close_anchor()
        elif tag in _BLOCK_TAGS and self._href is None:
            self._flush()

    def handle_endtag(self, tag):
        if tag in _SKIP_TAGS:
            self._skip = max(0, self._skip - 1)
        elif tag == "a":
            self._close_anchor()
        elif tag in _BLOCK_TAGS and self._href is None:
            self._flush()

    def handle_data(self, data):
        if not self._skip:
            (self._anchor if self._href is not None else self._text).append(data)

    def _flush(self):
        text = " ".join("".join(self._text).split())
        self._text = []
        if text and len(self.events) < MAX_TEXT_BLOCKS:
            self.events.append(("text", text))

    def _close_anchor(self):
        if self._href is not None:
            self.events.append(("a", self._href, " ".join("".join(self._anchor).split())))
        self._href, self._anchor = None, []

    def finish(self):
        self._close_anchor()
        self._flush()


def _blocks(body_html: Optional[str]) -> list[tuple]:
    if not body_html:
        return []
    parser = _Blocks()
    try:
        parser.feed(body_html[:MAX_BODY_CHARS])
        parser.close()
    except Exception:  # noqa: BLE001 - a malformed body yields what was read
        pass
    parser.finish()
    return parser.events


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


class _Found:
    """Job hints by canonical key, in order of first appearance."""

    def __init__(self, sender: str):
        self.sender = sender
        self.order: list[str] = []
        self.fields: dict[str, dict] = {}
        self.candidates = 0

    def add(self, raw: str) -> Optional[str]:
        """The canonical key of `raw` when it is a job link that fits (new
        ones stop at `MAX_LINKS`), else None. Counts every candidate."""
        if self.candidates >= MAX_CANDIDATES:
            return None
        self.candidates += 1
        if len(raw) > MAX_URL_CHARS:
            return None
        try:
            url = job_link(_unwrap(raw.rstrip(".,);]"), self.sender))
        except ValueError:
            return None
        if url is None:
            return None
        key = links.classify(url).canonical_key
        if key not in self.fields:
            if len(self.order) >= MAX_LINKS:
                return None
            self.order.append(key)
            self.fields[key] = {"url": url, "title": None, "company": None, "location": None}
        return key

    def describe(self, key: str, title: Optional[str], details: list[str], *, again: bool = False) -> None:
        """Fill a hint that has no title yet (or, `again`, the one being
        read): the title, then company and location from one
        "Company · Location" line or from two lines."""
        hint = self.fields[key]
        title = clean_hint(title, TITLE_MAX)
        if not title or (hint["title"] and not again):
            return
        company = location = None
        if details:
            company, location = _split(details[0])
            if location is None and len(details) > 1:
                location = details[1]
        hint.update(title=title, company=clean_hint(company, FIELD_MAX), location=clean_hint(location, FIELD_MAX))

    @property
    def full(self) -> bool:
        return len(self.order) >= MAX_LINKS or self.candidates >= MAX_CANDIDATES

    def hints(self) -> list[JobHint]:
        return [JobHint(**self.fields[key]) for key in self.order]


def _read_html(body_html: Optional[str], found: _Found) -> None:
    current: Optional[str] = None
    title: Optional[str] = None
    details: list[str] = []
    for event in _blocks(body_html):
        if event[0] == "text":
            if current is not None and len(details) < 2:
                details.append(event[1])
                found.describe(current, title, details, again=True)
            continue
        key = found.add(event[1])
        if key is None:
            continue
        text = event[2]
        if (
            text and "://" not in text and text.lower().rstrip(" .!>\u00bb") not in _ACTIONS
            and not found.fields[key]["title"]
        ):
            # The title anchor: what follows it describes this job.
            current, title, details = key, text, []
            found.describe(key, title, details)
        elif key != current:
            current = None


def _read_text(body_text: Optional[str], found: _Found) -> None:
    block: list[str] = []
    for line in (body_text or "")[:MAX_BODY_CHARS].splitlines():
        if found.full:
            return
        stripped = line.strip()
        urls = list(_TEXT_URL.finditer(stripped))
        if not urls:
            if any(ch.isalnum() for ch in stripped):
                block = [*block, stripped][-HINT_LINES:]
            else:
                # A blank line or a rule ("-----") ends a job's block.
                block = []
            continue
        prefix = stripped[: urls[0].start()].strip()
        # Text before the URL is only ever a label ("View job:"); anything
        # else means the lines above may not be this job's.
        lines = block if not prefix or _LABEL.match(prefix) else []
        for match in urls:
            key = found.add(html.unescape(match.group(0)))
            if key is not None and len(lines) >= 2:
                title, rest = lines[0], lines[1:]
                if _split(rest[0])[1] is not None or len(rest) == 2:
                    found.describe(key, title, rest)
            lines = []
        block = []


def extract_jobs(body_html: Optional[str], body_text: Optional[str], from_domain: str) -> list[JobHint]:
    """At most `MAX_LINKS` job links from an alert body, in order of first
    appearance and distinct by canonical key, each with what the alert said
    about it. Pure: nothing is fetched. The HTML's anchors are read before
    the text's URLs, and every candidate counts against `MAX_CANDIDATES`."""
    sender = organizational_domain(from_domain or "") if from_domain else ""
    found = _Found(sender)
    _read_html(body_html, found)
    _read_text(body_text, found)
    return found.hints()


def extract_links(body_html: Optional[str], body_text: Optional[str], from_domain: str) -> list[str]:
    """The URLs of `extract_jobs`."""
    return [hint.url for hint in extract_jobs(body_html, body_text, from_domain)]
