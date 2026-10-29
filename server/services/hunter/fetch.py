"""The job-description fetch, and the only outbound HTTP a shared link can
cause (R15). It is a server-side request to an address a user chose, so it is
built as an SSRF guard first and a fetcher second:

- Only allowlisted hosts (the ATS posting APIs and a few career-site domains),
  over https on 443, with no credentials in the URL.
- Every address the host resolves to must be public: private, loopback,
  link-local - 169.254.169.254, the instance metadata service, among them -
  multicast, reserved and carrier-grade NAT ranges are refused. The connection
  is then pinned to the address that was checked, so a DNS answer that changes
  between the check and the connect (rebinding) cannot reach an internal host.
- Redirects are followed by hand, at most three, each hop re-checked against
  the allowlist and the resolver.
- The body is capped at 2 MB as sent and again as decoded - a compressed
  body is inflated under the same cap, never past it - and the whole fetch at
  10 seconds.

LinkedIn gets exactly one GET of its public guest posting endpoint; a 999,
429, 403 or a sign-in wall ends it with `jd_text_required` and no retry. An
indeed.com URL is never fetched at all. Hunter never signs in to either.

A company brief may read one page summary from Wikipedia's REST API
(`en.wikipedia.org/api/rest_v1/page/summary/...`, R115); the rest of that host
stays refused.

The one POST (`guarded_post_json`, spec 2026-10-28, R27) is a Workday career
site's public job search, `/wday/cxs/{tenant}/{site}/jobs` on a Workday host
only, with a JSON body of at most 1 KB. It is never redirected: any 3xx is
refused. Otherwise it runs under the same pinning, size and time caps as a GET.

The paid keyword search (R34) is a GET of `jsearch.p.rapidapi.com/search`,
the only request that carries extra headers - RapidAPI's key and host. That
host is not on the allowlist: `guarded_get` reaches it only with those
headers, and never follows a redirect there, so the key goes to no other host.
"""

import asyncio
import ipaddress
import json
import re
import socket
import zlib
from dataclasses import dataclass
from typing import Awaitable, Callable, Optional
from urllib.parse import urljoin, urlsplit

import httpcore
import httpx
import structlog

logger = structlog.get_logger(__name__)

EXACT_HOSTS = frozenset({
    "boards-api.greenhouse.io",
    "api.lever.co",
    "api.eu.lever.co",
    "api.ashbyhq.com",
    "api.smartrecruiters.com",
})
SUFFIX_HOSTS = (".myworkdayjobs.com", ".myworkdaysite.com", ".icims.com", ".taleo.net")
LINKEDIN_HOST = "www.linkedin.com"
LINKEDIN_GUEST_PATH = "/jobs-guest/jobs/api/jobPosting/"
# Company briefs read one Wikipedia REST summary (R115); no other path there.
WIKIPEDIA_HOST = "en.wikipedia.org"
WIKIPEDIA_SUMMARY_PATH = "/api/rest_v1/page/summary/"
NEVER_FETCHED = ("indeed.com",)
# The only POST (R27): a Workday career site's job search.
WORKDAY_HOSTS = (".myworkdayjobs.com", ".myworkdaysite.com")
WORKDAY_SEARCH_PATH = re.compile(r"^/wday/cxs/[A-Za-z0-9_-]+/[A-Za-z0-9_-]+/jobs$")
MAX_POST_BODY_BYTES = 1024
# The paid keyword search (R34): its one path, and the only request headers a
# guarded GET may add beyond the conditional ones - names starting
# `X-RapidAPI-`, printable ASCII values of at most HEADER_VALUE_MAX_CHARS.
JSEARCH_HOST = "jsearch.p.rapidapi.com"
JSEARCH_PATH = "/search"
KEY_HEADER_PREFIX = "x-rapidapi-"
HEADER_VALUE_MAX_CHARS = 512
_HEADER_NAME = re.compile(r"^[A-Za-z0-9-]{1,64}$")

MAX_BODY_BYTES = 2 * 1024 * 1024
TIMEOUT_SECONDS = 10.0
MAX_REDIRECTS = 3
USER_AGENT = "rjWebApp-Hunter/1.0 (+https://rjasti.com/privacy)"
_CGNAT = ipaddress.ip_network("100.64.0.0/10")
# IPv6 forms that carry an IPv4 address: the NAT64 well-known prefix (RFC 6052)
# routes to the IPv4 address in its last 32 bits, and the local-use one (RFC
# 8215) to an operator's own translator.
_NAT64 = ipaddress.ip_network("64:ff9b::/96")
_NAT64_LOCAL = ipaddress.ip_network("64:ff9b:1::/48")

Resolver = Callable[[str], Awaitable[list[str]]]


