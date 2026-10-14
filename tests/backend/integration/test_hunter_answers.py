"""R11 (answer bank), plus the profile and catalog routes that feed it."""

import uuid

import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from server.models.hunter import HunterAnswer
from server.services.hunter import answers as answers_service
from tests.backend.hunter_helpers import db_session, make_account


async def _row(account, key, scope="global"):
    async with db_session() as db:
        return await db.scalar(
            select(HunterAnswer).where(
                HunterAnswer.user_id == account.user_id,
                HunterAnswer.question_key == key,
                HunterAnswer.scope == scope,
            )
        )


async def _put(async_client, account, key, **body):
    return await async_client.put(f"/api/hunter/answers/{key}", json=body, headers=account.headers)


@pytest.mark.asyncio
async def test_a_special_answer_is_stored_only_as_ciphertext(async_client):
    account = await make_account(async_client, "answers-special")
    response = await _put(async_client, account, "race_ethnicity", answer_mode="saved", value="Two or more races")
    assert response.status_code == 200, response.text
    assert response.json()["sensitivity"] == "special"
    row = await _row(account, "race_ethnicity")
    assert row.value_json is None
    assert row.ciphertext is not None and b"Two or more" not in row.ciphertext
    assert row.enc_context["purpose"] == "answers"
    # Round trip: the owner reads it back through the sealer.
    listing = await async_client.get("/api/hunter/answers", headers=account.headers)
    assert listing.headers["cache-control"] == "no-store", "a decrypted special answer is never cached"
    listed = listing.json()["items"]
    assert {item["question_key"]: item["value"] for item in listed}["race_ethnicity"] == "Two or more races"


@pytest.mark.asyncio
async def test_a_normal_answer_is_stored_only_in_value_json(async_client):
    account = await make_account(async_client, "answers-normal")
    response = await _put(
        async_client, account, "linkedin_url", answer_mode="saved", value="https://www.linkedin.com/in/ada"
    )
    assert response.status_code == 200, response.text
    row = await _row(account, "linkedin_url")
    assert row.sensitivity == "normal"
    assert row.value_json == {"value": "https://www.linkedin.com/in/ada"}
    assert row.ciphertext is None and row.wrapped_dek is None


@pytest.mark.asyncio
async def test_the_database_refuses_special_plaintext(async_client):
    account = await make_account(async_client, "answers-check")
    async with db_session() as db:
        db.add(HunterAnswer(
            id=uuid.uuid4(), user_id=account.user_id, question_key="race_ethnicity", scope="global",
            answer_mode="saved", sensitivity="special", value_json={"value": "plaintext"},
        ))
        with pytest.raises(IntegrityError):
            await db.commit()


@pytest.mark.asyncio
async def test_modes_saved_ask_and_decline(async_client):
    account = await make_account(async_client, "answers-modes")
    saved = await _put(async_client, account, "work_auth_us", answer_mode="saved", value=True, value_kind="boolean")
    assert saved.status_code == 200 and saved.json()["answer_mode"] == "saved"
    ask = await _put(async_client, account, "desired_salary_range", answer_mode="ask")
    assert ask.status_code == 200 and ask.json()["value"] is None
    decline = await _put(async_client, account, "protected_veteran_status", answer_mode="decline")
    assert decline.status_code == 200
    assert decline.json()["answer_mode"] == "decline"
    # A saved answer needs a value.
    assert (await _put(async_client, account, "notice_period", answer_mode="saved")).status_code == 422


@pytest.mark.asyncio
async def test_company_scope_is_its_own_answer(async_client):
    account = await make_account(async_client, "answers-scope")
    await _put(async_client, account, "how_did_you_hear", answer_mode="saved", value="LinkedIn")
    scoped = await _put(
        async_client, account, "how_did_you_hear", answer_mode="saved", value="Referral", scope="company:acme"
    )
    assert scoped.status_code == 200 and scoped.json()["scope"] == "company:acme"
    assert (await _row(account, "how_did_you_hear")).value_json == {"value": "LinkedIn"}
    assert (await _row(account, "how_did_you_hear", "company:acme")).value_json == {"value": "Referral"}
    bad = await _put(async_client, account, "how_did_you_hear", answer_mode="ask", scope="company:Not Valid")
    assert bad.status_code == 422


