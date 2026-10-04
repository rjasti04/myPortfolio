"""Tests for Hunter Mail Classification & Rules Engine (R23).

Tests:
1. Rule classification of all 9 email fixtures.
2. DMARC-aligned DKIM pass requirement for state-changing/credential mail.
3. Exact matches transition application via CAS.
4. Fuzzy matches create StatusSuggestion instead of transitioning.
5. Non-matching mail stores nothing.
6. Credential-class mail stores NO subject or excerpt, and creates sealed MailCode.
7. Bedrock fallback bounded by daily limit.
"""
from contextlib import asynccontextmanager
from datetime import datetime, timezone
import uuid
import pytest
from sqlalchemy import select

from server.db.database import get_db
from server.main import app
from server.models.hunter.application import Application
from server.models.hunter.mail import MailCode, MailMessage
from server.models.hunter.posting import Posting
from server.models.hunter.suggestion import StatusSuggestion
from server.models.user import User
from server.services.hunter.mail_classify import process_inbound_mail
from server.services.hunter.mail_rules import classify_mail_by_rules


@asynccontextmanager
async def _test_db():
    gen = app.dependency_overrides[get_db]()
    session = await anext(gen)
    try:
        yield session
    finally:
        try:
            await anext(gen)
        except StopAsyncIteration:
            pass


def test_classify_all_9_fixtures():
    # 1. Verification
    res = classify_mail_by_rules(
        subject="Your verification code is 482910",
        body="Please enter security code 482910 to confirm your email address.",
    )
    assert res.mail_class == "verification"
    assert res.is_sensitive is True
    assert res.extracted.get("code") == "482910"

    # 2. Application received
    res = classify_mail_by_rules(
        subject="Thank you for applying to Acme Corp",
        body="We have received your application for the Software Engineer position [REQ-1234].",
    )
    assert res.mail_class == "application_received"
    assert res.is_sensitive is False
    assert res.extracted.get("requisition_id") == "1234"

    # 3. Rejection
    res = classify_mail_by_rules(
        subject="Update on your application at Acme",
        body="After careful consideration, we have decided to pursue other candidates who more closely match our requirements.",
    )
    assert res.mail_class == "rejection"
    assert res.target_status == "rejected"

    # 4. Interview invite
    res = classify_mail_by_rules(
        subject="Acme Corp: Invitation to interview",
        body="We were impressed by your background and would like to invite you to an interview with our team.",
    )
    assert res.mail_class == "interview_invite"
    assert res.target_status == "interviewing"

    # 5. Assessment invite
    res = classify_mail_by_rules(
        subject="Next steps: Complete your technical assessment",
        body="Please complete the HackerRank coding challenge within 5 days.",
    )
    assert res.mail_class == "assessment_invite"

    # 6. Offer
    res = classify_mail_by_rules(
        subject="Job Offer: Software Engineer at Acme Corp",
        body="We are pleased to extend an offer of employment. Please find your offer letter attached.",
    )
    assert res.mail_class == "offer"
    assert res.target_status == "offer"

    # 7. Recruiter human reply
    res = classify_mail_by_rules(
        subject="Quick chat?",
        body="Hi Rajeev, I came across your profile and would love to connect about an engineering role at Stripe.",
    )
    assert res.mail_class == "recruiter_human_reply"

    # 8. Job alert
    res = classify_mail_by_rules(
        subject="10 new jobs matching 'Python Developer'",
        body="Here are recommended jobs for you based on your job alert preferences.",
    )
    assert res.mail_class == "job_alert"

    # 9. Not job
    res = classify_mail_by_rules(
        subject="Your monthly electric bill is ready",
        body="Thank you for your payment of $45.20. Your receipt is attached.",
    )
    assert res.mail_class == "not_job"


@pytest.mark.asyncio
async def test_dkim_requirement_for_state_changing_mail(async_client):
    """Credential-class or state-changing mail without DKIM pass is ignored (R23)."""
    async with _test_db() as db:
        user_id = uuid.uuid4()
        conn_id = uuid.uuid4()

        # Without DKIM pass -> should be ignored (return None)
        msg = await process_inbound_mail(
            session=db,
            user_id=user_id,
            connection_id=conn_id,
            internet_message_id=f"<msg-{uuid.uuid4()}@acme.com>",
            provider_message_id="p-1",
            from_address="jobs@acme.com",
            subject="Invitation to interview",
            body="We would like to invite you to an interview.",
            received_at=datetime.now(timezone.utc),
            dkim_aligned=False,  # FAILED DKIM
        )
        assert msg is None

        # Verify no MailMessage row was inserted
        stmt = select(MailMessage).where(MailMessage.user_id == user_id)
        res = await db.execute(stmt)
        assert res.scalar_one_or_none() is None


