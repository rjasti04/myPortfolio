"""Reading the connected mailbox and acting on what it says (R23).

`process_message` is the whole policy, applied to one parsed message:

1. Classify by rule. Not job mail - nothing is stored. A job alert from a
   DKIM-aligned sender has its job links ingested (R78, `alerts.py`); its
   body is never stored.
2. A login code, or anything that would change an application, without a
   DMARC-aligned DKIM pass is ignored outright.
3. A verification mail is kept only when it matches one of the user's portal
   accounts, or is an ATS's post-submit security code for the user's single
   `submitting` application (R67): the code is sealed into `mail_codes`
   (deleted once used or after 900 seconds) and the message row keeps neither
   subject nor excerpt.
4. Other job mail is matched to an application. Exact matches move it; fuzzy
   ones become suggestions. Unmatched job mail that is neither credential-
   class nor sensitive may go to the Bedrock fallback (uncapped; an accepted risk). Mail
   that still matches nothing is not stored.

The loops (`run_mail_sync`, and the SES inbound poller for forward-only
addresses) take their session from a factory, so tests drive them directly.
Mailboxes are read from Gmail's API, IMAP, or Microsoft Graph's delta query
(R76); each hands `process_message` the raw RFC 822 bytes, so one parser and
one authentication rule serve them all.
"""

import asyncio
import base64
import hashlib
import imaplib
import json
import re
import ssl
import uuid
from dataclasses import dataclass
from datetime import timedelta
from typing import Callable, Optional
from urllib.parse import quote, urlsplit

import httpx
import structlog
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.dependencies import has_permission
from server.auth.permissions import Permission
from server.config import settings
from server.models.hunter import (
    HunterApplication,
    HunterMailCode,
    HunterMailConnection,
    HunterMailMessage,
    HunterPortalAccount,
    HunterPosting,
    HunterProfile,
)
from server.models.user import User
from server.schemas.hunter import MailMessageOut, MailMessagesOut
from server.services.hunter import discovery, mail_classify, mail_connect, mail_rules, pipeline, postings
from server.services.hunter import portal_vendors, suggestions
from server.services.hunter import profile as profile_service
from server.services.hunter.common import as_utc, utcnow
from server.services.hunter.mail_auth import ID_OPTIONAL_PROVIDERS, organizational_domain, trusted_authserv_id
from server.services.hunter.vault_crypto import build_context, sealer_for
from server.utils.logging_config import register_secret

logger = structlog.get_logger(__name__)

# A provider answer that will never change on a retry: the message is gone (404, 410) or the request for it
# is malformed (400). Anything else - throttling, a 5xx, a 403 (Gmail's rate limit too) - raises instead, so a
# pass never moves its cursor past mail it could not read; a poison message must not stop the mailbox for good.
PERMANENT_MISS = frozenset({400, 404, 410})


def _skipped(connection, provider_id: str, status: int) -> None:
    logger.warning(
        "hunter_mail_message_skipped", user_id=str(connection.user_id), provider=connection.provider,
        status=status, message_ref=hashlib.sha256(str(provider_id).encode()).hexdigest()[:12],
    )

CODE_TTL = timedelta(seconds=900)
SUBJECT_LIMIT = 200
EXCERPT_LIMIT = 500
FETCH_LIMIT = 50
# Applications a reply can still be about.
MATCHABLE_STATUSES = (
    "ready_for_review", "awaiting_submission", "submitted", "responded", "interviewing", "offer",
)
# Who may mail a portal account's verification link or sign-in code, per
# vendor: the registry's DKIM-aligned sender domains (R96).
PORTAL_SENDER_DOMAINS = {name: vendor.sender_domains for name, vendor in portal_vendors.VENDORS.items()}


@dataclass
class ProcessResult:
    action: str
    message_class: Optional[str] = None
    application_id: Optional[object] = None


async def _candidates(db: AsyncSession, user_id) -> list[mail_rules.Candidate]:
    rows = (
        await db.execute(
            select(HunterApplication, HunterPosting)
            .join(HunterPosting, HunterPosting.id == HunterApplication.posting_id)
            .where(HunterApplication.user_id == user_id, HunterApplication.status.in_(MATCHABLE_STATUSES))
            .order_by(HunterApplication.status_changed_at.desc())
        )
    ).all()
    threads: dict = {}
    for application_id, thread in (
        await db.execute(
            select(HunterMailMessage.application_id, HunterMailMessage.thread_key).where(
                HunterMailMessage.user_id == user_id, HunterMailMessage.application_id.is_not(None)
            )
        )
    ).all():
        if thread:
            threads.setdefault(application_id, set()).add(thread)
    return [
        mail_rules.Candidate(
            application_id=application.id,
            status=application.status,
            external_id=posting.external_id,
            company=posting.company,
            company_key=posting.company_key,
            thread_keys=frozenset(threads.get(application.id, ())),
        )
        for application, posting in rows
    ]


