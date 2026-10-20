"""R105-R107: resume experiments - validation, one running at a time, results,
stopping and adopting - and R106's assignment of a variant when tailoring."""

import copy
import hashlib
import uuid
from collections import Counter

import pytest
from sqlalchemy import select, update

from server.models.hunter import (
    HunterApplication,
    HunterApplicationEvent,
    HunterDocument,
    HunterResumeExperiment,
    HunterSearch,
)
from server.services.hunter.common import utcnow
from tests.backend.hunter_helpers import (
    SAMPLE_RESUME,
    db_session,
    docx_bytes,
    make_account,
    make_application,
    stub_converse,
)

pytestmark = pytest.mark.asyncio


@pytest.fixture(autouse=True)
def bedrock(monkeypatch):
    return stub_converse(monkeypatch, lambda messages, documents=None, system=None: copy.deepcopy(SAMPLE_RESUME))


async def _master(async_client, account, label, activate=False) -> uuid.UUID:
    response = await async_client.post(
        "/api/hunter/documents",
        files={"file": (f"{label}.docx", docx_bytes((f"Ada Example {label}", "Engineer at Acme")), "application/octet-stream")},
        data={"activate": "true" if activate else "false", "label": label},
        headers=account.headers,
    )
    assert response.status_code == 201, response.text
    return uuid.UUID(response.json()["id"])


async def _staff(async_client, label, variants=2):
    account = await make_account(async_client, label)
    ids = [await _master(async_client, account, "A", activate=True)]
    for name in ("B", "C")[: variants - 1]:
        ids.append(await _master(async_client, account, name))
    return account, ids


async def _start(async_client, account, ids, **body):
    return await async_client.post(
        "/api/hunter/experiments",
        json={"name": "Short vs long", "variant_document_ids": [str(i) for i in ids], **body},
        headers=account.headers,
    )


async def _started(async_client, account, ids, **body) -> uuid.UUID:
    response = await _start(async_client, account, ids, **body)
    assert response.status_code == 201, response.text
    return uuid.UUID(response.json()["id"])


async def _tailor(async_client, account, application_id, **body):
    response = await async_client.post(
        f"/api/hunter/applications/{application_id}/tailor", json={"rewrite_level": 0, **body}, headers=account.headers
    )
    assert response.status_code == 200, response.text
    return response.json()


async def _assignment(application_id):
    """`(resume_experiment_id, master the current document came from)`."""
    async with db_session() as db:
        application = await db.get(HunterApplication, application_id)
        parent = await db.scalar(select(HunterDocument.parent_id).where(HunterDocument.id == application.document_id))
        return application.resume_experiment_id, parent


async def _search(user_id, master_document_id=None) -> uuid.UUID:
    search_id = uuid.uuid4()
    async with db_session() as db:
        db.add(HunterSearch(id=search_id, user_id=user_id, name="Backend", criteria={},
                            master_document_id=master_document_id))
        await db.commit()
    return search_id


# --- R105: creating, stopping ---------------------------------------------------------


async def test_create_returns_the_experiment_collecting(async_client):
    account, ids = await _staff(async_client, "exp-create")
    response = await _start(async_client, account, ids, min_per_variant=10)
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["status"] == "active" and body["verdict"] == "collecting" and body["min_per_variant"] == 10
    assert [v["document_id"] for v in body["variants"]] == [str(i) for i in ids]
    assert [v["label"] for v in body["variants"]] == ["A", "B"]
    assert all(v["assigned"] == v["submitted"] == 0 and v["ci_high"] == 1.0 for v in body["variants"])
    listed = await async_client.get("/api/hunter/experiments", headers=account.headers)
    assert [item["id"] for item in listed.json()["items"]] == [body["id"]]


