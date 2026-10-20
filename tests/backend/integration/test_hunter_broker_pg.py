"""One sign-in code per attempt under PostgreSQL's real row locks (R98).

Optional, like `test_hunter_worker_pg.py`: skipped unless `HUNTER_TEST_PG_URL`
names a migrated scratch database (`alembic upgrade head`). Every broker call
runs on its own connection, which the shared SQLite test connection cannot
model: two concurrent `mail_code` calls for one attempt release one code, and
the attempt's stamp survives the loser's rollback. The rows it seeds are
deleted again.
"""

import asyncio
import os
import uuid
from datetime import timedelta

import pytest
from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from server.models.hunter import HunterMailCode, HunterPortalAccount, HunterProfile
from server.services.hunter import broker
from server.services.hunter import broker_protocol as protocol
from server.services.hunter.common import utcnow
from server.services.hunter.vault_crypto import build_context, sealer_for

PG_URL = os.getenv("HUNTER_TEST_PG_URL")
pytestmark = pytest.mark.skipif(not PG_URL, reason="HUNTER_TEST_PG_URL is not set")

HOST = "eeho.fa.us2.oraclecloud.com"


async def _seed(factory, now):
    user_id, account_id = uuid.uuid4(), uuid.uuid4()
    async with factory() as db:
        await db.execute(text(
            "INSERT INTO users (id, email, hashed_password, is_active, created_at, failed_login_attempts,"
            " is_totp_enabled, totp_failed_attempts) VALUES (:id, :email, 'x', true, now(), 0, false, 0)"
        ), {"id": user_id, "email": f"{user_id.hex[:12]}@example.com"})
        db.add(HunterProfile(
            id=uuid.uuid4(), user_id=user_id, contact_email="a@example.com", pace_active_start_min=0,
            pace_active_end_min=1440, pace_active_days=127, pace_min_interval_minutes=15, pace_max_per_day=25,
            per_company_cap_30d=5, max_open_per_company=10,
        ))
        db.add(HunterPortalAccount(
            id=account_id, user_id=user_id, vendor="oracle", tenant_host=HOST, site_path="CX_1",
            portal_key=f"oracle:{HOST}:{account_id.hex}", login_email="ada@example.com", origin="bot_created",
            auth_kind="magic_link", state="active", bot_access_enabled=True, lease_token="t-pg",
            lease_expires_at=now + timedelta(seconds=90), consecutive_login_failures=1, last_login_at=now,
            sign_in_started_at=now,
        ))
        await db.flush()
        for value in ("200001", "200002"):
            code_id = uuid.uuid4()
            context = build_context(purpose="mail", user_id=user_id, owner_id=account_id, secret_id=code_id,
                                    version=1, tenant="oraclecloud.com")
            blob = await sealer_for("mail").seal(value.encode("utf-8"), context)
            db.add(HunterMailCode(
                id=code_id, user_id=user_id, portal_account_id=account_id, kind="otp", sender_domain="oraclecloud.com",
                received_at=now + timedelta(seconds=1), expires_at=now + timedelta(minutes=15), **blob.columns(),
            ))
        await db.commit()
    return user_id, account_id


async def _cleanup(factory, user_id):
    async with factory() as db:
        await db.execute(delete(HunterMailCode).where(HunterMailCode.user_id == user_id))
        await db.execute(delete(HunterPortalAccount).where(HunterPortalAccount.user_id == user_id))
        await db.execute(delete(HunterProfile).where(HunterProfile.user_id == user_id))
        await db.execute(text("DELETE FROM users WHERE id = :id"), {"id": user_id})
        await db.commit()


class _SlowFirstOpen:
    """The mail sealer, holding the first caller's transaction open after it
    has stamped and consumed, so the second runs into its row lock."""

    def __init__(self, sealer):
        self.sealer, self.calls = sealer, 0

    async def open(self, blob, context):
        self.calls += 1
        if self.calls == 1:
            await asyncio.sleep(0.5)
        return await self.sealer.open(blob, context)


@pytest.mark.asyncio
async def test_concurrent_mail_code_calls_release_one_code_on_separate_connections(monkeypatch):
    engine = create_async_engine(PG_URL, poolclass=NullPool)
    factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)
    # The race is the subject here; staff and the vendor gate have their own tests.
    monkeypatch.setattr(broker, "is_staff", lambda user: True)
    monkeypatch.setattr(broker, "_portal_gate", lambda subject, account, now: None)
    slow = _SlowFirstOpen(sealer_for("mail"))
    monkeypatch.setattr(broker, "sealer_for", lambda purpose: slow)
    user_id, account_id = await _seed(factory, utcnow())
    subject = {"kind": "account", "id": str(account_id)}
    args = {"subject": subject, "lease_token": "t-pg", "kind": "otp", "origin_host": HOST}
    try:
        async def later():
            await asyncio.sleep(0.1)
            return await broker.dispatch(factory, "mail_code", dict(args))

        first, second = await asyncio.gather(broker.dispatch(factory, "mail_code", dict(args)), later())
        assert first[0] and first[1]["value"] == "200002", first
        assert second == (False, protocol.LOGIN_BLOCKED)
        # The stamp is committed with the consume: no third call gets a code.
        assert await broker.dispatch(factory, "mail_code", dict(args)) == (False, protocol.LOGIN_BLOCKED)
        async with factory() as db:
            account = await db.get(HunterPortalAccount, account_id)
            left = (await db.execute(select(HunterMailCode.id).where(
                HunterMailCode.portal_account_id == account_id, HunterMailCode.consumed_at.is_(None),
            ))).scalars().all()
        assert account.sign_in_code_taken_at is not None and len(left) == 1
    finally:
        await _cleanup(factory, user_id)
        await engine.dispose()
