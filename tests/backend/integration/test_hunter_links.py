"""R14: shared-link intake - canonical keys, dedupe, the hourly limit."""

import uuid

import httpx
import pytest
from sqlalchemy import select

from server.models.hunter import HunterPosting
from server.services.hunter import links, postings
from server.services.hunter.common import utcnow
from tests.backend.hunter_helpers import JD_TEXT, db_session, make_account

UUID_A = "0f3c9e2a-1b2c-4d5e-8f90-a1b2c3d4e5f6"


@pytest.mark.parametrize(
    "url, target, key",
    [
        ("https://boards.greenhouse.io/acme/jobs/4012345?gh_src=abc&utm_source=x", "greenhouse", "greenhouse:acme:4012345"),
        ("https://job-boards.greenhouse.io/acme/jobs/4012345", "greenhouse", "greenhouse:acme:4012345"),
        ("https://boards.greenhouse.io/embed/job_app?for=acme&token=4012345", "greenhouse", "greenhouse:acme:4012345"),
        (f"https://jobs.lever.co/acme/{UUID_A}", "lever", f"lever:acme:{UUID_A}"),
        (f"https://jobs.lever.co/acme/{UUID_A}/apply?lever-source=linkedin", "lever", f"lever:acme:{UUID_A}"),
        (f"https://jobs.eu.lever.co/acme/{UUID_A}", "lever", f"lever:acme:{UUID_A}"),
        (f"https://jobs.ashbyhq.com/Acme/{UUID_A}", "ashby", f"ashby:acme:{UUID_A}"),
        (f"https://jobs.ashbyhq.com/acme/{UUID_A}/application", "ashby", f"ashby:acme:{UUID_A}"),
        (
            "https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/US-CA-Santa-Clara/"
            "Senior-Software-Engineer_JR1987654",
            "workday", "workday:nvidia:nvidiaexternalcareersite:JR1987654",
        ),
        (
            "https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite/details/Senior-Software-Engineer_JR1987654",
            "workday", "workday:nvidia:nvidiaexternalcareersite:JR1987654",
        ),
        (
            "https://wd3.myworkdaysite.com/recruiting/acme/External/job/Remote/Backend-Engineer_R-12345",
            "workday", "workday:acme:external:R-12345",
        ),
        (
            "https://wd3.myworkdaysite.com/en-US/recruiting/acme/External/details/Backend-Engineer_R-12345",
            "workday", "workday:acme:external:R-12345",
        ),
        ("https://www.linkedin.com/jobs/view/3912345678/", "linkedin", "linkedin:3912345678"),
        ("https://www.linkedin.com/jobs/view/senior-engineer-at-acme-3912345678?trk=x", "linkedin", "linkedin:3912345678"),
        ("https://www.linkedin.com/jobs/search/?currentJobId=3912345678&keywords=x", "linkedin", "linkedin:3912345678"),
        ("https://www.indeed.com/viewjob?jk=0123456789abcdef&from=serp", "indeed", "indeed:0123456789abcdef"),
        ("https://uk.indeed.com/rc/clk?jk=0123456789ABCDEF", "indeed", "indeed:0123456789abcdef"),
        ("https://www.indeed.com/jobs?q=python&vjk=0123456789abcdef", "indeed", "indeed:0123456789abcdef"),
    ],
)
def test_canonical_keys(url, target, key):
    parsed = links.classify(url)
    assert (parsed.target, parsed.canonical_key) == (target, key)


def test_other_links_key_on_the_normalised_url():
    first = links.classify("https://careers.example.com/jobs/123?utm_campaign=x&b=2&a=1#apply")
    second = links.classify("http://www.careers.example.com/jobs/123/?a=1&b=2")
    assert first.target == "other"
    assert first.canonical_key == second.canonical_key
    assert first.canonical_key.startswith("url:") and len(first.canonical_key) == 68
    different = links.classify("https://careers.example.com/jobs/124")
    assert different.canonical_key != first.canonical_key


