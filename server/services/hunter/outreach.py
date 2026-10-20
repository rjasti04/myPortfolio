"""Fixed outreach templates for a contact (R111, spec Revision 4).

Pure functions: no database, no network, no Bedrock. A draft is plain text the
user sends from their own mail client - Hunter sends nothing (the standing
non-goals "drafts only" and "no auto-sent email of any kind"). The `mailto:`
is addressed to the email the user entered for the contact, or names no
recipient when there is none: Hunter has no email finder.
"""

import re
from typing import Optional
from urllib.parse import quote

TEMPLATES = ("referral_request", "informational", "reconnect", "thank_you")

# Every interpolated value is bounded and stripped of control characters, so a
# name or title cannot stretch the draft or break its lines (as in followups.py).
FIELD_MAX_CHARS = 120
SUBJECT_MAX_CHARS = 200
# Mail clients and browsers truncate or refuse long `mailto:` URLs; the body is
# what gives way, a character at a time, until the whole URL fits.
MAILTO_MAX_CHARS = 2000
_CONTROL = re.compile(r"[\x00-\x1f\x7f]+")


def _plain(value: Optional[str]) -> str:
    text = _CONTROL.sub(" ", value or "")
    return " ".join(text.split())[:FIELD_MAX_CHARS].strip()


def first_name(full_name: Optional[str]) -> str:
    """`Ada Lovelace` -> `Ada`: the first word of the contact's name."""
    words = _plain(full_name).split()
    return words[0] if words else ""


def _encoded(to: str, subject: str, body: str) -> str:
    return (
        "mailto:" + quote(to, safe="@")
        + "?subject=" + quote(subject, safe="")
        + "&body=" + quote(body.replace("\r\n", "\n").replace("\n", "\r\n"), safe="")
    )


def mailto(to: Optional[str], subject: str, body: str) -> str:
    """`mailto:` to `to` (or no recipient), every component percent-encoded and
    line breaks as CRLF (RFC 6068), at most MAILTO_MAX_CHARS long: the body is
    trimmed from the end until it fits."""
    address = (to or "").strip()
    url = _encoded(address, subject, body)
    while len(url) > MAILTO_MAX_CHARS and body:
        # One body character encodes to at most 12 URL characters (4 UTF-8
        # bytes), so cutting excess // 12 never trims more than it must.
        body = body[: len(body) - max(1, (len(url) - MAILTO_MAX_CHARS) // 12)]
        url = _encoded(address, subject, body)
    return url


def _sign_off(lines: list[str], sender: str) -> str:
    lines += ["", "Best regards,"]
    if sender:
        lines.append(sender)
    return "\n".join(lines)


def _text(template: str, greeting: str, sender: str, company: str, role: str) -> tuple[str, str]:
    at = f" at {company}" if company else ""
    if template == "referral_request":
        subject = f"Referral for the {role} role{at}" if role else f"Referral request{at}"
        applying = f"the {role} role{at}" if role else f"a role{at}" if company else "a role on your team"
        lines = [
            greeting,
            "",
            f"I hope you are well. I am applying for {applying}, and I would be grateful "
            "if you would consider referring me.",
            "",
            "I am happy to send my resume and a short note on why I think I am a good fit, so that "
            "it takes as little of your time as possible. If a referral is not something you can "
            "do, I completely understand.",
            "",
            "Thank you for considering it.",
        ]
    elif template == "informational":
        subject = f"Could I ask about your work{at}?"
        about = f", including the {role} role" if role else ""
        lines = [
            greeting,
            "",
            f"I am exploring my next step and would value your perspective on the team and the "
            f"work{at}{about}.",
            "",
            "Would you have 20 minutes for a short call in the next couple of weeks? I am happy to "
            "work around your schedule.",
            "",
            "Thank you for your time.",
        ]
    elif template == "reconnect":
        subject = "Catching up"
        caught = f" The {role} opening{at} caught my eye." if role else ""
        lines = [
            greeting,
            "",
            f"It has been a while, and I hope things are going well{at}.",
            "",
            f"I am currently looking for my next role.{caught} I would love to catch up and hear "
            "what you are working on, if you have time for a short call.",
        ]
    elif template == "thank_you":
        subject = f"Thank you for your help with the {role} role" if role else "Thank you"
        helped = f" with the {role} role{at}" if role else f" with my search{at}" if company else ""
        lines = [
            greeting,
            "",
            f"Thank you for taking the time to help me{helped}. I really appreciate it.",
            "",
            "I will let you know how it goes.",
        ]
    else:
        raise ValueError(f"unknown template {template!r}")
    return subject[:SUBJECT_MAX_CHARS], _sign_off(lines, sender)


def draft(
    template: str,
    *,
    contact_name: Optional[str],
    contact_email: Optional[str],
    sender_name: Optional[str],
    company: Optional[str],
    role_title: Optional[str] = None,
) -> dict[str, str]:
    """{subject, body, mailto} from one of TEMPLATES. Deterministic: the same
    values always give the same draft. `body` is the full text to copy; only
    the `mailto` body is trimmed to fit."""
    first = first_name(contact_name)
    greeting = f"Hi {first}," if first else "Hello,"
    subject, body = _text(template, greeting, _plain(sender_name), _plain(company), _plain(role_title))
    return {"subject": subject, "body": body, "mailto": mailto(contact_email, subject, body)}
