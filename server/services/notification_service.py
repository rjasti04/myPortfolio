import hashlib
import html as html_escape
import os
import structlog
import aiosmtplib
from email.message import EmailMessage
from email.utils import formataddr
from collections.abc import Sequence
from datetime import datetime, timezone
from typing import Optional
from urllib.parse import quote

# Where the contact form delivers. Read through settings rather than os.getenv
# here so every tunable stays on one configuration surface.
from server.config.settings import ADMIN_EMAIL, CONTACT_EMAIL

logger = structlog.get_logger(__name__)


# Mailed links carry their token in the URL *fragment*. In the query string the
# GET that opened `/?magic_token=…` was written to Apache's access log, and the
# service worker cached the page under its full URL, so the token sat in Cache
# Storage with no expiry. A fragment never leaves the browser; the inline
# pre-boot script in index.html lifts it out before any module can record it.


def _token_fingerprint(token: str) -> str:
    """A short, non-reversible tag for correlating a token across log lines.

    Reset and magic links used to be logged in full, which put a working
    account-takeover credential into the log stream for anyone with read
    access. A truncated digest keeps the diagnostic value without the secret.
    """
    return hashlib.sha256(token.encode("utf-8")).hexdigest()[:12]

SMTP_HOST = os.getenv("SMTP_HOST", "127.0.0.1")
SMTP_PORT = int(os.getenv("SMTP_PORT", "25"))
SMTP_USER = os.getenv("SMTP_USER")
SMTP_PASSWORD = os.getenv("SMTP_PASSWORD")
EMAILS_FROM_EMAIL = os.getenv("EMAILS_FROM_EMAIL", "inboxtorj@gmail.com")


def _smtp_kwargs() -> dict:
    """Connection settings shared by every outbound message.

    Certificate validation is on for anything that is not loopback. These
    messages carry live account-recovery and login credentials, so a
    man-in-the-middle on the relay is an account takeover. The magic-link path
    used to omit this and inherit the library default - the reset path set it
    explicitly with a comment saying why, and the two had simply drifted.
    """
    kwargs: dict = {"hostname": SMTP_HOST, "port": SMTP_PORT, "timeout": 10}
    is_loopback = SMTP_HOST in ("127.0.0.1", "localhost")

    if SMTP_USER and SMTP_PASSWORD:
        kwargs["username"] = SMTP_USER
        kwargs["password"] = SMTP_PASSWORD
        kwargs["start_tls"] = True
        kwargs["validate_certs"] = True
    else:
        kwargs["start_tls"] = False if is_loopback else None
        kwargs["validate_certs"] = not is_loopback
    return kwargs


async def _send(
    subject: str,
    recipient: str,
    plain: str,
    html: str,
    log_event: str,
    *,
    user_id: Optional[str] = None,
) -> bool:
    """Builds and sends one message. Returns False on failure rather than raising.

    Callers deliberately do not surface the failure: the account-recovery
    endpoints answer identically whether or not an address exists, and leaking
    "your mail server is down" through that channel would also leak which
    addresses are real. The error is logged instead.

    A caller that passes `user_id` gets the no-PII log lines
    `send_contact_email` uses: the user id instead of the address, and the
    exception's type and SMTP code instead of its text, which can echo the
    recipient back.
    """
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = EMAILS_FROM_EMAIL
    msg["To"] = recipient
    msg.set_content(plain)
    msg.add_alternative(html, subtype="html")

    try:
        await aiosmtplib.send(msg, **_smtp_kwargs())
        if user_id is not None:
            logger.info(f"{log_event}_sent_successfully", user_id=user_id)
        else:
            logger.info(f"{log_event}_sent_successfully", recipient_email=recipient)
        return True
    except Exception as e:
        if user_id is not None:
            code = getattr(e, "code", None)
            logger.error(
                f"{log_event}_send_failed",
                user_id=user_id,
                smtp_host=SMTP_HOST,
                error=type(e).__name__,
                smtp_code=code if isinstance(code, int) else None,
            )
        else:
            logger.error(
                f"{log_event}_send_failed",
                recipient_email=recipient,
                smtp_host=SMTP_HOST,
                error=str(e),
            )
        return False


