"""Hunter Mail Ingest and Classification Service (R23).

Handles:
- Rule-based classification with Bedrock fallback (<= HUNTER_MAIL_LLM_DAILY_LIMIT).
- DMARC-aligned DKIM validation for state-changing/credential mail.
- Exact match vs Fuzzy match handling (direct CAS transition vs StatusSuggestion).
- Non-matching mail exclusion (stores nothing).
- Credential protection (null subject & excerpt for verification class, sealed MailCode).
"""
from datetime import datetime, timedelta, timezone
from typing import Dict, Optional, Tuple
import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from server.config.settings import HUNTER_MAIL_KMS_KEY_ID, HUNTER_MAIL_LLM_DAILY_LIMIT
from server.models.hunter.application import Application
from server.models.hunter.mail import MailCode, MailMessage
from server.models.hunter.posting import Posting
from server.models.hunter.suggestion import StatusSuggestion
from server.services.hunter.mail_rules import classify_mail_by_rules
from server.services.hunter.pipeline import transition_application
from server.services.hunter.vault_crypto import build_encryption_context, get_sealer

STATE_CHANGING_CLASSES = {
    "verification",
    "application_received",
    "rejection",
    "interview_invite",
    "assessment_invite",
    "offer",
}

# In-memory daily counter for Bedrock mail classification fallback
_mail_llm_daily_counts: Dict[str, int] = {}


def _get_daily_llm_count(today_str: str) -> int:
    return _mail_llm_daily_counts.get(today_str, 0)


def _increment_daily_llm_count(today_str: str) -> None:
    _mail_llm_daily_counts[today_str] = _mail_llm_daily_counts.get(today_str, 0) + 1


def _domain_from_email(email_str: str) -> str:
    if "@" in email_str:
        return email_str.split("@")[-1].lower().strip()
    return ""


async def _match_application(
    session: AsyncSession,
    user_id: uuid.UUID,
    extracted_req_id: Optional[str],
    to_tag: Optional[str],
    thread_key: Optional[str],
    from_domain: str,
    subject: str,
    body: str,
) -> Tuple[Optional[Application], str]:
    """Finds matching user application. Returns (application, match_type) where match_type is 'exact' or 'fuzzy'."""
    # 1. Exact Match: by requisition_id / portal_job_ref
    if extracted_req_id:
        # Check portal_job_ref on Application
        app_stmt = select(Application).where(
            Application.user_id == user_id,
            Application.portal_job_ref == extracted_req_id,
        )
        res = await session.execute(app_stmt)
        app = res.scalar_one_or_none()
        if app:
            return app, "exact"

        # Check external_id on Posting
        post_stmt = (
            select(Application)
            .join(Posting, Posting.id == Application.posting_id)
            .where(
                Application.user_id == user_id,
                Posting.external_id == extracted_req_id,
            )
        )
        res = await session.execute(post_stmt)
        app = res.scalar_one_or_none()
        if app:
            return app, "exact"

    # 2. Exact Match: by thread_key from prior messages
    if thread_key:
        msg_stmt = (
            select(MailMessage.application_id)
            .where(
                MailMessage.user_id == user_id,
                MailMessage.thread_key == thread_key,
                MailMessage.application_id.isnot(None),
            )
            .limit(1)
        )
        res = await session.execute(msg_stmt)
        app_id = res.scalar_one_or_none()
        if app_id:
            app = await session.get(Application, app_id)
            if app:
                return app, "exact"

    # 3. Exact Match: by to_tag (e.g. tag is hex prefix of application id or posting id)
    if to_tag:
        tag_lower = to_tag.lower().strip()
        app_stmt = select(Application).where(Application.user_id == user_id)
        res = await session.execute(app_stmt)
        apps = res.scalars().all()
        for a in apps:
            if tag_lower in a.id.hex.lower():
                return a, "exact"

    # 4. Fuzzy Match: by company name matching from_domain or subject/body
    apps_stmt = (
        select(Application, Posting)
        .join(Posting, Posting.id == Application.posting_id)
        .where(
            Application.user_id == user_id,
            Application.status.in_(["submitted", "responded", "interviewing", "ready_for_review", "scheduled"]),
        )
    )
    res = await session.execute(apps_stmt)
    pairs = res.all()

    comb_text = f"{subject}\n{body}".lower()
    for app, posting in pairs:
        co = (posting.company or "").lower().strip()
        if not co or len(co) < 3:
            continue

        # If domain contains company name or text strongly mentions company name
        co_normalized = "".join(c for c in co if c.isalnum())
        domain_normalized = "".join(c for c in from_domain if c.isalnum())

        if co_normalized in domain_normalized or (co in comb_text and (posting.title or "").lower() in comb_text):
            return app, "fuzzy"

    return None, "none"


