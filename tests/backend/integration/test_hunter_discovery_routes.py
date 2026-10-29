"""Spec 2026-10-28, R29: the boards a user follows - `POST /hunter/boards`,
`PATCH /hunter/boards/{id}` and `known_boards` on `GET /hunter/discovery/status`.

Every route is `require_superuser` and acts on the caller's own `user_boards`
rows only. Adding a board fetches nothing, so no transport is needed here.
"""

import uuid
from datetime import timedelta

import pytest
from sqlalchemy import select, update

from server.models.hunter import HunterBoard, HunterUserBoard
from server.services.hunter import board_registry
from server.services.hunter.common import as_utc, utcnow
from tests.backend.hunter_helpers import db_session, make_account


def slug() -> str:
    return f"co{uuid.uuid4().hex[:10]}"


async def add(async_client, account, url):
    return await async_client.post("/api/hunter/boards", json={"url": url}, headers=account.headers)


@pytest.mark.asyncio
@pytest.mark.parametrize("template, ats, token, site", [
    ("https://boards.greenhouse.io/{t}", "greenhouse", "{t}", None),
    ("https://job-boards.greenhouse.io/{t}/jobs/4012345", "greenhouse", "{t}", None),
    ("https://jobs.lever.co/{t}/0b7c1f9e-3d1a-4c5e-9a8b-1c2d3e4f5a6b", "lever", "{t}", None),
    ("https://jobs.ashbyhq.com/{t}", "ashby", "{t}", None),
    ("https://{t}.wd5.myworkdayjobs.com/en-US/External", "workday", "{t}", "external"),
    ("https://{t}.wd1.myworkdayjobs.com/Careers/job/Austin-TX/Engineer_R-1234", "workday", "{t}", "careers"),
    ("https://wd3.myworkdaysite.com/recruiting/{t}/Jobs", "workday", "{t}", "jobs"),
], ids=["greenhouse-root", "greenhouse-job", "lever-job", "ashby-root", "workday-site", "workday-job",
        "workday-recruiting"])
async def test_add_a_board_by_url(async_client, template, ats, token, site):
    account = await make_account(async_client, "routes-board-add")
    t = slug()
    response = await add(async_client, account, template.format(t=t))
    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["ats"], body["token"], body["site"]) == (ats, token.format(t=t), site)
    assert (body["origin"], body["muted"]) == ("manual", False)
    async with db_session() as db:
        board = await db.get(HunterBoard, uuid.UUID(body["id"]))
        followed = await db.scalar(select(HunterUserBoard).where(HunterUserBoard.board_id == board.id))
    assert followed.user_id == account.user_id and followed.origin == "manual"
    if ats == "workday":
        assert board.host and board.host.endswith(("myworkdayjobs.com", "myworkdaysite.com"))
    # A repeat is the same follow, not a second one.
    again = await add(async_client, account, template.format(t=t))
    assert again.status_code == 200 and again.json()["id"] == body["id"]


@pytest.mark.asyncio
@pytest.mark.parametrize("url", [
    "https://careers.example.com/jobs",
    "https://www.linkedin.com/jobs/view/3912345678",
    "https://job-boards.eu.greenhouse.io/acme",  # its list host is not allowlisted
    "https://boards.greenhouse.io.evil.com/acme",
    "https://acme.wd5.myworkdayjobs.com.evil.example/External",
    "https://acme.wd5.myworkdayjobs.com/",
])
async def test_unknown_board_is_422(async_client, url):
    account = await make_account(async_client, "routes-board-unknown")
    response = await add(async_client, account, url)
    assert response.status_code == 422 and response.json()["detail"] == "unknown_board"