def _wrap_html(
    heading: str,
    body_html: str,
    badge: str = "NOTIFICATION",
    preview_text: str = "",
) -> str:
    """Master responsive email shell with rjasti.com branding and inline styles.

    Email clients (Outlook, Gmail, Apple Mail) render HTML inconsistently and
    strip `<style>` sheets, so structure relies on presentation tables, inline
    styles, and system-native typography with high contrast.
    """
    safe_badge = html_escape.escape(badge)
    safe_heading = html_escape.escape(heading)
    preheader_html = (
        f'<div style="display:none; max-height:0; overflow:hidden; opacity:0; mso-hide:all; font-size:1px; line-height:1px;">{html_escape.escape(preview_text)}</div>'
        if preview_text
        else ""
    )

    return f"""<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>{safe_heading}</title>
  </head>
  <body style="margin:0; padding:0; background-color:#f1f5f9; font-family:'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; -webkit-font-smoothing:antialiased; color:#1e293b;">
    {preheader_html}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f1f5f9; padding:36px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px; background-color:#ffffff; border-radius:14px; overflow:hidden; border:1px solid #e2e8f0; box-shadow:0 10px 25px -5px rgba(15, 23, 42, 0.08), 0 8px 10px -6px rgba(15, 23, 42, 0.04);">
            <tr>
              <td style="background-color:#0f172a; border-top:4px solid #d88d31; padding:30px 36px 26px;">
                <table role="presentation" cellpadding="0" cellspacing="0">
                  <tr>
                    <td style="background:rgba(216, 141, 49, 0.15); border:1px solid rgba(216, 141, 49, 0.35); border-radius:20px; padding:4px 12px; font-size:11px; font-weight:700; letter-spacing:1.5px; text-transform:uppercase; color:#e5a954;">
                      RJASTI.COM &bull; {safe_badge}
                    </td>
                  </tr>
                </table>
                <div style="font-size:23px; font-weight:800; color:#ffffff; margin-top:14px; letter-spacing:-0.4px; line-height:1.25;">
                  {safe_heading}
                </div>
              </td>
            </tr>
            <tr>
              <td style="padding:32px 36px; font-size:15px; line-height:1.7; color:#334155;">
                {body_html}
              </td>
            </tr>
            <tr>
              <td style="padding:20px 36px; background-color:#f8fafc; border-top:1px solid #e2e8f0; font-size:12px; line-height:1.6; color:#64748b;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                  <tr>
                    <td>
                      Sent from <a href="https://rjasti.com" style="color:#0f172a; text-decoration:none; font-weight:600;">rjasti.com</a>. If you have questions or did not expect this message, reach out to <a href="mailto:inboxtorj@gmail.com" style="color:#a1661f; text-decoration:none; font-weight:600;">inboxtorj@gmail.com</a>.
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>
"""


def _contact_html(name: str, email: str, message: str, received: datetime) -> str:
    """The contact form's HTML part: an executive card layout in tables and inline styles.

    Tables and inline styles because Gmail and Outlook strip `<style>` blocks
    and ignore flexbox. Every value but `received` is a stranger's input, so
    each is escaped where it lands - the `mailto:` href included, where it is
    percent-encoded first so a `?` or `&` in the address cannot add a header.
    """
    safe_name = html_escape.escape(name)
    safe_email = html_escape.escape(email)
    initial = html_escape.escape(name.strip()[:1].upper() or "?")
    reply_href = html_escape.escape(
        f"mailto:{quote(email, safe='@')}?subject={quote('Re: your message on rjasti.com')}"
    )
    preview = html_escape.escape(" ".join(message.split())[:120])
    body = html_escape.escape(message).replace("\n", "<br>")
    when = received.strftime("%d %b %Y, %H:%M UTC")

    return f"""<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>New contact message from {safe_name}</title>
  </head>
  <body style="margin:0; padding:0; background-color:#f1f5f9; font-family:'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; -webkit-font-smoothing:antialiased; color:#1e293b;">
    <div style="display:none; max-height:0; overflow:hidden; opacity:0; mso-hide:all; font-size:1px; line-height:1px;">{preview}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f1f5f9; padding:36px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px; background-color:#ffffff; border-radius:14px; overflow:hidden; border:1px solid #e2e8f0; box-shadow:0 10px 25px -5px rgba(15, 23, 42, 0.08), 0 8px 10px -6px rgba(15, 23, 42, 0.04);">
            <!-- Branded Header -->
            <tr>
              <td style="background-color:#0f172a; border-top:4px solid #d88d31; padding:30px 36px 26px;">
                <table role="presentation" cellpadding="0" cellspacing="0">
                  <tr>
                    <td style="background:rgba(216, 141, 49, 0.15); border:1px solid rgba(216, 141, 49, 0.35); border-radius:20px; padding:4px 12px; font-size:11px; font-weight:700; letter-spacing:1.5px; text-transform:uppercase; color:#e5a954;">
                      RJASTI.COM &bull; PORTFOLIO INQUIRY
                    </td>
                  </tr>
                </table>
                <div style="font-size:23px; font-weight:800; color:#ffffff; margin-top:14px; letter-spacing:-0.4px; line-height:1.25;">
                  New Contact Message
                </div>
                <div style="font-size:13px; color:#94a3b8; margin-top:5px;">
                  Received directly via the visitor contact form
                </div>
              </td>
            </tr>
            <!-- Sender Profile Card -->
            <tr>
              <td style="padding:28px 36px 10px;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px; padding:16px 20px;">
                  <tr>
                    <td width="52" valign="middle">
                      <div style="width:48px; height:48px; border-radius:24px; background:linear-gradient(135deg, #fbeedd 0%, #fef3c7 100%); border:2px solid #ffffff; color:#a1661f; font-size:20px; font-weight:800; text-align:center; line-height:48px; box-shadow:0 2px 8px rgba(216, 141, 49, 0.18);">{initial}</div>
                    </td>
                    <td valign="middle" style="padding-left:14px;">
                      <div style="font-size:17px; font-weight:700; color:#0f172a; line-height:1.2;">{safe_name}</div>
                      <div style="font-size:14px; margin-top:4px;">
                        <a href="{reply_href}" style="color:#a1661f; text-decoration:none; font-weight:600;">{safe_email} &rarr;</a>
                      </div>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <!-- Message Content -->
            <tr>
              <td style="padding:16px 36px 24px;">
                <div style="font-size:11px; font-weight:700; letter-spacing:1px; text-transform:uppercase; color:#64748b; margin-bottom:8px;">
                  Message Content
                </div>
                <div style="background:#f8fafc; border:1px solid #e2e8f0; border-left:4px solid #d88d31; border-radius:8px; padding:20px 22px; font-size:15px; line-height:1.7; color:#1e293b;">
                  {body}
                </div>
              </td>
            </tr>
            <!-- Reply Action -->
            <tr>
              <td style="padding:0 36px 30px;">
                <a href="{reply_href}" style="display:inline-block; background-color:#a1661f; background:linear-gradient(135deg, #d88d31 0%, #a1661f 100%); color:#ffffff; font-size:15px; font-weight:700; text-decoration:none; padding:13px 26px; border-radius:8px; box-shadow:0 4px 12px rgba(161, 102, 31, 0.25); text-align:center;">Reply to {safe_name} &rarr;</a>
              </td>
            </tr>
            <!-- Footer -->
            <tr>
              <td style="padding:20px 36px; background-color:#f8fafc; border-top:1px solid #e2e8f0; font-size:12px; line-height:1.6; color:#64748b;">
                Received {when} via the contact form on <a href="https://rjasti.com" style="color:#0f172a; text-decoration:none; font-weight:600;">rjasti.com</a>. Replying to this email also reaches the sender directly.
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>
"""