def _names_host(host: str, text: str, links: list[str]) -> bool:
    """The mail names `host` itself - a link to it, or the host in its text
    as a whole name, not as part of a longer one. Case-insensitive."""
    host = host.lower().rstrip(".")
    for link in links:
        try:
            if (urlsplit(link).hostname or "").lower().rstrip(".") == host:
                return True
        except ValueError:
            continue
    return re.search(rf"(?<![a-z0-9.-]){re.escape(host)}(?![a-z0-9-]|\.[a-z0-9])", text) is not None


async def _portal_for(db: AsyncSession, user_id, facts: mail_rules.MailFacts) -> Optional[HunterPortalAccount]:
    accounts = (
        await db.execute(
            select(HunterPortalAccount).where(
                HunterPortalAccount.user_id == user_id, HunterPortalAccount.state != "purged"
            )
        )
    ).scalars().all()
    sender = organizational_domain(facts.from_domain)
    text = f"{facts.subject}\n{facts.body[:20_000]}".lower()
    # Email-code tenants (Oracle) whose own host the mail names.
    named: list[HunterPortalAccount] = []
    for account in accounts:
        entry = portal_vendors.VENDORS.get(account.vendor)
        vendor_domains = PORTAL_SENDER_DOMAINS.get(account.vendor, ())
        if entry is not None and entry.single_host is not None:
            # One account per user on one shared host (MyGreenhouse): its mail
            # comes from the same domains as every Greenhouse form's security
            # code (R67), so it must also name the vendor.
            if sender in vendor_domains and entry.name in text.replace(" ", ""):
                return account
            continue
        if entry is not None and entry.auth == portal_vendors.EMAIL_CODE and account.tenant_host:
            # Every Oracle tenant mails from the same organisational domain, so
            # neither the domain nor a short tenant id says which tenant a code
            # is for: the mail must name this account's full tenant host (S38).
            if facts.dkim_aligned and sender in vendor_domains and _names_host(account.tenant_host, text, facts.links):
                named.append(account)
            continue
        if account.tenant_host and organizational_domain(account.tenant_host) == sender:
            return account
        if sender in vendor_domains and account.tenant_id and account.tenant_id.lower() in text:
            return account
    if len(named) > 1:
        # Two of the user's tenants named in one mail: a code for either could
        # be typed into the other's sign-in, so it is stored for neither.
        logger.info(
            "hunter_mail_portal_code_ambiguous", user_id=str(user_id), accounts=len(named),
            message_ref=hashlib.sha256(facts.internet_message_id.encode()).hexdigest()[:12],
        )
        return None
    return named[0] if named else None


def _portal_secret(
    account: HunterPortalAccount, facts: mail_rules.MailFacts
) -> tuple[Optional[str], Optional[str]]:
    """(kind, secret) for a portal account's mail. An email-code vendor's
    sign-in code (R96, R98) is read as a labelled code first, the way a form's
    security code is, so a requisition number is not taken for it."""
    if portal_vendors.signs_in_by_mail(account.vendor):
        code = mail_rules.form_code_secret(facts)
        if code is not None:
            return "otp", code
    kind, secret, _ = mail_rules.verification_secret(facts)
    return kind, secret


def _to_tag(facts: mail_rules.MailFacts) -> Optional[str]:
    for address in facts.to_addresses:
        local = address.split("@", 1)[0]
        if "+" in local:
            return local.split("+", 1)[1][:64]
    return None


async def _store_code(db, user_id, account, facts, kind, secret, *, application_id=None) -> None:
    """Seal one code. Its owner in the seal context is the portal account, or
    for a post-submit form code (no account) the application it is for."""
    code_id = uuid.uuid4()
    received = as_utc(facts.received_at) or utcnow()
    context = build_context(
        purpose="mail", user_id=user_id, owner_id=account.id if account is not None else application_id,
        secret_id=code_id, version=1, tenant=facts.from_domain,
    )
    blob = await sealer_for("mail").seal(secret.encode("utf-8"), context)
    db.add(HunterMailCode(
        id=code_id, user_id=user_id, portal_account_id=account.id if account is not None else None,
        application_id=application_id, kind=kind, sender_domain=facts.from_domain[:255],
        received_at=received, expires_at=received + CODE_TTL, **blob.columns(),
    ))


