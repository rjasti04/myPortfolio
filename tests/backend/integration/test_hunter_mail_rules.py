"""R23: what Hunter does with each message in a connected mailbox."""

import io
import json
import uuid
from datetime import timedelta
from email.message import EmailMessage
from pathlib import Path

import pytest
from sqlalchemy import func, select
from structlog.testing import capture_logs

from server.config import settings
from server.models.hunter import (
    HunterApplication,
    HunterMailCode,
    HunterMailConnection,
    HunterMailMessage,
    HunterPortalAccount,
    HunterProfile,
    HunterStatusSuggestion,
)
from server.models.user import User
from server.services.hunter import alerts, mail_auth, mail_rules, mail_sync
from server.services.hunter.mail_rules import JobHint
from tests.backend.hunter_helpers import db_session, make_account, make_application, stub_converse

TRUSTED = "mx.google.com"


def mail(
    sender="no-reply@greenhouse.io", subject="Your application", body="Hello", *, dkim="greenhouse.io",
    authserv="mx.google.com", to="ada@example.com", message_id=None, references=None,
) -> bytes:
    message = EmailMessage()
    if dkim:
        message["Authentication-Results"] = f"{authserv}; dkim=pass header.i=@{dkim} header.s=s1; spf=pass"
    message["From"] = f"Recruiting <{sender}>"
    message["To"] = to
    message["Subject"] = subject
    message["Message-ID"] = message_id or f"<{uuid.uuid4().hex}@mail.example>"
    if references:
        message["References"] = references
    message["Date"] = "Fri, 02 Oct 2026 10:00:00 +0000"
    message.set_content(body)
    return message.as_bytes()


def facts(raw: bytes, trusted=TRUSTED) -> mail_rules.MailFacts:
    return mail_rules.parse(raw, trusted_authserv_id=trusted)


# --- classification ----------------------------------------------------------------------

FIXTURES = [
    ("verification", "Verify your email", "Your verification code is 482913. It expires in 15 minutes."),
    ("application_received", "Thank you for applying", "We have received your application for Backend Engineer."),
    ("rejection", "Your application to Acme",
     "Thank you for applying. Unfortunately we have decided to move forward with other candidates."),
    ("interview_invite", "Next steps", "We'd like to invite you to schedule an interview with the team."),
    ("assessment_invite", "Coding challenge", "Please complete the HackerRank assessment within 7 days."),
    ("offer", "Your offer", "We are pleased to extend an offer of employment for the Backend Engineer role."),
    ("job_alert", "New jobs for you", "10 new jobs match your search."),
    ("not_job", "Dinner on Friday?", "Are you free for dinner?"),
]


@pytest.mark.parametrize("expected, subject, body", FIXTURES, ids=[f[0] for f in FIXTURES])
def test_rules_classify_the_fixtures(expected, subject, body):
    assert mail_rules.classify(facts(mail(subject=subject, body=body)))[0] == expected


def test_a_human_reply_is_its_own_class():
    raw = mail(sender="jane.recruiter@acme.com", subject="Re: Backend Engineer", body="Thanks Ada, quick question.",
               dkim="acme.com")
    assert mail_rules.classify(facts(raw))[0] == "recruiter_human_reply"


# --- DKIM alignment -------------------------------------------------------------------------


def test_an_aligned_dkim_pass_from_a_trusted_provider():
    assert facts(mail(sender="no-reply@us.greenhouse-mail.io", dkim="greenhouse-mail.io")).dkim_aligned
    assert facts(mail(sender="jobs@acme.co.uk", dkim="mail.acme.co.uk")).dkim_aligned


@pytest.mark.parametrize("kwargs", [
    {"dkim": None},
    {"dkim": "attacker.example"},
    {"authserv": "evil.example"},
    {"authserv": "evil.mx.google.com"},
    {"dkim": "co.uk", "sender": "jobs@acme.co.uk"},
], ids=["no-result", "misaligned", "untrusted-authserv", "suffix-of-the-trusted-id", "public-suffix"])
def test_anything_else_is_not_aligned(kwargs):
    assert not facts(mail(**kwargs)).dkim_aligned


def test_a_forged_header_below_the_providers_own_is_not_read():
    """The sender writes a passing verdict under the provider's id; the
    provider's own verdict, prepended above it, is the only one read."""
    forged = mail(sender="offers@acme.com", dkim="acme.com")
    provider = b"Authentication-Results: mx.google.com; dkim=none; spf=softfail\n"
    assert facts(forged).dkim_aligned, "the forged header alone would pass"
    assert not facts(provider + forged).dkim_aligned


def test_a_mailbox_whose_provider_has_no_known_id_fails_closed():
    assert not facts(mail(), trusted=None).dkim_aligned


@pytest.mark.parametrize("provider, host, expected", [
    ("gmail_oauth", None, "mx.google.com"),
    ("imap_app_password", "imap.gmail.com", "mx.google.com"),
    ("forward_inbound", None, "amazonses.com"),
    ("imap_app_password", "imap.mail.yahoo.com", None),
])
def test_each_mailbox_trusts_only_its_own_providers_id(provider, host, expected):
    assert mail_auth.trusted_authserv_id(provider, host, settings.HUNTER_MAIL_AUTHSERV_IDS) == expected