async def send_contact_email(name: str, email: str, message: str) -> bool:
    """Delivers one contact-form submission to CONTACT_EMAIL.

    The one sender here whose body is written by a stranger rather than by this
    server, so it is the one that escapes. The plain-text part needs no
    escaping; the HTML part does, and `Reply-To` carries the visitor's address
    so a reply goes to them rather than to the site's own From address.

    Returns True on delivery. Unlike the account-recovery senders this result
    is surfaced: there is no address-enumeration concern on a form anyone may
    submit, and a visitor told "sent" when it was not is the failure mode the
    form exists to avoid.
    """
    plain = (
        f"From: {name} <{email}>\n\n"
        f"{message}\n"
    )
    rendered = _contact_html(name, email, message, datetime.now(timezone.utc))

    msg = EmailMessage()
    msg["Subject"] = f"Portfolio message from {name}"
    msg["From"] = EMAILS_FROM_EMAIL
    msg["To"] = CONTACT_EMAIL
    # So "Reply" in the mail client goes to the visitor. Not From: sending as
    # the visitor's domain is what SPF and DMARC exist to reject.
    #
    # formataddr, not an f-string: a display name is a stranger's input, and one
    # containing an angle bracket - "Ada <script>" - interpolated raw produces a
    # header that parses as a different address entirely. formataddr quotes it.
    msg["Reply-To"] = formataddr((name, email))
    msg.set_content(plain)
    msg.add_alternative(rendered, subtype="html")

    # Never log the name, the address or the message - nor an exception's
    # text: an SMTP error (a refused recipient, a rejected envelope) can echo
    # the Reply-To address back. The type and the numeric SMTP code are enough
    # to diagnose a relay failure.
    try:
        await aiosmtplib.send(msg, **_smtp_kwargs())
        logger.info("contact_message_sent")
        return True
    except Exception as e:
        code = getattr(e, "code", None)
        logger.error(
            "contact_message_send_failed",
            smtp_host=SMTP_HOST,
            error=type(e).__name__,
            smtp_code=code if isinstance(code, int) else None,
        )
        return False


# What `send_security_notification_email` can report. Each has its own copy:
# a mail naming the wrong credential sends the owner chasing it.
_SECURITY_NOTICES = {
    "password_changed": (
        "Security alert: your password was changed - rjasti.com",
        "Your password was changed",
        "The password for your rjasti.com account was just changed.",
        "reset your password immediately at https://rjasti.com/ and review your active sessions.",
        "password_change_notification",
    ),
    # Hunter's credential vault (ADR-027): a stored job-portal password was
    # shown, or the whole vault was exported.
    "hunter_vault_revealed": (
        "Security alert: a saved job-portal password was viewed - rjasti.com",
        "A saved password was viewed",
        "A job-portal password saved in Hunter was just revealed on your rjasti.com account.",
        "change your rjasti.com password immediately at https://rjasti.com/, "
        "review your active sessions, and rotate the revealed portal password.",
        "hunter_vault_reveal_notification",
    ),
    "hunter_vault_exported": (
        "Security alert: your saved job-portal passwords were exported - rjasti.com",
        "Your saved passwords were exported",
        "Every job-portal password saved in Hunter was just exported from your rjasti.com account.",
        "change your rjasti.com password immediately at https://rjasti.com/, "
        "review your active sessions, and rotate every portal password.",
        "hunter_vault_export_notification",
    ),
}