async def _submitting(db: AsyncSession, user_id) -> list[mail_rules.Candidate]:
    """The user's applications mid-submission, which a form code can be for."""
    rows = (
        await db.execute(
            select(HunterApplication, HunterPosting)
            .join(HunterPosting, HunterPosting.id == HunterApplication.posting_id)
            .where(HunterApplication.user_id == user_id, HunterApplication.status == "submitting")
        )
    ).all()
    return [
        mail_rules.Candidate(
            application_id=application.id, status=application.status, external_id=posting.external_id,
            company=posting.company, company_key=posting.company_key or application.company_key,
            target=application.target,
        )
        for application, posting in rows
    ]


def _message_row(user_id, connection, facts, message_class, class_source, *, credential, sensitive, **extra):
    return HunterMailMessage(
        id=uuid.uuid4(),
        user_id=user_id,
        connection_id=connection.id if connection is not None else None,
        provider_message_id=(facts.provider_message_id or "")[:255] or None,
        internet_message_id=facts.internet_message_id,
        thread_key=(facts.thread_key or "")[:255] or None,
        received_at=as_utc(facts.received_at) or utcnow(),
        from_domain=facts.from_domain[:255] or None,
        from_address=facts.from_address[:320] or None,
        to_tag=_to_tag(facts),
        # A credential-class message keeps neither: the code is in mail_codes.
        subject_redacted=None if credential else mail_rules.redact(facts.subject, SUBJECT_LIMIT),
        excerpt_redacted=None if (credential or sensitive) else mail_rules.redact(facts.body, EXCERPT_LIMIT),
        message_class=message_class,
        class_source=class_source,
        sensitive_flag=bool(sensitive or credential),
        dkim_aligned=facts.dkim_aligned,
        **extra,
    )


async def _ingest_alert(db, user, connection, facts, class_source) -> ProcessResult:
    """A job alert (R78): its job links become applications through the R14
    intake (`via='job_alert'`), none queued. Only from a DKIM-aligned sender;
    the body is read in memory and never stored - the message row keeps no
    excerpt, and is written only when the alert carried a job link."""
    if not facts.dkim_aligned:
        logger.info("hunter_mail_unauthenticated_ignored", user_id=str(user.id), message_class="job_alert")
        return ProcessResult("ignored_unauthenticated", "job_alert")
    if not mail_rules.alert_sender_known(facts.from_domain):
        # Signed by its own domain is not the same as being a job board: anyone could
        # otherwise fill the user's apply list, and the daily discovery cap with it.
        logger.info("hunter_mail_alert_sender_unknown", user_id=str(user.id))
        return ProcessResult("ignored_job_alert", "job_alert")
    # Every job link with what the alert said about it (spec 2026-10-28, R5): parsed
    # only now the sender is known, and off the event loop.
    found = await asyncio.to_thread(lambda: facts.job_hints)
    if not found:
        return ProcessResult("ignored_job_alert", "job_alert")
    profile = await profile_service.get_or_create(db, user)
    if profile.job_checking_enabled is False:
        logger.info("hunter_mail_job_checking_disabled", user_id=str(user.id))
        return ProcessResult("ignored_job_checking_disabled", "job_alert")
    since = discovery.day_start(profile, utcnow())
    operator_remaining = settings.HUNTER_DISCOVERY_MAX_NEW_PER_DAY - await postings.discovered_since(
        db, user.id, since
    )
    alerts_cap = (
        10
        if profile is None or profile.jobs_per_day_alerts is None
        else profile.jobs_per_day_alerts
    )
    alerts_remaining = alerts_cap - await postings.discovered_since(
        db, user.id, since, kinds=("job_alert",)
    )
    remaining = min(operator_remaining, alerts_remaining)
    row = _message_row(user.id, connection, facts, "job_alert", class_source, credential=False, sensitive=False,
                       extracted={"links": len(found)})
    row.excerpt_redacted = None
    db.add(row)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        return ProcessResult("duplicate", "job_alert")
    created, row_id, user_id = 0, row.id, user.id
    for hint in found:
        if created >= remaining:
            logger.info("hunter_alert_daily_cap", user_id=str(user_id))
            break
        try:
            _, new = await postings.ingest_alert_link(db, user, hint.url, hint=hint, source_message_id=row_id)
        except Exception as exc:  # noqa: BLE001 - one link must not lose the rest
            await db.rollback()
            await db.refresh(user)
            if connection is not None:
                await db.refresh(connection)
            logger.warning("hunter_alert_link_failed", user_id=str(user_id), error=type(exc).__name__)
            continue
        created += int(new)
    return ProcessResult("alert_ingested", "job_alert")