class FetchRefused(Exception):
    """The guard refused the request before or during it. Never retried."""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


class FetchFailed(Exception):
    """The destination answered, but not usefully (status, timeout, wall)."""

    def __init__(self, reason: str, status: Optional[int] = None):
        super().__init__(reason)
        self.reason = reason
        self.status = status


@dataclass
class FetchResult:
    status: int
    url: str
    body: bytes
    content_type: str
    # The validators a conditional re-poll sends back (board discovery, R77).
    etag: Optional[str] = None
    last_modified: Optional[str] = None


# Only these request headers may be added to a guarded GET: the two that make
# it conditional. A value is printable ASCII, bounded, or it is dropped.
CONDITIONAL_HEADERS = ("If-None-Match", "If-Modified-Since")
VALIDATOR_MAX_CHARS = 255
# What a request that follows redirects may send beyond the client's defaults.
_REDIRECTABLE_HEADERS = frozenset({"accept", *(name.lower() for name in CONDITIONAL_HEADERS)})


def _validator(value: Optional[str]) -> Optional[str]:
    if not value or len(value) > VALIDATOR_MAX_CHARS:
        return None
    if not all(32 <= ord(char) < 127 for char in value):
        return None
    return value


def _host(url: str) -> str:
    return (urlsplit(url).hostname or "").lower().rstrip(".")


def _on_domain(host: str, domain: str) -> bool:
    return host == domain or host.endswith("." + domain)


def never_fetched(url: str) -> bool:
    host = _host(url)
    return any(_on_domain(host, domain) for domain in NEVER_FETCHED)


def host_allowed(url: str) -> bool:
    parts = urlsplit(url)
    if parts.scheme != "https" or parts.username or parts.password:
        return False
    try:
        if parts.port not in (None, 443):
            return False
    except ValueError:
        return False
    host = _host(url)
    if not host or never_fetched(url):
        return False
    if host in EXACT_HOSTS:
        return True
    if host == LINKEDIN_HOST:
        return parts.path.startswith(LINKEDIN_GUEST_PATH)
    if host == WIKIPEDIA_HOST:
        return parts.path.startswith(WIKIPEDIA_SUMMARY_PATH) and len(parts.path) > len(WIKIPEDIA_SUMMARY_PATH)
    return any(host.endswith(suffix) and len(host) > len(suffix) for suffix in SUFFIX_HOSTS)


def ip_is_public(address: str) -> bool:
    try:
        ip = ipaddress.ip_address(address.split("%", 1)[0])
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address):
        # Tunnels (6to4, Teredo) and a local translator are refused outright:
        # no posting host has a reason to resolve to one. A mapped or NAT64
        # form is judged by the IPv4 address it reaches, so 64:ff9b::10.0.0.1
        # is as private as 10.0.0.1 - Python alone calls it global.
        if ip in _NAT64_LOCAL or ip.sixtofour is not None or ip.teredo is not None:
            return False
        if ip.ipv4_mapped is not None:
            ip = ip.ipv4_mapped
        elif ip in _NAT64:
            ip = ipaddress.IPv4Address(int(ip) & 0xFFFFFFFF)
    if isinstance(ip, ipaddress.IPv4Address) and ip in _CGNAT:
        return False
    return not (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
        or getattr(ip, "is_site_local", False)
    )


def _decoded(body: bytes, encoding: str) -> bytes:
    """The body as the page meant it, inflated under the same cap as the bytes
    on the wire. Hunter asks for `identity`; a server that compresses anyway is
    decoded here, a chunk at a time, never past MAX_BODY_BYTES."""
    encoding = encoding.strip().lower()
    if encoding in ("", "identity"):
        return body
    if encoding in ("gzip", "x-gzip"):
        wbits = 16 + zlib.MAX_WBITS
    elif encoding == "deflate":
        wbits = zlib.MAX_WBITS
    else:
        raise FetchRefused("unsupported_encoding")
    inflater = zlib.decompressobj(wbits)
    try:
        decoded = inflater.decompress(body, MAX_BODY_BYTES + 1)
    except zlib.error:
        raise FetchRefused("bad_encoding") from None
    if len(decoded) > MAX_BODY_BYTES or inflater.unconsumed_tail:
        raise FetchRefused("body_too_large")
    return decoded


async def system_resolver(host: str) -> list[str]:
    loop = asyncio.get_running_loop()
    infos = await loop.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    return sorted({info[4][0] for info in infos})


def jsearch_allowed(url: str) -> bool:
    """Whether `url` is the JSearch search endpoint (R34): https on 443, no
    credentials or fragment, `/search` on `JSEARCH_HOST` and nothing else."""
    parts = urlsplit(url)
    if parts.scheme != "https" or parts.username or parts.password or parts.fragment or "#" in url:
        return False
    try:
        if parts.port not in (None, 443):
            return False
    except ValueError:
        return False
    return _host(url) == JSEARCH_HOST and parts.path == JSEARCH_PATH