async def test_variants_must_be_two_or_three_distinct_owned_unarchived_masters(async_client):
    account, ids = await _staff(async_client, "exp-validate", variants=3)
    other, other_ids = await _staff(async_client, "exp-validate-other")
    async with db_session() as db:
        tailored = HunterDocument(
            id=uuid.uuid4(), user_id=account.user_id, kind="tailored_resume", parent_id=ids[0], mime="application/pdf",
            filename="t.pdf", content=b"x", size_bytes=1, sha256="0" * 64,
        )
        db.add(tailored)
        await db.commit()
        tailored_id = tailored.id
    for variant_ids in (
        ids[:1], [ids[0], ids[0]], [ids[0], other_ids[1]], [ids[0], tailored_id], [ids[0], uuid.uuid4()],
    ):
        response = await _start(async_client, account, variant_ids)
        assert response.status_code == 422, (variant_ids, response.text)
        assert response.json()["detail"] == "invalid_variant"
    async with db_session() as db:
        await db.execute(update(HunterDocument).where(HunterDocument.id == ids[2]).values(archived_at=utcnow()))
        await db.commit()
    archived = await _start(async_client, account, [ids[0], ids[2]])
    assert archived.status_code == 422 and archived.json()["detail"] == "invalid_variant"
    for body in ({"min_per_variant": 9}, {"min_per_variant": 201}, {"name": ""}, {"name": "x" * 81}):
        assert (await _start(async_client, account, ids[:2], **body)).status_code == 422, body
    assert (await _start(async_client, account, ids[:3] + [uuid.uuid4()])).status_code == 422
    foreign_search = await _search(other.user_id)
    response = await _start(async_client, account, ids[:2], search_id=str(foreign_search))
    assert response.status_code == 404
    three = await _start(async_client, account, ids[:2] + [ids[1]])
    assert three.status_code == 422
    own_search = await _search(account.user_id)
    response = await _start(async_client, account, ids[:2], search_id=str(own_search))
    assert response.status_code == 201 and response.json()["search_id"] == str(own_search)


async def test_one_experiment_runs_at_a_time(async_client):
    account, ids = await _staff(async_client, "exp-one")
    experiment_id = await _started(async_client, account, ids)
    second = await _start(async_client, account, ids)
    assert second.status_code == 409 and second.json()["detail"] == "experiment_active"
    stopped = await async_client.post(
        f"/api/hunter/experiments/{experiment_id}/stop", json={"adopt_winner": False}, headers=account.headers
    )
    assert stopped.status_code == 200 and stopped.json()["status"] == "stopped"
    assert stopped.json()["stopped_at"] is not None and stopped.json()["winner_document_id"] is None
    again = await async_client.post(f"/api/hunter/experiments/{experiment_id}/stop", json={}, headers=account.headers)
    assert again.status_code == 409 and again.json()["detail"] == "invalid_transition"
    assert (await _start(async_client, account, ids)).status_code == 201


async def test_adopting_needs_a_leader(async_client):
    account, ids = await _staff(async_client, "exp-nowinner")
    experiment_id = await _started(async_client, account, ids)
    response = await async_client.post(
        f"/api/hunter/experiments/{experiment_id}/stop", json={"adopt_winner": True}, headers=account.headers
    )
    assert response.status_code == 409 and response.json()["detail"] == "no_winner"
    detail = await async_client.get(f"/api/hunter/experiments/{experiment_id}", headers=account.headers)
    assert detail.json()["status"] == "active"


async def _seed(user_id, experiment_id, variant_id, submitted, responded, extra_assigned=0):
    """Applications of the experiment tailored from `variant_id`."""
    now = utcnow()
    for index in range(submitted + extra_assigned):
        document_id = uuid.uuid4()
        async with db_session() as db:
            db.add(HunterDocument(
                id=document_id, user_id=user_id, kind="tailored_resume", parent_id=variant_id,
                mime="application/pdf", filename="t.pdf", content=b"x", size_bytes=1, sha256="0" * 64,
            ))
            await db.commit()
        is_submitted = index < submitted
        await make_application(
            user_id, status="submitted" if is_submitted else "ready_for_review", document_id=document_id,
            resume_experiment_id=experiment_id, submitted_at=now if is_submitted else None,
            responded_at=now if index < responded else None,
        )


