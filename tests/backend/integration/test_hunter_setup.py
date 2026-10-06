"""R33: GET /hunter/setup, the first-run checklist. Read-only: it never
creates the profile, and counts answers without decrypting them."""

import uuid

import pytest
from sqlalchemy import func, select

from server.models.hunter import HunterDocument, HunterMailConnection, HunterProfile
from server.models.user import User
from server.services.hunter import answers as answers_service
from server.services.hunter import catalog
from server.services.hunter import profile as profile_service
from server.services.hunter.common import utcnow
from tests.backend.hunter_helpers import PDF_BYTES, db_session, make_account, make_application

PROFILE_FIELDS = ["legal_first_name", "legal_last_name", "contact_email", "phone_e164", "country", "regions"]
SPECIAL_CORE = {"race_ethnicity", "protected_veteran_status", "disability_status_cc305"}
FULL_PROFILE = {
    "legal_first_name": "Ada", "legal_last_name": "Lovelace", "contact_email": "ada@example.com",
    "phone_e164": "+15125550100", "country": "US", "regions": ["US"],
}


async def _setup(async_client, account):
    response = await async_client.get("/api/hunter/setup", headers=account.headers)
    assert response.status_code == 200, response.text
    return response.json()


async def _profile(user_id, **fields):
    async with db_session() as db:
        db.add(HunterProfile(user_id=user_id, skills_inventory=[], links=[], **{**FULL_PROFILE, **fields}))
        await db.commit()


async def _profile_rows(user_id) -> int:
    async with db_session() as db:
        return await db.scalar(select(func.count(HunterProfile.id)).where(HunterProfile.user_id == user_id))


async def _active_master(user_id, label=None, filename="cv.pdf"):
    async with db_session() as db:
        db.add(HunterDocument(
            id=uuid.uuid4(), user_id=user_id, kind="master_resume", mime="application/pdf", filename=filename,
            label=label, content=PDF_BYTES, size_bytes=len(PDF_BYTES), sha256="0" * 64,
            active_since=utcnow(),
        ))
        await db.commit()


async def _answer(async_client, account, key, scope="global"):
    response = await async_client.put(
        f"/api/hunter/answers/{key}", json={"answer_mode": "saved", "value": "Yes", "scope": scope},
        headers=account.headers,
    )
    assert response.status_code == 200, response.text


@pytest.mark.asyncio
async def test_a_first_visit_creates_no_profile_and_reports_everything_missing(async_client):
    account = await make_account(async_client, "setup-first")
    data = await _setup(async_client, account)
    assert await _profile_rows(account.user_id) == 0
    assert data["profile_ready"] is False
    assert data["profile_missing"] == PROFILE_FIELDS
    assert data["active_resume"] is None
    assert data["resumes"] == 0
    # No regions: every core key; the three special-category ones decline by default.
    expected_missing = [key for key in answers_service.core_keys_for([]) if key not in SPECIAL_CORE]
    assert data["core_answers"] == {"answered": 3, "total": 14, "missing": expected_missing}
    assert data["mail"] == {"connected": False, "state": None, "provider": None}
    assert data["applications"] == 0
    assert data["complete"] is False


@pytest.mark.asyncio
@pytest.mark.parametrize("field", PROFILE_FIELDS)
async def test_each_missing_profile_field_is_named(async_client, field):
    account = await make_account(async_client, "setup-field")
    await _profile(account.user_id, **{field: [] if field == "regions" else ("" if field == "contact_email" else None)})
    data = await _setup(async_client, account)
    assert data["profile_missing"] == [field]
    assert data["profile_ready"] is False


@pytest.mark.asyncio
@pytest.mark.parametrize(("regions", "total"), [(["US"], 13), (["GB"], 7), ([], 14)])
async def test_core_totals_follow_the_profile_regions(async_client, regions, total):
    account = await make_account(async_client, "setup-regions")
    await _profile(account.user_id, regions=regions)
    core = (await _setup(async_client, account))["core_answers"]
    assert core["total"] == total
    keys = answers_service.core_keys_for(regions)
    assert len(keys) == total
    # Missing is in catalog order.
    order = [entry["key"] for entry in catalog.for_regions(regions)]
    assert core["missing"] == sorted(core["missing"], key=order.index)