# --- processing -------------------------------------------------------------------------------


@pytest.fixture
def model(monkeypatch):
    return stub_converse(monkeypatch, lambda *_a, **_k: {"class": "rejection", "company": "Initech", "confidence": 0.7})


async def _setup(async_client, label):
    account = await make_account(async_client, label)
    async with db_session() as db:
        db.add(HunterMailConnection(
            id=uuid.uuid4(), user_id=account.user_id, provider="forward_inbound", state="active",
            inbound_address=f"u-{uuid.uuid4().hex[:10]}@in.example",
        ))
        await db.commit()
    return account


async def _process(account, raw):
    async with db_session() as db:
        user = await db.get(User, account.user_id)
        connection = await db.scalar(
            select(HunterMailConnection).where(HunterMailConnection.user_id == account.user_id)
        )
        return await mail_sync.process_message(db, user, connection, facts(raw))


async def _count(model, user_id):
    async with db_session() as db:
        return await db.scalar(select(func.count()).select_from(model).where(model.user_id == user_id))


@pytest.mark.asyncio
async def test_state_changing_mail_without_aligned_dkim_is_ignored(async_client, model):
    account = await _setup(async_client, "mail-forged")
    application = await make_application(account.user_id, status="submitted", external_id="4012345",
                                         submitted_at=mail_sync.utcnow())
    raw = mail(subject="Update on 4012345", body="Unfortunately we will not be proceeding.", dkim="attacker.example")
    result = await _process(account, raw)
    assert result.action == "ignored_unauthenticated"
    assert await _count(HunterMailMessage, account.user_id) == 0
    async with db_session() as db:
        assert (await db.get(HunterApplication, application)).status == "submitted"


@pytest.mark.asyncio
async def test_an_exact_ats_id_match_moves_the_application(async_client, model):
    account = await _setup(async_client, "mail-exact")
    application = await make_application(account.user_id, status="submitted", external_id="4012345",
                                         submitted_at=mail_sync.utcnow())
    raw = mail(subject="Your application (Job ID 4012345)",
               body="Unfortunately we have decided to pursue other candidates. Reach me at jane@acme.com.")
    result = await _process(account, raw)
    assert result.action == "transitioned" and result.message_class == "rejection"
    async with db_session() as db:
        row = await db.get(HunterApplication, application)
        assert row.status == "rejected" and row.rejected_at is not None
        stored = await db.scalar(select(HunterMailMessage).where(HunterMailMessage.user_id == account.user_id))
        assert stored.application_id == application and stored.dkim_aligned
        assert "jane@acme.com" not in (stored.excerpt_redacted or "")
        assert "[redacted]" in stored.subject_redacted  # the long id is redacted too
    assert len(model) == 0, "a rule match never reaches Bedrock"


@pytest.mark.asyncio
async def test_a_thread_already_tied_to_an_application_is_an_exact_match(async_client, model):
    account = await _setup(async_client, "mail-thread")
    application = await make_application(account.user_id, status="submitted", external_id="7654321",
                                         submitted_at=mail_sync.utcnow())
    first = mail(subject="Application received 7654321", body="Thank you for applying.", message_id="<thread-1@gh>")
    assert (await _process(account, first)).action in ("stored", "suggested")
    reply = mail(subject="Interview", body="We'd like to schedule an interview.", references="<thread-1@gh>")
    result = await _process(account, reply)
    assert result.action == "transitioned"
    async with db_session() as db:
        assert (await db.get(HunterApplication, application)).status == "interviewing"


@pytest.mark.asyncio
async def test_an_unauthenticated_recruiter_reply_moves_nothing(async_client, model):
    """A human reply moves an application to `responded`, so it is held to
    the same DKIM rule as a rejection."""
    account = await _setup(async_client, "mail-reply-forged")
    application = await make_application(account.user_id, status="submitted", external_id="4012399",
                                         submitted_at=mail_sync.utcnow())
    raw = mail(sender="jane.recruiter@acme.com", subject="Re: Backend Engineer (4012399)",
               body="Thanks Ada, quick question.", dkim="attacker.example")
    result = await _process(account, raw)
    assert (result.action, result.message_class) == ("ignored_unauthenticated", "recruiter_human_reply")
    async with db_session() as db:
        assert (await db.get(HunterApplication, application)).status == "submitted"


@pytest.mark.asyncio
async def test_a_fuzzy_match_only_suggests(async_client, model):
    account = await _setup(async_client, "mail-fuzzy")
    application = await make_application(account.user_id, status="submitted", company="Initech",
                                         submitted_at=mail_sync.utcnow())
    raw = mail(sender="careers@initech.com", subject="Interview with Initech",
               body="Initech would like to schedule an interview with you.", dkim="initech.com")
    result = await _process(account, raw)
    assert result.action == "suggested"
    async with db_session() as db:
        assert (await db.get(HunterApplication, application)).status == "submitted"
        suggestion = await db.scalar(
            select(HunterStatusSuggestion).where(HunterStatusSuggestion.application_id == application)
        )
        assert (suggestion.to_state, suggestion.status, suggestion.source) == ("interviewing", "pending", "mail")


