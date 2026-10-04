"""Hunter SSRF-Guarded Job Description Fetch Service (R15)."""
from dataclasses import dataclass
import html
import html.parser
import ipaddress
import re
import socket
from typing import Any, Callable, Dict, List, Optional, Tuple
import urllib.parse

import httpx

MAX_BODY_BYTES = 2 * 1024 * 1024  # 2 MB
REQUEST_TIMEOUT_SECONDS = 10.0
MAX_REDIRECT_HOPS = 3

EXACT_ALLOWLIST_HOSTS = {
    "boards-api.greenhouse.io",
    "api.lever.co",
    "api.eu.lever.co",
    "api.ashbyhq.com",
    "api.smartrecruiters.com",
}

WILDCARD_ALLOWLIST_DOMAINS = (
    ".myworkdayjobs.com",
    ".myworkdaysite.com",
    ".icims.com",
    ".taleo.net",
)


class SSRFValidationError(ValueError):
    """Raised when a requested host or resolved IP fails SSRF validation."""
    pass


@dataclass
class FetchResult:
    status: str  # "ok", "needs_input", "failed"
    text: Optional[str] = None
    data: Optional[Dict[str, Any]] = None
    reason: Optional[str] = None
    final_url: Optional[str] = None
    status_code: Optional[int] = None


class HTMLTextExtractor(html.parser.HTMLParser):
    """Simple, fast HTML-to-text converter stripping scripts/styles."""

    def __init__(self) -> None:
        super().__init__()
        self.text_parts: List[str] = []
        self._skip = False

    def handle_starttag(self, tag: str, attrs: List[Tuple[str, Optional[str]]]) -> None:
        if tag in ("script", "style", "noscript"):
            self._skip = True
        elif tag in ("p", "br", "div", "h1", "h2", "h3", "h4", "li", "tr"):
            self.text_parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if tag in ("script", "style", "noscript"):
            self._skip = False
        elif tag in ("p", "div", "li", "tr"):
            self.text_parts.append("\n")

    def handle_data(self, data: str) -> None:
        if not self._skip:
            self.text_parts.append(data)

    def get_text(self) -> str:
        raw = "".join(self.text_parts)
        # Collapse multiple newlines and spaces
        cleaned = re.sub(r"[ \t]+", " ", raw)
        cleaned = re.sub(r"\n\s*\n+", "\n\n", cleaned)
        return html.unescape(cleaned.strip())


def clean_html(raw_html: str) -> str:
    """Extract plain text from HTML snippet or full document."""
    parser = HTMLTextExtractor()
    parser.feed(raw_html)
    return parser.get_text()


def is_ip_forbidden(ip_str: str) -> bool:
    """Check if an IP is private, loopback, link-local, multicast, or metadata (R15)."""
    try:
        ip = ipaddress.ip_address(ip_str)
    except ValueError:
        return True

    # Check IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1)
    if getattr(ip, "ipv4_mapped", None):
        ip = ip.ipv4_mapped

    if str(ip) == "169.254.169.254":
        return True

    return bool(
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    )


def is_host_allowlisted(hostname: str, path: str = "") -> bool:
    """Check if hostname and path match allowlisted fetch targets (R15, §5)."""
    host = hostname.lower().strip()
    # Port strip if present
    if ":" in host:
        host = host.split(":")[0]

    # Explicit rejection for indeed.com
    if host == "indeed.com" or host.endswith(".indeed.com"):
        return False

    # Exact hosts
    if host in EXACT_ALLOWLIST_HOSTS:
        return True

    # Wildcards: *.myworkdayjobs.com, *.myworkdaysite.com, *.icims.com, *.taleo.net
    for suffix in WILDCARD_ALLOWLIST_DOMAINS:
        if host.endswith(suffix):
            return True

    # LinkedIn: www.linkedin.com (or linkedin.com) with path starting with guest jobPosting API
    if host in ("www.linkedin.com", "linkedin.com"):
        if path.startswith("/jobs-guest/jobs/api/jobPosting/"):
            return True

    return False