@pytest.mark.asyncio
async def test_board_limits(async_client, monkeypatch):
    account = await make_account(async_client, "routes-board-limits")
    monkeypatch.setattr(board_registry, "BOARD_ADDS_PER_HOUR", 2)
    for _ in range(2):
        assert (await add(async_client, account, f"https://jobs.ashbyhq.com/{slug()}")).status_code == 200
    response = await add(async_client, account, f"https://jobs.ashbyhq.com/{slug()}")
    assert response.status_code == 429 and response.json()["detail"] == "too_many_boards"
    # The hour is counted from `user_boards.created_at`.
    async with db_session() as db:
        await db.execute(
            update(HunterUserBoard).where(HunterUserBoard.user_id == account.user_id)
            .values(created_at=utcnow() - timedelta(hours=2))
        )
        await db.commit()
    assert (await add(async_client, account, f"https://jobs.ashbyhq.com/{slug()}")).status_code == 200

    monkeypatch.setattr(board_registry, "BOARDS_PER_USER", 3)
    response = await add(async_client, account, f"https://jobs.ashbyhq.com/{slug()}")
    assert response.status_code == 422 and response.json()["detail"] == "boards_limit"


@pytest.mark.asyncio
async def test_mute_own_board_and_another_users_is_404(async_client):
    owner = await make_account(async_client, "routes-board-owner")
    other = await make_account(async_client, "routes-board-other")
    board_id = (await add(async_client, owner, f"https://jobs.lever.co/{slug()}")).json()["id"]

    response = await async_client.patch(f"/api/hunter/boards/{board_id}", json={"muted": True}, headers=owner.headers)
    assert response.status_code == 200 and response.json()["muted"] is True
    async with db_session() as db:
        followed = await db.scalar(select(HunterUserBoard).where(HunterUserBoard.user_id == owner.user_id))
        assert followed.muted_at is not None

    for headers, target in ((other.headers, board_id), (owner.headers, str(uuid.uuid4()))):
        response = await async_client.patch(f"/api/hunter/boards/{target}", json={"muted": False}, headers=headers)
        assert response.status_code == 404
    async with db_session() as db:
        assert (await db.scalar(
            select(HunterUserBoard).where(HunterUserBoard.user_id == owner.user_id)
        )).muted_at is not None

    # The status lists it muted, and its owner can unmute it.
    known = (await async_client.get("/api/hunter/discovery/status", headers=owner.headers)).json()["known_boards"]
    assert [b["muted"] for b in known] == [True]
    response = await async_client.patch(f"/api/hunter/boards/{board_id}", json={"muted": False}, headers=owner.headers)
    assert response.json()["muted"] is False


@pytest.mark.asyncio
async def test_readding_a_muted_board_unmutes_it(async_client):
    account = await make_account(async_client, "routes-board-readd")
    url = f"https://jobs.ashbyhq.com/{slug()}"
    board_id = (await add(async_client, account, url)).json()["id"]
    await async_client.patch(f"/api/hunter/boards/{board_id}", json={"muted": True}, headers=account.headers)
    response = await add(async_client, account, url)
    assert response.json()["id"] == board_id and response.json()["muted"] is False


async def harvest_board(user_id, url):
    from server.models.user import User
    from server.services.hunter import links

    async with db_session() as db:
        board = await board_registry.harvest(db, await db.get(User, user_id), links.classify(url))
        await db.commit()
        return board.id


async def set_board(board_id, **values):
    async with db_session() as db:
        await db.execute(update(HunterBoard).where(HunterBoard.id == board_id).values(**values))
        await db.commit()


async def get_board(board_id):
    async with db_session() as db:
        return await db.get(HunterBoard, board_id)