def test_first_https_url():
    assert links.first_https_url(None, "See https://jobs.lever.co/acme/x, apply now", "t") == "https://jobs.lever.co/acme/x"
    assert links.first_https_url("http://insecure.example.com", "no link") is None


@pytest.fixture
def no_network(monkeypatch):
    fetched = []

    async def refuse(url, **kwargs):
        fetched.append(url)
        raise postings.FetchRefused("test")

    monkeypatch.setattr(postings, "guarded_get", refuse)
    return fetched


async def _post(async_client, account, **body):
    return await async_client.post("/api/hunter/links", json={"via": "paste", **body}, headers=account.headers)


@pytest.mark.asyncio
async def test_a_new_link_is_201_and_a_repeat_is_200_with_its_status(async_client, no_network):
    account = await make_account(async_client, "links-dedupe")
    first = await _post(
        async_client, account, url="https://boards.greenhouse.io/acme/jobs/4012345?utm_source=a",
        title="Backend Engineer", text=JD_TEXT * 2,
    )
    assert first.status_code == 201, first.text
    body = first.json()
    assert body["created"] is True and body["status"] == "queued"
    assert body["canonical_key"] == "greenhouse:acme:4012345"

    repeat = await _post(async_client, account, url="https://job-boards.greenhouse.io/acme/jobs/4012345", via="bookmarklet")
    assert repeat.status_code == 200
    assert repeat.json() == {**body, "created": False}


@pytest.mark.asyncio
async def test_an_indeed_link_is_never_fetched_and_waits_for_text(async_client, no_network):
    account = await make_account(async_client, "links-indeed")
    response = await _post(async_client, account, url="https://www.indeed.com/viewjob?jk=0123456789abcdef", via="share_target")
    assert response.status_code == 201
    assert response.json()["status"] == "needs_input"
    assert response.json()["block_reason"] == "jd_text_required"
    assert no_network == []


@pytest.mark.asyncio
async def test_links_are_limited_to_60_an_hour(async_client, no_network):
    account = await make_account(async_client, "links-limit")
    async with db_session() as db:
        for _ in range(60):
            db.add(HunterPosting(
                id=uuid.uuid4(), user_id=account.user_id, canonical_key=f"url:{uuid.uuid4().hex}", source="link",
                target="other", created_at=utcnow(),
            ))
        await db.commit()
    response = await _post(async_client, account, url="https://careers.example.com/jobs/999")
    assert response.status_code == 429
    assert response.json()["detail"] == "link_rate_limited"


@pytest.mark.asyncio
async def test_link_intake_is_per_user(async_client, no_network):
    first = await make_account(async_client, "links-a")
    second = await make_account(async_client, "links-b")
    url = "https://careers.example.com/jobs/shared"
    assert (await _post(async_client, first, url=url)).status_code == 201
    assert (await _post(async_client, second, url=url)).status_code == 201


@pytest.mark.asyncio
@pytest.mark.parametrize("apply_href, kept", [
    ("https://careers.acme.example/jobs/42/apply", True),
    ("https://boards.greenhouse.io/acme/jobs/4012345", True),
    ("https://acme-careers.example.net/sign-in", False),
], ids=["same-host", "known-ats", "elsewhere"])
async def test_an_apply_link_is_kept_only_on_the_posting_host_or_a_known_ats(
    async_client, no_network, apply_href, kept
):
    """The apply link comes from the page that shared it, so it cannot send
    "Open posting" to an arbitrary host."""
    account = await make_account(async_client, f"links-apply-{uuid.uuid4().hex[:6]}")
    shared = "https://careers.acme.example/jobs/42"
    response = await _post(async_client, account, url=shared, apply_href=apply_href, text=JD_TEXT * 2)
    assert response.status_code == 201, response.text
    async with db_session() as db:
        posting = await db.scalar(
            select(HunterPosting).where(HunterPosting.id == uuid.UUID(response.json()["posting_id"]))
        )
    assert (posting.apply_url == apply_href) is kept
    if not kept:
        assert posting.apply_url == posting.canonical_url


