"""Fixtures for the Workday portal suites (R69-R72).

Rows go straight to the test database, as the other Hunter helpers do: the
gate opened on a profile, and portal accounts with a sealed password in the
state a test needs.
"""

import uuid
from datetime import timedelta

from sqlalchemy import select

from server.config import settings
from server.models.hunter import HunterPortalAccount, HunterPortalSecret
from server.services.hunter import portal_gate, portal_vendors, vault
from server.services.hunter.common import utcnow
from tests.backend.hunter_automation_helpers import set_profile
from tests.backend.hunter_helpers import db_session

TENANT_HOST = "acme.wd5.myworkdayjobs.com"
ORIGIN = f"https://{TENANT_HOST}"
WORKDAY_URL = f"{ORIGIN}/en-US/External/job/Austin-TX/Senior-Engineer_R12345"
PORTAL_PASSWORD = "Wd-Generated-Pass-0001!"


def open_switch(monkeypatch, enabled: bool = True) -> None:
    monkeypatch.setattr(settings, "HUNTER_PORTAL_AUTOMATION_ENABLED", enabled)


async def open_gate(monkeypatch, user_id, *, consented_days_ago: int = 0, version=None, **profile) -> None:
    """Every R69 condition but the account's own: the operator's switch, the
    profile's opt-in and a consent to the current wording."""
    open_switch(monkeypatch)
    await set_profile(
        user_id, portal_automation={"workday": {"enabled": True}},
        portal_consent_version=version or portal_gate.CURRENT_PORTAL_CONSENT_VERSION,
        portal_consent_at=utcnow() - timedelta(days=consented_days_ago), **profile,
    )


async def open_vendor_gate(monkeypatch, user_id, vendor: str, *, consented_days_ago: int = 0, version=None) -> None:
    """R94 for a vendor other than Workday: the switch, and the opt-in and
    consent in `portal_automation[vendor]`."""
    if vendor == "workday":
        await open_gate(monkeypatch, user_id, consented_days_ago=consented_days_ago, version=version)
        return
    open_switch(monkeypatch)
    at = (utcnow() - timedelta(days=consented_days_ago)).isoformat()
    await set_profile(user_id, portal_automation={vendor: {
        "enabled": True, "consent_version": version or portal_vendors.current_version(vendor), "consent_at": at,
    }})


async def make_portal_account(
    user_id, *, state: str = "active", token=None, password: str = PORTAL_PASSWORD, secret_status: str = "current",
    bot_access_enabled: bool = True, tenant_host: str = TENANT_HOST, site: str = "External", vendor: str = "workday",
    **values,
):
    """A Workday account with one sealed password and, with `token`, a live
    lease. Returns its id."""
    account_id = uuid.uuid4()
    lease = {"lease_token": token, "lease_expires_at": utcnow() + timedelta(seconds=90)} if token else {}
    async with db_session() as db:
        account = HunterPortalAccount(
            id=account_id, user_id=user_id, vendor=vendor, tenant_host=tenant_host, tenant_id=tenant_host.split(".")[0],
            site_path=site, portal_key=f"{vendor}:{tenant_host}:{site.lower()}", login_email="ada@example.com",
            login_url=f"https://{tenant_host}/{site}", origin="bot_created", state=state,
            bot_access_enabled=bot_access_enabled, **lease, **values,
        )
        db.add(account)
        await db.flush()
        if password is not None:
            db.add(await vault._seal_password(account, password, version=1, created_by="generator",
                                              status=secret_status))
        await db.commit()
    return account_id


async def get_account(account_id) -> HunterPortalAccount:
    async with db_session() as db:
        return await db.get(HunterPortalAccount, account_id, populate_existing=True)


async def secrets_of(account_id) -> list[HunterPortalSecret]:
    async with db_session() as db:
        return list((await db.execute(
            select(HunterPortalSecret).where(HunterPortalSecret.account_id == account_id)
            .order_by(HunterPortalSecret.version)
        )).scalars())


async def open_secret(account_id, secret: HunterPortalSecret) -> str:
    return await vault._open_password(await get_account(account_id), secret)