@pytest.mark.asyncio
@pytest.mark.parametrize("state", ["never_polled", "failing", "disabled"])
@pytest.mark.parametrize("follows", [True, False], ids=["follower", "newcomer"])
async def test_a_manual_add_repairs_an_unhealthy_workday_host(async_client, state, follows):
    """A harvested apply URL fixed a Workday site's host; while that row is not
    healthy, a manual add with another Workday host moves it there and makes
    it due again, re-enabled."""
    harvester = await make_account(async_client, "routes-board-rehost-h")
    account = harvester if follows else await make_account(async_client, "routes-board-rehost")
    t = slug()
    board_id = await harvest_board(harvester.user_id, f"https://{t}.wd1.myworkdayjobs.com/External/job/X/Role_R-0001")
    now = utcnow()
    if state != "never_polled":
        await set_board(
            board_id, consecutive_failures=10 if state == "disabled" else 1, last_http_status=404, last_polled_at=now,
            disabled_at=now if state == "disabled" else None, next_poll_at=now + timedelta(hours=6), etag='"v1"',
            last_modified="Mon, 26 Oct 2026 00:00:00 GMT",
        )
    response = await add(async_client, account, f"https://{t}.wd5.myworkdayjobs.com/External")
    assert response.status_code == 200 and response.json()["id"] == str(board_id)
    board = await get_board(board_id)
    assert board.host == f"{t}.wd5.myworkdayjobs.com"
    assert (board.disabled_at, board.consecutive_failures, board.etag, board.last_modified) == (None, 0, None, None)
    assert as_utc(board.next_poll_at) <= utcnow()


@pytest.mark.asyncio
async def test_a_healthy_workday_host_is_never_moved(async_client):
    """A manual add never moves a healthy row, and a harvest never moves any."""
    account = await make_account(async_client, "routes-board-keephost")
    other = await make_account(async_client, "routes-board-keephost-o")
    t = slug()
    board_id = await harvest_board(other.user_id, f"https://{t}.wd1.myworkdayjobs.com/External/job/X/Role_R-0001")
    await set_board(board_id, consecutive_failures=0, last_http_status=200, last_polled_at=utcnow())
    response = await add(async_client, account, f"https://{t}.wd5.myworkdayjobs.com/External")
    assert response.status_code == 200 and response.json()["id"] == str(board_id)
    assert (await get_board(board_id)).host == f"{t}.wd1.myworkdayjobs.com"

    await set_board(board_id, consecutive_failures=3, last_http_status=500)
    assert await harvest_board(account.user_id, f"https://{t}.wd3.myworkdayjobs.com/External/job/X/Role_R-2") == board_id
    board = await get_board(board_id)
    assert (board.host, board.consecutive_failures) == (f"{t}.wd1.myworkdayjobs.com", 3)


@pytest.mark.asyncio
async def test_status_lists_known_boards(async_client):
    account = await make_account(async_client, "routes-board-status")
    other = await make_account(async_client, "routes-board-status-other")
    first = (await add(async_client, account, f"https://boards.greenhouse.io/{slug()}")).json()
    second = (await add(async_client, account, f"https://{slug()}.wd5.myworkdayjobs.com/External")).json()
    await add(async_client, other, f"https://jobs.lever.co/{slug()}")
    response = await async_client.get("/api/hunter/discovery/status", headers=account.headers)
    assert response.status_code == 200, response.text
    known = response.json()["known_boards"]
    assert {board["id"] for board in known} == {first["id"], second["id"]}
    assert set(known[0]) == {"id", "ats", "token", "site", "company_name", "origin", "muted"}


@pytest.mark.asyncio
async def test_board_routes_need_a_superuser(async_client):
    account = await make_account(async_client, "routes-board-user", role="user")
    assert (await add(async_client, account, f"https://jobs.lever.co/{slug()}")).status_code == 403
    response = await async_client.patch(f"/api/hunter/boards/{uuid.uuid4()}", json={"muted": True},
                                        headers=account.headers)
    assert response.status_code == 403
    assert (await async_client.post("/api/hunter/boards", json={"url": "https://jobs.lever.co/x"})).status_code == 401


@pytest.mark.asyncio
async def test_board_request_bodies_are_bounded(async_client):
    account = await make_account(async_client, "routes-board-bodies")
    for body in ({"url": "ftp://jobs.lever.co/acme"}, {"url": "https://jobs.lever.co/" + "a" * 3000}, {}):
        assert (await async_client.post("/api/hunter/boards", json=body, headers=account.headers)).status_code == 422
    response = await async_client.patch(f"/api/hunter/boards/{uuid.uuid4()}", json={"muted": "maybe"},
                                        headers=account.headers)
    assert response.status_code == 422