@pytest.mark.asyncio
async def test_mail_matching_nothing_stores_nothing(async_client, model):
    account = await _setup(async_client, "mail-nomatch")
    result = await _process(account, mail(sender="friend@example.com", subject="Lunch?", body="Tacos?", dkim="example.com"))
    assert result.action == "ignored_not_job"
    alert = await _process(account, mail(subject="Job alert: 5 new jobs", body="new jobs for you"))
    assert alert.action == "ignored_job_alert"
    assert await _count(HunterMailMessage, account.user_id) == 0


@pytest.mark.asyncio
async def test_a_verification_code_is_sealed_and_its_row_keeps_no_subject(async_client, model):
    account = await _setup(async_client, "mail-code")
    async with db_session() as db:
        db.add(HunterPortalAccount(
            id=uuid.uuid4(), user_id=account.user_id, vendor="workday", tenant_id="acme",
            tenant_host="acme.wd5.myworkdayjobs.com", portal_key="workday:acme.wd5.myworkdayjobs.com:external",
            login_email=account.email, origin="user_imported", state="user_managed",
        ))
        await db.commit()
    raw = mail(sender="acme@myworkday.com", subject="Verify your Acme candidate account",
               body="Your verification code is 482913 for acme.", dkim="myworkday.com")
    result = await _process(account, raw)
    assert result.action == "code_stored"
    async with db_session() as db:
        code = await db.scalar(select(HunterMailCode).where(HunterMailCode.user_id == account.user_id))
        assert b"482913" not in code.ciphertext
        assert (code.expires_at - code.received_at).total_seconds() == 900
        row = await db.scalar(select(HunterMailMessage).where(HunterMailMessage.user_id == account.user_id))
        assert row.message_class == "verification"
        assert row.subject_redacted is None and row.excerpt_redacted is None
    assert len(model) == 0, "credential mail never reaches Bedrock"


@pytest.mark.asyncio
async def test_a_verification_mail_for_no_portal_stores_nothing(async_client, model):
    account = await _setup(async_client, "mail-code-orphan")
    raw = mail(subject="Verify your email", body="Your code is 123456", dkim="greenhouse.io")
    assert (await _process(account, raw)).action == "ignored_unmatched"
    assert await _count(HunterMailCode, account.user_id) == 0


@pytest.mark.asyncio
async def test_unmatched_job_mail_may_go_to_bedrock_once_matched_by_company(async_client, model):
    account = await _setup(async_client, "mail-llm")
    application = await make_application(account.user_id, status="submitted", company="Initech",
                                         submitted_at=mail_sync.utcnow())
    raw = mail(sender="no-reply@lever.co", subject="An update", body="Regarding your recent submission.", dkim="lever.co")
    result = await _process(account, raw)
    assert len(model) == 1
    assert "<<<EMAIL" in model[0]["messages"][0]["content"]
    assert result.action == "suggested" and result.application_id == application
    async with db_session() as db:
        row = await db.scalar(select(HunterMailMessage).where(HunterMailMessage.user_id == account.user_id))
        assert row.class_source == "llm"


@pytest.mark.asyncio
async def test_sensitive_job_mail_never_reaches_bedrock(async_client, model):
    account = await _setup(async_client, "mail-sensitive")
    await make_application(account.user_id, status="submitted", company="Initech", submitted_at=mail_sync.utcnow())
    raw = mail(sender="no-reply@lever.co", subject="Next steps",
               body="Please complete your background check and drug screen.", dkim="lever.co")
    await _process(account, raw)
    assert len(model) == 0


@pytest.mark.asyncio
async def test_the_bedrock_fallback_is_not_capped_per_day(async_client, model, monkeypatch):
    monkeypatch.setattr(settings, "HUNTER_MAIL_LLM_DAILY_LIMIT", 1)
    account = await _setup(async_client, "mail-cap")
    for index in range(3):
        raw = mail(sender="no-reply@lever.co", subject=f"Update {index}", body="Regarding your submission.",
                   dkim="lever.co")
        await _process(account, raw)
    assert len(model) == 3


# --- forward-only inbound (SES -> S3 -> SQS) ------------------------------------------------


class FakeAws:
    """The SQS queue and S3 bucket `poll_inbound` reads, holding one message."""

    def __init__(self, raw: bytes, recipient: str):
        self.raw = raw
        notification = {"receipt": {"recipients": [recipient], "action": {"bucketName": "inbound", "objectKey": "k1"}}}
        self.envelope = {"Body": json.dumps({"Message": json.dumps(notification)}), "ReceiptHandle": "r1"}
        self.deleted_objects, self.deleted_messages = [], []

    def client(self, service, region_name=None):
        return self

    def receive_message(self, **_kwargs):
        return {"Messages": [self.envelope]}

    def get_object(self, Bucket, Key):
        return {"Body": io.BytesIO(self.raw)}

    def delete_object(self, Bucket, Key):
        self.deleted_objects.append(Key)

    def delete_message(self, QueueUrl, ReceiptHandle):
        self.deleted_messages.append(ReceiptHandle)


