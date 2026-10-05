"""Reading the connected mailbox and acting on what it says (R23).

`process_message` is the whole policy, applied to one parsed message:

1. Classify by rule. Not job mail - nothing is stored. A job alert - nothing
   in Phase 1 (discovery from alerts is Phase 2).
2. A login code, or anything that would change an application, without a
   DMARC-aligned DKIM pass is ignored outright.
3. A verification mail is kept only when it matches one of the user's portal
   accounts: the code is sealed into `mail_codes` (deleted once used or after
   900 seconds) and the message row keeps neither subject nor excerpt.
4. Other job mail is matched to an application. Exact matches move it; fuzzy
   ones become suggestions. Unmatched job mail that is neither credential-
   class nor sensitive may go to the Bedrock fallback, capped per day. Mail
   that still matches nothing is not stored.

The loops (`run_mail_sync`, and the SES inbound poller for forward-only
addresses) take their session from a factory, so tests drive them directly.
"""

import asyncio
import base64
import imaplib
import json
import ssl
import uuid
from dataclasses import dataclass
from datetime import timedelta
from typing import Callable, Optional

import structlog
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.dependencies import resolve_role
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
from server.services.hunter import mail_classify, mail_connect, mail_rules, pipeline, suggestions
from server.services.hunter import profile as profile_service
from server.services.hunter.common import as_utc, utcnow
from server.services.hunter.mail_auth import organizational_domain, trusted_authserv_id
from server.services.hunter.vault_crypto import build_context, sealer_for

logger = structlog.get_logger(__name__)

CODE_TTL = timedelta(seconds=900)
SUBJECT_LIMIT = 200
EXCERPT_LIMIT = 500
FETCH_LIMIT = 50
# Applications a reply can still be about.
MATCHABLE_STATUSES = (
    "ready_for_review", "awaiting_submission", "submitted", "responded", "interviewing", "offer",
)
PORTAL_SENDER_DOMAINS = {"workday": ("myworkday.com", "workday.com", "myworkdayjobs.com")}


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
    for account in accounts:
        if account.tenant_host and organizational_domain(account.tenant_host) == sender:
            return account
        vendor_domains = PORTAL_SENDER_DOMAINS.get(account.vendor, ())
        if sender in vendor_domains and account.tenant_id and account.tenant_id.lower() in text:
            return account
    return None


def _to_tag(facts: mail_rules.MailFacts) -> Optional[str]:
    for address in facts.to_addresses:
        local = address.split("@", 1)[0]
        if "+" in local:
            return local.split("+", 1)[1][:64]
    return None


async def _store_code(db, user_id, account, facts, kind, secret) -> None:
    code_id = uuid.uuid4()
    received = as_utc(facts.received_at) or utcnow()
    context = build_context(
        purpose="mail", user_id=user_id, owner_id=account.id, secret_id=code_id, version=1, tenant=facts.from_domain,
    )
    blob = await sealer_for("mail").seal(secret.encode("utf-8"), context)
    db.add(HunterMailCode(
        id=code_id, user_id=user_id, portal_account_id=account.id, kind=kind, sender_domain=facts.from_domain[:255],
        received_at=received, expires_at=received + CODE_TTL, **blob.columns(),
    ))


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
        return ProcessResult("ignored_job_alert", message_class)
    needs_auth = message_class in mail_rules.CREDENTIAL_CLASSES | mail_rules.STATE_CHANGING_CLASSES
    if needs_auth and not facts.dkim_aligned:
        logger.info("hunter_mail_unauthenticated_ignored", user_id=str(user.id), message_class=message_class)
        return ProcessResult("ignored_unauthenticated", message_class)

    sensitive = mail_rules.is_sensitive(facts)
    if message_class == "verification":
        account = await _portal_for(db, user.id, facts)
        kind, secret, link_host = mail_rules.verification_secret(facts)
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
        exact_and_rule = found.exact and class_source == "rule" and target != "submitted"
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


async def _gmail_messages(db: AsyncSession, connection: HunterMailConnection) -> list[tuple[bytes, str, str]]:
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
            if detail.status_code != 200:
                continue
            payload = detail.json()
            raw = base64.urlsafe_b64decode(payload["raw"] + "=" * (-len(payload["raw"]) % 4))
            found.append((raw, payload.get("id"), payload.get("threadId")))
            newest = max(newest, int(payload.get("internalDate", 0)) // 1000)
    connection.sync_cursor = {**cursor, "gmail_after": newest}
    return found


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
    if connection.provider == "gmail_oauth":
        for raw, provider_id, thread in await _gmail_messages(db, connection):
            facts = mail_rules.parse(raw, trusted_authserv_id=trusted, provider_message_id=provider_id, thread_key=thread)
            await process_message(db, user, connection, facts)
            processed += 1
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
    """Every active, polled mailbox whose owner is still staff and not paused."""
    rows = (
        await db.execute(
            select(HunterMailConnection, User, HunterProfile)
            .join(User, User.id == HunterMailConnection.user_id)
            .outerjoin(HunterProfile, HunterProfile.user_id == HunterMailConnection.user_id)
            .where(
                HunterMailConnection.state == "active",
                HunterMailConnection.provider.in_(("gmail_oauth", "imap_app_password")),
                User.is_active.is_(True),
                User.deleted_at.is_(None),
            )
        )
    ).all()
    total = 0
    for connection, user, profile in rows:
        if resolve_role(user) not in ("admin", "superuser") or (profile is not None and profile.paused_at is not None):
            continue
        try:
            total += await sync_connection(db, connection, user)
        except Exception as exc:  # noqa: BLE001 - one mailbox must not stop the others
            await db.rollback()
            connection = await db.get(HunterMailConnection, connection.id)
            if connection is not None:
                code = str(exc) if str(exc) in ("grant_revoked", "no_refresh_token") else type(exc).__name__
                connection.last_error_code = code[:48]
                connection.last_sync_at = utcnow()
                if code == "grant_revoked":
                    connection.state = "error"
                await db.commit()
            logger.warning("hunter_mail_sync_failed", user_id=str(user.id), error=type(exc).__name__)
    return total


async def poll_inbound(session_factory: Callable) -> int:
    """Forward-only mail: SES stores each message in S3 and notifies SQS. The
    raw object is deleted once read, whatever it matched."""
    queue = settings.HUNTER_INBOUND_SQS_QUEUE_URL
    if not queue:
        return 0
    import boto3

    sqs = boto3.client("sqs", region_name=settings.AWS_REGION)
    s3 = boto3.client("s3", region_name=settings.AWS_REGION)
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
                        # deleted, still staff and not paused - so a lifecycle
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
                        if row is None or resolve_role(row[1]) not in ("admin", "superuser"):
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

