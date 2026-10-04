"""Tests for Hunter SSRF-Guarded JD Fetch Service (R15)."""
import pytest
import httpx

from server.services.hunter.fetch import (
    SSRFValidationError,
    check_dns,
    convert_to_allowlisted_url,
    fetch_job_description,
    is_host_allowlisted,
    is_ip_forbidden,
)


def mock_public_dns(hostname: str) -> list[str]:
    """Stub DNS returning public IP for allowlisted hosts."""
    return ["93.184.216.34"]


def mock_private_dns(hostname: str) -> list[str]:
    """Stub DNS returning loopback / private IP."""
    return ["127.0.0.1"]


def mock_metadata_dns(hostname: str) -> list[str]:
    """Stub DNS returning cloud metadata IP."""
    return ["169.254.169.254"]


def test_ip_forbidden_checks():
    """Verify loopback, private, link-local, and 169.254.169.254 are forbidden (R15)."""
    assert is_ip_forbidden("127.0.0.1")
    assert is_ip_forbidden("10.0.0.1")
    assert is_ip_forbidden("192.168.1.1")
    assert is_ip_forbidden("172.16.0.1")
    assert is_ip_forbidden("169.254.169.254")
    assert is_ip_forbidden("::1")
    assert is_ip_forbidden("::ffff:127.0.0.1")
    assert is_ip_forbidden("invalid_ip")

    # Public IP should be allowed
    assert not is_ip_forbidden("93.184.216.34")
    assert not is_ip_forbidden("8.8.8.8")


def test_check_dns_blocks_forbidden():
    """DNS check raises SSRFValidationError on forbidden IPs."""
    with pytest.raises(SSRFValidationError, match="forbidden IP"):
        check_dns("boards-api.greenhouse.io", dns_resolver=mock_private_dns)

    with pytest.raises(SSRFValidationError, match="forbidden IP"):
        check_dns("api.lever.co", dns_resolver=mock_metadata_dns)

    # Allowed public IP
    check_dns("boards-api.greenhouse.io", dns_resolver=mock_public_dns)


def test_host_allowlist():
    """Check exact and wildcard allowlisted hosts and indeed rejection (R15, §5)."""
    assert is_host_allowlisted("boards-api.greenhouse.io")
    assert is_host_allowlisted("api.lever.co")
    assert is_host_allowlisted("api.eu.lever.co")
    assert is_host_allowlisted("api.ashbyhq.com")
    assert is_host_allowlisted("api.smartrecruiters.com")
    assert is_host_allowlisted("tenant.myworkdayjobs.com")
    assert is_host_allowlisted("sub.myworkdaysite.com")
    assert is_host_allowlisted("jobs.icims.com")
    assert is_host_allowlisted("corp.taleo.net")

    # LinkedIn guest jobPosting API
    assert is_host_allowlisted("www.linkedin.com", "/jobs-guest/jobs/api/jobPosting/12345")
    assert not is_host_allowlisted("www.linkedin.com", "/in/someone")

    # Indeed and unknown hosts rejected
    assert not is_host_allowlisted("indeed.com")
    assert not is_host_allowlisted("www.indeed.com")
    assert not is_host_allowlisted("google.com")
    assert not is_host_allowlisted("evil.com")


def test_url_conversion_to_api():
    """Verify web URLs convert to allowlisted API endpoints."""
    gh = convert_to_allowlisted_url("https://boards.greenhouse.io/stripe/jobs/12345")
    assert gh == "https://boards-api.greenhouse.io/v1/boards/stripe/jobs/12345"

    lever = convert_to_allowlisted_url("https://jobs.lever.co/netflix/abc-123-uuid")
    assert lever == "https://api.lever.co/v0/postings/netflix/abc-123-uuid"

    ashby = convert_to_allowlisted_url("https://jobs.ashbyhq.com/openai/abc-123-uuid")
    assert ashby == "https://api.ashbyhq.com/posting-api/job-board/openai/application-form?jobPostingId=abc-123-uuid"

    li = convert_to_allowlisted_url("https://www.linkedin.com/jobs/view/99887766")
    assert li == "https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/99887766"


@pytest.mark.asyncio
async def test_indeed_url_never_fetched():
    """An indeed.com URL is never fetched -> returns needs_input(jd_text_required) (R15)."""
    res = await fetch_job_description(
        "https://www.indeed.com/viewjob?jk=abcdef0123456789",
        dns_resolver=mock_public_dns,
    )
    assert res.status == "needs_input"
    assert res.reason == "jd_text_required"


