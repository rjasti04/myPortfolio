"""Tests for Hunter Phase-1 Modes and Transitions (R17)."""
from contextlib import asynccontextmanager
import hashlib
import uuid
import pytest
from fastapi import HTTPException

from server.db.database import get_db
from server.main import app
from server.models.hunter.application import Application
from server.models.hunter.document import Document
from server.models.hunter.posting import Posting
from server.models.hunter.profile import Profile
from server.services.hunter.pipeline import approve_application, mark_applied
from server.services.hunter.profile import update_profile
from server.services.hunter.vault_crypto import get_sealer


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


@pytest.mark.asyncio
async def test_approve_copilot_mode(async_client):
    """copilot mode sets block_reason='user_mode_copilot' upon approval (R17)."""
    user_id = uuid.uuid4()
    posting_id = uuid.uuid4()
    app_id = uuid.uuid4()
    package_sha = hashlib.sha256(b"package_content").hexdigest()

    async with _test_db() as db:
        # Profile in copilot mode
        profile = Profile(
            id=uuid.uuid4(),
            user_id=user_id,
            contact_email="test@example.com",
            apply_mode="copilot",
        )
        db.add(profile)

        posting = Posting(
            id=posting_id,
            user_id=user_id,
            canonical_key=f"url:{uuid.uuid4().hex}",
            source="test",
            title="Software Engineer",
            company="Acme Corp",
        )
        db.add(posting)

        application = Application(
            id=app_id,
            user_id=user_id,
            posting_id=posting_id,
            status="ready_for_review",
            version=1,
            package_sha256=package_sha,
        )
        db.add(application)
        await db.commit()

        # Approve
        updated = await approve_application(
            db,
            user_id=user_id,
            application_id=app_id,
            package_sha256=package_sha,
        )
        await db.commit()

        assert updated.status == "awaiting_submission"
        assert updated.block_reason == "user_mode_copilot"
        assert updated.approved_snapshot_sha256 == package_sha


@pytest.mark.asyncio
async def test_approve_review_each_mode(async_client):
    """review_each mode sets block_reason='adapter_not_available' upon approval (R17)."""
    user_id = uuid.uuid4()
    posting_id = uuid.uuid4()
    app_id = uuid.uuid4()
    package_sha = hashlib.sha256(b"package_review_each").hexdigest()

    async with _test_db() as db:
        profile = Profile(
            id=uuid.uuid4(),
            user_id=user_id,
            contact_email="test@example.com",
            apply_mode="review_each",
        )
        db.add(profile)

        posting = Posting(
            id=posting_id,
            user_id=user_id,
            canonical_key=f"url:{uuid.uuid4().hex}",
            source="test",
            title="Software Engineer",
            company="Acme Corp",
        )
        db.add(posting)

        application = Application(
            id=app_id,
            user_id=user_id,
            posting_id=posting_id,
            status="ready_for_review",
            version=1,
            package_sha256=package_sha,
        )
        db.add(application)
        await db.commit()

        updated = await approve_application(
            db,
            user_id=user_id,
            application_id=app_id,
            package_sha256=package_sha,
        )
        await db.commit()

        assert updated.status == "awaiting_submission"
        assert updated.block_reason == "adapter_not_available"


@pytest.mark.asyncio
async def test_approve_l3_unverified_claims_handling(async_client):
    """Unacknowledged L3 claims raise 409 l3_claims_unacknowledged (R12, R17)."""
    user_id = uuid.uuid4()
    posting_id = uuid.uuid4()
    app_id = uuid.uuid4()
    package_sha = hashlib.sha256(b"pkg_claims").hexdigest()

    async with _test_db() as db:
        profile = Profile(
            id=uuid.uuid4(),
            user_id=user_id,
            contact_email="test@example.com",
            apply_mode="review_each",
        )
        db.add(profile)

        posting = Posting(
            id=posting_id,
            user_id=user_id,
            canonical_key=f"url:{uuid.uuid4().hex}",
            source="test",
            title="Software Engineer",
            company="Acme Corp",
        )
        db.add(posting)

        application = Application(
            id=app_id,
            user_id=user_id,
            posting_id=posting_id,
            status="ready_for_review",
            version=1,
            package_sha256=package_sha,
            unverified_claims=[{"id": "claim_1", "text": "Invented Kubernetes"}],
        )
        db.add(application)
        await db.commit()

        # Approval without acknowledging claim_1 fails
        with pytest.raises(HTTPException) as exc_info:
            await approve_application(
                db,
                user_id=user_id,
                application_id=app_id,
                package_sha256=package_sha,
                accepted_claims=[],
            )
        assert exc_info.value.status_code == 409
        assert "l3_claims_unacknowledged" in str(exc_info.value.detail)

        # Approval with claim_1 acknowledged succeeds
        approved = await approve_application(
            db,
            user_id=user_id,
            application_id=app_id,
            package_sha256=package_sha,
            accepted_claims=["claim_1"],
        )
        await db.commit()
        assert approved.status == "awaiting_submission"