def convert_to_allowlisted_url(raw_url: str) -> Optional[str]:
    """Convert known ATS public job URLs into their allowlisted API endpoints."""
    parsed = urllib.parse.urlparse(raw_url.strip())
    netloc = parsed.netloc.lower()
    if ":" in netloc:
        netloc = netloc.split(":")[0]
    path = parsed.path
    qs = urllib.parse.parse_qs(parsed.query)

    # If already allowlisted, keep as is
    if is_host_allowlisted(netloc, path):
        return raw_url

    # 1. Greenhouse -> boards-api.greenhouse.io
    if "greenhouse.io" in netloc:
        m = re.search(r"/([^/]+)/jobs/(\d+)", path)
        if m:
            token, jid = m.group(1).lower(), m.group(2)
            return f"https://boards-api.greenhouse.io/v1/boards/{token}/jobs/{jid}"
        if "gh_jid" in qs:
            jid = qs["gh_jid"][0]
            token = path.strip("/").split("/")[0].lower() if path.strip("/") else netloc.split(".")[0]
            return f"https://boards-api.greenhouse.io/v1/boards/{token}/jobs/{jid}"

    # 2. Lever -> api.lever.co
    if "lever.co" in netloc:
        m = re.search(r"/([^/]+)/([a-zA-Z0-9_-]+)", path)
        if m:
            site, uuid_val = m.group(1).lower(), m.group(2).lower()
            return f"https://api.lever.co/v0/postings/{site}/{uuid_val}"

    # 3. Ashby -> api.ashbyhq.com
    if "ashbyhq.com" in netloc:
        m = re.search(r"/([^/]+)/([a-zA-Z0-9_-]+)", path)
        if m:
            org, uuid_val = m.group(1).lower(), m.group(2).lower()
            return f"https://api.ashbyhq.com/posting-api/job-board/{org}/application-form?jobPostingId={uuid_val}"

    # 4. LinkedIn web -> guest API
    if "linkedin.com" in netloc:
        m = re.search(r"/jobs/(?:view|api/jobPosting)/(\d+)", path)
        if m:
            jid = m.group(1)
            return f"https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/{jid}"
        if "currentJobId" in qs:
            jid = qs["currentJobId"][0]
            return f"https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/{jid}"

    return None


def check_dns(
    hostname: str,
    dns_resolver: Optional[Callable[[str], List[str]]] = None,
) -> None:
    """Validate that hostname does not resolve to forbidden IPs (R15)."""
    host = hostname.lower().strip()
    if ":" in host:
        host = host.split(":")[0]

    if dns_resolver is not None:
        ips = dns_resolver(host)
    else:
        try:
            addrinfo = socket.getaddrinfo(host, None)
            ips = [sockaddr[0] for _, _, _, _, sockaddr in addrinfo]
        except socket.gaierror as e:
            raise SSRFValidationError(f"DNS resolution failed for {host}: {e}") from e

    if not ips:
        raise SSRFValidationError(f"No DNS records for {host}")

    for ip_str in ips:
        if is_ip_forbidden(ip_str):
            raise SSRFValidationError(f"Resolved to forbidden IP address: {ip_str}")