async def send_security_notification_email(
    email: str, user_id: str, event: str = "password_changed"
) -> None:
    """Tells the account owner a credential event just happened on their account.

    This function used to log a line and return - no message was ever built or
    sent. change_user_password schedules it as a background task, so the flow
    reported success and the owner was never told, which is precisely the
    notification that surfaces an account takeover in progress.

    `event` picks the copy; the default is the password change every existing
    caller reports. Hunter's vault reveal and export use the other two.
    """
    subject, heading, what, if_not, log_event = _SECURITY_NOTICES[event]
    logger.info(
        f"sending_{log_event}",
        recipient_email=email,
        user_id=user_id,
    )

    plain = (
        f"{what}\n\n"
        "If this was you, no action is needed.\n\n"
        f"If it was not, your account may be compromised: {if_not}"
    )
    html = _wrap_html(
        heading=heading,
        badge="SECURITY ALERT",
        preview_text=what,
        body_html=(
            f'<p style="margin:0 0 16px; font-size:16px; color:#0f172a; font-weight:600;">{html_escape.escape(what)}</p>'
            '<p style="margin:0 0 20px; color:#475569;">If you made this change, you can safely ignore this notification.</p>'
            '<div style="background:#fef2f2; border:1px solid #fee2e2; border-left:4px solid #ef4444; border-radius:8px; padding:16px 20px; margin:20px 0; color:#991b1b; line-height:1.6;">'
            '<strong style="display:block; font-size:14px; margin-bottom:6px; color:#7f1d1d;">Urgent Security Advisory:</strong>'
            f'If you did not perform this action, your account may be compromised: <strong>{html_escape.escape(if_not)}</strong>'
            '</div>'
            '<p style="margin:24px 0 0;"><a href="https://rjasti.com/" style="display:inline-block; background-color:#0f172a; color:#ffffff; font-size:14px; font-weight:700; text-decoration:none; padding:12px 24px; border-radius:8px;">Manage Account &rarr;</a></p>'
        ),
    )
    await _send(
        subject=subject,
        recipient=email,
        plain=plain,
        html=html,
        log_event=log_event,
    )


async def send_2fa_change_notification(email: str, user_id: str, enabled: bool) -> None:
    """Tells the account owner their second factor was just turned on or off.

    A separate sender rather than a reuse of `send_security_notification_email`:
    that one's copy names the password specifically, and a mail saying "your
    password was changed" when it was not is worse than no mail at all - it
    sends the owner chasing the wrong credential.

    Disabling is the more dangerous half and reads accordingly. Someone who
    turned 2FA off without knowing it has an attacker holding both their
    password and, until a moment ago, their authenticator.
    """
    action = "enabled" if enabled else "disabled"
    logger.info(
        "sending_2fa_change_notification",
        recipient_email=email,
        user_id=user_id,
        enabled=enabled,
    )

    plain = (
        f"Two-factor authentication was just {action} on your rjasti.com account.\n\n"
        "If this was you, no action is needed.\n\n"
        "If it was not, your account may be compromised: reset your password "
        "immediately at https://rjasti.com/ and review your active sessions."
    )
    if enabled:
        alert_box = (
            '<div style="background:#f0fdf4; border:1px solid #dcfce7; border-left:4px solid #16a34a; border-radius:8px; padding:16px 20px; margin:20px 0; color:#166534; line-height:1.6;">'
            '<strong style="display:block; font-size:14px; margin-bottom:4px; color:#14532d;">Two-Factor Authentication Active:</strong>'
            'Your account is now protected by an additional verification factor.'
            '</div>'
        )
    else:
        alert_box = (
            '<div style="background:#fef2f2; border:1px solid #fee2e2; border-left:4px solid #ef4444; border-radius:8px; padding:16px 20px; margin:20px 0; color:#991b1b; line-height:1.6;">'
            '<strong style="display:block; font-size:14px; margin-bottom:4px; color:#7f1d1d;">Security Warning:</strong>'
            'Two-factor authentication was disabled. If this was not you, your account may be compromised: '
            '<a href="https://rjasti.com/" style="color:#b91c1c; font-weight:700; text-decoration:underline;">reset your password immediately</a> and review your active sessions.'
            '</div>'
        )

    html = _wrap_html(
        heading=f"Two-factor authentication {action}",
        badge="2FA UPDATE",
        preview_text=f"Two-factor authentication was just {action} on your rjasti.com account.",
        body_html=(
            f'<p style="margin:0 0 16px; font-size:16px; color:#0f172a;">Two-factor authentication was just <strong>{action}</strong> on your rjasti.com account.</p>'
            f'{alert_box}'
            '<p style="margin:0 0 20px; color:#475569;">If this was you, no action is needed.</p>'
            '<p style="margin:24px 0 0;"><a href="https://rjasti.com/" style="display:inline-block; background-color:#0f172a; color:#ffffff; font-size:14px; font-weight:700; text-decoration:none; padding:12px 24px; border-radius:8px;">Account Settings &rarr;</a></p>'
        ),
    )
    await _send(
        subject=f"Security alert: two-factor authentication {action} - rjasti.com",
        recipient=email,
        plain=plain,
        html=html,
        log_event="2fa_change_notification",
    )


