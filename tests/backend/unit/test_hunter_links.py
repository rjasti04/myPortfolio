"""Tests for Hunter link canonicalization, deduplication, and rate limiting (R14)."""
from contextlib import asynccontextmanager
import uuid
from fastapi import HTTPException
from pydantic import HttpUrl
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from server.db.database import get_db
from server.main import app
from server.models.user import User
from server.schemas.hunter import LinkIn
from server.services.hunter.links import (
    canonicalize_job_url,
    ingest_link,
)


@asynccontextmanager
async def _test_db():
    gen = app.dependency_overrides[get_db]()
    db = await anext(gen)
    try:
        yield db
    finally:
        try:
            await anext(gen)
        except StopAsyncIteration:
            pass


async def _create_user(db: AsyncSession) -> User:
    user = User(
        id=uuid.uuid4(),
        email=f"hunter-link-{uuid.uuid4()}@example.com",
        hashed_password="test-hash",
        is_active=True,
    )
    db.add(user)
    await db.commit()
    await db.refresh(user)
    return user


def test_canonicalize_greenhouse():
    url1 = "https://boards.greenhouse.io/stripe/jobs/1234567?gh_src=something"
    key1, kind1, _ = canonicalize_job_url(url1)
    assert key1 == "greenhouse:stripe:1234567"
    assert kind1 == "greenhouse"

    url2 = "https://job-boards.greenhouse.io/databricks/jobs/7654321"
    key2, _, _ = canonicalize_job_url(url2)
    assert key2 == "greenhouse:databricks:7654321"


def test_canonicalize_lever():
    url = "https://jobs.lever.co/figma/a1b2c3d4-e5f6-7a8b-9c0d-1e2f3a4b5c6d?utm_source=twitter"
    key, kind, _ = canonicalize_job_url(url)
    assert key == "lever:figma:a1b2c3d4-e5f6-7a8b-9c0d-1e2f3a4b5c6d"
    assert kind == "lever"


def test_canonicalize_ashby():
    url = "https://jobs.ashbyhq.com/openai/9f8e7d6c-5b4a-3210-fedc-ba9876543210"
    key, kind, _ = canonicalize_job_url(url)
    assert key == "ashby:openai:9f8e7d6c-5b4a-3210-fedc-ba9876543210"
    assert kind == "ashby"


def test_canonicalize_workday():
    # Format A: *.myworkdayjobs.com
    url_a = "https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/Austin-TX/Senior-Software-Engineer_JR1982731?source=LinkedIn"
    key_a, kind_a, _ = canonicalize_job_url(url_a)
    assert key_a == "workday:nvidia:NVIDIAExternalCareerSite:JR1982731"
    assert kind_a == "workday"

    # Format B: myworkdaysite.com/recruiting/<tenant>
    url_b = "https://myworkdaysite.com/recruiting/apple/Careers/job/Cupertino-CA/Systems-Engineer_R-554433"
    key_b, kind_b, _ = canonicalize_job_url(url_b)
    assert key_b == "workday:apple:Careers:R-554433"
    assert kind_b == "workday"


def test_canonicalize_linkedin():
    url1 = "https://www.linkedin.com/jobs/view/3920192837?trackingId=abc"
    key1, kind1, _ = canonicalize_job_url(url1)
    assert key1 == "linkedin:3920192837"
    assert kind1 == "linkedin"

    url2 = "https://www.linkedin.com/jobs/search/?currentJobId=9876543210"
    key2, _, _ = canonicalize_job_url(url2)
    assert key2 == "linkedin:9876543210"


def test_canonicalize_indeed():
    url1 = "https://www.indeed.com/viewjob?jk=a1b2c3d4e5f67890&tk=123"
    key1, kind1, _ = canonicalize_job_url(url1)
    assert key1 == "indeed:a1b2c3d4e5f67890"
    assert kind1 == "indeed"


def test_canonicalize_generic_url():
    url = "https://careers.acme.corp/openings/123?utm_campaign=winter&ref=friend"
    key, kind, _ = canonicalize_job_url(url)
    assert key.startswith("url:")
    assert kind == "url"
    assert len(key.split(":")[1]) == 64


@pytest.mark.asyncio
async def test_repeat_link_returns_existing_application(async_client):
    async with _test_db() as db:
        user = await _create_user(db)
        link = LinkIn(
            url=HttpUrl("https://boards.greenhouse.io/airbnb/jobs/5551234"),
            title="Full Stack Engineer",
            via="paste",
        )

        res1 = await ingest_link(db, user.id, link)
        await db.commit()
        assert res1["is_repeat"] is False
        assert res1["status"] == "discovered"
        assert res1["canonical_key"] == "greenhouse:airbnb:5551234"

        # Submit same link again
        res2 = await ingest_link(db, user.id, link)
        assert res2["is_repeat"] is True
        assert res2["status"] == "discovered"
        assert res2["application_id"] == res1["application_id"]
        assert res2["posting_id"] == res1["posting_id"]


@pytest.mark.asyncio
async def test_link_intake_hourly_rate_limit(async_client):
    async with _test_db() as db:
        user = await _create_user(db)

        # Ingest 60 unique links
        for i in range(60):
            link = LinkIn(
                url=HttpUrl(f"https://jobs.lever.co/company/job-{i}-{uuid.uuid4()}"),
                via="paste",
            )
            await ingest_link(db, user.id, link)
        await db.commit()

        # 61st link exceeds limit -> 429
        overflow_link = LinkIn(
            url=HttpUrl("https://jobs.lever.co/company/job-overflow"),
            via="paste",
        )
        with pytest.raises(HTTPException) as exc_info:
            await ingest_link(db, user.id, overflow_link)
        assert exc_info.value.status_code == 429
        assert "rate limit exceeded" in exc_info.value.detail.lower()
