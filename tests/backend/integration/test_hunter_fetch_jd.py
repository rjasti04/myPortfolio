"""Integration tests for POST /hunter/applications/{id}/fetch-jd and JD provenance (R1–R5)."""

import copy
import hashlib
import uuid

import pytest

from server.models.hunter import HunterApplication, HunterDocument, HunterPosting
from server.schemas.hunter import TailorIn
from server.services.hunter import applications as applications_service
from server.services.hunter import tailor
from server.services.hunter.postings import JobDescription
from tests.backend.hunter_helpers import SAMPLE_RESUME, db_session, make_account, make_application, make_master, stub_converse


@pytest.fixture
def bedrock(monkeypatch):
    return stub_converse(monkeypatch, lambda *_args, **_kwargs: copy.deepcopy(SAMPLE_RESUME))


@pytest.mark.asyncio
async def test_fetch_jd_requires_superuser(async_client):
    app_id = uuid.uuid4()
    # Anonymous -> 401
    resp = await async_client.post(f"/api/hunter/applications/{app_id}/fetch-jd")
    assert resp.status_code == 401


@pytest.mark.asyncio
async def test_fetch_jd_returns_404_for_unowned(async_client):
    account1 = await make_account(async_client, "owner-fetch-1")
    account2 = await make_account(async_client, "owner-fetch-2")
    app_id = await make_application(account1.user_id, status="needs_input", block_reason="jd_text_required")

    # account2 calling on account1's application -> 404
    resp = await async_client.post(
        f"/api/hunter/applications/{app_id}/fetch-jd",
        headers=account2.headers,
    )
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_fetch_jd_success_clears_block_and_queues(async_client, monkeypatch):
    account = await make_account(async_client, "fetch-success")
    app_id = await make_application(
        account.user_id,
        status="needs_input",
        block_reason="jd_text_required",
        jd_text="",
    )

    # Set canonical_url on the posting
    async with db_session() as db:
        app = await db.get(HunterApplication, app_id)
        posting = await db.get(HunterPosting, app.posting_id)
        posting.canonical_url = "https://boards.greenhouse.io/acme/jobs/12345"
        posting.locations = []
        await db.commit()

    fetched_text = (
        "Acme Payments is looking for a Staff Distributed Systems Engineer. "
        "You will design real-time data pipelines using Kafka and Python. "
        "Experience with PostgreSQL and high throughput systems is required."
    )

    async def fake_fetch(_link, **_kwargs):
        return JobDescription(
            jd_text=fetched_text,
            jd_source="ats_api",
            title="Staff Distributed Systems Engineer",
            company="Acme Payments",
            locations=["Remote", "New York, NY"],
        )

    monkeypatch.setattr("server.services.hunter.applications.postings_service.fetch_description", fake_fetch)

    resp = await async_client.post(
        f"/api/hunter/applications/{app_id}/fetch-jd",
        headers=account.headers,
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "ok"
    assert data["jd_text"] == fetched_text
    assert data["jd_source"] == "ats_api"
    assert isinstance(data["fit_score"], int)

    async with db_session() as db:
        app = await db.get(HunterApplication, app_id)
        posting = await db.get(HunterPosting, app.posting_id)

    assert app.status == "queued"
    assert app.block_reason is None
    assert posting.jd_text == fetched_text
    assert posting.jd_sha256 == hashlib.sha256(fetched_text.encode("utf-8")).hexdigest()
    assert posting.locations == ["Remote", "New York, NY"]


@pytest.mark.asyncio
async def test_fetch_jd_blocked_retains_needs_input(async_client, monkeypatch):
    account = await make_account(async_client, "fetch-blocked")
    app_id = await make_application(
        account.user_id,
        status="needs_input",
        block_reason="jd_text_required",
        jd_text="",
    )

    async with db_session() as db:
        app = await db.get(HunterApplication, app_id)
        posting = await db.get(HunterPosting, app.posting_id)
        posting.canonical_url = "https://example.com/blocked-job"
        await db.commit()

    async def fake_fetch(_link, **_kwargs):
        return JobDescription(block_reason="cloudflare", jd_text=None)

    monkeypatch.setattr("server.services.hunter.applications.postings_service.fetch_description", fake_fetch)

    resp = await async_client.post(
        f"/api/hunter/applications/{app_id}/fetch-jd",
        headers=account.headers,
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "blocked"
    assert data["reason"] == "cloudflare"
    assert "automated retrieval" in data["message"].lower()

    async with db_session() as db:
        app = await db.get(HunterApplication, app_id)
        posting = await db.get(HunterPosting, app.posting_id)

    assert app.status == "needs_input"
    assert app.block_reason == "jd_text_required"
    assert not posting.jd_text


@pytest.mark.asyncio
async def test_tailoring_records_jd_sha256_and_truncation_flag(async_client, monkeypatch, bedrock):
    account = await make_account(async_client, "provenance-test")
    await make_master(async_client, account)
    app_id = await make_application(account.user_id, status="queued")

    # Long JD exceeding 30,000 characters
    long_jd = "Python engineering role with distributed systems requirements. " * 600
    assert len(long_jd) > tailor.JD_PROMPT_CHARS

    async with db_session() as db:
        app = await db.get(HunterApplication, app_id)
        posting = await db.get(HunterPosting, app.posting_id)
        posting.jd_text = long_jd
        await db.commit()

    async def mock_model(_db, _profile, master, jd_text, _level):
        resume = tailor.select_and_reorder(master, jd_text, [])
        return tailor.TailoringOutcome(resume, None, [], None)

    monkeypatch.setattr(applications_service, "_model_tailoring", mock_model)

    async with db_session() as db:
        from server.models.user import User
        user = await db.get(User, account.user_id)
        package_out = await applications_service.tailor_application(
            db, user, app_id, TailorIn(rewrite_level=2)
        )

    expected_sha = hashlib.sha256(long_jd.encode("utf-8")).hexdigest()
    assert package_out.package.verification["tailoring"]["jd_sha256"] == expected_sha
    assert package_out.package.verification["tailoring"]["jd_truncated"] is True

    async with db_session() as db:
        app = await db.get(HunterApplication, app_id)
        doc = await db.get(HunterDocument, app.document_id)

    assert doc.verification["tailoring"]["jd_sha256"] == expected_sha
    assert doc.verification["tailoring"]["jd_truncated"] is True