@pytest.mark.asyncio
async def test_only_web_links_are_accepted(async_client, no_network):
    account = await make_account(async_client, "links-scheme")
    for url in ("javascript:alert(1)", "ftp://example.com/job", "file:///etc/passwd"):
        assert (await _post(async_client, account, url=url)).status_code == 422


@pytest.mark.asyncio
async def test_extension_via(async_client, no_network):
    """R103: the browser extension's intake is `via='extension'`, recorded on the
    posting and the `created` event; a LinkedIn link from it waits for text (R15)."""
    from server.models.hunter import HunterApplicationEvent

    account = await make_account(async_client, "links-extension")
    response = await _post(
        async_client, account, url="https://www.linkedin.com/jobs/view/3912345678/", title="Backend Engineer",
        via="extension",
    )
    assert response.status_code == 201, response.text
    body = response.json()
    assert (body["status"], body["block_reason"]) == ("needs_input", "jd_text_required")
    async with db_session() as db:
        posting = await db.scalar(select(HunterPosting).where(HunterPosting.user_id == account.user_id))
        created = await db.scalar(
            select(HunterApplicationEvent).where(
                HunterApplicationEvent.user_id == account.user_id, HunterApplicationEvent.event_type == "created"
            )
        )
    assert posting.source_kind == "extension"
    assert created.details["via"] == "extension"


@pytest.mark.parametrize("url, target, key, external_id, board", [
    ("https://careers-acme.icims.com/jobs/1234/software-engineer/job?hub=7&utm_source=x",
     "icims", "icims:careers-acme:1234", "1234", "careers-acme"),
    ("https://career4.successfactors.com/career?company=AcmeCorp&career_job_req_id=5521&career_ns=job_listing",
     "successfactors", "successfactors:acmecorp:5521", "5521", "acmecorp"),
    ("https://acme.taleo.net/careersection/2/jobdetail.ftl?job=240012&lang=en",
     "taleo", "taleo:acme:2:240012", "240012", "acme"),
    ("https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/12345",
     "oracle", "oracle:eeho.fa.us2:cx_1:12345", "12345", "eeho.fa.us2"),
    ("https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/requisitions/preview/999",
     "oracle", "oracle:eeho.fa.us2:cx_1:999", "999", "eeho.fa.us2"),
])
def test_phase_3_portal_keys(url, target, key, external_id, board):
    parsed = links.classify(url)
    assert (parsed.target, parsed.canonical_key, parsed.external_id, parsed.board) == (
        target, key, external_id, board)


@pytest.mark.parametrize("url, target", [
    ("https://careers-acme.icims.com/about", "icims"),
    ("https://career4.successfactors.com/career?company=AcmeCorp", "successfactors"),
    ("https://acme.taleo.net/careersection/2/joblist.ftl", "taleo"),
    ("https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1", "oracle"),
    ("https://eeho.fa.us2.oraclecloud.com/fscmUI/faces/Home", "other"),
    ("https://evil.com/hcmUI/CandidateExperience/en/sites/CX_1/job/1", "other"),
    # S38/F2: Object Storage (a pre-authenticated URL) is not Oracle, wherever the marker is.
    ("https://objectstorage.us-ashburn-1.oraclecloud.com/p/Zx9PAR/n/x/b/y/o/hcmUI/CandidateExperience/en/sites/CX/job/1", "other"),
    ("https://objectstorage.us-ashburn-1.oraclecloud.com/p/Zx9PAR/n/x/b/y/o/x/hcmUI/CandidateExperience/en/sites/CX/job/1", "other"),
    ("https://eeho.fa.us2.oraclecloud.com/x/hcmUI/CandidateExperience/en/sites/CX_1/job/1", "other"),
    ("https://eeho.fa.oci.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/1", "other"),
])
def test_other_paths_on_portal_hosts_key_on_the_url(url, target):
    parsed = links.classify(url)
    assert parsed.target == target and parsed.canonical_key.startswith("url:")


