"""R7: when an account loses the Hunter permission, Hunter stops with it."""

import uuid

import httpx
import pytest
from sqlalchemy import select, update

from server.models.user import User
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
    response = await async_client.put(
        f"/api/admin/users/{account.user_id}/permissions", json={"permissions": []}, headers=admin.headers
    )
    assert response.status_code == 200, response.text
    await _assert_stopped(account, scheduled, google)
    # The demoted user is refused at once.
    assert (await async_client.get("/api/hunter/profile", headers=account.headers)).status_code == 403

    # A new grant lifts only the pause the revoke set.
    granted = await async_client.put(
        f"/api/admin/users/{account.user_id}/permissions", json={"permissions": ["hunter"]}, headers=admin.headers
    )
    assert granted.status_code == 200
    async with db_session() as db:
        profile = await db.scalar(select(HunterProfile).where(HunterProfile.user_id == account.user_id))
        assert profile.paused_at is None


@pytest.mark.asyncio
async def test_removing_only_hunter_stops_it_and_adding_it_back_lifts_the_pause(async_client, google, monkeypatch):
    """Superuser-permissions R12: the account stays a superuser (Quant), and
    still Hunter stops when its permission goes and resumes when it returns."""
    account, scheduled = await _prepare(async_client, "lifecycle-perm")
    async with db_session() as db:
        await db.execute(update(User).where(User.id == account.user_id).values(perm_quant=True))
        await db.commit()
    admin = await make_account(async_client, "lifecycle-perm-admin", role="admin", monkeypatch=monkeypatch)
    url = f"/api/admin/users/{account.user_id}/permissions"
    removed = await async_client.put(url, json={"permissions": ["quant"]}, headers=admin.headers)
    assert removed.status_code == 200 and removed.json()["role"] == "superuser"
    await _assert_stopped(account, scheduled, google)
    added = await async_client.put(url, json={"permissions": ["hunter", "quant"]}, headers=admin.headers)
    assert added.status_code == 200
    async with db_session() as db:
        profile = await db.scalar(select(HunterProfile).where(HunterProfile.user_id == account.user_id))
        assert profile.paused_at is None and profile.paused_reason is None


@pytest.mark.asyncio
async def test_a_change_that_leaves_hunter_alone_runs_no_lifecycle(async_client, monkeypatch):
    """R12: adding or removing Quant beside Hunter touches neither hook."""
    from server.services.hunter import lifecycle

    account = await make_account(async_client, "lifecycle-quant-only")
    assert (await async_client.get("/api/hunter/profile", headers=account.headers)).status_code == 200
    admin = await make_account(async_client, "lifecycle-quant-admin", role="admin", monkeypatch=monkeypatch)
    calls = []

    async def record(db, user_id, *args, **kwargs):
        calls.append(user_id)

    monkeypatch.setattr(lifecycle, "on_account_inactive", record)
    monkeypatch.setattr(lifecycle, "on_account_active", record)
    url = f"/api/admin/users/{account.user_id}/permissions"
    for permissions in (["hunter", "quant"], ["hunter"]):
        response = await async_client.put(url, json={"permissions": permissions}, headers=admin.headers)
        assert response.status_code == 200 and response.json()["changed"] is True
    assert calls == []
    async with db_session() as db:
        profile = await db.scalar(select(HunterProfile).where(HunterProfile.user_id == account.user_id))
        assert profile.paused_at is None


# --- superuser-permissions R16: the operator's reconcile sweep ------------------------------------


