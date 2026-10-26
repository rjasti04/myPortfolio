import uuid
from datetime import timedelta

import pytest

from server.models.hunter import HunterApplicationEvent, HunterDocument
from server.services.hunter.common import utcnow
from tests.backend.hunter_helpers import db_session, make_account, make_application


async def _ledger(user_id, application_id, transitions):
    """(to_status, days_ago, details) rows straight into the ledger."""
    async with db_session() as db:
        for to_status, days_ago, details in transitions:
            db.add(HunterApplicationEvent(
                application_id=application_id, user_id=user_id, event_type="transition",
                to_status=to_status, actor="user", details=details, created_at=utcnow() - timedelta(days=days_ago),
            ))
        await db.commit()


SUBMITTED = {"apply_mode": "copilot", "rewrite_level": "1", "source": "link"}


@pytest.mark.asyncio
async def test_funnel_and_response_rates(async_client):
    account = await make_account(async_client, "metrics")
    user = account.user_id
    responded = await make_application(user, status="interviewing", submitted_at=utcnow())
    rejected = await make_application(user, status="rejected", submitted_at=utcnow())
    ghost = await make_application(user, status="submitted", submitted_at=utcnow() - timedelta(days=40))
    waiting = await make_application(user, status="submitted", submitted_at=utcnow())
    tailored_only = await make_application(user, status="ready_for_review")
    old = await make_application(user, status="submitted", submitted_at=utcnow() - timedelta(days=200))

    await _ledger(user, responded, [("ready_for_review", 10, None), ("submitted", 9, SUBMITTED),
                                    ("interviewing", 2, None)])
    await _ledger(user, rejected, [("ready_for_review", 10, None),
                                   ("submitted", 8, {**SUBMITTED, "rewrite_level": "2"}), ("rejected", 1, None)])
    await _ledger(user, ghost, [("submitted", 40, {**SUBMITTED, "apply_mode": "review_each"})])
    await _ledger(user, waiting, [("submitted", 3, SUBMITTED)])
    await _ledger(user, tailored_only, [("ready_for_review", 1, None)])
    await _ledger(user, old, [("submitted", 200, SUBMITTED)])

    response = await async_client.get("/api/hunter/metrics?days=60", headers=account.headers)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["days"] == 60
    assert body["funnel"] == {
        "tailored": 3, "submitted": 4, "responded": 2, "interviewing": 1, "offer": 0, "rejected": 1, "ghosted": 1,
    }
    assert body["response_rate"] == 0.5
    by_mode = {row["key"]: row for row in body["by_apply_mode"]}
    assert by_mode["copilot"] == {
        "key": "copilot", "submitted": 3, "responded": 2, "response_rate": 0.6667, "label": None,
    }
    assert by_mode["review_each"]["responded"] == 0
    by_level = {row["key"]: row["submitted"] for row in body["by_rewrite_level"]}
    assert by_level == {"1": 3, "2": 1}
    assert [row["key"] for row in body["by_source"]] == ["link"]

    # A wider window reaches the 200-day-old submission.
    wide = (await async_client.get("/api/hunter/metrics?days=365", headers=account.headers)).json()
    assert wide["funnel"]["submitted"] == 5


@pytest.mark.asyncio
async def test_metrics_count_only_the_callers_own_events(async_client):
    owner = await make_account(async_client, "metrics-owner")
    other = await make_account(async_client, "metrics-other")
    application = await make_application(owner.user_id, status="submitted", submitted_at=utcnow())
    await _ledger(owner.user_id, application, [("submitted", 1, SUBMITTED)])
    body = (await async_client.get("/api/hunter/metrics", headers=other.headers)).json()
    assert body["funnel"]["submitted"] == 0
    assert body["by_apply_mode"] == []


@pytest.mark.asyncio
@pytest.mark.parametrize("days", [0, 366, -1])
async def test_the_window_is_one_to_365_days(async_client, days):
    account = await make_account(async_client, "metrics-window")
    response = await async_client.get(f"/api/hunter/metrics?days={days}", headers=account.headers)
    assert response.status_code == 422


async def _master(user, label, filename):
    doc_id = uuid.uuid4()
    async with db_session() as db:
        db.add(HunterDocument(
            id=doc_id, user_id=user, kind="master_resume", mime="application/pdf",
            filename=filename, label=label, content=b"dummy", size_bytes=5, sha256="5" * 64,
        ))
        await db.commit()
    return doc_id