async def _inbound(async_client, monkeypatch, label):
    import boto3

    account = await _setup(async_client, label)
    async with db_session() as db:
        alias = await db.scalar(
            select(HunterMailConnection.inbound_address).where(HunterMailConnection.user_id == account.user_id)
        )
    application = await make_application(account.user_id, status="submitted", external_id="4055555",
                                         submitted_at=mail_sync.utcnow())
    raw = mail(subject="Your application (Job ID 4055555)", authserv="amazonses.com", to=alias,
               body="Unfortunately we have decided to pursue other candidates.")
    aws = FakeAws(raw, alias)
    monkeypatch.setattr(boto3, "client", aws.client)
    monkeypatch.setattr(settings, "HUNTER_INBOUND_SQS_QUEUE_URL", "https://sqs.example/queue")
    return account, application, aws


async def _status(application_id):
    async with db_session() as db:
        return (await db.get(HunterApplication, application_id)).status


@pytest.mark.asyncio
async def test_forwarded_mail_reaches_its_owner_and_the_raw_copy_is_deleted(async_client, model, monkeypatch):
    account, application, aws = await _inbound(async_client, monkeypatch, "mail-inbound")
    assert await mail_sync.poll_inbound(db_session) == 1
    assert await _status(application) == "rejected", "SES's own verdict is the topmost header"
    assert (aws.deleted_objects, aws.deleted_messages) == (["k1"], ["r1"])


@pytest.mark.asyncio
@pytest.mark.parametrize("state", ["paused", "deleted"])
async def test_forwarded_mail_for_a_paused_or_deleted_owner_is_dropped(async_client, model, monkeypatch, state):
    account, application, aws = await _inbound(async_client, monkeypatch, f"mail-inbound-{state}")
    async with db_session() as db:
        if state == "paused":
            db.add(HunterProfile(user_id=account.user_id, contact_email=account.email, paused_at=mail_sync.utcnow(),
                                 paused_reason="account_inactive"))
        else:
            user = await db.get(User, account.user_id)
            user.deleted_at, user.is_active = mail_sync.utcnow(), False
        await db.commit()
    await mail_sync.poll_inbound(db_session)
    assert await _status(application) == "submitted"
    assert await _count(HunterMailMessage, account.user_id) == 0
    assert (aws.deleted_objects, aws.deleted_messages) == (["k1"], ["r1"]), "the raw copy goes either way"


# --- post-submit form security codes (R67) ----------------------------------------------------

FORM_CODE = "Xk7mP2qR"


async def _application(user_id, status, **kwargs):
    """`submitting` needs the lease and the approval its CHECKs require."""
    if status == "submitting":
        kwargs.update(lease_owner="worker-1", lease_token=uuid.uuid4().hex, approved_snapshot_sha256="0" * 64,
                      lease_expires_at=mail_sync.utcnow() + timedelta(minutes=5))
    return await make_application(user_id, status=status, **kwargs)


def form_code_mail(*, dkim="greenhouse-mail.io", sender="no-reply@us.greenhouse-mail.io",
                   subject="Security code for your application to Acme Payments", code=FORM_CODE) -> bytes:
    body = (f"Hi Ada,\n\nCopy and paste this code into the security code field on your application: {code}\n\n"
            "After you enter the code, resubmit your application.")
    return mail(sender=sender, subject=subject, body=body, dkim=dkim)


@pytest.mark.asyncio
async def test_a_vendor_form_code_is_sealed_against_the_one_submitting_application(async_client, model):
    from server.services.hunter.vault_crypto import SealedBlob, build_context, sealer_for

    account = await _setup(async_client, "mail-form-code")
    application = await _application(account.user_id, "submitting", company="Acme Payments")
    await _application(account.user_id, "submitted", company="Acme Payments", submitted_at=mail_sync.utcnow())
    result = await _process(account, form_code_mail())
    assert (result.action, result.message_class, result.application_id) == ("code_stored", "verification", application)
    async with db_session() as db:
        code = await db.scalar(select(HunterMailCode).where(HunterMailCode.user_id == account.user_id))
        assert (code.kind, code.application_id, code.portal_account_id) == ("otp", application, None)
        assert code.sender_domain == "us.greenhouse-mail.io"
        assert (code.expires_at - code.received_at).total_seconds() == 900
        assert FORM_CODE.encode() not in code.ciphertext
        opened = await sealer_for("mail").open(SealedBlob.from_row(code), build_context(
            purpose="mail", user_id=account.user_id, owner_id=application, secret_id=code.id, version=1,
            tenant=code.sender_domain,
        ))
        assert opened == FORM_CODE.encode()
        row = await db.scalar(select(HunterMailMessage).where(HunterMailMessage.user_id == account.user_id))
        assert (row.message_class, row.application_id) == ("verification", application)
        assert row.subject_redacted is None and row.excerpt_redacted is None
    assert len(model) == 0, "credential mail never reaches Bedrock"