@pytest.mark.asyncio
async def test_unknown_and_custom_questions(async_client):
    account = await make_account(async_client, "answers-custom")
    assert (await _put(async_client, account, "not_a_catalog_key", answer_mode="ask")).status_code == 404
    missing_text = await _put(async_client, account, "custom:favourite-stack", answer_mode="saved", value="x")
    assert missing_text.status_code == 422
    custom = await _put(
        async_client, account, "custom:favourite-stack", answer_mode="saved", value="Python",
        question_text="What is your favourite stack?",
    )
    assert custom.status_code == 200
    row = await _row(account, "custom:favourite-stack")
    assert row.match_hash and len(row.match_hash) == 64


@pytest.mark.asyncio
async def test_an_answer_is_mapped_onto_the_forms_own_option(async_client):
    account = await make_account(async_client, "answers-options")
    response = await _put(async_client, account, "needs_sponsorship_now", answer_mode="saved", value="yes")
    assert response.status_code == 200
    from server.services.hunter import catalog

    options = catalog.question("needs_sponsorship_now")["options"]
    assert response.json()["value"] in options


@pytest.mark.asyncio
async def test_profile_defaults_and_bounds(async_client):
    account = await make_account(async_client, "profile")
    read = await async_client.get("/api/hunter/profile", headers=account.headers)
    assert read.headers["cache-control"] == "no-store"
    profile = read.json()
    assert profile["apply_mode"] == "review_each"
    assert profile["default_rewrite_level"] == 1
    assert profile["contact_email"] == account.email
    assert "auto_strong" not in profile["available_modes"]

    for mode in ("auto_strong", "auto_all"):
        refused = await async_client.put("/api/hunter/profile", json={"apply_mode": mode}, headers=account.headers)
        assert refused.status_code == 409
        assert refused.json()["detail"] == "phase_unavailable"

    updated = await async_client.put(
        "/api/hunter/profile",
        json={"apply_mode": "copilot", "pace_timezone": "America/Chicago", "regions": ["us", "UK"]},
        headers=account.headers,
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["regions"] == ["US", "GB"]

    for body in (
        {"pace_timezone": "Mars/Olympus"},
        {"pace_max_per_day": 26},
        {"pace_active_start_min": 600, "pace_active_end_min": 600},
        {"ai_daily_budget_usd": "99.00"},
    ):
        response = await async_client.put("/api/hunter/profile", json=body, headers=account.headers)
        assert response.status_code == 422, body


@pytest.mark.asyncio
async def test_catalog_route_filters_by_region(async_client):
    account = await make_account(async_client, "catalog-route")
    us = (await async_client.get("/api/hunter/catalog?regions=US", headers=account.headers)).json()
    keys = {question["key"] for question in us["questions"]}
    assert "work_auth_us" in keys and "uk_right_to_work" not in keys
    assert us["count"] == len(us["questions"])
    special = [q for q in us["questions"] if q["sensitivity"] == "special_category"]
    assert special and all(q["default_mode"] == "decline" for q in special)
    core_question = next(q for q in us["questions"] if q["key"] == "work_auth_us")
    assert core_question["core"] is True



@pytest.mark.asyncio
@pytest.mark.parametrize(("regions", "total"), [(["US"], 13), (["GB"], 7), (None, 14)])
async def test_the_core_plan_and_catalog_flags_follow_the_regions(async_client, regions, total):
    """R37: with no form of its own, an application plans the same
    region-filtered core questions the setup checklist counts and the catalog
    marks `core`."""
    account = await make_account(async_client, "answers-plan-regions")
    async with db_session() as db:
        planned = await answers_service.plan(db, account.user_id, None, None, regions=regions)
    keys = [item.question_key for item in planned]
    assert keys == answers_service.core_keys_for(regions) and len(keys) == total
    assert ("work_auth_us" in keys) == (regions != ["GB"])

    query = f"?regions={','.join(regions)}" if regions else ""
    listed = (await async_client.get(f"/api/hunter/catalog{query}", headers=account.headers)).json()
    assert sorted(q["key"] for q in listed["questions"] if q["core"]) == sorted(keys)