_RECOVERY_ADVICE = (
    "If this was not you, your password and a recovery code are in someone "
    "else's hands: reset your password immediately at https://rjasti.com/, "
    "review your active sessions, and generate a new set of recovery codes."
)


async def send_recovery_code_used_notification(email: str, user_id: str, remaining: int) -> None:
    """Tells the account owner a 2FA recovery code was just spent.

    A recovery code stands in for the authenticator, so a use the owner did not
    make means both factors are compromised. The mail says how many codes are
    left so a set running low gets regenerated before it runs out. It never
    carries a code, and the log lines carry the user id, not the address.
    """
    logger.info("sending_recovery_code_used_notification", user_id=user_id, remaining=remaining)

    left = f"{remaining} recovery code{'' if remaining == 1 else 's'} remain{'s' if remaining == 1 else ''}"
    plain = (
        "A two-factor recovery code was just used on your rjasti.com account.\n\n"
        f"{left} unused. Each code works once; generate a new set from your "
        "account's security settings at https://rjasti.com/ before you run out.\n\n"
        f"{_RECOVERY_ADVICE}"
    )
    html = _wrap_html(
        heading="A recovery code was used",
        badge="SECURITY ALERT",
        preview_text="A two-factor recovery code was just used on your rjasti.com account.",
        body_html=(
            '<p style="margin:0 0 16px; font-size:16px; color:#0f172a; font-weight:600;">A two-factor recovery code was just used on your rjasti.com account.</p>'
            f'<p style="margin:0 0 20px; color:#475569;"><strong>{html_escape.escape(left)}</strong> unused. Each code works once; generate a new set from your account\'s security settings before you run out.</p>'
            '<div style="background:#fef2f2; border:1px solid #fee2e2; border-left:4px solid #ef4444; border-radius:8px; padding:16px 20px; margin:20px 0; color:#991b1b; line-height:1.6;">'
            '<strong style="display:block; font-size:14px; margin-bottom:6px; color:#7f1d1d;">Not you?</strong>'
            f'{html_escape.escape(_RECOVERY_ADVICE)}'
            '</div>'
            '<p style="margin:24px 0 0;"><a href="https://rjasti.com/" style="display:inline-block; background-color:#0f172a; color:#ffffff; font-size:14px; font-weight:700; text-decoration:none; padding:12px 24px; border-radius:8px;">Account Settings &rarr;</a></p>'
        ),
    )
    await _send(
        subject="Security alert: a recovery code was used - rjasti.com",
        recipient=email,
        plain=plain,
        html=html,
        log_event="recovery_code_used_notification",
        user_id=user_id,
    )


async def send_recovery_codes_regenerated_notification(email: str, user_id: str) -> None:
    """Tells the account owner their recovery codes were just replaced.

    Not `send_2fa_change_notification`: that one says 2FA was turned on or off,
    and it was not. The old codes stopped working at the moment of the change,
    which an owner who did not make it needs to know. No code is in the mail.
    """
    logger.info("sending_recovery_codes_regenerated_notification", user_id=user_id)

    plain = (
        "New two-factor recovery codes were just generated for your rjasti.com "
        "account. Your previous recovery codes no longer work.\n\n"
        "If this was you, no action is needed.\n\n"
        "If it was not, your password and authenticator may be compromised: reset "
        "your password immediately at https://rjasti.com/ and review your active sessions."
    )
    html = _wrap_html(
        heading="Recovery codes regenerated",
        badge="2FA UPDATE",
        preview_text="New two-factor recovery codes were just generated for your rjasti.com account.",
        body_html=(
            '<p style="margin:0 0 16px; font-size:16px; color:#0f172a;">New two-factor recovery codes were just generated for your rjasti.com account. Your previous recovery codes <strong>no longer work</strong>.</p>'
            '<p style="margin:0 0 20px; color:#475569;">If this was you, no action is needed.</p>'
            '<div style="background:#fef2f2; border:1px solid #fee2e2; border-left:4px solid #ef4444; border-radius:8px; padding:16px 20px; margin:20px 0; color:#991b1b; line-height:1.6;">'
            '<strong style="display:block; font-size:14px; margin-bottom:6px; color:#7f1d1d;">Not you?</strong>'
            'Your password and authenticator may be compromised: reset your password immediately and review your active sessions.'
            '</div>'
            '<p style="margin:24px 0 0;"><a href="https://rjasti.com/" style="display:inline-block; background-color:#0f172a; color:#ffffff; font-size:14px; font-weight:700; text-decoration:none; padding:12px 24px; border-radius:8px;">Account Settings &rarr;</a></p>'
        ),
    )
    await _send(
        subject="Security alert: new recovery codes generated - rjasti.com",
        recipient=email,
        plain=plain,
        html=html,
        log_event="recovery_codes_regenerated_notification",
        user_id=user_id,
    )


