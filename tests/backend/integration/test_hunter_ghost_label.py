"""R80 storage: every posting gets `ghost_score` / `ghost_reasons`; a pasted
link is labelled, never filtered."""

from datetime import timedelta

import pytest
from sqlalchemy import select

from server.models.hunter import HunterApplication, HunterPosting
from server.services.hunter import filters, postings
from server.services.hunter.common import utcnow
from tests.backend.hunter_helpers import db_session, make_account, make_application


async def _posting(application_id) -> tuple[HunterPosting, HunterApplication]:
    async with db_session() as db:
        application = await db.get(HunterApplication, application_id)
        return await db.get(HunterPosting, application.posting_id), application


@pytest.mark.asyncio
async def test_a_pasted_link_is_labelled_and_left_in_the_pipeline(async_client):
    account = await make_account(async_client, "ghost-link")
    response = await async_client.post(
        "/api/hunter/links", json={"url": "https://www.indeed.com/viewjob?jk=0123456789abcdef", "via": "share_target"},
        headers=account.headers,
    )
    assert response.status_code == 201, response.text
    async with db_session() as db:
        posting = await db.scalar(select(HunterPosting).where(HunterPosting.user_id == account.user_id))
    assert posting.ghost_score == 0 and posting.ghost_reasons == []
    assert response.json()["status"] == "needs_input"


@pytest.mark.asyncio
async def test_label_ghost_finds_a_repost_under_another_id(async_client):
    account = await make_account(async_client, "ghost-repost")
    now = utcnow()
    old = await make_application(account.user_id, title="Senior Backend Engineer", external_id="100")
    new = await make_application(account.user_id, title="Senior  backend engineer!", external_id="200")
    same = await make_application(account.user_id, title="Senior Backend Engineer", external_id="200",
                                  company="Other Co")
    async with db_session() as db:
        for application_id in (old, new, same):
            application = await db.get(HunterApplication, application_id)
            posting = await db.get(HunterPosting, application.posting_id)
            posting.first_seen_at = now - timedelta(days=95 if application_id == old else 1)
            posting.posted_at = now - timedelta(days=95 if application_id == old else 1)
            posting.apply_url = "https://boards.greenhouse.io/acme/jobs/1"
        await db.commit()

    async with db_session() as db:
        application = await db.get(HunterApplication, new)
        posting = await db.get(HunterPosting, application.posting_id)
        # The old one was first seen 95 days ago: outside the 90-day window.
        await postings.label_ghost(db, posting, now=now)
        assert posting.ghost_reasons == []
        stale = await db.get(HunterPosting, (await db.get(HunterApplication, old)).posting_id)
        stale.first_seen_at = now - timedelta(days=30)
        await db.flush()
        facts = await postings.label_ghost(db, posting, now=now)
        assert facts.reposted is True
        assert (posting.ghost_score, posting.ghost_reasons) == (25, ["reposted"])
        # The old posting itself: 95 days since posting, and the new one reposts it.
        await postings.label_ghost(db, stale, now=now)
        assert (stale.ghost_score, stale.ghost_reasons) == (70, ["age_over_90_days", "reposted"])
        assert filters.evaluate(
            await postings.ghost_facts(db, stale, now=now), {"hide_ghost": True}, user_pasted=False
        ).reason_code == "ghost_suspected"
        await db.commit()


@pytest.mark.asyncio
async def test_relisted_and_no_apply_url(async_client):
    account = await make_account(async_client, "ghost-relist")
    application_id = await make_application(account.user_id, jd_text="Join our talent community.")
    now = utcnow()
    async with db_session() as db:
        application = await db.get(HunterApplication, application_id)
        posting = await db.get(HunterPosting, application.posting_id)
        posting.closed_at = now - timedelta(days=3)
        posting.last_seen_at = now - timedelta(days=1)
        await postings.label_ghost(db, posting, now=now)
        assert (posting.ghost_score, posting.ghost_reasons) == (45, ["evergreen_text", "relisted", "no_apply_url"])
        await db.commit()
