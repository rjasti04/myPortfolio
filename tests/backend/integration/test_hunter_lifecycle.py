"""R7: when an account stops being staff, Hunter stops with it."""

import uuid

import httpx
import pytest
from sqlalchemy import select

from server.models.hunter import HunterApplication, HunterMailConnection, HunterMailSecret, HunterProfile
from server.services.hunter import mail_connect
from server.services.hunter.vault_crypto import build_context, get_sealer
from tests.backend.hunter_helpers import PASSWORD, db_session, make_account, make_application


@pytest.fixture
def google(monkeypatch):
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append((str(request.url), request.content.decode()))
        return httpx.Response(200, json={})

    monkeypatch.setattr(mail_connect, "http_transport", httpx.MockTransport(handler))
    return calls


async def _prepare(async_client, label):
    account = await make_account(async_client, label)
    assert (await async_client.get("/api/hunter/profile", headers=account.headers)).status_code == 200
    connection_id, secret_id = uuid.uuid4(), uuid.uuid4()
    async with db_session() as db:
        connection = HunterMailConnection(
            id=connection_id, user_id=account.user_id, provider="gmail_oauth", address=account.email, state="active",
        )
        db.add(connection)
        await db.flush()
        blob = await get_sealer().seal(
            b"refresh-token-to-revoke",
            build_context(purpose="mail", user_id=account.user_id, owner_id=connection_id, secret_id=secret_id,
                          version=1, tenant="gmail_oauth"),
        )
        db.add(HunterMailSecret(
            id=secret_id, user_id=account.user_id, connection_id=connection_id, kind="refresh_token", version=1,
            status="current", **blob.columns(),
        ))
        await db.commit()
    scheduled = await make_application(
        account.user_id, status="scheduled", approved_snapshot_sha256="a" * 64, package_sha256="a" * 64,
    )
    return account, scheduled


async def _assert_stopped(account, scheduled, google):
    async with db_session() as db:
        profile = await db.scalar(select(HunterProfile).where(HunterProfile.user_id == account.user_id))
        assert profile.paused_at is not None
        assert profile.paused_reason == "account_inactive"
        statuses = (
            await db.execute(select(HunterApplication.status).where(HunterApplication.user_id == account.user_id))
        ).scalars().all()
        assert "scheduled" not in statuses
        assert (await db.get(HunterApplication, scheduled)).status == "ready_for_review"
        assert await db.scalar(
            select(HunterMailConnection).where(HunterMailConnection.user_id == account.user_id)
        ) is None
        assert (await db.execute(
            select(HunterMailSecret).where(HunterMailSecret.user_id == account.user_id)
        )).scalars().all() == []
    revokes = [call for call in google if call[0].startswith(mail_connect.GOOGLE_REVOKE_URL)]
    assert len(revokes) == 1
    assert "token=refresh-token-to-revoke" in revokes[0][1]


@pytest.mark.asyncio
async def test_soft_deleting_the_account_stops_hunter(async_client, google):
    account, scheduled = await _prepare(async_client, "lifecycle-delete")
    response = await async_client.request(
        "DELETE", "/api/auth/account",
        json={"current_password": PASSWORD, "confirmation_phrase": "DELETE"},
        headers=account.headers,
    )
    assert response.status_code == 200, response.text
    await _assert_stopped(account, scheduled, google)


@pytest.mark.asyncio
async def test_revoking_superuser_stops_hunter(async_client, google, monkeypatch):
    account, scheduled = await _prepare(async_client, "lifecycle-revoke")
    admin = await make_account(async_client, "lifecycle-admin", role="admin", monkeypatch=monkeypatch)
    response = await async_client.patch(
        f"/api/admin/users/{account.user_id}/superuser", json={"enabled": False}, headers=admin.headers
    )
    assert response.status_code == 200, response.text
    await _assert_stopped(account, scheduled, google)
    # The demoted user is refused at once.
    assert (await async_client.get("/api/hunter/profile", headers=account.headers)).status_code == 403

    # A new grant lifts only the pause the revoke set.
    granted = await async_client.patch(
        f"/api/admin/users/{account.user_id}/superuser", json={"enabled": True}, headers=admin.headers
    )
    assert granted.status_code == 200
    async with db_session() as db:
        profile = await db.scalar(select(HunterProfile).where(HunterProfile.user_id == account.user_id))
        assert profile.paused_at is None


# --- review #6: a re-grant lifts only the lifecycle's own pause ---------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("reason", ["user", "auto_anomaly", None])
async def test_a_regrant_lifts_only_the_inactive_pause(async_client, reason):
    from datetime import timedelta as _timedelta

    from server.services.hunter import lifecycle as _lifecycle
    from server.services.hunter.common import utcnow as _utcnow
    from tests.backend.hunter_automation_helpers import get_profile, set_profile

    account = await make_account(async_client, "regrant")
    paused_at = _utcnow() - _timedelta(hours=1) if reason else None
    await set_profile(account.user_id, paused_at=paused_at, paused_reason=reason)
    async with db_session() as db:
        await _lifecycle.on_account_inactive(db, account.user_id, reason="superuser_revoked")
    revoked = await get_profile(account.user_id)
    assert revoked.paused_at is not None
    assert revoked.paused_reason == (reason or "account_inactive")
    async with db_session() as db:
        await _lifecycle.on_account_active(db, account.user_id)
    regranted = await get_profile(account.user_id)
    if reason:
        assert regranted.paused_at is not None and regranted.paused_reason == reason
    else:
        assert regranted.paused_at is None and regranted.paused_reason is None


# --- review round 3: a row racing the unscheduling cannot undo the pause or the disconnect -----------


@pytest.mark.asyncio
async def test_a_claim_racing_the_unscheduling_does_not_roll_back_the_pause_or_the_disconnect(
    async_client, google, monkeypatch
):
    """A worker's claim lands between the lifecycle's read and its UPDATE of one row: that row's
    compare-and-set misses and the transition rolls back. The pause, the other rows and the
    mailbox disconnect are already committed, and the missed row is read again."""
    from sqlalchemy import update

    from server.services.hunter import lifecycle, pipeline

    account, first = await _prepare(async_client, "lifecycle-race")
    second = await make_application(
        account.user_id, status="scheduled", approved_snapshot_sha256="b" * 64, package_sha256="b" * 64,
    )
    real = pipeline.transition
    raced = []

    async def racing(db, application, *args, **kwargs):
        if not raced:
            raced.append(application.id)
            async with db_session() as other:  # the worker's claim bumps the version under us
                await other.execute(
                    update(HunterApplication).where(HunterApplication.id == application.id)
                    .values(version=HunterApplication.version + 1)
                )
                await other.commit()
        return await real(db, application, *args, **kwargs)

    monkeypatch.setattr(pipeline, "transition", racing)
    async with db_session() as db:
        await lifecycle.on_account_inactive(db, account.user_id, reason="superuser_revoked")

    assert raced, "the race was not exercised"
    await _assert_stopped(account, first, google)
    async with db_session() as db:
        assert (await db.get(HunterApplication, second)).status == "ready_for_review"