async def process_message(
    db: AsyncSession, user: User, connection: Optional[HunterMailConnection], facts: mail_rules.MailFacts
) -> ProcessResult:
    already = await db.scalar(
        select(HunterMailMessage.id).where(
            HunterMailMessage.user_id == user.id, HunterMailMessage.internet_message_id == facts.internet_message_id
        )
    )
    if already is not None:
        return ProcessResult("duplicate")

    message_class, rule_id = mail_rules.classify(facts)
    class_source = "rule"
    job_mail = message_class != "not_job" or mail_rules.is_job_mail(facts)
    if not job_mail:
        return ProcessResult("ignored_not_job", message_class)
    if message_class == "job_alert":
        return await _ingest_alert(db, user, connection, facts, class_source)
    needs_auth = message_class in mail_rules.CREDENTIAL_CLASSES | mail_rules.STATE_CHANGING_CLASSES
    if needs_auth and not facts.dkim_aligned:
        logger.info("hunter_mail_unauthenticated_ignored", user_id=str(user.id), message_class=message_class)
        return ProcessResult("ignored_unauthenticated", message_class)

    sensitive = mail_rules.is_sensitive(facts)
    if message_class == "verification":
        account = await _portal_for(db, user.id, facts)
        if account is None and mail_rules.form_code_vendor(facts):
            # A post-submit form code (R67): sender DKIM-aligned (checked
            # above) and on the vendor's allowlist, for exactly one application.
            application_id = mail_rules.form_code_target(facts, await _submitting(db, user.id))
            secret = mail_rules.form_code_secret(facts) if application_id is not None else None
            if secret is None:
                return ProcessResult("ignored_unmatched", message_class)
            await _store_code(db, user.id, None, facts, "otp", secret, application_id=application_id)
            db.add(_message_row(user.id, connection, facts, message_class, class_source, credential=True,
                                sensitive=sensitive, application_id=application_id))
            await db.commit()
            return ProcessResult("code_stored", message_class, application_id)
        kind, secret = _portal_secret(account, facts) if account is not None else (None, None)
        if account is None or secret is None:
            return ProcessResult("ignored_unmatched", message_class)
        await _store_code(db, user.id, account, facts, kind, secret)
        db.add(_message_row(user.id, connection, facts, message_class, class_source, credential=True,
                            sensitive=sensitive, portal_account_id=account.id))
        await db.commit()
        return ProcessResult("code_stored", message_class)

    candidates = await _candidates(db, user.id)
    found = mail_rules.match(facts, candidates)
    extracted = {"rule_id": rule_id}
    if found is None and not sensitive and connection is not None:
        profile = await profile_service.get_or_create(db, user)
        verdict = await mail_classify.classify_with_model(db, profile, connection, facts)
        await db.commit()
        if verdict:
            message_class, class_source = verdict["class"], "llm"
            extracted["llm_company"] = (verdict.get("company") or "")[:200] or None
            if message_class in ("not_job", "job_alert", "verification"):
                return ProcessResult("ignored_not_job", message_class)
            company = (verdict.get("company") or "").lower()
            if company:
                found = next(
                    (
                        mail_rules.Match(c.application_id, False, "llm_company", float(verdict.get("confidence") or 0.5))
                        for c in candidates
                        if c.company and (company in c.company.lower() or c.company.lower() in company)
                    ),
                    None,
                )
    if found is None:
        return ProcessResult("ignored_unmatched", message_class)

    application = await db.get(HunterApplication, found.application_id)
    row = _message_row(
        user.id, connection, facts, message_class, class_source, credential=False, sensitive=sensitive,
        application_id=application.id, confidence=round(found.confidence, 2), extracted=extracted,
    )
    db.add(row)
    try:
        await db.flush()
    except IntegrityError:
        await db.rollback()
        return ProcessResult("duplicate", message_class)

    target = mail_rules.STATUS_FOR_CLASS.get(message_class)
    if message_class == "application_received" and application.status == "awaiting_submission":
        target = "submitted"
    action = "stored"
    if target and target != application.status:
        exact_and_rule = (
            found.exact and class_source == "rule" and target != "submitted"
            and mail_rules.plausible_status_sender(
                facts, application.company_key, settings.HUNTER_INBOUND_MAIL_DOMAIN or "", application.apply_url
            )
        )
        if exact_and_rule and pipeline.can_transition(application.status, target):
            await pipeline.transition(
                db, application, target, actor="mail", reason_code=found.rule_id,
                details={"mail_message_id": row.id, "rule_id": rule_id},
                values={f"{target}_at": utcnow()} if target in pipeline.OUTCOMES else None,
            )
            action = "transitioned"
        elif target == "submitted" or pipeline.can_transition(application.status, target):
            await suggestions.create(
                db, application, source="mail", to_state=target, source_ref=str(row.id),
                confidence=found.confidence, rule_id=found.rule_id,
            )
            action = "suggested"
    await db.commit()
    return ProcessResult(action, message_class, application.id)