async def fetch_job_description(
    raw_url: str,
    *,
    dns_resolver: Optional[Callable[[str], List[str]]] = None,
    transport: Optional[httpx.AsyncBaseTransport] = None,
) -> FetchResult:
    """Fetch a job description from an allowlisted host with SSRF protections (R15).

    Caps body at 2 MB, request timeout at 10 s, checks redirects (<= 3 hops),
    and enforces strict LinkedIn guest rules and indeed.com rejection.
    """
    parsed = urllib.parse.urlparse(raw_url.strip())
    raw_host = parsed.netloc.lower()
    if ":" in raw_host:
        raw_host = raw_host.split(":")[0]

    # Rule: An indeed.com URL is never fetched
    if raw_host == "indeed.com" or raw_host.endswith(".indeed.com"):
        return FetchResult(status="needs_input", reason="jd_text_required")

    target_url = convert_to_allowlisted_url(raw_url) or raw_url
    target_parsed = urllib.parse.urlparse(target_url)
    target_host = target_parsed.netloc.lower()
    if ":" in target_host:
        target_host = target_host.split(":")[0]

    # Verify allowlisted host and path
    if not is_host_allowlisted(target_host, target_parsed.path):
        return FetchResult(status="needs_input", reason="jd_text_required")

    # SSRF DNS check
    check_dns(target_host, dns_resolver=dns_resolver)

    is_linkedin = target_host in ("www.linkedin.com", "linkedin.com")

    timeout = httpx.Timeout(REQUEST_TIMEOUT_SECONDS)
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml,application/json;q=0.9,*/*;q=0.8",
    }

    async with httpx.AsyncClient(
        transport=transport,
        timeout=timeout,
        follow_redirects=False,
    ) as client:
        current_url = target_url
        hops = 0

        while True:
            try:
                response = await client.get(current_url, headers=headers)
            except httpx.TimeoutException:
                return FetchResult(status="failed", reason="timeout", final_url=current_url)
            except Exception as e:
                return FetchResult(status="failed", reason=f"connection_error: {e}", final_url=current_url)

            # LinkedIn guest GET handling: exactly 1 GET, no redirect follow
            if is_linkedin:
                if response.status_code in (999, 429, 403):
                    return FetchResult(
                        status="needs_input",
                        reason="jd_text_required",
                        status_code=response.status_code,
                        final_url=current_url,
                    )
                if response.status_code in (301, 302, 303, 307, 308):
                    loc = response.headers.get("Location", "")
                    if "authwall" in loc or "login" in loc or "signup" in loc:
                        return FetchResult(
                            status="needs_input",
                            reason="jd_text_required",
                            status_code=response.status_code,
                            final_url=current_url,
                        )
                if response.status_code >= 400:
                    return FetchResult(
                        status="needs_input",
                        reason="jd_text_required",
                        status_code=response.status_code,
                        final_url=current_url,
                    )

                body_bytes = response.content
                if len(body_bytes) > MAX_BODY_BYTES:
                    return FetchResult(status="failed", reason="body_size_exceeded", final_url=current_url)

                text = response.text
                if "authwall" in text or "challenge" in text:
                    return FetchResult(
                        status="needs_input",
                        reason="jd_text_required",
                        status_code=response.status_code,
                        final_url=current_url,
                    )

                clean_text = clean_html(text)
                return FetchResult(
                    status="ok",
                    text=clean_text,
                    status_code=response.status_code,
                    final_url=current_url,
                )

            # Redirect handling for non-LinkedIn
            if response.status_code in (301, 302, 303, 307, 308):
                hops += 1
                if hops > MAX_REDIRECT_HOPS:
                    return FetchResult(status="failed", reason="too_many_redirects", final_url=current_url)

                location = response.headers.get("Location")
                if not location:
                    return FetchResult(status="failed", reason="missing_redirect_location", final_url=current_url)

                new_url = urllib.parse.urljoin(current_url, location)
                new_parsed = urllib.parse.urlparse(new_url)
                new_host = new_parsed.netloc.lower()
                if ":" in new_host:
                    new_host = new_host.split(":")[0]

                # Re-check new host against allowlist and DNS
                if not is_host_allowlisted(new_host, new_parsed.path):
                    return FetchResult(
                        status="needs_input",
                        reason="jd_text_required",
                        final_url=new_url,
                    )
                check_dns(new_host, dns_resolver=dns_resolver)

                current_url = new_url
                continue

            # Non-redirect response
            if response.status_code >= 400:
                return FetchResult(
                    status="failed",
                    reason=f"http_{response.status_code}",
                    status_code=response.status_code,
                    final_url=current_url,
                )

            body_bytes = response.content
            if len(body_bytes) > MAX_BODY_BYTES:
                return FetchResult(status="failed", reason="body_size_exceeded", final_url=current_url)

            # Check JSON vs HTML
            content_type = response.headers.get("content-type", "")
            data = None
            extracted_text = ""

            if "application/json" in content_type:
                try:
                    data = response.json()
                    # Handle known JSON structures
                    if isinstance(data, dict):
                        if "content" in data:  # Greenhouse
                            extracted_text = clean_html(str(data["content"]))
                        elif "descriptionPlain" in data:  # Lever
                            extracted_text = str(data["descriptionPlain"])
                        elif "description" in data:
                            extracted_text = clean_html(str(data["description"]))
                        elif "jobPosting" in data and isinstance(data["jobPosting"], dict):
                            extracted_text = clean_html(str(data["jobPosting"].get("descriptionHtml", "")))
                        else:
                            extracted_text = response.text
                except Exception:
                    extracted_text = clean_html(response.text)
            else:
                extracted_text = clean_html(response.text)

            return FetchResult(
                status="ok",
                text=extracted_text,
                data=data,
                status_code=response.status_code,
                final_url=current_url,
            )
