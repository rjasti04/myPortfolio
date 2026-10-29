"""Spec 2026-10-28, R16: LinkedIn guest-page enrichment - one guarded attempt
per job, ever, with Hunter's own User-Agent, inside an hourly budget, stopped
by the first throttled answer, with nothing invented and the system as actor."""

import ast
from pathlib import Path
from unittest.mock import MagicMock
from urllib.parse import quote

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import select

from server.models.hunter import HunterApplication, HunterApplicationEvent, HunterPosting, HunterProfile
from server.models.user import User
from server.services.hunter import enrichment, fetch
from server.services.hunter import profile as profile_service
from tests.backend.hunter_helpers import (
    JD_TEXT,
    Vendor,
    db_session,
    make_account,
    make_linkedin_application,
    public_resolver,
)

REPO = Path(__file__).resolve().parents[3]
GUEST_PATH = "/jobs-guest/jobs/api/jobPosting/{}"


def _page(*, title="Staff Python Engineer", company="Acme Corp", location="New York, NY", apply_target=None) -> str:
    parts = ["<html><body>"]
    if title:
        parts.append(f'<h2 class="top-card-layout__title">{title}</h2>')
    if company:
        parts.append(f'<a class="topcard__org-name-link" href="https://www.linkedin.com/company/x">{company}</a>')
    if location:
        parts.append(f'<span class="topcard__flavor--bullet">{location}</span>')
    if apply_target:
        external = f"https://www.linkedin.com/jobs/view/externalApply/1?url={quote(apply_target, safe='')}&urlHash=x"
        parts.append(f'<code id="applyUrl" style="display: none"><!--"{external}"--></code>')
    parts.append(f'<div class="show-more-less-html__markup">{JD_TEXT}</div></body></html>')
    return "".join(parts)


@pytest.fixture
def budget(monkeypatch):
    """The hourly budget, set relative to the attempts other tests already
    recorded in the shared database."""

    async def set_budget(headroom: int) -> None:
        async with db_session() as db:
            used = await enrichment.attempts_in_last_hour(db)
        monkeypatch.setattr(enrichment.settings, "HUNTER_ENRICH_PER_HOUR", used + headroom)

    return set_budget


_OWNERS: list = []


@pytest_asyncio.fixture(autouse=True)
async def _auto_fill_off_afterwards():
    """The database is shared: once a test ends, its owners' auto-fill goes
    off, so no later discovery pass sends their leftover jobs to LinkedIn."""
    yield
    if _OWNERS:
        async with db_session() as db:
            for profile in (
                await db.execute(select(HunterProfile).where(HunterProfile.user_id.in_(list(_OWNERS))))
            ).scalars():
                profile.auto_enrich_enabled = False
            await db.commit()
        _OWNERS.clear()


async def _owner(async_client, label, role="superuser", **profile_values):
    account = await make_account(async_client, label, role=role, enable_totp=False)
    _OWNERS.append(account.user_id)
    async with db_session() as db:
        user = await db.get(User, account.user_id)
        profile = await profile_service.get_or_create(db, user)
        profile.auto_enrich_enabled = True
        for name, value in profile_values.items():
            setattr(profile, name, value)
        await db.commit()
    return account


async def _job(user_id, job_id, **values):
    values.setdefault("status", "needs_input")
    values.setdefault("block_reason", "jd_text_required")
    return await make_linkedin_application(user_id, job_id=job_id, **values)


async def _batch(user_id, vendor, **kwargs):
    async with db_session() as db:
        user = await db.get(User, user_id)
        return await enrichment.enrich_batch(
            db, user, delay=0, transport=vendor.transport, resolver=public_resolver, **kwargs
        )


async def _sweep(vendor):
    return await enrichment.auto_enrich_sweep(db_session, transport=vendor.transport, resolver=public_resolver, delay=0)


async def _rows(application_id):
    async with db_session() as db:
        application = await db.get(HunterApplication, application_id)
        posting = await db.get(HunterPosting, application.posting_id)
        events = (
            await db.execute(
                select(HunterApplicationEvent)
                .where(HunterApplicationEvent.application_id == application_id)
                .order_by(HunterApplicationEvent.id)
            )
        ).scalars().all()
    return application, posting, events


def test_extract_linkedin_job_id():
    p1 = MagicMock(spec=HunterPosting)
    p1.external_id = "4467798009"
    assert enrichment.extract_linkedin_job_id(p1) == "4467798009"

    p2 = MagicMock(spec=HunterPosting)
    p2.external_id = None
    p2.canonical_url = "https://www.linkedin.com/jobs/view/4445259027?refId=abc"
    p2.shared_url = None
    p2.apply_url = None
    assert enrichment.extract_linkedin_job_id(p2) == "4445259027"

    p3 = MagicMock(spec=HunterPosting)
    p3.external_id = None
    p3.canonical_url = None
    p3.shared_url = "https://www.linkedin.com/jobs/search/?currentJobId=4460366878"
    p3.apply_url = None
    assert enrichment.extract_linkedin_job_id(p3) == "4460366878"