@pytest.mark.asyncio
@pytest.mark.parametrize("case", ["unauthenticated", "off-allowlist", "no-submitting", "other-company", "other-vendor"])
async def test_a_form_code_without_exactly_one_fitting_application_stores_nothing(async_client, model, case):
    account = await _setup(async_client, f"mail-form-{case}")
    raw = form_code_mail()
    if case == "unauthenticated":
        raw = form_code_mail(dkim="attacker.example")
    elif case == "off-allowlist":
        raw = form_code_mail(sender="no-reply@careers-greenhouse.example", dkim="careers-greenhouse.example")
    status, company, target = "submitting", "Acme Payments", "greenhouse"
    if case == "no-submitting":
        status = "ready_for_review"
    elif case == "other-company":
        company = "Initech"
    elif case == "other-vendor":
        target = "lever"
    await _application(account.user_id, status, company=company, target=target)
    result = await _process(account, raw)
    expected = "ignored_unauthenticated" if case == "unauthenticated" else "ignored_unmatched"
    assert result.action == expected
    assert await _count(HunterMailCode, account.user_id) == 0
    assert await _count(HunterMailMessage, account.user_id) == 0


def _candidate(company, target="greenhouse", status="submitting"):
    from server.services.hunter.links import company_key

    return mail_rules.Candidate(application_id=uuid.uuid4(), status=status, external_id=None, company=company,
                                company_key=company_key(company), target=target)


def test_two_fitting_applications_mean_no_target():
    """The partial unique index allows one `submitting` application per user,
    so this is the rule's own guard, tested where it lives."""
    parsed = facts(form_code_mail())
    one = _candidate("Acme Payments")
    assert mail_rules.form_code_target(parsed, [one]) == one.application_id
    assert mail_rules.form_code_target(parsed, [one, _candidate("Acme Payments, Inc.")]) is None
    assert mail_rules.form_code_target(parsed, [_candidate("Acme Pay")]) is None, "whole words only, not a prefix"
    assert mail_rules.form_code_target(parsed, [_candidate("Acme Payments", target="lever")]) is None
    assert mail_rules.form_code_target(parsed, [_candidate("Acme Payments", status="submitted")]) is None
    assert mail_rules.form_code_target(parsed, []) is None


@pytest.mark.parametrize("body, expected", [
    ("Copy and paste this code into the security code field on your application: Xk7mP2qR", "Xk7mP2qR"),
    ("Your security code is:\n\n  A1B2C3D4\n\nIt expires soon.", "A1B2C3D4"),
    ("Enter the security code 48291734 to finish your application.", "48291734"),
    ("Enter the security code from this mail into your application: application", None),
], ids=["after-colon", "own-line", "digits", "a-word-is-not-a-code"])
def test_the_form_code_is_extracted(body, expected):
    raw = mail(sender="no-reply@us.greenhouse-mail.io", subject="Security code", body=body, dkim="greenhouse-mail.io")
    assert mail_rules.form_code_secret(facts(raw)) == expected
    assert mail_rules.classify(facts(raw))[0] == "verification"


# --- review #5: only a plausible sender moves an application by itself -------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("sender, dkim, company, action", [
    ("jobs@greenhouse-mail.io", "greenhouse-mail.io", "Acme Payments", "transitioned"),
    ("careers@acme.com", "acme.com", "Acme Payments", "transitioned"),
    ("jobs@attacker.example", "attacker.example", "Acme Payments", "suggested"),
    ("hr@notacme.com", "notacme.com", "Acme Payments", "suggested"),
    ("jobs@payments.xyz", "payments.xyz", "Acme Payments", "suggested"),
    ("careers@yahoo.com", "yahoo.com", "Yahoo", "suggested"),
    ("careers@acmepayments.com", "acmepayments.com", "Acme Payments", "transitioned"),
], ids=["ats", "employer", "any-signing-domain", "lookalike", "other-word-of-the-name", "consumer-mailbox",
        "whole-name"])
async def test_an_exact_match_moves_only_for_a_plausible_sender(async_client, model, sender, dkim, company, action):
    account = await _setup(async_client, "mail-plausible")
    application = await make_application(account.user_id, status="submitted", external_id="4012777", company=company,
                                         submitted_at=mail_sync.utcnow())
    raw = mail(sender=sender, dkim=dkim, subject="Your application (Job ID 4012777)",
               body="Unfortunately we have decided to pursue other candidates.")
    result = await _process(account, raw)
    assert result.action == action
    async with db_session() as db:
        row = await db.get(HunterApplication, application)
        assert row.status == ("rejected" if action == "transitioned" else "submitted")
        if action == "suggested":
            suggestion = await db.scalar(
                select(HunterStatusSuggestion).where(HunterStatusSuggestion.application_id == application)
            )
            assert (suggestion.to_state, suggestion.status) == ("rejected", "pending")


@pytest.mark.parametrize("sender, apply_url, plausible", [
    ("acme.com", "https://careers.acme.com/jobs/4012777", True),
    ("acme.xyz", "https://careers.acme.com/jobs/4012777", False),  # same word, not the employer's domain
    ("acme.xyz", "https://boards.greenhouse.io/acme/jobs/4012777", True),  # an ATS link names no employer domain
    ("acme.xyz", "https://www.linkedin.com/jobs/view/4012777", True),
    ("acme.xyz", None, True),
])
def test_a_company_hosted_apply_url_pins_the_employers_domain(sender, apply_url, plausible):
    raw = mail(sender=f"hr@{sender}", dkim=sender)
    assert mail_rules.plausible_status_sender(facts(raw), "acme", "", apply_url) is plausible