async def send_password_reset_email(email: str, reset_token: str) -> None:
    """
    Asynchronously sends a password reset link email to the user via local/configured SMTP server.
    """
    reset_link = f"https://rjasti.com/#reset_token={reset_token}"
    logger.info(
        "sending_password_reset_email",
        recipient_email=email,
        token_fingerprint=_token_fingerprint(reset_token),
        smtp_host=SMTP_HOST,
        smtp_port=SMTP_PORT,
        from_email=EMAILS_FROM_EMAIL,
        has_auth=bool(SMTP_USER and SMTP_PASSWORD)
    )

    # Build MIME Email Message
    plain = (
        f"You requested a password reset for your account.\n\n"
        f"Please click or copy the following link to reset your password:\n"
        f"{reset_link}\n\n"
        f"This link will expire in 15 minutes. If you did not request this, please ignore this email."
    )
    html = _wrap_html(
        heading="Password Reset Request",
        badge="ACCOUNT RECOVERY",
        preview_text="Reset your password for rjasti.com",
        body_html=(
            '<p style="margin:0 0 16px; font-size:16px; color:#0f172a;">We received a request to reset the password for your account.</p>'
            '<p style="margin:0 0 24px; color:#475569;">Click the button below to choose a new password:</p>'
            f'<p style="margin:24px 0;"><a href="{reset_link}" style="display:inline-block; background-color:#a1661f; background:linear-gradient(135deg, #d88d31 0%, #a1661f 100%); color:#ffffff; font-size:15px; font-weight:700; text-decoration:none; padding:13px 28px; border-radius:8px; box-shadow:0 4px 12px rgba(161, 102, 31, 0.25); text-align:center;">Reset Password &rarr;</a></p>'
            '<div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:14px 18px; margin:22px 0; word-break:break-all; font-size:13px; color:#475569;">'
            '<span style="display:block; font-size:11px; text-transform:uppercase; letter-spacing:0.5px; font-weight:700; color:#64748b; margin-bottom:4px;">Direct Link</span>'
            f'<a href="{reset_link}" style="color:#a1661f; text-decoration:underline;">{reset_link}</a>'
            '</div>'
            '<div style="background:#fffbeb; border:1px solid #fef3c7; border-left:4px solid #f59e0b; border-radius:6px; padding:12px 16px; font-size:13px; color:#92400e; margin-top:24px; line-height:1.6;">'
            '<strong>Notice:</strong> This link will expire in <strong>15 minutes</strong>. If you did not request this reset, you can safely ignore this email; your account remains secure.'
            '</div>'
        ),
    )
    await _send(
        subject="Password Reset Request - rjasti.com",
        recipient=email,
        plain=plain,
        html=html,
        log_event="password_reset_email",
    )


async def send_account_setup_email(email: str, token: str) -> None:
    """A sign-in link was asked for an address that was never confirmed.

    A magic link would vouch for the sign-up password, which whoever registered
    the address chose - not necessarily the owner of this inbox. So this mail
    carries a password-reset token instead: the inbox owner picks the password,
    and redeeming it confirms the address and ends every other session. It lands
    on the same `#reset_token=` page as a forgotten-password link.
    """
    setup_link = f"https://rjasti.com/#reset_token={token}"
    logger.info(
        "sending_account_setup_email",
        recipient_email=email,
        token_fingerprint=_token_fingerprint(token),
    )

    plain = (
        "Someone asked for a sign-in link for this address on rjasti.com, but the "
        "address has not been confirmed yet.\n\n"
        "To finish setting up the account, choose a password here:\n"
        f"{setup_link}\n\n"
        "This link will expire in 15 minutes. Choosing a password confirms the "
        "address and signs out anyone else.\n\n"
        "If you did not ask for this, ignore this email - nothing will change."
    )
    html = _wrap_html(
        heading="Finish setting up your account",
        badge="ACCOUNT SETUP",
        preview_text="Choose a password to finish setting up your rjasti.com account.",
        body_html=(
            '<p style="margin:0 0 16px; font-size:16px; color:#0f172a;">Someone asked for a sign-in link for this address, but it has not been confirmed yet.</p>'
            '<p style="margin:0 0 24px; color:#475569;">Choose a password to finish setting up your account. Doing so confirms the address and signs out anyone else:</p>'
            f'<p style="margin:24px 0;"><a href="{setup_link}" style="display:inline-block; background-color:#a1661f; background:linear-gradient(135deg, #d88d31 0%, #a1661f 100%); color:#ffffff; font-size:15px; font-weight:700; text-decoration:none; padding:13px 28px; border-radius:8px; box-shadow:0 4px 12px rgba(161, 102, 31, 0.25); text-align:center;">Choose a Password &rarr;</a></p>'
            '<div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:14px 18px; margin:22px 0; word-break:break-all; font-size:13px; color:#475569;">'
            '<span style="display:block; font-size:11px; text-transform:uppercase; letter-spacing:0.5px; font-weight:700; color:#64748b; margin-bottom:4px;">Direct Link</span>'
            f'<a href="{setup_link}" style="color:#a1661f; text-decoration:underline;">{setup_link}</a>'
            '</div>'
            '<div style="background:#fffbeb; border:1px solid #fef3c7; border-left:4px solid #f59e0b; border-radius:6px; padding:12px 16px; font-size:13px; color:#92400e; margin-top:24px; line-height:1.6;">'
            '<strong>Notice:</strong> This link will expire in <strong>15 minutes</strong>. If you did not ask for it, you can safely ignore this email; nothing will change.'
            '</div>'
        ),
    )
    await _send(
        subject="Finish setting up your account - rjasti.com",
        recipient=email,
        plain=plain,
        html=html,
        log_event="account_setup_email",
    )


