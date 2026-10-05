"""R24: retention sweeps, at a frozen `now`."""

import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select

from server.models.hunter import (
    HunterMailCode,
    HunterMailConnection,
    HunterMailMessage,
    HunterMailSecret,
    HunterPortalAccount,
    HunterPortalSecret,
)
from server.services.hunter import retention
from tests.backend.hunter_helpers import db_session, make_account

NOW = datetime(2026, 10, 3, 12, 0, tzinfo=timezone.utc)
SEALED = {"ciphertext": b"c", "nonce": b"n", "wrapped_dek": b"w", "kms_key_arn": "local-test", "alg": "x", "enc_context": {}}


@pytest.mark.asyncio
async def test_the_sweep(async_client):
    account = await make_account(async_client, "retention")
    user = account.user_id
    portal_id, connection_id = uuid.uuid4(), uuid.uuid4()
    ids = {name: uuid.uuid4() for name in (
        "old_message", "new_message", "consumed_code", "expired_code", "fresh_code",
        "old_portal", "new_portal", "current_portal", "old_mail", "new_mail",
    )}
    async with db_session() as db:
        db.add(HunterPortalAccount(
            id=portal_id, user_id=user, vendor="workday", portal_key="workday:x:y", login_email=account.email,
            origin="user_imported", state="user_managed",
        ))
        db.add(HunterMailConnection(id=connection_id, user_id=user, provider="imap_app_password", state="active"))
        await db.flush()
        for name, age in (("old_message", 31), ("new_message", 29)):
            db.add(HunterMailMessage(
                id=ids[name], user_id=user, internet_message_id=f"<{name}@x>", received_at=NOW - timedelta(days=age),
                message_class="rejection", class_source="rule", excerpt_redacted="We regret...",
                subject_redacted="Your application",
            ))
        for name, received_ago, consumed in (
            ("consumed_code", timedelta(seconds=30), True),
            ("expired_code", timedelta(seconds=901), False),
            ("fresh_code", timedelta(seconds=899), False),
        ):
            received = NOW - received_ago
            db.add(HunterMailCode(
                id=ids[name], user_id=user, portal_account_id=portal_id, kind="otp", received_at=received,
                expires_at=received + timedelta(seconds=900), consumed_at=NOW if consumed else None, **SEALED,
            ))
        for name, status, retired_ago, version in (
            ("old_portal", "retired", 31, 1), ("new_portal", "retired", 29, 2), ("current_portal", "current", None, 3),
        ):
            retired = NOW - timedelta(days=retired_ago) if retired_ago else None
            db.add(HunterPortalSecret(
                id=ids[name], user_id=user, account_id=portal_id, kind="password", version=version, status=status,
                created_by="user", retired_at=retired, purge_after=retired + timedelta(days=30) if retired else None,
                **SEALED,
            ))
        for name, retired_ago in (("old_mail", 31), ("new_mail", 29)):
            db.add(HunterMailSecret(
                id=ids[name], user_id=user, connection_id=connection_id, kind="app_password", status="retired",
                retired_at=NOW - timedelta(days=retired_ago), **SEALED,
            ))
        await db.commit()

        counts = await retention.sweep(db, NOW)

    assert counts["excerpts_nulled"] >= 1 and counts["codes_deleted"] >= 2
    async with db_session() as db:
        old = await db.get(HunterMailMessage, ids["old_message"])
        assert old.excerpt_redacted is None and old.subject_redacted == "Your application"
        assert (await db.get(HunterMailMessage, ids["new_message"])).excerpt_redacted == "We regret..."
        codes = set((await db.execute(select(HunterMailCode.id).where(HunterMailCode.user_id == user))).scalars())
        assert codes == {ids["fresh_code"]}
        portal = set((await db.execute(select(HunterPortalSecret.id).where(HunterPortalSecret.user_id == user))).scalars())
        assert portal == {ids["new_portal"], ids["current_portal"]}
        mail_secrets = set((await db.execute(select(HunterMailSecret.id).where(HunterMailSecret.user_id == user))).scalars())
        assert mail_secrets == {ids["new_mail"]}


@pytest.mark.asyncio
async def test_a_fresh_code_goes_at_900_seconds(async_client):
    account = await make_account(async_client, "retention-900")
    portal_id = uuid.uuid4()
    async with db_session() as db:
        db.add(HunterPortalAccount(
            id=portal_id, user_id=account.user_id, vendor="workday", portal_key="workday:a:b",
            login_email=account.email, origin="user_imported", state="user_managed",
        ))
        await db.flush()
        received = NOW
        db.add(HunterMailCode(
            id=uuid.uuid4(), user_id=account.user_id, portal_account_id=portal_id, kind="otp", received_at=received,
            expires_at=received + timedelta(seconds=900), **SEALED,
        ))
        await db.commit()
        await retention.sweep(db, NOW + timedelta(seconds=899))
        assert await db.scalar(select(HunterMailCode.id).where(HunterMailCode.user_id == account.user_id))
        await retention.sweep(db, NOW + timedelta(seconds=900))
        assert await db.scalar(select(HunterMailCode.id).where(HunterMailCode.user_id == account.user_id)) is None
