"""Unit tests for Hunter job enrichment service and endpoints."""

from unittest.mock import AsyncMock, MagicMock, patch
import uuid
import httpx
import pytest

from server.models.hunter import HunterApplication, HunterPosting
from server.models.user import User
from server.services.hunter import enrichment


def test_clean_html():
    raw = "<h1>Software &amp; Data Engineer</h1><p>Line 1<br/>Line 2</p><div>More &gt; text</div>"
    cleaned = enrichment.clean_html(raw)
    assert "Software & Data Engineer" in cleaned
    assert "Line 1\nLine 2" in cleaned
    assert "More > text" in cleaned
    assert "<" not in cleaned


def test_extract_linkedin_job_id():
    # 1. Direct external_id
    p1 = MagicMock(spec=HunterPosting)
    p1.external_id = "4467798009"
    assert enrichment.extract_linkedin_job_id(p1) == "4467798009"

    # 2. Canonical URL with /view/
    p2 = MagicMock(spec=HunterPosting)
    p2.external_id = None
    p2.canonical_url = "https://www.linkedin.com/jobs/view/4445259027?refId=abc"
    p2.shared_url = None
    p2.apply_url = None
    assert enrichment.extract_linkedin_job_id(p2) == "4445259027"

    # 3. CurrentJobId query parameter
    p3 = MagicMock(spec=HunterPosting)
    p3.external_id = None
    p3.canonical_url = None
    p3.shared_url = "https://www.linkedin.com/jobs/search/?currentJobId=4460366878"
    p3.apply_url = None
    assert enrichment.extract_linkedin_job_id(p3) == "4460366878"


@pytest.mark.asyncio
async def test_fetch_linkedin_job_success():
    sample_html = """
    <html>
      <h2 class="top-card-layout__title">Staff Python Engineer</h2>
      <a class="topcard__org-name-link">Acme Corp</a>
      <span class="topcard__flavor--bullet">New York, NY</span>
      <div class="show-more-less-html__markup">
        We are seeking a Staff Python Engineer (Remote eligible) to lead cloud development.
      </div>
    </html>
    """

    def handler(request: httpx.Request):
        assert "4467798009" in str(request.url)
        return httpx.Response(200, text=sample_html)

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as client:
        data = await enrichment.fetch_linkedin_job(client, "4467798009")

    assert data is not None
    assert data["status"] == "active"
    assert data["title"] == "Staff Python Engineer"
    assert data["company"] == "Acme Corp"
    assert "We are seeking a Staff Python Engineer" in data["jd_text"]
    assert data["workplace_type"] == "remote"
    assert data["locations"] == ["New York, NY"]


@pytest.mark.asyncio
async def test_fetch_linkedin_job_expired():
    def handler(request: httpx.Request):
        return httpx.Response(404, text="Not Found")

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as client:
        data = await enrichment.fetch_linkedin_job(client, "9999999999")

    assert data == {"status": "expired"}


@pytest.mark.asyncio
async def test_enrich_application_updates_and_transitions():
    user = MagicMock(spec=User)
    user.id = uuid.uuid4()
    user.email = "test@example.com"

    posting = MagicMock(spec=HunterPosting)
    posting.external_id = "4467798009"
    posting.canonical_url = "https://www.linkedin.com/jobs/view/4467798009"
    posting.title = "Job at www.linkedin.com"
    posting.company = None
    posting.company_key = None
    posting.workplace_type = None
    posting.locations = None
    posting.jd_text = None
    posting.closed_at = None

    app = MagicMock(spec=HunterApplication)
    app.id = uuid.uuid4()
    app.status = "needs_input"
    app.fit_score = None
    app.block_reason = "jd_text_required"
    app.enrich_attempts = 1
    app.enrich_next_at = None

    db = AsyncMock()

    sample_html = """
    <html>
      <h2 class="top-card-layout__title">Senior Cloud Architect</h2>
      <a class="topcard__org-name-link">Google</a>
      <div class="show-more-less-html__markup">Build scalable cloud systems.</div>
    </html>
    """

    transport = httpx.MockTransport(lambda req: httpx.Response(200, text=sample_html))
    async with httpx.AsyncClient(transport=transport) as client:
        with patch("server.services.hunter.postings.score_fit", new_callable=AsyncMock) as mock_fit, \
             patch("server.services.hunter.pipeline.transition", new_callable=AsyncMock) as mock_trans:
            success = await enrichment.enrich_application(db, user, app, posting, client)

    assert success is True
    assert posting.title == "Senior Cloud Architect"
    assert posting.company == "Google"
    assert posting.company_key == "google"
    assert posting.jd_text == "Build scalable cloud systems."
    assert posting.jd_source == "page"
    assert posting.resolution_state == "resolved"
    assert app.enrich_attempts == 0
    assert app.enrich_next_at is None
    mock_fit.assert_awaited_once_with(db, user, posting, app)
    mock_trans.assert_awaited_once_with(
        db, app, "queued", actor="user", details={"via": "enrich_hunter_jobs", "fit_score": app.fit_score}
    )
    assert app.block_reason is None
    db.commit.assert_awaited()


@pytest.mark.asyncio
async def test_enrich_application_throttling_raises():
    user = MagicMock(spec=User)
    posting = MagicMock(spec=HunterPosting)
    posting.external_id = "4467798009"
    posting.closed_at = None
    app = MagicMock(spec=HunterApplication)
    app.enrich_attempts = 0
    db = AsyncMock()

    for code in (429, 999):
        transport = httpx.MockTransport(lambda req, c=code: httpx.Response(c, text="Blocked"))
        async with httpx.AsyncClient(transport=transport) as client:
            with pytest.raises(enrichment.LinkedInThrottled):
                await enrichment.enrich_application(db, user, app, posting, client)
        # Verify attempt was NOT incremented on throttling
        assert app.enrich_attempts == 0


@pytest.mark.asyncio
async def test_enrich_application_expired_closes_posting():
    user = MagicMock(spec=User)
    posting = MagicMock(spec=HunterPosting)
    posting.external_id = "4467798009"
    posting.closed_at = None
    app = MagicMock(spec=HunterApplication)
    app.enrich_attempts = 0
    db = AsyncMock()

    transport = httpx.MockTransport(lambda req: httpx.Response(404, text="Not Found"))
    async with httpx.AsyncClient(transport=transport) as client:
        success = await enrichment.enrich_application(db, user, app, posting, client)

    assert success is False
    assert posting.closed_at is not None
    assert app.enrich_attempts == 0
    db.commit.assert_awaited()
