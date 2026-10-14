"""Is this message really from the domain it claims? (R23)

Mail that would change an application's status, or carries a login code, is
acted on only with a DMARC-aligned DKIM pass: a `dkim=pass` whose signing
domain (`header.d`) shares the organizational domain of the From address
(relaxed alignment, RFC 7489 §3.1.1). Anyone can type "From: offers@acme.com";
only Acme's mail servers can sign for it.

Hunter does not verify signatures itself. It reads the verdict the receiving
provider wrote into `Authentication-Results` (RFC 8601). A sender can write
that header too, claiming any provider's id, so two things make the one read
the provider's own:

- **Only the topmost header counts.** The receiving provider prepends its
  verdict, so a header the sender wrote is always below it.
- **Only the id this mailbox's provider writes counts, matched exactly**
  (`HUNTER_MAIL_AUTHSERV_IDS`, per source). Otherwise a provider that writes no
  header, or one without an id, would leave the sender's forgery on top. A
  source with no known id fails closed.

Exchange Online (Microsoft Graph, R76) is the one exception to the second
rule: it stamps its own verdict as the topmost header but often writes no
authserv-id at all (`spf=pass ...; dkim=pass ... header.d=acme.com; dmarc=...`).
For that provider only, a topmost header without an id is read as the
provider's own; one that does carry an id must still carry the configured one
(source `outlook`), so with none configured it fails closed. The topmost rule
is unchanged: a lower header - the only kind a sender can add - is never read,
and a message with no header at all is unauthenticated.
"""

import re
from email.message import Message
from typing import Mapping, Optional

# The source name `HUNTER_MAIL_AUTHSERV_IDS` uses for each connection type; an
# IMAP connection is named by its host.
SOURCE_FOR_PROVIDER = {"gmail_oauth": "gmail", "forward_inbound": "forward", "ms_graph_oauth": "outlook"}
# Providers whose topmost Authentication-Results may omit the authserv-id.
ID_OPTIONAL_PROVIDERS = frozenset({"ms_graph_oauth"})

# Second-level labels under which registrations sit one level deeper
# (acme.co.uk). Enough for the domains employers mail from; not the full PSL.
_TWO_LEVEL_SUFFIXES = frozenset({
    "co.uk", "org.uk", "ac.uk", "gov.uk", "com.au", "net.au", "org.au", "co.nz", "co.in", "co.jp",
    "com.br", "com.mx", "com.sg", "com.hk", "co.za", "com.cn", "co.kr", "com.tr", "com.ar", "co.il",
})


def organizational_domain(domain: Optional[str]) -> str:
    labels = (domain or "").strip().lower().rstrip(".").split(".")
    if len(labels) >= 3 and ".".join(labels[-2:]) in _TWO_LEVEL_SUFFIXES:
        return ".".join(labels[-3:])
    return ".".join(labels[-2:])


def _clauses(value: str) -> list[str]:
    """An Authentication-Results value (RFC 8601) split on `;` the way the grammar says: not inside a
    quoted string, and with every (comment) removed, nested ones too. The sender controls text that
    providers echo into this header (a MAIL FROM local-part, a DKIM `i=` tag, a comment), so a `;` or a
    `dkim=pass header.d=...` inside such text must not read as a clause of its own."""
    clauses: list[str] = []
    buf: list[str] = []
    depth = 0
    quoted = False
    i = 0
    while i < len(value):
        ch = value[i]
        if quoted:
            buf.append(ch)
            if ch == "\\" and i + 1 < len(value):
                i += 1
                buf.append(value[i])
            elif ch == '"':
                quoted = False
        elif depth:
            if ch == "\\":
                i += 1
            elif ch == "(":
                depth += 1
            elif ch == ")":
                depth -= 1
        elif ch == '"':
            quoted = True
            buf.append(ch)
        elif ch == "(":
            depth = 1
        elif ch == ";":
            clauses.append("".join(buf))
            buf = []
        else:
            buf.append(ch)
        i += 1
    clauses.append("".join(buf))
    return clauses


def _authserv_id(header: str) -> str:
    """The header's authserv-id, or "" when its first clause is already a
    method result (`spf=pass ...`) - Exchange Online's id-less form."""
    first = _clauses(header)[0].strip()
    token = first.split()[0].lower() if first else ""
    return "" if "=" in token else token


def trusted_authserv_id(provider: str, imap_host: Optional[str], configured: Mapping[str, str]) -> Optional[str]:
    """The one authserv-id this mailbox's provider writes, or None."""
    source = SOURCE_FOR_PROVIDER.get(provider) or (imap_host or "").strip().lower().rstrip(".")
    return configured.get(source) if source else None


_QUOTED = re.compile(r'"(?:[^"\\]|\\.)*"')
_DOMAIN = re.compile(r"[A-Za-z0-9.-]+\Z")


def dkim_pass_domains(results: str) -> set[str]:
    """Signing domains of every `dkim=pass` in one Authentication-Results value.

    Only a plain token counts as a property value: `header.d` is the domain, and `header.i` is read after
    its LAST `@`. A value that is a quoted string, or holds a quote, is not read at all - quoting is how a
    sender smuggles a second `@` into an identity."""
    domains = set()
    clauses = _clauses(results)
    # The first clause is the authserv-id, unless the header has none.
    for clause in clauses[1:] if _authserv_id(results) else clauses:
        clause = clause.strip()
        if not re.match(r"dkim\s*=\s*pass\b", clause, re.I):
            continue
        plain = _QUOTED.sub('""', clause)
        match = re.search(r"(?<![\w.])header\.d\s*=\s*([^\s\"]+)", plain) or re.search(
            r"(?<![\w.])header\.i\s*=\s*([^\s\"]+)", plain
        )
        if not match:
            continue
        value = match.group(1)
        domain = value.rsplit("@", 1)[1] if "@" in value else value
        domain = domain.rstrip(".")
        if _DOMAIN.match(domain):
            domains.add(domain.lower())
    return domains


def dkim_aligned(
    message: Message, from_domain: Optional[str], trusted_authserv_id: Optional[str], *, id_optional: bool = False
) -> bool:
    """True when the mailbox's own provider recorded a DKIM pass aligned with From.

    `id_optional` is set only for a provider in `ID_OPTIONAL_PROVIDERS`."""
    headers = message.get_all("Authentication-Results") or []
    if not from_domain or not headers:
        return False
    topmost = str(headers[0])
    found = _authserv_id(topmost)
    if not (id_optional and found == ""):
        if not trusted_authserv_id or found != trusted_authserv_id.lower():
            return False
    wanted = organizational_domain(from_domain)
    return any(organizational_domain(domain) == wanted for domain in dkim_pass_domains(topmost))