def test_the_inbound_forward_domain_is_plausible():
    raw = mail(sender="forward@in.hunter.example", dkim="in.hunter.example")
    assert mail_rules.plausible_status_sender(facts(raw), "acme", "in.hunter.example")
    assert not mail_rules.plausible_status_sender(facts(raw), "acme", "")


# --- review #16: a form code is a code, not a word ----------------------------------------------


@pytest.mark.parametrize("body, expected", [
    ("Your security code is: Welcome\n\nThanks", None),
    ("Use this security code: JavaScript", None),
    ("Your security code: LinkedIn", None),
    ("Security code:\n\n  Welcome\n", None),
    ("Security code:\n\n  XkPqRtZm\n", "XkPqRtZm"),
    ("Hello Ada,\n\nXkPqRtZm\n\nThanks", None),
    ("Your security code is: XkPqRtZm", "XkPqRtZm"),
    ("Your security code is: ABCDEFGH", None),
    ("Security code:\n\n  9fK2mQ7x\n", "9fK2mQ7x"),
], ids=["capitalised-word", "camel-word", "brand", "bare-word-line", "labelled-on-its-own-line", "unlabelled-letters",
        "labelled-mixed-case", "labelled-all-caps", "bare-line-with-digit"])
def test_the_form_code_extractor_rejects_words(body, expected):
    raw = mail(sender="no-reply@us.greenhouse-mail.io", subject="Security code", body=body, dkim="greenhouse-mail.io")
    assert mail_rules.form_code_secret(facts(raw)) == expected


# --- portal vendors' sign-in codes (R96) -------------------------------------------------------


async def _vendor_account(user_id, email, vendor, host, tenant_id, key):
    account_id = uuid.uuid4()
    async with db_session() as db:
        db.add(HunterPortalAccount(
            id=account_id, user_id=user_id, vendor=vendor, tenant_id=tenant_id, tenant_host=host, portal_key=key,
            login_email=email, origin="bot_created", state="active", auth_kind="magic_link",
        ))
        await db.commit()
    return account_id


async def _codes_of(account_id) -> list:
    async with db_session() as db:
        return list((await db.execute(
            select(HunterMailCode).where(HunterMailCode.portal_account_id == account_id)
        )).scalars())


@pytest.mark.asyncio
async def test_an_email_code_vendor_sign_in_code_is_stored_for_its_account(async_client, model):
    account = await _setup(async_client, "mail-oracle-code")
    host = "eeho.fa.us2.oraclecloud.com"
    account_id = await _vendor_account(account.user_id, account.email, "oracle", host, "eeho",
                                       f"oracle:{host}:cx_1")
    raw = mail(sender="no-reply@oraclecloud.com", subject="Your sign-in code for Acme Careers",
               body=f"Requisition 20261234.\nYour one-time code is: 518204\nhttps://{host}/hcmUI/CandidateExperience/",
               dkim="oraclecloud.com")
    assert (await _process(account, raw)).action == "code_stored"
    (code,) = await _codes_of(account_id)
    assert code.kind == "otp" and b"518204" not in code.ciphertext
    assert len(model) == 0


ORACLE_A = "eeho.fa.us2.oraclecloud.com"
ORACLE_B = "fa-eqfz-saasfaprod1.fa.ocs.oraclecloud.com"


def _oracle_code(body, value="518204"):
    return mail(sender="no-reply@oraclecloud.com", subject="Your sign-in code",
                body=f"{body}\nYour one-time code is: {value}", dkim="oraclecloud.com")


@pytest.mark.asyncio
@pytest.mark.parametrize("named, owner", [("a", "a"), ("b", "b")])
async def test_an_oracle_code_goes_to_the_tenant_it_names_only(async_client, model, named, owner):
    # S38/F3: every Oracle tenant mails from oraclecloud.com, so the domain cannot say which.
    account = await _setup(async_client, f"mail-oracle-tenant-{named}")
    ids = {
        "a": await _vendor_account(account.user_id, account.email, "oracle", ORACLE_A, "eeho", f"oracle:{ORACLE_A}:cx"),
        "b": await _vendor_account(account.user_id, account.email, "oracle", ORACLE_B, "eqfz", f"oracle:{ORACLE_B}:cx"),
    }
    host = {"a": ORACLE_A, "b": ORACLE_B}[named]
    link = f"Sign in at https://{host.upper()}/hcmUI/CandidateExperience/en/sites/CX/my-profile"
    assert (await _process(account, _oracle_code(link))).action == "code_stored"
    assert len(await _codes_of(ids[owner])) == 1
    assert await _codes_of(ids["b" if owner == "a" else "a"]) == []