async def send_email_verification_email(email: str, verify_token: str) -> None:
    """Confirms the registrant controls the address."""
    link = f"https://rjasti.com/#verify_token={verify_token}"
    logger.info(
        "sending_email_verification",
        recipient_email=email,
        token_fingerprint=_token_fingerprint(verify_token),
    )

    plain = (
        "Welcome to rjasti.com.\n\n"
        "Confirm this address to finish setting up your account:\n\n"
        f"{link}\n\n"
        "The link is valid for 24 hours.\n\n"
        "If you did not create an account, ignore this message - nothing was "
        "set up, and the address will not be used again."
    )
    html = _wrap_html(
        heading="Confirm your email address",
        badge="ACCOUNT VERIFICATION",
        preview_text="Confirm your email to finish setting up your account.",
        body_html=(
            '<p style="margin:0 0 16px; font-size:16px; color:#0f172a;">Welcome to <strong>rjasti.com</strong>!</p>'
            '<p style="margin:0 0 24px; color:#475569;">Please confirm this email address to complete your account setup:</p>'
            f'<p style="margin:24px 0;"><a href="{link}" style="display:inline-block; background-color:#a1661f; background:linear-gradient(135deg, #d88d31 0%, #a1661f 100%); color:#ffffff; font-size:15px; font-weight:700; text-decoration:none; padding:13px 28px; border-radius:8px; box-shadow:0 4px 12px rgba(161, 102, 31, 0.25); text-align:center;">Confirm Email Address &rarr;</a></p>'
            '<div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:14px 18px; margin:22px 0; word-break:break-all; font-size:13px; color:#475569;">'
            '<span style="display:block; font-size:11px; text-transform:uppercase; letter-spacing:0.5px; font-weight:700; color:#64748b; margin-bottom:4px;">Direct Link</span>'
            f'<a href="{link}" style="color:#a1661f; text-decoration:underline;">{link}</a>'
            '</div>'
            '<div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:6px; padding:12px 16px; font-size:13px; color:#64748b; margin-top:24px; line-height:1.6;">'
            'This link is valid for <strong>24 hours</strong>. If you did not create an account, ignore this message - nothing was set up, and the address will not be used again.'
            '</div>'
        ),
    )
    await _send(
        subject="Confirm your email address - rjasti.com",
        recipient=email,
        plain=plain,
        html=html,
        log_event="email_verification",
    )


async def send_existing_account_email(email: str) -> None:
    """Someone tried to register an address that already has an account.

    Registration answers the same whatever the address, so this mail is where
    the difference goes: the owner of the inbox learns it, and nobody else
    does. It carries no token - signing in, or resetting the password, is the
    ordinary flow from the site.
    """
    logger.info("sending_existing_account_email", recipient_email=email)

    plain = (
        "Someone tried to create an rjasti.com account with this address, but "
        "it already has one.\n\n"
        "If that was you, sign in at https://rjasti.com/ - or use \"Forgot "
        "password\" there if you no longer remember it.\n\n"
        "If it was not you, ignore this message. Nothing about your account has "
        "changed."
    )
    html = _wrap_html(
        heading="You already have an account",
        badge="ACCOUNT NOTICE",
        preview_text="Someone tried to register an existing email on rjasti.com",
        body_html=(
            '<p style="margin:0 0 16px; font-size:16px; color:#0f172a;">Someone tried to create an <strong>rjasti.com</strong> account using this email address, but an account already exists.</p>'
            '<div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:20px; margin:22px 0;">'
            '<p style="margin:0 0 16px; font-size:14px; color:#334155;">If that was you, you can sign in directly or recover your password if you forgot it:</p>'
            '<a href="https://rjasti.com/" style="display:inline-block; background-color:#0f172a; color:#ffffff; font-size:14px; font-weight:700; text-decoration:none; padding:12px 24px; border-radius:8px;">Sign In to rjasti.com &rarr;</a>'
            '</div>'
            '<p style="margin:20px 0 0; font-size:13px; color:#64748b; line-height:1.6;">If it was not you, you can safely ignore this message. Nothing about your account has changed, and your data remains secure.</p>'
        ),
    )
    await _send(
        subject="You already have an account - rjasti.com",
        recipient=email,
        plain=plain,
        html=html,
        log_event="existing_account_email",
    )