def test_an_in_shape_oracle_tenant_in_any_case_still_keys_as_oracle():
    parsed = links.classify("https://FA-EQFZ-SAASFAPROD1.fa.ocs.oraclecloud.com./hcmUI/CandidateExperience/en/sites/CX_1/job/7")
    assert (parsed.target, parsed.canonical_key) == ("oracle", "oracle:fa-eqfz-saasfaprod1.fa.ocs:cx_1:7")


# --- board-root URLs (spec 2026-10-28, R2) ----------------------------------------------------


@pytest.mark.parametrize("url, target, board, region", [
    ("https://boards.greenhouse.io/acme", "greenhouse", "acme", None),
    ("https://job-boards.greenhouse.io/Acme/", "greenhouse", "acme", None),
    ("https://job-boards.eu.greenhouse.io/acme", "greenhouse", "acme", "eu"),
    ("https://jobs.lever.co/acme", "lever", "acme", None),
    ("https://jobs.eu.lever.co/acme", "lever", "acme", "eu"),
    ("https://jobs.ashbyhq.com/Acme", "ashby", "Acme", None),
])
def test_board_root_urls_name_their_board(url, target, board, region):
    parsed = links.classify(url)
    assert (parsed.target, parsed.board, parsed.region, parsed.external_id) == (target, board, region, None)
    # The canonical key is still the URL's: a board page is no job.
    assert parsed.canonical_key == links.url_key(url)


@pytest.mark.parametrize("url", [
    "https://boards.greenhouse.io.evil.com/acme",
    "https://evilboards.greenhouse.io/acme",
    "https://jobs.lever.co.evil.com/acme",
    "https://jobs.ashbyhq.com.evil.com/Acme",
    "https://boards.greenhouse.io/embed",
    "https://boards.greenhouse.io/acme/departments",
    "https://jobs.lever.co/acme.co",
])
def test_lookalike_hosts_name_no_board(url):
    assert links.classify(url).board is None