@pytest.mark.asyncio
@pytest.mark.parametrize("body", [
    "Thanks for applying to Acme.",  # names neither
    f"Sign in at https://{ORACLE_A}/ or https://{ORACLE_B}/",  # names both
    "Your eeho tenant: x" + ORACLE_A,  # a longer host is not this one
    f"https://{ORACLE_A}.evil.example/hcmUI/",  # nor a host it is the start of
])
async def test_an_oracle_code_naming_neither_or_both_tenants_is_stored_for_none(async_client, model, body):
    account = await _setup(async_client, f"mail-oracle-none-{uuid.uuid4().hex[:6]}")
    ids = [
        await _vendor_account(account.user_id, account.email, "oracle", ORACLE_A, "eeho", f"oracle:{ORACLE_A}:cx"),
        await _vendor_account(account.user_id, account.email, "oracle", ORACLE_B, "eqfz", f"oracle:{ORACLE_B}:cx"),
    ]
    with capture_logs() as logs:
        assert (await _process(account, _oracle_code(body, "640213"))).action == "ignored_unmatched"
    for account_id in ids:
        assert await _codes_of(account_id) == []
    assert await _count(HunterMailCode, account.user_id) == 0
    assert "640213" not in repr(logs) and ORACLE_A not in repr(logs)


@pytest.mark.asyncio
async def test_an_oracle_code_without_dkim_alignment_is_never_attributed(async_client, model):
    account = await _setup(async_client, "mail-oracle-nodkim")
    account_id = await _vendor_account(account.user_id, account.email, "oracle", ORACLE_A, "eeho",
                                       f"oracle:{ORACLE_A}:cx")
    raw = mail(sender="no-reply@oraclecloud.com", subject="Your sign-in code",
               body=f"https://{ORACLE_A}/\nYour one-time code is: 518204", dkim="evil.example")
    assert (await _process(account, raw)).action != "code_stored"
    assert await _codes_of(account_id) == []


@pytest.mark.asyncio
async def test_a_mygreenhouse_code_must_name_mygreenhouse(async_client, model):
    account = await _setup(async_client, "mail-mgh-code")
    account_id = await _vendor_account(account.user_id, account.email, "mygreenhouse", "my.greenhouse.io", None,
                                       "mygreenhouse:my.greenhouse.io:")
    # A Greenhouse form's security code is not MyGreenhouse's: it is left to R67's form-code rule.
    form = mail(sender="no-reply@us.greenhouse-mail.io", subject="Security code for your application to Acme",
                body="Copy and paste this code into the security code field: Xk7PqR2m", dkim="greenhouse-mail.io")
    assert (await _process(account, form)).action == "ignored_unmatched"
    assert await _codes_of(account_id) == []
    sign_in = mail(sender="no-reply@greenhouse-mail.io", subject="Your MyGreenhouse sign in code",
                   body="Your MyGreenhouse code is: 40517733", dkim="greenhouse-mail.io")
    assert (await _process(account, sign_in)).action == "code_stored"
    (code,) = await _codes_of(account_id)
    assert code.kind == "otp"


# --- job-alert hints (spec 2026-10-28, R5) ---------------------------------------------------
# `mail_rules.parse` reads each job link a job alert carries together with the
# title, company and location printed beside it.

ALERT_FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "hunter_alerts"


def _parse_fixture(name: str) -> mail_rules.MailFacts:
    return mail_rules.parse((ALERT_FIXTURES / name).read_bytes(), trusted_authserv_id=TRUSTED)


def _alert_message(sender: str, *, text=None, html_body=None) -> bytes:
    message = EmailMessage()
    message["Authentication-Results"] = f"{TRUSTED}; dkim=pass header.i=@{sender.rsplit('@', 1)[1]} header.s=s1"
    message["From"] = f"Alerts <{sender}>"
    message["To"] = "ada@example.com"
    message["Subject"] = "Your job alert"
    message["Message-ID"] = "<hints@mail.example>"
    if html_body is not None:
        message.set_content(html_body, subtype="html")
    else:
        message.set_content(text)
    return message.as_bytes()


LINKEDIN = [
    JobHint("https://www.linkedin.com/jobs/view/3912345678", "Backend Engineer", "Acme Payments",
            "Austin, TX (Hybrid)"),
    JobHint("https://www.linkedin.com/jobs/view/3912345679", "Senior Site Reliability Engineer",
            "Globex Corporation", "United States (Remote)"),
]


def test_job_hints_linkedin_plain_digest():
    facts = _parse_fixture("linkedin_plain.eml")
    assert facts.dkim_aligned and mail_rules.classify(facts)[0] == "job_alert"
    assert facts.job_hints == [
        *LINKEDIN,
        # One "Company · Location" line instead of two.
        JobHint("https://www.linkedin.com/jobs/view/3912345680", "Staff Software Engineer, Payments", "Initech",
                "Austin, TX"),
    ]


def test_job_hints_linkedin_html_digest():
    """The logo anchor comes first and has no text; the title anchor names the
    job, and the paragraph after it the company and location."""
    facts = _parse_fixture("linkedin_html.eml")
    assert facts.dkim_aligned and mail_rules.classify(facts)[0] == "job_alert"
    assert facts.job_hints == [
        *LINKEDIN,
        JobHint("https://www.linkedin.com/jobs/view/3912345680", "Staff Software Engineer, Payments & Risk",
                "Initech", "Austin, TX"),
    ]
    # The body is HTML-to-text for classification; no hint carries markup.
    assert all("<" not in (hint.title or "") for hint in facts.job_hints)


