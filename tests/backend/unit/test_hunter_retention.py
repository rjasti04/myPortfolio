"""Tests for Hunter Retention Sweeps (R24).

Validates:
1. mail_messages.excerpt_redacted is nulled after 30 days (older nulled, newer preserved).
2. mail_codes deleted when consumed or expired (<= 900s).
3. Retired secrets deleted after 30 days (current preserved, fresh retired preserved).
"""
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
import uuid
import pytest
from sqlalchemy import select

from server.db.database import get_db
from server.main import app
from server.models.hunter.mail import MailCode, MailConnection, MailMessage, MailSecret
from server.models.user import User
from server.services.hunter.retention import run_retention_sweep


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
async def test_retention_sweep_excerpts_codes_secrets(async_client):
    """Under a frozen reference time, validates 30-day excerpt nulling, code expiry, and secret purging (R24)."""
    now = datetime(2026, 10, 3, 12, 0, 0, tzinfo=timezone.utc)

    async with _test_db() as db:
        user = User(
            id=uuid.uuid4(),
            email="retention-user@example.com",
            hashed_password="fake-pw",
            is_active=True,
        )
        db.add(user)
        await db.flush()

        conn = MailConnection(
            id=uuid.uuid4(),
            user_id=user.id,
            provider="forward_inbound",
            address="u-retention@hunter.local",
            state="active",
        )
        db.add(conn)
        await db.flush()

        # 1. Mail messages: one old (> 30 days), one recent (< 30 days)
        old_received = now - timedelta(days=31)
        recent_received = now - timedelta(days=10)

        msg_old = MailMessage(
            id=uuid.uuid4(),
            user_id=user.id,
            connection_id=conn.id,
            provider_message_id="old-p",
            internet_message_id="<old-msg@example.com>",
            received_at=old_received,
            subject_redacted="Old Subject",
            excerpt_redacted="This is an old body excerpt that must be nulled.",
            sensitive_flag=False,
        )
        msg_recent = MailMessage(
            id=uuid.uuid4(),
            user_id=user.id,
            connection_id=conn.id,
            provider_message_id="rec-p",
            internet_message_id="<rec-msg@example.com>",
            received_at=recent_received,
            subject_redacted="Recent Subject",
            excerpt_redacted="This is a recent excerpt that must be kept.",
            sensitive_flag=False,
        )
        db.add_all([msg_old, msg_recent])

        # 2. Mail codes:
        # - unexpired, unconsumed (should be kept)
        # - expired (> 900s) (should be deleted)
        # - consumed (should be deleted)
        code_valid = MailCode(
            id=uuid.uuid4(),
            user_id=user.id,
            kind="verification_code",
            received_at=now - timedelta(seconds=200),
            expires_at=now + timedelta(seconds=700),
            consumed_at=None,
        )
        code_expired = MailCode(
            id=uuid.uuid4(),
            user_id=user.id,
            kind="verification_code",
            received_at=now - timedelta(seconds=1000),
            expires_at=now - timedelta(seconds=100),
            consumed_at=None,
        )
        code_consumed = MailCode(
            id=uuid.uuid4(),
            user_id=user.id,
            kind="verification_code",
            received_at=now - timedelta(seconds=300),
            expires_at=now + timedelta(seconds=600),
            consumed_at=now - timedelta(seconds=50),
        )
        db.add_all([code_valid, code_expired, code_consumed])

        # 3. Mail secrets:
        # - current (should be kept)
        # - recently retired (10 days ago, should be kept)
        # - old retired (35 days ago, should be purged)
        sec_current = MailSecret(
            id=uuid.uuid4(),
            user_id=user.id,
            connection_id=conn.id,
            kind="refresh_token",
            status="current",
            updated_at=now - timedelta(days=40),
        )
        sec_recently_retired = MailSecret(
            id=uuid.uuid4(),
            user_id=user.id,
            connection_id=conn.id,
            kind="refresh_token",
            status="retired",
            updated_at=now - timedelta(days=10),
        )
        sec_old_retired = MailSecret(
            id=uuid.uuid4(),
            user_id=user.id,
            connection_id=conn.id,
            kind="refresh_token",
            status="retired",
            updated_at=now - timedelta(days=35),
        )
        db.add_all([sec_current, sec_recently_retired, sec_old_retired])
        await db.flush()

        # Execute retention sweep under frozen clock 'now'
        results = await run_retention_sweep(db, now=now)
        assert results["nulled_excerpts"] >= 1
        assert results["deleted_codes"] >= 2
        assert results["deleted_secrets"] >= 1

        # Assertions on MailMessage
        await db.refresh(msg_old)
        await db.refresh(msg_recent)
        assert msg_old.excerpt_redacted is None
        assert msg_old.subject_redacted == "Old Subject"  # Subject is preserved
        assert msg_recent.excerpt_redacted == "This is a recent excerpt that must be kept."

        # Assertions on MailCode
        codes = (await db.execute(select(MailCode).where(MailCode.user_id == user.id))).scalars().all()
        code_ids = {c.id for c in codes}
        assert code_valid.id in code_ids
        assert code_expired.id not in code_ids
        assert code_consumed.id not in code_ids

        # Assertions on MailSecret
        secrets = (await db.execute(select(MailSecret).where(MailSecret.user_id == user.id))).scalars().all()
        secret_ids = {s.id for s in secrets}
        assert sec_current.id in secret_ids
        assert sec_recently_retired.id in secret_ids
        assert sec_old_retired.id not in secret_ids