async def _submitted_from(user, master_id):
    app_id = await make_application(user, status="submitted", submitted_at=utcnow())
    await _ledger(user, app_id, [("submitted", 1, {**SUBMITTED, "master_document_id": str(master_id)})])


@pytest.mark.asyncio
async def test_metrics_by_master_variant_keys_by_id_and_labels_for_display(async_client):
    """R42: the row key stays the master's id; `label` is the label, else the
    filename, else "Deleted resume"."""
    account = await make_account(async_client, "metrics-variant")
    user = account.user_id
    labelled = await _master(user, "Backend Focus", "backend_cv.pdf")
    unlabelled = await _master(user, "  ", "plain_cv.pdf")
    gone = uuid.uuid4()
    for master in (labelled, unlabelled, gone):
        await _submitted_from(user, master)

    res = await async_client.get("/api/hunter/metrics?days=30", headers=account.headers)
    assert res.status_code == 200
    by_var = {row["key"]: row["label"] for row in res.json()["by_master_variant"]}
    assert by_var == {
        str(labelled): "Backend Focus", str(unlabelled): "plain_cv.pdf", str(gone): "Deleted resume",
    }


@pytest.mark.asyncio
async def test_two_masters_with_the_same_label_stay_two_rows(async_client):
    account = await make_account(async_client, "metrics-same-label")
    user = account.user_id
    first = await _master(user, "Resume", "a.pdf")
    second = await _master(user, "Resume", "b.pdf")
    await _submitted_from(user, first)
    await _submitted_from(user, second)
    await _submitted_from(user, second)

    rows = (await async_client.get("/api/hunter/metrics?days=30", headers=account.headers)).json()["by_master_variant"]
    assert {row["key"]: (row["label"], row["submitted"]) for row in rows} == {
        str(first): ("Resume", 1), str(second): ("Resume", 2),
    }



# --- spec 2026-10-22, R12: the ledger is replayed, and a correction takes back what it corrects ----


async def _replay(user_id, application_id, moves):
    """(from_status, to_status, minutes_ago, details) rows, in order."""
    async with db_session() as db:
        for from_status, to_status, minutes_ago, details in moves:
            db.add(HunterApplicationEvent(
                application_id=application_id, user_id=user_id, event_type="transition", from_status=from_status,
                to_status=to_status, actor="user", details=details,
                created_at=utcnow() - timedelta(minutes=minutes_ago),
            ))
        await db.commit()


APPLIED = [
    ("tailoring", "ready_for_review", 60, None),
    ("ready_for_review", "awaiting_submission", 50, None),
    ("awaiting_submission", "submitted", 40, SUBMITTED),
]


async def _metrics(async_client, account) -> dict:
    response = await async_client.get("/api/hunter/metrics?days=30", headers=account.headers)
    assert response.status_code == 200, response.text
    return response.json()


@pytest.mark.asyncio
async def test_corrections_responded_then_back_to_submitted_is_not_a_response(async_client):
    account = await make_account(async_client, "metrics-corr-responded")
    application_id = await make_application(account.user_id, status="submitted", submitted_at=utcnow())
    await _replay(account.user_id, application_id, [
        *APPLIED, ("submitted", "responded", 30, None), ("responded", "submitted", 20, {"via": "board"}),
    ])
    body = await _metrics(async_client, account)
    assert body["funnel"]["submitted"] == 1 and body["funnel"]["responded"] == 0
    assert body["response_rate"] == 0.0
    assert body["by_apply_mode"] == [
        {"key": "copilot", "submitted": 1, "responded": 0, "response_rate": 0.0, "label": None},
    ]


@pytest.mark.asyncio
async def test_corrections_unapply_drops_the_submission(async_client):
    account = await make_account(async_client, "metrics-corr-unapply")
    application_id = await make_application(account.user_id, status="awaiting_submission")
    await _replay(account.user_id, application_id, [
        *APPLIED, ("submitted", "awaiting_submission", 30, {"via": "board"}),
    ])
    body = await _metrics(async_client, account)
    assert body["funnel"]["tailored"] == 1
    assert body["funnel"]["submitted"] == 0 and body["by_apply_mode"] == []


