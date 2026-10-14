"""Which requests a job's browser may make (R65). Pure.

`https` only, on the default port and without userinfo; `data:` only for
images and fonts; never an IP-literal host; and the host must be one the
adapter declared - its vendor's own hosts plus the script, asset and captcha
hosts that vendor's form loads. A declared `*.example.com` covers subdomains
of `example.com`, never the apex. The unit's `IPAddressDeny` is the control
that holds even if a rule here is wrong; this one keeps a page from reaching
anything the adapter did not expect.
"""

import ipaddress
import re
from typing import Iterable, Optional
from urllib.parse import urlsplit

DATA_RESOURCE_TYPES = frozenset({"image", "font"})
DATA_MEDIA_PREFIXES = ("image/", "font/", "application/font-", "application/x-font-")
# A host whose last label is numeric or hex is an IPv4 literal in one of its
# legacy spellings (`2130706433`, `0x7f.1`, `127.1`), whatever `ipaddress` says.
_NUMERIC_LABEL = re.compile(r"^(0x[0-9a-f]*|[0-9]+)$")


def _is_ip_literal(host: str) -> bool:
    candidate = host[1:-1] if host.startswith("[") and host.endswith("]") else host
    try:
        ipaddress.ip_address(candidate)
        return True
    except ValueError:
        pass
    if ":" in candidate:
        return True
    last = candidate.rsplit(".", 1)[-1]
    return bool(_NUMERIC_LABEL.match(last))


def host_matches(host: str, declared: Iterable[str]) -> bool:
    for entry in declared:
        entry = (entry or "").strip().lower().rstrip(".")
        if not entry:
            continue
        if entry.startswith("*."):
            suffix = entry[1:]
            if host.endswith(suffix) and len(host) > len(suffix):
                return True
        elif host == entry:
            return True
    return False


def _data_allowed(url: str, resource_type: Optional[str]) -> bool:
    if resource_type is not None and resource_type not in DATA_RESOURCE_TYPES:
        return False
    media = url[5:].split(",", 1)[0].split(";", 1)[0].strip().lower()
    return media.startswith(DATA_MEDIA_PREFIXES)


def allowed(url: str, hosts: Iterable[str], resource_type: Optional[str] = None) -> bool:
    """True when the browser may make this request."""
    if not isinstance(url, str) or not url:
        return False
    if url[:5].lower() == "data:":
        return _data_allowed(url, resource_type)
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        return False
    if parts.scheme.lower() != "https":
        return False
    if parts.username is not None or parts.password is not None or port not in (None, 443):
        return False
    host = (parts.hostname or "").lower().rstrip(".")
    if not host or _is_ip_literal(host):
        return False
    return host_matches(host, hosts)


def loggable(url: str) -> str:
    """A URL as it may appear in a log: scheme, host and path, never the query
    or the fragment (R68), and never the payload of a `data:` URL."""
    if not isinstance(url, str):
        return ""
    if url[:5].lower() == "data:":
        return "data:"
    try:
        parts = urlsplit(url)
    except ValueError:
        return ""
    return f"{parts.scheme}://{parts.hostname or ''}{parts.path}"[:300]


def on_hosts(url: Optional[str], hosts: Iterable[str]) -> bool:
    """Whether `url` is an https document on one of `hosts` (the page the adapter is allowed to type
    into). Stricter than `allowed`: no `data:`, no port, no userinfo, never an IP literal."""
    try:
        parts = urlsplit(url or "")
        host = (parts.hostname or "").lower().rstrip(".")
        port = parts.port
    except ValueError:
        return False
    if parts.scheme != "https" or not host or port not in (None, 443) or parts.username or parts.password:
        return False
    return not _is_ip_literal(host) and host_matches(host, hosts)