@pytest.mark.asyncio
async def test_unrecognized_host_needs_input():
    """Non-allowlisted URL returns needs_input(jd_text_required)."""
    res = await fetch_job_description(
        "https://random-site.org/careers/job123",
        dns_resolver=mock_public_dns,
    )
    assert res.status == "needs_input"
    assert res.reason == "jd_text_required"


@pytest.mark.asyncio
async def test_ssrf_blocked_by_dns():
    """SSRF target resolving to internal IP raises SSRFValidationError."""
    with pytest.raises(SSRFValidationError):
        await fetch_job_description(
            "https://boards-api.greenhouse.io/v1/boards/foo/jobs/1",
            dns_resolver=mock_private_dns,
        )


@pytest.mark.asyncio
async def test_fetch_greenhouse_json_success():
    """Successful Greenhouse JSON fetch extracts content."""
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.host == "boards-api.greenhouse.io"
        return httpx.Response(
            200,
            json={
                "title": "Software Engineer",
                "content": "<p>We are seeking a <strong>Python</strong> developer.</p>",
            },
            headers={"content-type": "application/json"},
        )

    transport = httpx.MockTransport(handler)
    res = await fetch_job_description(
        "https://boards-api.greenhouse.io/v1/boards/stripe/jobs/123",
        dns_resolver=mock_public_dns,
        transport=transport,
    )
    assert res.status == "ok"
    assert "We are seeking a Python developer." in res.text
    assert res.data["title"] == "Software Engineer"


@pytest.mark.asyncio
async def test_linkedin_guest_rules():
    """LinkedIn gets exactly one guest GET; 999/429/403/authwall -> needs_input."""
    # 1. 999 error
    transport_999 = httpx.MockTransport(lambda req: httpx.Response(999, text="Blocked"))
    res = await fetch_job_description(
        "https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/123",
        dns_resolver=mock_public_dns,
        transport=transport_999,
    )
    assert res.status == "needs_input"
    assert res.reason == "jd_text_required"

    # 2. 429 rate limit
    transport_429 = httpx.MockTransport(lambda req: httpx.Response(429, text="Too Many Requests"))
    res2 = await fetch_job_description(
        "https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/123",
        dns_resolver=mock_public_dns,
        transport=transport_429,
    )
    assert res2.status == "needs_input"
    assert res2.reason == "jd_text_required"

    # 3. Authwall page
    transport_authwall = httpx.MockTransport(
        lambda req: httpx.Response(200, text="<html><body>Welcome to authwall checkpoint</body></html>")
    )
    res3 = await fetch_job_description(
        "https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/123",
        dns_resolver=mock_public_dns,
        transport=transport_authwall,
    )
    assert res3.status == "needs_input"
    assert res3.reason == "jd_text_required"

    # 4. Valid guest GET
    transport_ok = httpx.MockTransport(
        lambda req: httpx.Response(200, text="<section class='description'>Awesome Staff Role</section>")
    )
    res4 = await fetch_job_description(
        "https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/123",
        dns_resolver=mock_public_dns,
        transport=transport_ok,
    )
    assert res4.status == "ok"
    assert "Awesome Staff Role" in res4.text


@pytest.mark.asyncio
async def test_redirect_recheck_allowlist():
    """Redirect to non-allowlisted domain stops and returns needs_input."""
    step = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal step
        if step == 0:
            step += 1
            return httpx.Response(302, headers={"Location": "https://evil.com/phish"})
        return httpx.Response(200, text="Secret")

    transport = httpx.MockTransport(handler)
    res = await fetch_job_description(
        "https://api.lever.co/v0/postings/site/uuid",
        dns_resolver=mock_public_dns,
        transport=transport,
    )
    assert res.status == "needs_input"
    assert res.reason == "jd_text_required"


@pytest.mark.asyncio
async def test_body_cap_exceeded():
    """Body exceeding 2 MB returns failed status."""
    big_body = b"x" * (2 * 1024 * 1024 + 100)
    transport = httpx.MockTransport(lambda req: httpx.Response(200, content=big_body))
    res = await fetch_job_description(
        "https://api.lever.co/v0/postings/site/uuid",
        dns_resolver=mock_public_dns,
        transport=transport,
    )
    assert res.status == "failed"
    assert res.reason == "body_size_exceeded"