@pytest.mark.asyncio
async def test_a_special_category_key_without_a_row_counts_as_answered(async_client):
    account = await make_account(async_client, "setup-special")
    await _profile(account.user_id, regions=["US"])
    core = (await _setup(async_client, account))["core_answers"]
    assert core["answered"] == len(SPECIAL_CORE)
    assert SPECIAL_CORE.isdisjoint(core["missing"])
    assert len(core["missing"]) == 13 - len(SPECIAL_CORE)


@pytest.mark.asyncio
async def test_only_global_answers_count(async_client):
    account = await make_account(async_client, "setup-scope")
    await _profile(account.user_id, regions=["GB"])
    await _answer(async_client, account, "linkedin_url", scope="company:acme")
    core = (await _setup(async_client, account))["core_answers"]
    assert "linkedin_url" in core["missing"] and core["answered"] == 0
    await _answer(async_client, account, "linkedin_url")
    core = (await _setup(async_client, account))["core_answers"]
    assert "linkedin_url" not in core["missing"] and core["answered"] == 1


@pytest.mark.asyncio
async def test_mail_reports_its_provider_and_state(async_client):
    account = await make_account(async_client, "setup-mail")
    async with db_session() as db:
        db.add(HunterMailConnection(user_id=account.user_id, provider="imap_app_password", state="pending"))
        await db.commit()
    assert (await _setup(async_client, account))["mail"] == {
        "connected": False, "state": "pending", "provider": "imap_app_password",
    }
    async with db_session() as db:
        connection = await db.scalar(select(HunterMailConnection).where(HunterMailConnection.user_id == account.user_id))
        connection.state = "active"
        await db.commit()
    assert (await _setup(async_client, account))["mail"]["connected"] is True


@pytest.mark.asyncio
async def test_resumes_count_unarchived_masters_and_name_the_active_one(async_client):
    account = await make_account(async_client, "setup-resumes")
    await _active_master(account.user_id, label="  ", filename="plain.pdf")
    async with db_session() as db:
        db.add(HunterDocument(
            id=uuid.uuid4(), user_id=account.user_id, kind="master_resume", mime="application/pdf",
            filename="old.pdf", content=PDF_BYTES, size_bytes=len(PDF_BYTES), sha256="1" * 64,
            archived_at=utcnow(),
        ))
        await db.commit()
    data = await _setup(async_client, account)
    assert data["active_resume"]["name"] == "plain.pdf"
    assert data["resumes"] == 1


@pytest.mark.asyncio
async def test_complete_needs_profile_resume_core_answers_and_a_job(async_client):
    account = await make_account(async_client, "setup-complete")
    await _profile(account.user_id, regions=["GB"])
    await _active_master(account.user_id, label="Main")
    for key in answers_service.core_keys_for(["GB"]):
        await _answer(async_client, account, key)
    data = await _setup(async_client, account)
    assert data["profile_ready"] is True and data["active_resume"]["name"] == "Main"
    assert data["core_answers"] == {"answered": 7, "total": 7, "missing": []}
    # Mail is optional, but a first job is not.
    assert data["complete"] is False
    await make_application(account.user_id)
    data = await _setup(async_client, account)
    assert data["applications"] == 1
    assert data["mail"]["connected"] is False
    assert data["complete"] is True


@pytest.mark.asyncio
async def test_get_or_create_survives_a_concurrent_insert(async_client, monkeypatch):
    """Two first requests: the loser's insert hits the unique user_id inside its
    savepoint and it reads the winner's row instead of failing."""
    account = await make_account(async_client, "setup-race")
    async with db_session() as db:
        user = await db.get(User, account.user_id)
        winner = await profile_service.get_or_create(db, user)
        winner_id = winner.id

    real_find = profile_service.find
    calls = []

    async def stale_then_real(db, user_id):
        calls.append(user_id)
        # The first read races the winner's commit and sees nothing.
        return None if len(calls) == 1 else await real_find(db, user_id)

    monkeypatch.setattr(profile_service, "find", stale_then_real)
    async with db_session() as db:
        user = await db.get(User, account.user_id)
        profile = await profile_service.get_or_create(db, user)
        assert profile.id == winner_id
    assert len(calls) == 2
    assert await _profile_rows(account.user_id) == 1