# --- fetching -----------------------------------------------------------------------------

GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me"


async def _gmail_messages(
    db: AsyncSession, connection: HunterMailConnection
) -> tuple[list[tuple[bytes, str, str]], Optional[dict]]:
    refresh = await mail_connect.current_secret(db, connection)
    if not refresh:
        raise RuntimeError("no_refresh_token")
    async with mail_connect._client() as client:
        token = await client.post(
            mail_connect.GOOGLE_TOKEN_URL,
            data={
                "client_id": settings.GOOGLE_OAUTH_CLIENT_ID,
                "client_secret": settings.GOOGLE_OAUTH_CLIENT_SECRET,
                "refresh_token": refresh,
                "grant_type": "refresh_token",
            },
        )
        if token.status_code != 200:
            raise RuntimeError("grant_revoked" if token.status_code in (400, 401) else "token_refresh_failed")
        headers = {"Authorization": f"Bearer {token.json()['access_token']}"}
        cursor = connection.sync_cursor or {}
        after = int(cursor.get("gmail_after") or (as_utc(connection.backfill_from) or utcnow()).timestamp())
        listing = await client.get(
            f"{GMAIL_API}/messages", params={"q": f"after:{after}", "maxResults": FETCH_LIMIT}, headers=headers
        )
        listing.raise_for_status()
        found = []
        newest = after
        for item in listing.json().get("messages", []):
            detail = await client.get(f"{GMAIL_API}/messages/{item['id']}", params={"format": "raw"}, headers=headers)
            if detail.status_code in PERMANENT_MISS:
                _skipped(connection, item["id"], detail.status_code)
                continue  # deleted since it was listed, or never fetchable
            if detail.status_code != 200:
                # Not "no mail": a pass that skips it would move the cursor past it for good.
                raise RuntimeError("gmail_fetch_failed")
            payload = detail.json()
            raw = base64.urlsafe_b64decode(payload["raw"] + "=" * (-len(payload["raw"]) % 4))
            found.append((raw, payload.get("id"), payload.get("threadId")))
            newest = max(newest, int(payload.get("internalDate", 0)) // 1000)
    return found, {**cursor, "gmail_after": newest}


GRAPH_API = "https://graph.microsoft.com/v1.0"
GRAPH_HOST = "graph.microsoft.com"
GRAPH_DELTA = f"{GRAPH_API}/me/mailFolders/inbox/messages/delta"
# A delta round that pages on without end (or a misbehaving server) stops here.
GRAPH_MAX_PAGES = 20


def _graph_link(link) -> str:
    """A nextLink or deltaLink, only if it points back at Graph itself: the
    cursor is replayed with the user's bearer token, so a link to any other
    host would hand that token away."""
    parts = urlsplit(link) if isinstance(link, str) else None
    if (
        parts is None or parts.scheme != "https" or parts.hostname != GRAPH_HOST or parts.port is not None
        or parts.username is not None or parts.password is not None
    ):
        raise RuntimeError("graph_link_refused")
    return link


async def _graph_access_token(client: httpx.AsyncClient, db: AsyncSession, connection: HunterMailConnection) -> str:
    """Redeem the sealed refresh token. Microsoft rotates it on use, so the new
    one replaces the sealed copy (committed with the rest of the pass)."""
    refresh = await mail_connect.current_secret(db, connection)
    if not refresh:
        raise RuntimeError("no_refresh_token")
    response = await client.post(
        mail_connect.microsoft_url("token"),
        data={
            "client_id": settings.MICROSOFT_OAUTH_CLIENT_ID,
            "client_secret": settings.MICROSOFT_OAUTH_CLIENT_SECRET,
            "refresh_token": refresh,
            "grant_type": "refresh_token",
            "scope": mail_connect.MICROSOFT_SCOPE,
        },
    )
    try:
        payload = response.json()
    except ValueError:
        payload = None
    payload = payload if isinstance(payload, dict) else {}
    if response.status_code != 200:
        # invalid_grant: the user revoked consent, changed password, or the
        # token expired; interaction_required: consent must be given again.
        revoked = payload.get("error") in ("invalid_grant", "interaction_required")
        raise RuntimeError("token_revoked" if revoked else "token_refresh_failed")
    access = payload.get("access_token")
    if not isinstance(access, str) or not access:
        raise RuntimeError("token_refresh_failed")
    register_secret(access)
    rotated = payload.get("refresh_token")
    if isinstance(rotated, str) and rotated and rotated != refresh:
        await mail_connect.replace_secret(db, connection, "refresh_token", rotated)
    return access


async def _graph_messages(
    db: AsyncSession, connection: HunterMailConnection
) -> tuple[list[tuple[bytes, str, str]], Optional[dict]]:
    """New inbox mail through Graph's delta query (R76), and the cursor to store once all of it has been
    processed (None: keep the one the connection has). The cursor is the caller's to apply: advancing it
    before the batch is processed would drop the rest of the batch if one message failed.

    The cursor keeps the round's `deltaLink` (`graph_delta`), or - when a pass
    stopped at `FETCH_LIMIT` part-way through a round - its `nextLink`
    (`graph_next`). With neither, the first sync starts a round filtered to
    `backfill_from`. Each message is read as raw MIME (`/$value`), headers
    intact, so it goes through the same parser and DKIM rule as Gmail's.
    """
    cursor = connection.sync_cursor or {}
    async with mail_connect._client() as client:
        headers = {
            "Authorization": f"Bearer {await _graph_access_token(client, db, connection)}",
            "Prefer": f"odata.maxpagesize={FETCH_LIMIT}",
        }
        refreshed = False

        async def get(url: str, params: Optional[dict] = None) -> httpx.Response:
            nonlocal refreshed
            response = await client.get(url, params=params, headers=headers)
            if response.status_code == 401 and not refreshed:
                refreshed = True
                headers["Authorization"] = f"Bearer {await _graph_access_token(client, db, connection)}"
                response = await client.get(url, params=params, headers=headers)
            if response.status_code == 401:
                raise RuntimeError("token_revoked")
            return response

        link = cursor.get("graph_next") or cursor.get("graph_delta")
        if link:
            url, params = _graph_link(link), None
        else:
            since = (as_utc(connection.backfill_from) or utcnow() - timedelta(days=7)).strftime("%Y-%m-%dT%H:%M:%SZ")
            url = GRAPH_DELTA
            params = {"$select": "id,conversationId,receivedDateTime", "$filter": f"receivedDateTime ge {since}"}
        ids: list[tuple[str, Optional[str]]] = []
        next_link = delta_link = None
        for _ in range(GRAPH_MAX_PAGES):
            page = await get(url, params)
            page.raise_for_status()
            body = page.json()
            for item in body.get("value") or []:
                if isinstance(item, dict) and "@removed" not in item and isinstance(item.get("id"), str):
                    ids.append((item["id"], item.get("conversationId")))
            delta_link = body.get("@odata.deltaLink")
            next_link = body.get("@odata.nextLink")
            if delta_link:
                delta_link, next_link = _graph_link(delta_link), None
                break
            if not next_link:
                break
            url, params = _graph_link(next_link), None
            if len(ids) >= FETCH_LIMIT:
                break
        found = []
        for message_id, conversation in ids:
            raw = await get(f"{GRAPH_API}/me/messages/{quote(message_id, safe='')}/$value")
            if raw.status_code in PERMANENT_MISS:
                _skipped(connection, message_id, raw.status_code)
                continue  # deleted since the delta listed it, or never fetchable
            if raw.status_code != 200:
                # Throttling or a 5xx is not "no mail": the cursor must not move past the message.
                raise RuntimeError("graph_fetch_failed")
            if raw.content:
                found.append((raw.content, message_id, conversation))
    if delta_link:
        return found, {"graph_delta": delta_link}
    if next_link:
        return found, {**cursor, "graph_next": next_link}
    return found, None


def _imap_messages(host, port, username, password, last_uid: int, since) -> list[tuple[int, bytes]]:
    connection = imaplib.IMAP4_SSL(host, port, ssl_context=ssl.create_default_context(),
                                   timeout=mail_connect.IMAP_TIMEOUT_SECONDS)
    try:
        connection.login(username, password)
        connection.select("INBOX", readonly=True)
        if last_uid:
            kind, data = connection.uid("SEARCH", None, f"UID {last_uid + 1}:*")
        else:
            kind, data = connection.uid("SEARCH", None, "SINCE", since.strftime("%d-%b-%Y"))
        uids = sorted(int(uid) for uid in (data[0] or b"").split() if int(uid) > last_uid)[:FETCH_LIMIT]
        messages = []
        for uid in uids:
            kind, parts = connection.uid("FETCH", str(uid), "(BODY.PEEK[])")
            raw = next((part[1] for part in parts or [] if isinstance(part, tuple)), None)
            if kind == "OK" and raw:
                messages.append((uid, raw))
        return messages
    finally:
        try:
            connection.logout()
        except Exception:  # noqa: BLE001
            pass


async def sync_connection(db: AsyncSession, connection: HunterMailConnection, user: User) -> int:
    """Fetch and process new mail for one connection. Returns messages seen."""
    trusted = trusted_authserv_id(connection.provider, connection.imap_host, settings.HUNTER_MAIL_AUTHSERV_IDS)
    processed = 0
    if connection.provider in ("gmail_oauth", "ms_graph_oauth"):
        reader = _gmail_messages if connection.provider == "gmail_oauth" else _graph_messages
        messages, next_cursor = await reader(db, connection)
        for raw, provider_id, thread in messages:
            facts = mail_rules.parse(
                raw, trusted_authserv_id=trusted, provider_message_id=provider_id, thread_key=thread,
                authserv_id_optional=connection.provider in ID_OPTIONAL_PROVIDERS,
            )
            await process_message(db, user, connection, facts)
            processed += 1
        # Only now: a failure above leaves the cursor where it was, and `process_message` is idempotent
        # (dedup on the internet message id), so the next pass re-reads the batch safely.
        if next_cursor is not None:
            connection.sync_cursor = next_cursor
    elif connection.provider == "imap_app_password":
        password = await mail_connect.current_secret(db, connection)
        cursor = connection.sync_cursor or {}
        since = as_utc(connection.backfill_from) or utcnow() - timedelta(days=7)
        messages = await asyncio.to_thread(
            _imap_messages, connection.imap_host, connection.imap_port or mail_connect.IMAP_PORT,
            connection.address, password, int(cursor.get("imap_last_uid") or 0), since,
        )
        for uid, raw in messages:
            facts = mail_rules.parse(raw, trusted_authserv_id=trusted, provider_message_id=f"imap:{uid}")
            await process_message(db, user, connection, facts)
            cursor = {**(connection.sync_cursor or {}), "imap_last_uid": uid}
            connection.sync_cursor = cursor
            processed += 1
    now = utcnow()
    connection.last_sync_at = now
    connection.last_success_at = now
    connection.last_error_code = None
    await db.commit()
    return processed


async def sync_all(db: AsyncSession) -> int:
    """Every active, polled mailbox whose owner still holds Hunter and is not paused."""
    rows = (
        await db.execute(
            select(HunterMailConnection, User, HunterProfile)
            .join(User, User.id == HunterMailConnection.user_id)
            .outerjoin(HunterProfile, HunterProfile.user_id == HunterMailConnection.user_id)
            .where(
                HunterMailConnection.state == "active",
                HunterMailConnection.provider.in_(("gmail_oauth", "imap_app_password", "ms_graph_oauth")),
                User.is_active.is_(True),
                User.deleted_at.is_(None),
            )
        )
    ).all()
    # Ids only: one mailbox's rollback expires every loaded row, and an expired
    # attribute cannot be lazy-loaded on an async session, so each pass reloads.
    due = [
        (connection.id, user.id) for connection, user, profile in rows
        if has_permission(user, Permission.HUNTER) and (profile is None or profile.paused_at is None)
    ]
    total = 0
    for connection_id, user_id in due:
        connection = await db.get(HunterMailConnection, connection_id)
        user = await db.get(User, user_id)
        if connection is None or user is None:
            continue
        try:
            total += await sync_connection(db, connection, user)
        except Exception as exc:  # noqa: BLE001 - one mailbox must not stop the others
            await db.rollback()
            connection = await db.get(HunterMailConnection, connection_id)
            if connection is not None:
                named = ("grant_revoked", "no_refresh_token", "token_revoked", "graph_link_refused")
                code = str(exc) if str(exc) in named else type(exc).__name__
                connection.last_error_code = code[:48]
                connection.last_sync_at = utcnow()
                # A revoked grant needs the user to reconnect. The spec's
                # `failed` is not a connection state; `error` is the one the
                # CHECK constraint and the UI ("Needs reconnecting") know.
                if code in ("grant_revoked", "token_revoked"):
                    connection.state = "error"
                await db.commit()
            logger.warning("hunter_mail_sync_failed", user_id=str(user_id), error=type(exc).__name__)
    return total


def _inbound_clients():
    """The SQS and S3 clients for forward-only mail. Building a boto3 client
    loads its service model and resolves credentials synchronously, so the
    caller runs this in a thread rather than on the event loop."""
    import boto3

    return (
        boto3.client("sqs", region_name=settings.AWS_REGION),
        boto3.client("s3", region_name=settings.AWS_REGION),
    )


async def poll_inbound(session_factory: Callable) -> int:
    """Forward-only mail: SES stores each message in S3 and notifies SQS. The
    raw object is deleted once read, whatever it matched."""
    queue = settings.HUNTER_INBOUND_SQS_QUEUE_URL
    if not queue:
        return 0
    sqs, s3 = await asyncio.to_thread(_inbound_clients)
    received = await asyncio.to_thread(sqs.receive_message, QueueUrl=queue, MaxNumberOfMessages=10, WaitTimeSeconds=1)
    handled = 0
    for envelope in received.get("Messages", []):
        try:
            body = json.loads(envelope["Body"])
            notification = json.loads(body["Message"]) if "Message" in body else body
            receipt = notification.get("receipt") or {}
            action = receipt.get("action") or {}
            bucket, key = action.get("bucketName"), action.get("objectKey")
            if bucket and key:
                obj = await asyncio.to_thread(s3.get_object, Bucket=bucket, Key=key)
                raw = await asyncio.to_thread(obj["Body"].read)
                async with session_factory() as db:
                    for recipient in receipt.get("recipients") or []:
                        # The same owners `sync_all` polls for: active, not
                        # deleted, still holding Hunter and not paused - so a lifecycle
                        # hook that failed cannot leave an alias working.
                        row = (
                            await db.execute(
                                select(HunterMailConnection, User, HunterProfile)
                                .join(User, User.id == HunterMailConnection.user_id)
                                .outerjoin(HunterProfile, HunterProfile.user_id == HunterMailConnection.user_id)
                                .where(
                                    HunterMailConnection.inbound_address == recipient.lower(),
                                    HunterMailConnection.state == "active",
                                    User.is_active.is_(True),
                                    User.deleted_at.is_(None),
                                )
                            )
                        ).first()
                        if row is None or not has_permission(row[1], Permission.HUNTER):
                            continue
                        if row[2] is not None and row[2].paused_at is not None:
                            continue
                        facts = mail_rules.parse(
                            raw,
                            trusted_authserv_id=trusted_authserv_id(
                                "forward_inbound", None, settings.HUNTER_MAIL_AUTHSERV_IDS
                            ),
                        )
                        await process_message(db, row[1], row[0], facts)
                await asyncio.to_thread(s3.delete_object, Bucket=bucket, Key=key)
            handled += 1
        except Exception as exc:  # noqa: BLE001 - a bad notification must not stop the queue
            logger.warning("hunter_inbound_message_failed", error=type(exc).__name__)
        await asyncio.to_thread(sqs.delete_message, QueueUrl=queue, ReceiptHandle=envelope["ReceiptHandle"])
    return handled


async def run_mail_sync(session_factory: Optional[Callable] = None) -> None:
    """Started from the lifespan; skipped under TESTING."""
    from server.db.database import AsyncSessionLocal

    factory = session_factory or AsyncSessionLocal
    while True:
        try:
            async with factory() as db:
                await sync_all(db)
            await poll_inbound(factory)
            from server.services.hunter import enrichment as enrichment_service

            await enrichment_service.auto_enrich_sweep(factory)
        except Exception as exc:  # noqa: BLE001 - one bad pass must not end the loop
            logger.error("hunter_mail_sync_pass_failed", error=type(exc).__name__)
        await asyncio.sleep(settings.HUNTER_MAIL_SYNC_INTERVAL_SECONDS)


async def list_messages(db: AsyncSession, user: User) -> MailMessagesOut:
    rows = (
        await db.execute(
            select(HunterMailMessage)
            .where(HunterMailMessage.user_id == user.id)
            .order_by(HunterMailMessage.received_at.desc(), HunterMailMessage.id)
            .limit(200)
        )
    ).scalars().all()
    return MailMessagesOut(items=[
        MailMessageOut(
            id=row.id, received_at=row.received_at, from_domain=row.from_domain,
            subject_redacted=row.subject_redacted, message_class=row.message_class, class_source=row.class_source,
            confidence=row.confidence, application_id=row.application_id, dkim_aligned=row.dkim_aligned,
            excerpt_redacted=row.excerpt_redacted,
        )
        for row in rows
    ])