@pytest.mark.asyncio
async def test_uses_the_guarded_fetch_and_hunter_agent(async_client, budget):
    tree = ast.parse((REPO / "server/services/hunter/enrichment.py").read_text(encoding="utf-8"))
    imported = {alias.name.split(".")[0] for node in ast.walk(tree) if isinstance(node, ast.Import) for alias in node.names}
    imported |= {(node.module or "").split(".")[0] for node in ast.walk(tree) if isinstance(node, ast.ImportFrom)}
    assigned = {
        target.id for node in tree.body if isinstance(node, (ast.Assign, ast.AnnAssign))
        for target in (node.targets if isinstance(node, ast.Assign) else [node.target]) if isinstance(target, ast.Name)
    }
    assert "httpx" not in imported
    assert not assigned & {"USER_AGENT", "HEADERS"}

    await budget(5)
    account = await _owner(async_client, "enrich-agent")
    _, application_id = await _job(account.user_id, "4467798001", title=None, company=None, locations=())
    vendor = Vendor()
    vendor.routes[GUEST_PATH.format("4467798001")] = lambda _r: httpx.Response(200, text=_page())
    result = await _batch(account.user_id, vendor)
    assert (result["processed"], result["enriched"], result["throttled"]) == (1, 1, False)
    [request] = vendor.requests
    assert request.url == "https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/4467798001"
    assert request.headers["User-Agent"] == fetch.USER_AGENT
    assert fetch.host_allowed(str(request.url))

    application, posting, _ = await _rows(application_id)
    assert (posting.title, posting.company, posting.company_key) == ("Staff Python Engineer", "Acme Corp", "acme")
    assert posting.locations == ["New York, NY"]
    assert posting.jd_source == "page" and posting.resolution_state == "resolved"
    assert (application.status, application.block_reason, application.company_key) == ("queued", None, "acme")


@pytest.mark.asyncio
async def test_one_attempt_ever(async_client, budget):
    await budget(10)
    account = await _owner(async_client, "enrich-once", enrich_retry_minutes=15)
    _, failing = await _job(account.user_id, "4467798011")
    _, tried = await _job(account.user_id, "4467798012", enrich_attempts=1)
    vendor = Vendor()
    vendor.routes[GUEST_PATH.format("4467798011")] = lambda _r: httpx.Response(500, text="oops")
    vendor.routes[GUEST_PATH.format("4467798012")] = lambda _r: httpx.Response(200, text=_page())

    result = await _batch(account.user_id, vendor)
    assert (result["processed"], result["failed"], result["throttled"]) == (1, 1, False)
    application, _, events = await _rows(failing)
    assert (application.enrich_attempts, application.status) == (1, "needs_input")
    # No retry is ever scheduled, whatever the profile's retry window says.
    assert application.enrich_next_at is None
    assert [(event.event_type, event.actor, event.details) for event in events if event.event_type != "created"] == [
        ("enrich_attempted", "system", {"outcome": "jd_text_required"})
    ]

    # Neither job is tried again: not by the batch, not by name, not by the sweep.
    assert (await _batch(account.user_id, vendor))["processed"] == 0
    assert (await _batch(account.user_id, vendor, app_id=failing))["processed"] == 0
    assert (await _batch(account.user_id, vendor, app_id=tried))["processed"] == 0
    await _sweep(vendor)
    mine = [r for r in vendor.requests if r.url.path.rsplit("/", 1)[-1] in {"4467798011", "4467798012"}]
    assert len(mine) == 1
    assert (await _rows(tried))[0].status == "needs_input"


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [999, 429, 403])
async def test_throttle_stops_the_sweep(async_client, budget, status):
    await budget(20)
    # Two owners, every job refused: whichever comes first, its first
    # refusal ends the whole sweep, for both owners.
    first = await _owner(async_client, f"enrich-throttle-{status}")
    second = await _owner(async_client, f"enrich-throttle-next-{status}")
    ids = [f"44677981{status}{n}" for n in range(4)]
    jobs = [(await _job(first.user_id, job_id))[1] for job_id in ids[:3]]
    jobs.append((await _job(second.user_id, ids[3]))[1])
    vendor = Vendor()
    for job_id in ids:
        vendor.routes[GUEST_PATH.format(job_id)] = lambda _r: httpx.Response(status, text="Blocked")

    tally = await _sweep(vendor)
    assert tally["throttled"] is True
    mine = [r for r in vendor.requests if r.url.path.rsplit("/", 1)[-1] in ids]
    assert len(mine) == 1
    attempts = sorted([(await _rows(job))[0].enrich_attempts for job in jobs])
    # The refused attempt counts: it is that job's one attempt.
    assert attempts == [0, 0, 0, 1]