def _guest_page(apply_target: str) -> str:
    """A LinkedIn guest job page whose offsite apply link leads to `apply_target`."""
    from urllib.parse import quote

    external = (
        f"https://www.linkedin.com/jobs/view/externalApply/3912345678?url={quote(apply_target, safe='')}"
        "&amp;urlHash=AbCd&amp;refId=x"
    )
    return (
        '<html><body><h2 class="top-card-layout__title">Senior Software Engineer</h2>'
        '<a class="topcard__org-name-link" href="https://www.linkedin.com/company/acme">Acme</a>'
        '<span class="topcard__flavor--bullet">Austin, TX</span>'
        f'<code id="applyUrl" style="display: none"><!--"{external}"--></code>'
        f'<div class="show-more-less-html__markup">{JD_TEXT}</div></body></html>'
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("apply_target, kept, harvested", [
    ("https://acme.wd5.myworkdayjobs.com/en-US/External/job/Austin-TX/Engineer_R-1234",
     "https://acme.wd5.myworkdayjobs.com/en-US/External/job/Austin-TX/Engineer_R-1234", False),
    ("https://boards.greenhouse.io/acme/jobs/4012345?gh_src=linkedin",
     "https://boards.greenhouse.io/embed/job_app?for=acme&token=4012345", True),
    ("https://careers.acme.example/jobs/42/apply", None, False),
    # Python reads boards.greenhouse.io as the host; a browser opens evil.example.
    ("https://evil.example\\@boards.greenhouse.io/acme/jobs/4012345", None, False),
    ("https://evil.example@boards.greenhouse.io/acme/jobs/4012345", None, False),
    ("https://boards.greenhouse.io/acme/jobs/4012345\tx", None, False),
], ids=["workday", "greenhouse", "not-an-ats", "backslash", "userinfo", "control-char"])
async def test_linkedin_guest_page_apply_link_becomes_the_apply_url(async_client, apply_target, kept, harvested):
    """Spec 2026-10-28, R9 (direct twin): the guest page's `externalApply`
    link names the employer's ATS. It becomes the posting's and the
    application's apply link - never fetched, and rebuilt from the parsed job
    rather than kept as the poster wrote it - while the target stays
    `linkedin`; any other site, or a link a browser could read with another
    host (a backslash, userinfo, a control character), leaves LinkedIn's own URL."""
    from server.models.hunter import HunterApplication, HunterUserBoard
    from server.models.user import User
    from server.schemas.hunter import LinkIn
    from server.services.hunter import executors
    from tests.backend.hunter_helpers import Vendor, public_resolver

    account = await make_account(async_client, f"links-guest-{uuid.uuid4().hex[:6]}")
    vendor = Vendor()
    vendor.routes["/jobs-guest/jobs/api/jobPosting/3912345678"] = lambda _request: httpx.Response(
        200, text=_guest_page(apply_target)
    )
    async with db_session() as db:
        user = await db.get(User, account.user_id)
        out, created = await postings.ingest(
            db, user, LinkIn(url="https://www.linkedin.com/jobs/view/3912345678/", via="paste"),
            transport=vendor.transport, resolver=public_resolver,
        )
    assert created and out.target == "linkedin" and out.status == "queued"
    # One request, to LinkedIn's guest endpoint; the apply link is only read.
    assert [request.url.host for request in vendor.requests] == ["www.linkedin.com"]
    async with db_session() as db:
        posting = await db.get(HunterPosting, out.posting_id)
        application = await db.get(HunterApplication, out.application_id)
        boards = (await db.execute(select(HunterUserBoard).where(HunterUserBoard.user_id == account.user_id))).scalars().all()
    expected = kept or "https://www.linkedin.com/jobs/view/3912345678"
    assert posting.apply_url == application.apply_url == expected
    assert (posting.target, application.target) == ("linkedin", "linkedin")
    assert (posting.title, posting.company, posting.locations) == ("Senior Software Engineer", "Acme", ["Austin, TX"])
    assert executors.executor_for(application.target, application.apply_url) is None
    assert bool(boards) is harvested


@pytest.mark.asyncio
async def test_postings_list_names_the_employer_twin(async_client):
    """Spec 2026-10-28: `PostingOut` carries the match state; an aliased
    LinkedIn posting names its twin's ATS, a `late` one the ATS it found, and
    the posting the match made says where the job was first seen."""
    account = await make_account(async_client, "links-employer-out")
    now = utcnow()

    def posting(key, target, **values):
        url = f"https://example.test/{key}"
        return HunterPosting(
            id=uuid.uuid4(), user_id=account.user_id, canonical_key=key, source="link", target=target,
            shared_url=url, canonical_url=url, apply_url=url, locations=[], first_seen_at=now, last_seen_at=now,
            created_at=now, **values,
        )

    twin = posting("greenhouse:acme:4012345", "greenhouse", source_kind="employer_match")
    aliased = posting("linkedin:3912345601", "linkedin", source_kind="paste", employer_match_state="matched")
    late = posting(
        "linkedin:3912345602", "linkedin", source_kind="job_alert", employer_match_state="late",
        employer_twin={"canonical_key": "lever:acme:x", "ats": "lever"},
    )
    plain = posting("linkedin:3912345603", "linkedin", source_kind="paste")
    async with db_session() as db:
        db.add_all([twin, late, plain])
        await db.flush()
        aliased.duplicate_of_id = twin.id
        db.add(aliased)
        await db.commit()

    response = await async_client.get("/api/hunter/postings", headers=account.headers)
    assert response.status_code == 200, response.text
    by_key = {
        item["canonical_key"]: (item["employer_match_state"], item["employer_target"], item["found_on"])
        for item in response.json()["items"]
    }
    assert by_key == {
        # The employer's posting reads the alias's state, names its own ATS
        # and where the job was first seen - as `ApplicationSummary` does.
        "greenhouse:acme:4012345": ("matched", "greenhouse", "linkedin"),
        "linkedin:3912345601": ("matched", "greenhouse", None),
        "linkedin:3912345602": ("late", "lever", None),
        "linkedin:3912345603": ("unchecked", None, None),
    }