def test_job_hints_indeed_digest():
    facts = _parse_fixture("indeed.eml")
    assert facts.dkim_aligned and mail_rules.classify(facts)[0] == "job_alert"
    assert facts.job_hints == [
        JobHint("https://www.indeed.com/viewjob?jk=0123456789abcdef", "Backend Engineer", "Acme Payments",
                "Austin, TX"),
        # A salary line under "Company - Location" is not read as anything.
        JobHint("https://www.indeed.com/viewjob?jk=fedcba9876543210", "Platform Engineer (Python)",
                "Globex Corporation", "Remote"),
        JobHint("https://www.indeed.com/viewjob?jk=00112233aabbccdd", "Data Engineer", "Initech", "Austin, TX 78701"),
    ]


def test_job_hints_survive_more_than_fifty_hrefs():
    """The 50-link cap on `links` applies to verification links only: a
    120-href digest whose job links come after 100 tracking links still gives
    every job link, up to `alerts.MAX_LINKS`."""
    tracking = "".join(f'<a href="https://www.linkedin.com/comm/feed/?midToken={n}">feed {n}</a>' for n in range(100))
    jobs = "".join(
        f'<a href="https://www.linkedin.com/comm/jobs/view/{3800000000 + n}/?trackingId={n}">Engineer {n}</a>'
        f"<p>Acme {n} · Remote</p>"
        for n in range(20)
    )
    facts = mail_rules.parse(
        _alert_message("jobalerts-noreply@linkedin.com", html_body=f"<html><body>{tracking}{jobs}</body></html>"),
        trusted_authserv_id=TRUSTED,
    )
    assert len(facts.links) == 50
    assert [hint.url for hint in facts.job_hints] == [
        f"https://www.linkedin.com/jobs/view/{3800000000 + n}" for n in range(20)
    ]
    assert facts.job_hints[19] == JobHint(
        "https://www.linkedin.com/jobs/view/3800000019", "Engineer 19", "Acme 19", "Remote"
    )

    more = "".join(
        f'<a href="https://www.linkedin.com/comm/jobs/view/{3700000000 + n}/">Job {n}</a>' for n in range(120)
    )
    facts = mail_rules.parse(_alert_message("jobalerts-noreply@linkedin.com", html_body=more), trusted_authserv_id=TRUSTED)
    assert len(facts.job_hints) == alerts.MAX_LINKS


def test_job_hints_are_bounded_and_stripped_of_control_characters():
    title = "Backend\u0000 Engineer​‮ " + "x" * 400
    company = "Acme\u0007 Payments" + "y" * 300
    text = f"{title}\n{company}\nAustin,\u001b TX\nView job: https://www.linkedin.com/comm/jobs/view/3912345678/\n"
    facts = mail_rules.parse(_alert_message("jobalerts-noreply@linkedin.com", text=text), trusted_authserv_id=TRUSTED)
    [hint] = facts.job_hints
    assert hint.title.startswith("Backend Engineer xxx") and len(hint.title) == alerts.TITLE_MAX
    assert hint.company.startswith("Acme Payments") and len(hint.company) == alerts.FIELD_MAX
    assert hint.location == "Austin, TX"
    for value in (hint.title, hint.company, hint.location):
        assert not any(ord(ch) < 32 or ch in "​‮\u007f" for ch in value)


@pytest.mark.parametrize("text", [
    # A greeting and one line: not title + "Company · Location".
    "Hi Ada, these jobs match your profile\n\nBackend Engineer\nhttps://www.linkedin.com/jobs/view/3912345678\n",
    # Two lines with no separator.
    "Hi Ada\nNew jobs for you\nhttps://www.linkedin.com/jobs/view/3912345678\n",
    # Text before the URL that is not a label.
    "Backend Engineer\nAcme\nAustin, TX\nWe think you'd like https://www.linkedin.com/jobs/view/3912345678\n",
    # The URL alone.
    "https://www.linkedin.com/jobs/view/3912345678\n",
], ids=["one-line", "two-lines", "prose-prefix", "bare"])
def test_job_hints_unknown_plain_layout_is_url_only(text):
    facts = mail_rules.parse(_alert_message("jobalerts-noreply@linkedin.com", text=text), trusted_authserv_id=TRUSTED)
    assert facts.job_hints == [JobHint("https://www.linkedin.com/jobs/view/3912345678")]


def test_job_hints_unknown_html_layout_is_url_only():
    """An anchor whose text is an action ("View job") or a URL names nothing,
    and nothing after it is read as its company."""
    body = (
        '<a href="https://www.linkedin.com/comm/jobs/view/3912345678/">View job</a><p>Acme</p>'
        '<a href="https://www.linkedin.com/comm/jobs/view/3912345679/">https://www.linkedin.com/jobs/view/3912345679</a>'
        "<p>Globex</p>"
    )
    facts = mail_rules.parse(_alert_message("jobalerts-noreply@linkedin.com", html_body=body), trusted_authserv_id=TRUSTED)
    assert facts.job_hints == [
        JobHint("https://www.linkedin.com/jobs/view/3912345678"),
        JobHint("https://www.linkedin.com/jobs/view/3912345679"),
    ]


def test_job_hints_keep_extract_links_in_step():
    body = (ALERT_FIXTURES / "linkedin_plain.eml").read_bytes().decode()
    assert alerts.extract_links(None, body, "linkedin.com") == [
        hint.url for hint in alerts.extract_jobs(None, body, "linkedin.com")
    ]