async def check_destination(url: str, resolver: Resolver, allowed: Callable[[str], bool] = host_allowed) -> list[str]:
    """The checked public addresses for `url`, or FetchRefused. `allowed` is
    the allowlist the URL is held to: `host_allowed`, or `jsearch_allowed`
    for the keyword search."""
    if never_fetched(url):
        raise FetchRefused("never_fetched")
    if not allowed(url):
        raise FetchRefused("host_not_allowed")
    try:
        addresses = await resolver(_host(url))
    except (OSError, UnicodeError):
        raise FetchRefused("unresolvable") from None
    if not addresses or not all(ip_is_public(address) for address in addresses):
        raise FetchRefused("private_address")
    return addresses


class _PinnedBackend(httpcore.AsyncNetworkBackend):
    """Resolves and checks again at connect time, then connects to the checked
    address. TLS still verifies the certificate against the hostname: httpcore
    takes the SNI and verification name from the request, not the socket."""

    def __init__(self, resolver: Resolver):
        self._resolver = resolver
        self._inner = httpcore.AnyIOBackend()

    async def connect_tcp(self, host, port, timeout=None, local_address=None, socket_options=None):
        addresses = await self._resolver(host)
        if not addresses or not all(ip_is_public(address) for address in addresses):
            raise httpcore.ConnectError(f"{host} resolves to a non-public address")
        return await self._inner.connect_tcp(
            addresses[0], port, timeout=timeout, local_address=local_address, socket_options=socket_options
        )

    async def connect_unix_socket(self, path, timeout=None, socket_options=None):
        raise httpcore.ConnectError("unix sockets are not reachable from a job link")

    async def sleep(self, seconds):
        await self._inner.sleep(seconds)


def pinned_transport(resolver: Resolver) -> httpx.AsyncHTTPTransport:
    """An httpx transport whose connections go only to checked addresses.

    httpx does not expose httpcore's network backend, so the pool is rebuilt
    with the same TLS context and the pinned backend. A transport passed to
    AsyncClient also turns off environment proxies, which a guard must not
    route through.
    """
    transport = httpx.AsyncHTTPTransport(retries=0)
    pool = getattr(transport, "_pool", None)
    if pool is None:  # pragma: no cover - a future httpx; fail closed
        raise RuntimeError("httpx transport internals changed; refusing an unpinned fetch")
    transport._pool = httpcore.AsyncConnectionPool(
        ssl_context=pool._ssl_context,
        max_connections=4,
        keepalive_expiry=5.0,
        network_backend=_PinnedBackend(resolver),
    )
    return transport


async def _guarded(
    method: str,
    url: str,
    *,
    transport: Optional[httpx.AsyncBaseTransport],
    resolver: Resolver,
    headers: dict[str, str],
    content: Optional[bytes] = None,
    follow_redirects: bool = True,
    allowed: Callable[[str], bool] = host_allowed,
) -> FetchResult:
    """One guarded request: every hop checked against the allowlist (`allowed`)
    and the resolver, the connection pinned, the body capped, the whole under
    the timeout. With `follow_redirects` off, any 3xx is refused. A body is
    never sent with redirects on, so no 307/308 can carry it to another hop;
    nor is any header but the defaults and the conditional ones."""
    if content is not None and follow_redirects:
        raise ValueError("a request with a body must not follow redirects")
    if follow_redirects and {name.lower() for name in headers} - _REDIRECTABLE_HEADERS:
        raise ValueError("a request with extra headers must not follow redirects")

    async def run() -> FetchResult:
        async with httpx.AsyncClient(
            transport=transport or pinned_transport(resolver),
            follow_redirects=False,
            timeout=httpx.Timeout(TIMEOUT_SECONDS),
            headers={"User-Agent": USER_AGENT, "Accept-Encoding": "identity", **headers},
        ) as client:
            current = url
            for hop in range(MAX_REDIRECTS + 1):
                await check_destination(current, resolver, allowed)
                async with client.stream(method, current, content=content) as response:
                    if not follow_redirects and 300 <= response.status_code < 400:
                        raise FetchRefused("redirect_refused")
                    # httpx counts a 304 as a redirect; for a conditional GET it
                    # is the answer.
                    if response.is_redirect and response.status_code != 304:
                        location = response.headers.get("location")
                        if not location or hop == MAX_REDIRECTS:
                            raise FetchRefused("too_many_redirects" if location else "bad_redirect")
                        current = urljoin(current, location)
                        continue
                    # A compressed body is read raw and counted as it arrives: a
                    # decoded stream would inflate each chunk before the cap
                    # could see it. `_decoded` then inflates it under the cap.
                    encoding = response.headers.get("content-encoding", "").strip().lower()
                    chunks = response.aiter_bytes() if encoding in ("", "identity") else response.aiter_raw()
                    body = bytearray()
                    async for chunk in chunks:
                        body.extend(chunk)
                        if len(body) > MAX_BODY_BYTES:
                            raise FetchRefused("body_too_large")
                    return FetchResult(
                        status=response.status_code,
                        url=current,
                        body=_decoded(bytes(body), encoding),
                        content_type=response.headers.get("content-type", ""),
                        etag=_validator(response.headers.get("etag")),
                        last_modified=_validator(response.headers.get("last-modified")),
                    )
        raise FetchRefused("too_many_redirects")  # pragma: no cover - loop always returns or raises

    try:
        return await asyncio.wait_for(run(), timeout=TIMEOUT_SECONDS)
    except asyncio.TimeoutError:
        raise FetchFailed("timeout") from None
    except httpx.HTTPError as exc:
        raise FetchFailed(type(exc).__name__) from None