@pytest.mark.asyncio
async def test_hourly_budget_counts_attempts(async_client, budget):
    """`HUNTER_ENRICH_PER_HOUR` is counted from `enrich_attempted` events."""
    account = await _owner(async_client, "enrich-budget")
    jobs = [(await _job(account.user_id, f"446779830{n}"))[1] for n in range(3)]
    vendor = Vendor()
    for n in range(3):
        vendor.routes[GUEST_PATH.format(f"446779830{n}")] = lambda _r: httpx.Response(200, text=_page())
    await budget(2)
    assert (await _batch(account.user_id, vendor))["enriched"] == 2
    result = await _batch(account.user_id, vendor)
    assert result["processed"] == 0 and "hourly" in result["message"]
    assert len(vendor.requests) == 2
    assert sorted([(await _rows(job))[0].status for job in jobs]) == ["needs_input", "queued", "queued"]


@pytest.mark.asyncio
async def test_no_placeholders(async_client, budget):
    """A page with no title or company leaves both NULL - never "Job at …"
    or "Unknown Company"."""
    await budget(5)
    account = await _owner(async_client, "enrich-blank")
    _, application_id = await _job(account.user_id, "4467798401", title=None, company=None, locations=())
    vendor = Vendor()
    vendor.routes[GUEST_PATH.format("4467798401")] = lambda _r: httpx.Response(
        200, text=_page(title=None, company=None, location=None)
    )
    assert (await _batch(account.user_id, vendor))["enriched"] == 1
    application, posting, _ = await _rows(application_id)
    assert posting.title is None and posting.company is None and posting.company_key is None
    assert application.company_key is None
    assert posting.jd_text and application.status == "queued"


@pytest.mark.asyncio
async def test_actor_is_system(async_client, budget):
    # The sweep also reaches other tests' owners; leave room for them.
    await budget(1000)
    account = await _owner(async_client, "enrich-actor")
    _, application_id = await _job(account.user_id, "4467798501")
    vendor = Vendor()
    vendor.routes[GUEST_PATH.format("4467798501")] = lambda _r: httpx.Response(200, text=_page())
    await _sweep(vendor)
    application, _, events = await _rows(application_id)
    assert application.status == "queued" and application.enrich_attempts == 1
    later = [event for event in events if event.event_type != "created"]
    assert [(event.event_type, event.to_status) for event in later] == [
        ("enrich_attempted", None), ("transition", "queued"),
    ]
    assert {event.actor for event in later} == {"system"}


@pytest.mark.asyncio
@pytest.mark.parametrize("label, job_id, role, values", [
    ("paused", "4467798601", "superuser", {"paused_at": "now"}),
    ("suspended", "4467798602", "superuser", {"admin_suspended_at": "now"}),
    ("checking-off", "4467798603", "superuser", {"job_checking_enabled": False}),
    ("auto-fill-off", "4467798604", "superuser", {"auto_enrich_enabled": False}),
    ("not-staff", "4467798605", "user", {}),
])
async def test_paused_owner_skipped(async_client, budget, label, job_id, role, values):
    from server.services.hunter.common import utcnow

    await budget(10)
    resolved = {name: utcnow() if value == "now" else value for name, value in values.items()}
    account = await _owner(async_client, f"enrich-skip-{label}", role=role, **resolved)
    _, application_id = await _job(account.user_id, job_id)
    vendor = Vendor()
    vendor.routes[GUEST_PATH.format(job_id)] = lambda _r: httpx.Response(200, text=_page())
    async with db_session() as db:
        assert account.user_id not in {user.id for user in await enrichment.owners(db)}
    await _sweep(vendor)
    assert not [r for r in vendor.requests if r.url.path.endswith(job_id)]
    assert (await _rows(application_id))[0].enrich_attempts == 0


@pytest.mark.asyncio
async def test_gone_job_closes_the_posting(async_client, budget):
    await budget(5)
    account = await _owner(async_client, "enrich-gone")
    _, application_id = await _job(account.user_id, "4467798701")
    vendor = Vendor()  # unknown routes answer 404
    result = await _batch(account.user_id, vendor)
    assert (result["processed"], result["failed"]) == (1, 1)
    application, posting, _ = await _rows(application_id)
    assert posting.closed_at is not None and application.enrich_attempts == 1


@pytest.mark.asyncio
async def test_enrichment_keeps_the_guest_page_apply_link(async_client, budget):
    """The guest page's offsite apply link (R9) becomes the apply URL; the
    target stays `linkedin` for the employer match to move."""
    await budget(5)
    account = await _owner(async_client, "enrich-apply")
    workday = "https://acme.wd5.myworkdayjobs.com/en-US/External/job/Austin-TX/Engineer_R-1234"
    _, application_id = await _job(account.user_id, "4467798801")
    vendor = Vendor()
    vendor.routes[GUEST_PATH.format("4467798801")] = lambda _r: httpx.Response(200, text=_page(apply_target=workday))
    assert (await _batch(account.user_id, vendor))["enriched"] == 1
    application, posting, _ = await _rows(application_id)
    assert posting.apply_url == application.apply_url == workday
    assert (posting.target, application.target) == ("linkedin", "linkedin")
    assert len(vendor.requests) == 1