async def test_results_name_a_leader_and_adopting_activates_it(async_client):
    account, (a, b) = await _staff(async_client, "exp-leader")
    experiment_id = await _started(async_client, account, [a, b], min_per_variant=10)
    await _seed(account.user_id, experiment_id, a, submitted=10, responded=1, extra_assigned=2)
    await _seed(account.user_id, experiment_id, b, submitted=10, responded=8)
    # An application of no experiment is not counted.
    await make_application(account.user_id, status="submitted", submitted_at=utcnow())

    body = (await async_client.get(f"/api/hunter/experiments/{experiment_id}", headers=account.headers)).json()
    assert body["verdict"] == "leader" and body["leader_document_id"] == str(b)
    rows = {row["document_id"]: row for row in body["variants"]}
    assert (rows[str(a)]["assigned"], rows[str(a)]["submitted"], rows[str(a)]["responded"]) == (12, 10, 1)
    assert (rows[str(b)]["assigned"], rows[str(b)]["submitted"], rows[str(b)]["responded"]) == (10, 10, 8)
    assert rows[str(b)]["response_rate"] == 0.8 and rows[str(b)]["p_value"] is None
    assert rows[str(a)]["p_value"] < 0.05 and body["p_value"] == rows[str(a)]["p_value"]

    stopped = await async_client.post(
        f"/api/hunter/experiments/{experiment_id}/stop", json={"adopt_winner": True}, headers=account.headers
    )
    assert stopped.status_code == 200, stopped.text
    assert stopped.json()["winner_document_id"] == str(b) and stopped.json()["status"] == "stopped"
    async with db_session() as db:
        active = await db.scalar(
            select(HunterDocument.id).where(
                HunterDocument.user_id == account.user_id, HunterDocument.active_since.is_not(None)
            )
        )
    assert active == b


async def test_another_users_experiment_is_404(async_client):
    account, ids = await _staff(async_client, "exp-owner")
    stranger = await make_account(async_client, "exp-stranger")
    experiment_id = await _started(async_client, account, ids)
    assert (await async_client.get(f"/api/hunter/experiments/{experiment_id}", headers=stranger.headers)).status_code == 404
    stop = await async_client.post(f"/api/hunter/experiments/{experiment_id}/stop", json={}, headers=stranger.headers)
    assert stop.status_code == 404
    assert (await async_client.get("/api/hunter/experiments", headers=stranger.headers)).json()["items"] == []


async def test_a_variant_of_the_running_experiment_cannot_be_deleted(async_client):
    account, (a, b) = await _staff(async_client, "exp-delete")
    experiment_id = await _started(async_client, account, [a, b])
    response = await async_client.delete(f"/api/hunter/documents/{b}", headers=account.headers)
    assert response.status_code == 409 and response.json()["detail"] == "variant_in_experiment"
    await async_client.post(f"/api/hunter/experiments/{experiment_id}/stop", json={}, headers=account.headers)
    assert (await async_client.delete(f"/api/hunter/documents/{b}", headers=account.headers)).status_code < 300
    body = (await async_client.get(f"/api/hunter/experiments/{experiment_id}", headers=account.headers)).json()
    assert body["variants"][1]["label"] == "Deleted resume"


# --- R106: assignment -------------------------------------------------------------------


async def test_assignment_balances_over_ten_applications(async_client):
    account, (a, b) = await _staff(async_client, "exp-balance")
    experiment_id = await _started(async_client, account, [a, b])
    applications = [await make_application(account.user_id, external_id=str(i)) for i in range(10)]
    for application_id in applications:
        await _tailor(async_client, account, application_id)
    assigned = [await _assignment(application_id) for application_id in applications]
    assert {experiment for experiment, _ in assigned} == {experiment_id}
    assert Counter(parent for _, parent in assigned) == {a: 5, b: 5}
    body = (await async_client.get(f"/api/hunter/experiments/{experiment_id}", headers=account.headers)).json()
    assert [row["assigned"] for row in body["variants"]] == [5, 5]


async def test_assignment_tie_break_is_the_lowest_hash(async_client):
    account, ids = await _staff(async_client, "exp-tie", variants=3)
    await _started(async_client, account, ids)
    application_id = await make_application(account.user_id)
    await _tailor(async_client, account, application_id)
    expected = min(ids, key=lambda doc_id: hashlib.sha256(f"{application_id}:{doc_id}".encode()).hexdigest())
    assert (await _assignment(application_id))[1] == expected