@pytest.mark.asyncio
async def test_reconcile_stops_accounts_holding_hunter_state_without_the_permission(
    async_client, google, monkeypatch
):
    from server.services.hunter import lifecycle

    # Holds Hunter state, stored perm_hunter now false (as the migration leaves
    # a cleared grant, here with Quant so the CHECK still holds).
    stale, scheduled = await _prepare(async_client, "reconcile-stale")
    async with db_session() as db:
        await db.execute(update(User).where(User.id == stale.user_id).values(perm_hunter=False, perm_quant=True))
        await db.commit()
    holder = await make_account(async_client, "reconcile-holder")
    assert (await async_client.get("/api/hunter/profile", headers=holder.headers)).status_code == 200
    admin = await make_account(async_client, "reconcile-admin", role="admin", monkeypatch=monkeypatch)
    assert (await async_client.get("/api/hunter/profile", headers=admin.headers)).status_code == 200

    # Act for real only on this test's own account: the suite shares one database.
    real = lifecycle.on_account_inactive
    foreign = []

    async def scoped(db, user_id, *args, **kwargs):
        if user_id == stale.user_id:
            return await real(db, user_id, *args, **kwargs)
        foreign.append(user_id)

    monkeypatch.setattr(lifecycle, "on_account_inactive", scoped)

    async with db_session() as db:
        dry = await lifecycle.reconcile(db, dry_run=True)
    assert stale.user_id in dry
    assert holder.user_id not in dry and admin.user_id not in dry
    async with db_session() as db:
        profile = await db.scalar(select(HunterProfile).where(HunterProfile.user_id == stale.user_id))
        assert profile.paused_at is None, "a dry run acts on nothing"

    async with db_session() as db:
        acted = await lifecycle.reconcile(db)
    assert stale.user_id in acted
    await _assert_stopped(stale, scheduled, google)
    async with db_session() as db:
        again = await lifecycle.reconcile(db)
    assert stale.user_id not in again


@pytest.mark.asyncio
async def test_reconcile_refuses_under_the_kill_switch(monkeypatch):
    from server.auth import dependencies
    from server.services.hunter import lifecycle

    monkeypatch.setattr(dependencies, "ADMIN_EMAIL", "")
    async with db_session() as db:
        with pytest.raises(lifecycle.KillSwitchOn):
            await lifecycle.reconcile(db, dry_run=True)


def test_the_cli_exits_non_zero_without_acting_under_the_kill_switch(monkeypatch, capsys):
    from server.auth import dependencies
    from server.services.hunter import lifecycle

    def never():
        raise AssertionError("no session under the kill switch")

    monkeypatch.setattr(dependencies, "ADMIN_EMAIL", "")
    assert lifecycle.main(["reconcile"], session_factory=never) == 3
    assert lifecycle.main(["reconcile", "--dry-run"], session_factory=never) == 3
    assert "admin_email_unset" in capsys.readouterr().err


def test_the_cli_prints_ids_and_a_total(monkeypatch, capsys):
    from contextlib import asynccontextmanager

    from server.services.hunter import lifecycle

    ids = [uuid.uuid4(), uuid.uuid4()]
    seen = []

    async def fake_reconcile(db, *, dry_run=False):
        seen.append(dry_run)
        return ids

    @asynccontextmanager
    async def factory():
        yield object()

    monkeypatch.setattr(lifecycle, "reconcile", fake_reconcile)
    assert lifecycle.main(["reconcile", "--dry-run"], session_factory=factory) == 0
    out = capsys.readouterr().out.strip().splitlines()
    assert out == [str(ids[0]), str(ids[1]), "total: 2 (dry run, nothing done)"]
    assert "@" not in "".join(out)
    assert lifecycle.main(["reconcile"], session_factory=factory) == 0
    assert capsys.readouterr().out.strip().splitlines()[-1] == "total: 2"
    assert seen == [True, False]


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


# --- Security review (ADR-037): a late grant hook cannot unpause an account without Hunter -------


@pytest.mark.asyncio
async def test_a_late_grant_hook_does_not_unpause_an_account_without_hunter(async_client):
    """Two quick permission changes run their post-commit hooks outside the row lock, so a grant's
    hook can run after a later removal's. It re-reads the live row and leaves the pause in place."""
    from server.services.hunter import lifecycle as _lifecycle
    from tests.backend.hunter_automation_helpers import get_profile, set_profile

    account = await make_account(async_client, "late-grant")
    await set_profile(account.user_id, paused_at=None, paused_reason=None)
    async with db_session() as db:
        await _lifecycle.on_account_inactive(db, account.user_id, reason="superuser_revoked")
        await db.execute(
            update(User).where(User.id == account.user_id).values(perm_hunter=False, perm_owner_analytics=True)
        )
        await db.commit()
    async with db_session() as db:
        await _lifecycle.on_account_active(db, account.user_id)

    profile = await get_profile(account.user_id)
    assert profile.paused_at is not None and profile.paused_reason == "account_inactive"