async def send_magic_link_email(email: str, magic_token: str) -> None:
    magic_link = f"https://rjasti.com/#magic_token={magic_token}"
    logger.info(
        "sending_magic_link_email",
        recipient_email=email,
        token_fingerprint=_token_fingerprint(magic_token),
    )

    plain = (
        f"You requested a passwordless login link for your account.\n\n"
        f"Click or copy the link below to log in instantly:\n"
        f"{magic_link}\n\n"
        f"This link will expire in 10 minutes."
    )
    html = _wrap_html(
        heading="Passwordless Login Link",
        badge="MAGIC LOGIN",
        preview_text="Your instant login link for rjasti.com",
        body_html=(
            '<p style="margin:0 0 16px; font-size:16px; color:#0f172a;">You requested a passwordless login link for your account.</p>'
            '<p style="margin:0 0 24px; color:#475569;">Click the button below to log in instantly without a password:</p>'
            f'<p style="margin:24px 0;"><a href="{magic_link}" style="display:inline-block; background-color:#a1661f; background:linear-gradient(135deg, #d88d31 0%, #a1661f 100%); color:#ffffff; font-size:15px; font-weight:700; text-decoration:none; padding:13px 28px; border-radius:8px; box-shadow:0 4px 12px rgba(161, 102, 31, 0.25); text-align:center;">Log In Instantly &rarr;</a></p>'
            '<div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:14px 18px; margin:22px 0; word-break:break-all; font-size:13px; color:#475569;">'
            '<span style="display:block; font-size:11px; text-transform:uppercase; letter-spacing:0.5px; font-weight:700; color:#64748b; margin-bottom:4px;">Direct Link</span>'
            f'<a href="{magic_link}" style="color:#a1661f; text-decoration:underline;">{magic_link}</a>'
            '</div>'
            '<div style="background:#fffbeb; border:1px solid #fef3c7; border-left:4px solid #f59e0b; border-radius:6px; padding:12px 16px; font-size:13px; color:#92400e; margin-top:24px; line-height:1.6;">'
            '<strong>Notice:</strong> This link will expire in <strong>10 minutes</strong>. If you did not request this link, please ignore this email.'
            '</div>'
        ),
    )
    # Via _send, which sets validate_certs for any non-loopback relay. This path
    # used to omit it entirely while the reset path set it deliberately - and a
    # magic link is a live login credential, so it needed it at least as much.
    await _send(
        subject="Passwordless Magic Link - rjasti.com",
        recipient=email,
        plain=plain,
        html=html,
        log_event="magic_link_email",
    )


# --- Quant (ADR-035, spec Q12 / R72) ------------------------------------------------

QUANT_SUBJECT_PREFIX = "[Quant]"
QUANT_SUBJECT_MAX = 200
QUANT_PAGE_URL = "https://rjasti.com/quant.html"


def _one_header_line(text: str) -> str:
    """A subject safe to put in a header: every control character (CR and LF
    included, so nothing can start a second header) becomes a space, and runs
    of whitespace collapse to one."""
    return " ".join("".join(ch if ch.isprintable() else " " for ch in str(text)).split())


async def send_quant_alert(subject: str, lines: Sequence[str], *, recipient: str = ADMIN_EMAIL) -> bool:
    """Mails one Quant alert, or the daily P3 digest, to the owner.

    The watcher (`server/services/quant/alerts.py`) is the only caller. Its
    titles come from rows the worker wrote and may carry ticker symbols or
    anything else the worker put there, so every line is treated as untrusted
    text: HTML-escaped where it lands in the HTML part, and the subject reduced
    to one printable line. The caller passes no credential and no broker
    account data, only an alert's title, kind, counts and times, and the
    digest's figures.

    Returns True on delivery, False on any failure, which the watcher records
    by changing nothing so the next tick retries. Logged without the recipient,
    the subject or an exception's text (an SMTP error can echo the address):
    the type and the numeric SMTP code are enough to diagnose the relay.
    """
    title = _one_header_line(subject)[:QUANT_SUBJECT_MAX] or "Alert"
    full_subject = f"{QUANT_SUBJECT_PREFIX} {title}"
    body = [str(line) for line in lines]

    plain = "\n".join(body) + f"\n\nAcknowledge alerts on the Quant page's Alerts tab: {QUANT_PAGE_URL}\n"
    paragraphs = "".join(
        f'<p style="margin:0 0 12px; color:#334155; white-space:pre-wrap;">{html_escape.escape(line)}</p>'
        for line in body
    )
    html = _wrap_html(
        heading=title,
        badge="QUANT ALERT",
        preview_text=body[0] if body else title,
        body_html=(
            paragraphs
            + f'<p style="margin:24px 0 0;"><a href="{QUANT_PAGE_URL}" style="display:inline-block; background-color:#0f172a; color:#ffffff; font-size:14px; font-weight:700; text-decoration:none; padding:12px 24px; border-radius:8px;">Quant Alerts &rarr;</a></p>'
        ),
    )

    msg = EmailMessage()
    msg["Subject"] = full_subject
    msg["From"] = EMAILS_FROM_EMAIL
    msg["To"] = recipient
    msg.set_content(plain)
    msg.add_alternative(html, subtype="html")

    try:
        await aiosmtplib.send(msg, **_smtp_kwargs())
        logger.info("quant_alert_email_sent", lines=len(body))
        return True
    except Exception as e:
        code = getattr(e, "code", None)
        logger.error(
            "quant_alert_email_send_failed",
            smtp_host=SMTP_HOST,
            error=type(e).__name__,
            smtp_code=code if isinstance(code, int) else None,
        )
        return False