@pytest.mark.asyncio
async def test_mark_applied_locks_document_and_seals_answers(async_client):
    """'I applied' transitions to submitted, locks doc, and seals answers snapshot (R17)."""
    user_id = uuid.uuid4()
    posting_id = uuid.uuid4()
    app_id = uuid.uuid4()
    doc_id = uuid.uuid4()

    async with _test_db() as db:
        doc = Document(
            id=doc_id,
            user_id=user_id,
            kind="master_resume",
            label="Master Resume",
            mime="application/pdf",
            filename="resume.pdf",
            content=b"%PDF-test",
            size_bytes=100,
            sha256=hashlib.sha256(b"content").hexdigest(),
        )
        db.add(doc)

        posting = Posting(
            id=posting_id,
            user_id=user_id,
            canonical_key=f"url:{uuid.uuid4().hex}",
            source="test",
            title="Software Engineer",
            company="Acme Corp",
        )
        db.add(posting)

        answers_plan = {"legal_work_auth": "yes", "salary_expectation": "150000"}
        application = Application(
            id=app_id,
            user_id=user_id,
            posting_id=posting_id,
            status="awaiting_submission",
            version=1,
            document_id=doc_id,
            answers_plan=answers_plan,
        )
        db.add(application)
        await db.commit()

        # Mark applied
        submitted_app = await mark_applied(
            db,
            user_id=user_id,
            application_id=app_id,
            confirmation_data={"confirmation_number": "CONF-12345"},
        )
        await db.commit()

        assert submitted_app.status == "submitted"
        assert submitted_app.submitted_at is not None
        assert submitted_app.submitted_via == "manual"
        assert submitted_app.submitted_document_id == doc_id
        assert submitted_app.ciphertext is not None  # Encrypted answers snapshot!

        # Verify unsealed snapshot
        sealer = get_sealer()
        from server.services.hunter.vault_crypto import build_encryption_context
        ctx = build_encryption_context(
            app="hunter",
            purpose="answers_snapshot",
            user_id=str(user_id),
            owner_id=str(app_id),
            secret_id="snapshot",
            version=1,
            tenant_hash="local",
        )
        unsealed = sealer.unseal(
            ciphertext=submitted_app.ciphertext,
            nonce=submitted_app.nonce,
            wrapped_dek=submitted_app.wrapped_dek,
            context=ctx,
            kms_key_arn=submitted_app.kms_key_arn,
        ).decode("utf-8")
        assert "legal_work_auth" in unsealed
        assert "150000" in unsealed

        # Document is locked
        await db.refresh(doc)
        assert doc.locked_at is not None


@pytest.mark.asyncio
async def test_setting_auto_mode_rejected_in_phase_1(async_client):
    """Setting auto_* mode is rejected with 409 phase_unavailable until Phase 2 (R17)."""
    user_id = uuid.uuid4()
    async with _test_db() as db:
        profile = Profile(
            id=uuid.uuid4(),
            user_id=user_id,
            contact_email="test@example.com",
            apply_mode="review_each",
        )
        db.add(profile)
        await db.commit()

        # Try setting auto_strong
        with pytest.raises(HTTPException) as exc_info:
            await update_profile(
                db,
                user_id=user_id,
                data={"apply_mode": "auto_strong"},
            )
        assert exc_info.value.status_code == 409
        assert "phase_unavailable" in str(exc_info.value.detail)