@pytest.mark.asyncio
async def test_corrections_rejected_to_withdrawn_stays_responded(async_client):
    account = await make_account(async_client, "metrics-corr-withdrawn")
    application_id = await make_application(account.user_id, status="withdrawn", submitted_at=utcnow())
    await _replay(account.user_id, application_id, [
        *APPLIED, ("submitted", "interviewing", 30, None), ("interviewing", "rejected", 20, None),
        ("rejected", "withdrawn", 10, {"via": "board"}),
    ])
    body = await _metrics(async_client, account)
    assert body["funnel"]["submitted"] == 1
    assert body["funnel"]["responded"] == 1 and body["funnel"]["interviewing"] == 1
    assert body["funnel"]["rejected"] == 0
    assert body["response_rate"] == 1.0


@pytest.mark.asyncio
async def test_corrections_an_undone_correction_counts_again(async_client):
    """A correction, then its undo (a forward move): the response is back."""
    account = await make_account(async_client, "metrics-corr-undo")
    application_id = await make_application(account.user_id, status="offer", submitted_at=utcnow())
    await _replay(account.user_id, application_id, [
        *APPLIED, ("submitted", "interviewing", 30, None), ("interviewing", "offer", 25, None),
        ("offer", "submitted", 20, {"via": "board"}), ("submitted", "offer", 15, {"via": "undo"}),
    ])
    body = await _metrics(async_client, account)
    assert body["funnel"]["interviewing"] == 0 and body["funnel"]["offer"] == 1
    assert body["funnel"]["responded"] == 1 and body["response_rate"] == 1.0


def test_corrections_without_any_the_path_is_every_event():
    from server.services.hunter.metrics import effective_paths

    now = utcnow()
    rows = [("a", None, "submitted", {}, now), ("a", "submitted", "responded", None, now),
            ("a", "responded", "interviewing", None, now)]
    assert [step[0] for step in effective_paths(rows)["a"]] == ["submitted", "responded", "interviewing"]
    # A correction truncates to the last time the path was in its target...
    rows.append(("a", "interviewing", "responded", None, now))
    assert [step[0] for step in effective_paths(rows)["a"]] == ["submitted", "responded"]
    # ...or, when it never was, replaces the last step, which then records no real entry.
    replaced = effective_paths([("b", None, "offer", None, now), ("b", "offer", "interviewing", None, now)])["b"]
    assert [(step[0], step[3]) for step in replaced] == [("interviewing", False)]


@pytest.mark.asyncio
async def test_metrics_custom_date_range(async_client):
    account = await make_account(async_client, "metrics-custom-date")
    user = account.user_id
    app1 = await make_application(user, status="submitted", submitted_at=utcnow())
    app2 = await make_application(user, status="interviewing", submitted_at=utcnow())

    # app1 submitted 15 days ago, app2 submitted 5 days ago
    await _ledger(user, app1, [("ready_for_review", 20, None), ("submitted", 15, SUBMITTED)])
    await _ledger(user, app2, [("ready_for_review", 6, None), ("submitted", 5, SUBMITTED), ("interviewing", 2, None)])

    today = utcnow().date()
    start_10 = (today - timedelta(days=10)).isoformat()
    end_today = today.isoformat()

    # Query range from 10 days ago to today: app1 (15 days ago) is outside, app2 is inside
    res = await async_client.get(
        f"/api/hunter/metrics?start_date={start_10}&end_date={end_today}",
        headers=account.headers,
    )
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["start_date"] == start_10
    assert data["end_date"] == end_today
    assert data["days"] == 11
    assert data["funnel"]["submitted"] == 1
    assert data["funnel"]["interviewing"] == 1

    # Validation: only start_date provided
    bad1 = await async_client.get(
        f"/api/hunter/metrics?start_date={start_10}",
        headers=account.headers,
    )
    assert bad1.status_code == 422

    # Validation: start_date > end_date
    bad2 = await async_client.get(
        f"/api/hunter/metrics?start_date={end_today}&end_date={start_10}",
        headers=account.headers,
    )
    assert bad2.status_code == 422

    # Validation: future end_date
    future = (today + timedelta(days=5)).isoformat()
    bad3 = await async_client.get(
        f"/api/hunter/metrics?start_date={start_10}&end_date={future}",
        headers=account.headers,
    )
    assert bad3.status_code == 422