async def test_assignment_explicit_master_opts_out(async_client):
    account, (a, b) = await _staff(async_client, "exp-explicit")
    await _started(async_client, account, [a, b])
    application_id = await make_application(account.user_id)
    await _tailor(async_client, account, application_id, master_document_id=str(b))
    assert await _assignment(application_id) == (None, b)


async def test_a_retailor_with_a_chosen_master_leaves_the_experiment(async_client):
    account, (a, b) = await _staff(async_client, "exp-retailor-explicit")
    experiment_id = await _started(async_client, account, [a, b])
    application_id = await make_application(account.user_id)
    await _tailor(async_client, account, application_id)
    assert (await _assignment(application_id))[0] == experiment_id
    # Chosen by hand - even a variant - the application stops counting (R106).
    await _tailor(async_client, account, application_id, master_document_id=str(a))
    assert await _assignment(application_id) == (None, a)


async def test_assignment_search_override_wins(async_client):
    account, (a, b) = await _staff(async_client, "exp-search-override")
    await _started(async_client, account, [a, b])
    search_id = await _search(account.user_id, master_document_id=b)
    application_id = await make_application(account.user_id, search_id=search_id)
    await _tailor(async_client, account, application_id)
    assert await _assignment(application_id) == (None, b)


async def test_assignment_a_retailor_keeps_the_variant(async_client):
    account, (a, b) = await _staff(async_client, "exp-retailor")
    experiment_id = await _started(async_client, account, [a, b])
    first = await make_application(account.user_id, external_id="1")
    await _tailor(async_client, account, first)
    experiment, variant = await _assignment(first)
    assert experiment == experiment_id
    # Balancing alone would now pick the other variant for this application.
    await _tailor(async_client, account, first)
    assert await _assignment(first) == (experiment_id, variant)
    second = await make_application(account.user_id, external_id="2")
    await _tailor(async_client, account, second)
    assert (await _assignment(second))[1] == ({a, b} - {variant}).pop()


async def test_assignment_only_within_the_experiments_search(async_client):
    account, (a, b) = await _staff(async_client, "exp-scope")
    search_id = await _search(account.user_id)
    experiment_id = await _started(async_client, account, [a, b], search_id=str(search_id))
    outside = await make_application(account.user_id, external_id="out")
    await _tailor(async_client, account, outside)
    # The active master, and no experiment.
    assert await _assignment(outside) == (None, a)
    inside = await make_application(account.user_id, external_id="in", search_id=search_id)
    await _tailor(async_client, account, inside)
    assert (await _assignment(inside))[0] == experiment_id


async def test_no_experiment_after_it_stops(async_client):
    account, (a, b) = await _staff(async_client, "exp-after")
    experiment_id = await _started(async_client, account, [a, b])
    application_id = await make_application(account.user_id)
    await _tailor(async_client, account, application_id)
    await async_client.post(f"/api/hunter/experiments/{experiment_id}/stop", json={}, headers=account.headers)
    await _tailor(async_client, account, application_id)
    assert await _assignment(application_id) == (None, a)


async def test_the_prepared_event_names_the_experiment(async_client):
    account, ids = await _staff(async_client, "exp-event")
    response = await async_client.put("/api/hunter/profile", json={"apply_mode": "copilot"}, headers=account.headers)
    assert response.status_code == 200, response.text
    experiment_id = await _started(async_client, account, ids)
    application_id = await make_application(account.user_id)
    await _tailor(async_client, account, application_id)
    async with db_session() as db:
        details = await db.scalar(
            select(HunterApplicationEvent.details).where(
                HunterApplicationEvent.application_id == application_id,
                HunterApplicationEvent.event_type == "prepared",
            )
        )
        assert await db.scalar(
            select(HunterResumeExperiment.status).where(HunterResumeExperiment.id == experiment_id)
        ) == "active"
    assert details["experiment_id"] == str(experiment_id)