async def process_inbound_mail(
    session: AsyncSession,
    user_id: uuid.UUID,
    connection_id: uuid.UUID,
    internet_message_id: str,
    provider_message_id: str,
    from_address: str,
    subject: str,
    body: str,
    received_at: datetime,
    *,
    thread_key: Optional[str] = None,
    to_tag: Optional[str] = None,
    dkim_aligned: bool = False,
    use_bedrock_fallback: bool = True,
) -> Optional[MailMessage]:
    """Ingests, classifies, and processes an inbound email message per R23.

    Returns the created MailMessage, or None if the message is ignored or stores nothing.
    """
    # 0. Check deduplication by (user_id, internet_message_id)
    dup_stmt = select(MailMessage.id).where(
        MailMessage.user_id == user_id,
        MailMessage.internet_message_id == internet_message_id,
    )
    res = await session.execute(dup_stmt)
    if res.scalar_one_or_none():
        return None

    from_domain = _domain_from_email(from_address)

    # 1. Deterministic Rule Classification
    rule_res = classify_mail_by_rules(subject=subject, body=body, from_address=from_address)
    mail_class = rule_res.mail_class
    confidence = rule_res.confidence
    is_sensitive = rule_res.is_sensitive
    extracted = rule_res.extracted
    target_status = rule_res.target_status
    class_source = "rules"

    # 2. Bedrock fallback if unmatched / not_job, but might be job mail
    if mail_class == "not_job" and use_bedrock_fallback and not is_sensitive:
        today_str = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        daily_count = _get_daily_llm_count(today_str)
        if daily_count < HUNTER_MAIL_LLM_DAILY_LIMIT:
            # Check for candidate keywords before burning LLM call
            comb_lower = f"{subject}\n{body}".lower()
            job_keywords = ["application", "interview", "offer", "candidate", "position", "role", "hiring"]
            if any(kw in comb_lower for kw in job_keywords):
                try:
                    from server.services.bedrock_service import converse_json
                    prompt = (
                        f"Classify this email into one of: application_received, rejection, interview_invite, "
                        f"assessment_invite, offer, recruiter_human_reply, job_alert, not_job.\n"
                        f"Subject: {subject}\n"
                        f"Body: {body[:1000]}\n"
                        f"Return JSON: {{\"class\": \"<class>\", \"confidence\": <float 0-1>}}"
                    )
                    llm_res = await converse_json(prompt=prompt)
                    if llm_res and "class" in llm_res:
                        mail_class = llm_res["class"]
                        confidence = float(llm_res.get("confidence", 0.8))
                        class_source = "bedrock"
                        _increment_daily_llm_count(today_str)
                        if mail_class == "interview_invite":
                            target_status = "interviewing"
                        elif mail_class == "offer":
                            target_status = "offer"
                        elif mail_class == "rejection":
                            target_status = "rejected"
                        elif mail_class in ("application_received", "assessment_invite"):
                            target_status = "responded"
                except Exception:
                    pass

    # 3. DKIM / DMARC check for state-changing or credential mail (R23)
    # "Credential-class or state-changing mail without a DMARC-aligned DKIM pass for the sender domain is ignored."
    if mail_class in STATE_CHANGING_CLASSES and not dkim_aligned:
        return None

    # 4. Match against user's applications
    req_id = extracted.get("requisition_id")
    app, match_type = await _match_application(
        session=session,
        user_id=user_id,
        extracted_req_id=req_id,
        to_tag=to_tag,
        thread_key=thread_key,
        from_domain=from_domain,
        subject=subject,
        body=body,
    )

    # 5. Handle Non-matching mail
    # "• Non-matching mail stores nothing."
    if not app and mail_class != "verification":
        return None

    # 6. Apply state transition or create StatusSuggestion
    if app and target_status:
        if match_type == "exact":
            # Direct CAS transition
            try:
                await transition_application(
                    session=session,
                    application_id=app.id,
                    user_id=user_id,
                    from_status=app.status,
                    to_status=target_status,
                    expected_version=app.version,
                    actor="mail_rule",
                    actor_ref=internet_message_id,
                    reason_code=f"mail_{mail_class}",
                    details={"source": "mail", "message_id": internet_message_id},
                )
            except Exception:
                # If transition invalid for current state, fallback to suggestion
                sugg = StatusSuggestion(
                    id=uuid.uuid4(),
                    user_id=user_id,
                    application_id=app.id,
                    source="mail",
                    source_ref=internet_message_id,
                    from_state=app.status,
                    to_state=target_status,
                    confidence=confidence,
                    rule_id=f"exact_{mail_class}",
                    status="pending",
                )
                session.add(sugg)
        elif match_type == "fuzzy":
            # Fuzzy match: creates status_suggestion only
            sugg = StatusSuggestion(
                id=uuid.uuid4(),
                user_id=user_id,
                application_id=app.id,
                source="mail",
                source_ref=internet_message_id,
                from_state=app.status,
                to_state=target_status,
                confidence=confidence,
                rule_id=f"fuzzy_{mail_class}",
                status="pending",
            )
            session.add(sugg)

    # 7. Verification Code / Link Storage (R23, R24)
    # Store MailCode sealed under mail KMS key
    if mail_class == "verification" and ("code" in extracted or "verification_link" in extracted):
        raw_code = extracted.get("code") or extracted.get("verification_link", "")
        sealer = get_sealer()
        code_id = uuid.uuid4()
        ctx = build_encryption_context(
            app="hunter",
            purpose="mail_code",
            user_id=str(user_id),
            owner_id=str(code_id),
            secret_id="mail_code",
            version=1,
            tenant_hash="local",
        )
        sealed = sealer.seal(
            plaintext=raw_code.encode("utf-8"),
            context=ctx,
            kms_key_id=HUNTER_MAIL_KMS_KEY_ID or None,
        )
        mail_code = MailCode(
            id=code_id,
            user_id=user_id,
            application_id=app.id if app else None,
            kind="verification_code" if "code" in extracted else "verification_link",
            sender_domain=from_domain,
            received_at=received_at,
            expires_at=received_at + timedelta(seconds=900),  # 900 s per R24
            ciphertext=sealed.ciphertext,
            nonce=sealed.nonce,
            wrapped_dek=sealed.wrapped_dek,
            kms_key_arn=sealed.kms_key_arn,
            alg=sealed.alg,
            enc_context=sealed.enc_context,
        )
        session.add(mail_code)

    # 8. Create MailMessage row
    # "• Credential-class rows store no subject or excerpt."
    msg_id = uuid.uuid4()
    if is_sensitive or mail_class == "verification":
        stored_subject = None
        stored_excerpt = None
        sensitive_flag = True
    else:
        stored_subject = subject[:200]
        stored_excerpt = body[:500] if body else None
        sensitive_flag = False

    msg = MailMessage(
        id=msg_id,
        user_id=user_id,
        connection_id=connection_id,
        provider_message_id=provider_message_id,
        internet_message_id=internet_message_id,
        thread_key=thread_key,
        received_at=received_at,
        from_domain=from_domain,
        from_address=from_address,
        to_tag=to_tag,
        subject_redacted=stored_subject,
        class_=mail_class,
        class_source=class_source,
        confidence=confidence,
        application_id=app.id if app else None,
        extracted=extracted,
        excerpt_redacted=stored_excerpt,
        sensitive_flag=sensitive_flag,
        dkim_aligned=dkim_aligned,
    )
    session.add(msg)
    await session.flush()
    return msg