async def guarded_get(
    url: str,
    *,
    transport: Optional[httpx.AsyncBaseTransport] = None,
    resolver: Optional[Resolver] = None,
    accept: str = "application/json, text/html;q=0.9",
    conditional: Optional[dict[str, Optional[str]]] = None,
    headers: Optional[dict[str, str]] = None,
) -> FetchResult:
    """GET `url` under every rule in the module docstring. `conditional` may
    carry `If-None-Match` / `If-Modified-Since` (a 304 comes back as such).

    `headers` is for the keyword search only (R34): FetchRefused unless `url`
    is `jsearch_allowed` and every name starts `X-RapidAPI-` with a printable
    ASCII value. Such a request is held to that one endpoint and refuses any
    3xx, so the headers reach no other host. Values are never logged."""
    extra = {
        name: checked
        for name, value in (conditional or {}).items()
        if name in CONDITIONAL_HEADERS and (checked := _validator(value)) is not None
    }
    if headers:
        if not jsearch_allowed(url):
            raise FetchRefused("headers_not_allowed")
        for name, value in headers.items():
            if (
                not isinstance(name, str) or not _HEADER_NAME.fullmatch(name)
                or not name.lower().startswith(KEY_HEADER_PREFIX)
                or not isinstance(value, str) or not 0 < len(value) <= HEADER_VALUE_MAX_CHARS
                or not all(32 <= ord(char) < 127 for char in value)
            ):
                raise FetchRefused("header_not_allowed")
        return await _guarded(
            "GET", url, transport=transport, resolver=resolver or system_resolver,
            headers={"Accept": accept, **extra, **headers}, follow_redirects=False, allowed=jsearch_allowed,
        )
    return await _guarded(
        "GET", url, transport=transport, resolver=resolver or system_resolver, headers={"Accept": accept, **extra}
    )


def workday_search_allowed(url: str) -> bool:
    """Whether `url` is a Workday career site's job search (R27). Any `?` or
    `#` refuses it, even a bare one that leaves the query empty."""
    if "?" in url or "#" in url or not host_allowed(url):
        return False
    host = _host(url)
    if not any(host.endswith(suffix) and len(host) > len(suffix) for suffix in WORKDAY_HOSTS):
        return False
    parts = urlsplit(url)
    return not parts.query and not parts.fragment and WORKDAY_SEARCH_PATH.fullmatch(parts.path) is not None


async def guarded_post_json(
    url: str,
    body: dict,
    *,
    transport: Optional[httpx.AsyncBaseTransport] = None,
    resolver: Optional[Resolver] = None,
) -> FetchResult:
    """POST `body` as JSON to a Workday job search (R27): FetchRefused for any
    other host or path, a body over 1 KB, or a 3xx answer, which is never followed.
    The body is UTF-8 (an escaped astral character would cost 12 bytes), and
    the cap is measured on the bytes sent."""
    if not workday_search_allowed(url):
        raise FetchRefused("post_not_allowed")
    try:
        content = json.dumps(body, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    except UnicodeEncodeError:  # a lone surrogate has no UTF-8 form
        raise FetchRefused("post_body_unencodable") from None
    if len(content) > MAX_POST_BODY_BYTES:
        raise FetchRefused("post_body_too_large")
    return await _guarded(
        "POST", url, transport=transport, resolver=resolver or system_resolver,
        headers={"Accept": "application/json", "Content-Type": "application/json"},
        content=content, follow_redirects=False,
    )


def loggable(url: str) -> str:
    """A URL with its query string and fragment removed, for logs (spec §5)."""
    parts = urlsplit(url)
    return f"{parts.scheme}://{parts.hostname or ''}{parts.path}"