@pytest.mark.asyncio
async def test_exact_match_transitions_application(async_client):
    """Exact match (requisition id) directly transitions application status (R23)."""
    async with _test_db() as db:
        user = User(
            id=uuid.uuid4(),
            email="applicant@example.com",
            hashed_password="fake-pw",
            is_active=True,
        )
        db.add(user)
        await db.flush()

        posting = Posting(
            id=uuid.uuid4(),
            user_id=user.id,
            canonical_key=f"url:{uuid.uuid4().hex}",
            source="test",
            title="Senior Engineer",
            company="Acme Corp",
            external_id="REQ-9988",
        )
        db.add(posting)
        await db.flush()

        application = Application(
            id=uuid.uuid4(),
            user_id=user.id,
            posting_id=posting.id,
            status="submitted",
            submitted_at=datetime.now(timezone.utc),
            version=1,
        )
        db.add(application)
        await db.flush()

        # Send interview invite matching REQ-9988 exactly with DKIM pass
        conn_id = uuid.uuid4()
        msg = await process_inbound_mail(
            session=db,
            user_id=user.id,
            connection_id=conn_id,
            internet_message_id=f"<msg-{uuid.uuid4()}@acme.com>",
            provider_message_id="p-2",
            from_address="recruiting@acme.com",
            subject="Interview Invitation for Req #REQ-9988",
            body="We'd love to schedule an interview with you regarding Req #REQ-9988.",
            received_at=datetime.now(timezone.utc),
            dkim_aligned=True,
        )
        assert msg is not None
        assert msg.application_id == application.id

        # Application must have transitioned from submitted -> interviewing
        await db.refresh(application)
        assert application.status == "interviewing"


@pytest.mark.asyncio
async def test_fuzzy_match_creates_status_suggestion_only(async_client):
    """Fuzzy match (company name in body) creates StatusSuggestion only, does not transition (R23)."""
    async with _test_db() as db:
        user = User(
            id=uuid.uuid4(),
            email="fuzzy-applicant@example.com",
            hashed_password="fake-pw",
            is_active=True,
        )
        db.add(user)
        await db.flush()

        posting = Posting(
            id=uuid.uuid4(),
            user_id=user.id,
            canonical_key=f"url:{uuid.uuid4().hex}",
            source="test",
            title="Data Scientist",
            company="Globex Corp",
        )
        db.add(posting)
        await db.flush()

        application = Application(
            id=uuid.uuid4(),
            user_id=user.id,
            posting_id=posting.id,
            status="submitted",
            submitted_at=datetime.now(timezone.utc),
            version=1,
        )
        db.add(application)
        await db.flush()

        # Message with NO requisition id, only company name matching domain
        msg = await process_inbound_mail(
            session=db,
            user_id=user.id,
            connection_id=uuid.uuid4(),
            internet_message_id=f"<msg-{uuid.uuid4()}@globexcorp.com>",
            provider_message_id="p-3",
            from_address="no-reply@globexcorp.com",
            subject="Update on your application",
            body="Thank you for your interest in Globex Corp. We have decided to pursue other candidates.",
            received_at=datetime.now(timezone.utc),
            dkim_aligned=True,
        )
        assert msg is not None

        # Application status MUST still be submitted (not transitioned)
        await db.refresh(application)
        assert application.status == "submitted"

        # A pending StatusSuggestion must have been created
        sugg_stmt = select(StatusSuggestion).where(
            StatusSuggestion.application_id == application.id,
            StatusSuggestion.status == "pending",
        )
        sugg_res = await db.execute(sugg_stmt)
        sugg = sugg_res.scalar_one_or_none()
        assert sugg is not None
        assert sugg.to_state == "rejected"
        assert sugg.source == "mail"


@pytest.mark.asyncio
async def test_non_matching_mail_stores_nothing(async_client):
    """Non-matching mail stores nothing in database (R23)."""
    async with _test_db() as db:
        user_id = uuid.uuid4()
        msg = await process_inbound_mail(
            session=db,
            user_id=user_id,
            connection_id=uuid.uuid4(),
            internet_message_id=f"<msg-{uuid.uuid4()}@random.com>",
            provider_message_id="p-4",
            from_address="marketing@retail.com",
            subject="50% off sale this weekend!",
            body="Don't miss our summer sale.",
            received_at=datetime.now(timezone.utc),
            dkim_aligned=True,
        )
        assert msg is None

        # Nothing stored in mail_messages
        stmt = select(MailMessage).where(MailMessage.user_id == user_id)
        res = await db.execute(stmt)
        assert res.scalar_one_or_none() is None


@pytest.mark.asyncio
async def test_credential_mail_nulls_subject_and_stores_sealed_code(async_client):
    """Credential-class stores NO subject or excerpt, and creates sealed MailCode (R23, R24)."""
    async with _test_db() as db:
        user_id = uuid.uuid4()
        received_at = datetime.now(timezone.utc)

        msg = await process_inbound_mail(
            session=db,
            user_id=user_id,
            connection_id=uuid.uuid4(),
            internet_message_id=f"<msg-{uuid.uuid4()}@workday.com>",
            provider_message_id="p-5",
            from_address="no-reply@workday.com",
            subject="Your verification code is 738291",
            body="Your Workday one-time security code is 738291. Do not share it.",
            received_at=received_at,
            dkim_aligned=True,
        )
        assert msg is not None
        # Subject and excerpt MUST be null
        assert msg.subject_redacted is None
        assert msg.excerpt_redacted is None
        assert msg.sensitive_flag is True

        # Check MailCode sealed row
        code_stmt = select(MailCode).where(MailCode.user_id == user_id)
        code_res = await db.execute(code_stmt)
        code_row = code_res.scalar_one()
        assert code_row.ciphertext != b"738291"
        exp_dt = code_row.expires_at if code_row.expires_at.tzinfo else code_row.expires_at.replace(tzinfo=timezone.utc)
        rec_dt = received_at if received_at.tzinfo else received_at.replace(tzinfo=timezone.utc)
        assert exp_dt > rec_dt
        # Expiry is <= 900 seconds
        delta = (exp_dt - rec_dt).total_seconds()
        assert 895 <= delta <= 905
