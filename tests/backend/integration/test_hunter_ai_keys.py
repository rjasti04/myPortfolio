"""ADR-030: the `/api/hunter/ai-keys*` routes - listing, saving behind a
step-up and a probe, sealing, limits, switching, testing, deleting, audit and
the unconfigured server (R1, R3-R6, R9-R12, R16, R17).

Bedrock is never reached: `probe_key` is replaced per test.
"""

import asyncio
import json
import uuid
from datetime import timedelta

import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from structlog.testing import capture_logs

from server.config import settings
from server.models.audit_event import AuditEvent
from server.models.hunter import HunterAIKey
from server.services import bedrock_service as bedrock_module
from server.services.bedrock_service import BedrockKeyError
from server.services.hunter import ai_keys, vault_crypto
from server.services.hunter.common import utcnow, write_audit
from server.services.hunter.vault_crypto import LocalTestSealer, SealedBlob, SealError
from tests.backend.hunter_helpers import (
    AI_MODEL_ID,
    db_session,
    insert_ai_key,
    make_account,
    make_master,
    step_up,
    stub_converse,
    SAMPLE_RESUME,
)

KEY = "ABSKaW50ZWdyYXRpb24tdGVzdC1rZXktdmFsdWU9876"
URL = "/api/hunter/ai-keys"


@pytest.fixture
def probe(monkeypatch):
    """`probe_key` answering `state["result"]`: a bool (reads_documents) or an
    `ai_key_*` code to raise. Records every target it was given."""
    state = {"result": True, "targets": []}

    async def probe_key(target):
        state["targets"].append(target)
        if isinstance(state["result"], str):
            raise BedrockKeyError(state["result"])
        return state["result"]

    monkeypatch.setattr(bedrock_module.bedrock_service, "probe_key", probe_key)
    return state


def _body(**overrides) -> dict:
    body = {"label": "Claude key", "region": "us-west-2", "model_id": AI_MODEL_ID, "api_key": KEY}
    body.update(overrides)
    return body


async def _create(async_client, account, *, stepped=True, **overrides):
    if stepped:
        assert (await step_up(async_client, account)).status_code == 200
    return await async_client.post(URL, json=_body(**overrides), headers=account.headers)


async def _rows(user_id) -> list[HunterAIKey]:
    async with db_session() as db:
        return list((await db.execute(select(HunterAIKey).where(HunterAIKey.user_id == user_id))).scalars())


async def _audit(user_id) -> list[AuditEvent]:
    async with db_session() as db:
        return list((await db.execute(
            select(AuditEvent)
            .where(AuditEvent.subject_user_id == user_id, AuditEvent.event_type.like("hunter.ai_key.%"))
            .order_by(AuditEvent.created_at, AuditEvent.id)
        )).scalars())


# --- R3: listing ------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_new_user_is_on_the_system_key(async_client):
    account = await make_account(async_client, "aikey-list")
    response = await async_client.get(URL, headers=account.headers)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    body = response.json()
    assert body == {
        "configured": True,
        "active_key_id": None,
        "system_model_id": settings.HUNTER_MODEL_ID,
        "max_keys": 10,
        "regions": list(ai_keys.REGIONS),
        "model_suggestions": list(ai_keys.MODEL_SUGGESTIONS),
        "keys": [],
    }


@pytest.mark.asyncio
async def test_each_user_sees_only_their_own_keys_and_never_the_key(async_client, probe):
    owner = await make_account(async_client, "aikey-owner")
    other = await make_account(async_client, "aikey-other")
    created = await _create(async_client, owner)
    assert created.status_code == 201, created.text
    assert created.headers["cache-control"] == "no-store"
    key = created.json()
    assert key["key_hint"] == KEY[-4:] and key["label"] == "Claude key" and key["active"] is False
    assert key["reads_documents"] is True and key["calls"] == 0 and key["last_error"] is None
    await insert_ai_key(other.user_id, label="Other key")

    mine = (await async_client.get(URL, headers=owner.headers)).json()
    theirs = (await async_client.get(URL, headers=other.headers)).json()
    assert [k["id"] for k in mine["keys"]] == [key["id"]]
    assert [k["label"] for k in theirs["keys"]] == ["Other key"]
    for text in (created.text, json.dumps(mine), json.dumps(theirs)):
        assert KEY not in text
    # Another user's id is a 404 on every route that takes one (R11, R12).
    assert (await async_client.put(f"{URL}/active", json={"key_id": key["id"]}, headers=other.headers)).status_code == 404
    assert (await async_client.post(f"{URL}/{key['id']}/test", headers=other.headers)).status_code == 404
    assert (await async_client.delete(f"{URL}/{key['id']}", headers=other.headers)).status_code == 404
    assert len(await _rows(owner.user_id)) == 1


@pytest.mark.asyncio
async def test_a_member_cannot_reach_the_routes(async_client):
    member = await make_account(async_client, "aikey-member", role="user")
    assert (await async_client.get(URL, headers=member.headers)).status_code == 403


# --- R4, R5: step-up, probe first, sealed -------------------------------------------------


@pytest.mark.asyncio
async def test_saving_a_key_needs_a_fresh_step_up(async_client, probe):
    account = await make_account(async_client, "aikey-stepup")
    response = await _create(async_client, account, stepped=False)
    assert response.status_code == 403 and response.json()["detail"] == "step_up_required"
    assert probe["targets"] == [] and await _rows(account.user_id) == []
    assert (await _create(async_client, account)).status_code == 201
    # The grant was spent: the next save needs another.
    again = await _create(async_client, account, stepped=False, label="Second")
    assert again.status_code == 403


@pytest.mark.asyncio
async def test_the_key_is_sealed_under_the_model_purpose_bound_to_its_row(async_client, probe):
    account = await make_account(async_client, "aikey-sealed")
    assert (await _create(async_client, account, activate=True)).status_code == 201
    second = await insert_ai_key(account.user_id, label="Second", api_key="ABSKc2Vjb25kLWtleS12YWx1ZS1oZXJlLTEyMzQ1")
    rows = {row.label: row for row in await _rows(account.user_id)}
    row = rows["Claude key"]
    assert KEY.encode() not in row.ciphertext and KEY.encode() not in row.wrapped_dek
    assert row.enc_context["purpose"] == "model"
    assert row.key_hint == KEY[-4:] and row.active_since is not None
    [target] = probe["targets"]
    assert (target.region, target.model_id, target.api_key) == ("us-west-2", AI_MODEL_ID, KEY)

    sealer = vault_crypto.sealer_for("model")
    assert await sealer.open(SealedBlob.from_row(row), ai_keys._context(row)) == KEY.encode()
    with pytest.raises(SealError):
        await sealer.open(SealedBlob.from_row(row), ai_keys._context(rows["Second"]))
    assert rows["Second"].id == second


# --- R6: a refused probe stores nothing ---------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("code", ["ai_key_refused", "ai_key_throttled", "ai_key_model_unavailable"])
async def test_a_refused_probe_stores_nothing(async_client, probe, code):
    account = await make_account(async_client, f"aikey-{code[7:15]}")
    probe["result"] = code
    response = await _create(async_client, account)
    assert response.status_code == 422 and response.json()["detail"] == code
    assert KEY not in response.text
    assert await _rows(account.user_id) == []
    [probed] = await _audit(account.user_id)
    assert probed.event_type == "hunter.ai_key.probed" and probed.details["result"] == code


@pytest.mark.asyncio
async def test_a_transport_failure_in_the_probe_is_a_transient_refusal(async_client, monkeypatch):
    account = await make_account(async_client, "aikey-timeout")

    async def probe_key(_target):
        raise TimeoutError("read timed out")

    monkeypatch.setattr(bedrock_module.bedrock_service, "probe_key", probe_key)
    response = await _create(async_client, account)
    assert response.status_code == 422 and response.json()["detail"] == "ai_key_throttled"
    assert await _rows(account.user_id) == []


@pytest.mark.asyncio
async def test_a_model_without_documents_is_saved_as_such(async_client, probe):
    account = await make_account(async_client, "aikey-nodocs")
    probe["result"] = False
    response = await _create(async_client, account)
    assert response.status_code == 201 and response.json()["reads_documents"] is False


# --- R9: validation ----------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("overrides", [
    {"label": "   "},
    {"label": ""},
    {"label": "x" * 61},
    {"region": "mars-north-1"},
    {"region": ""},
    {"model_id": "-starts-with-a-dash"},
    {"model_id": "has spaces in it"},
    {"model_id": "ab"},
    {"model_id": "a" * 129},
    {"api_key": "too-short-key-123"},
    {"api_key": KEY + " trailing"},
    {"api_key": KEY + "\n"},
    {"api_key": "é" * 30},
    {"api_key": "k" * 4097},
    {"system": "You are a pirate."},
    {"max_tokens": 64000},
])
async def test_invalid_input_is_422_and_never_echoes_the_key(async_client, probe, overrides):
    account = await make_account(async_client, "aikey-invalid")
    response = await _create(async_client, account, **overrides)
    assert response.status_code == 422, response.text
    assert KEY not in response.text
    if "api_key" in overrides:
        assert overrides["api_key"] not in response.text
    assert probe["targets"] == [] and await _rows(account.user_id) == []


@pytest.mark.asyncio
async def test_label_is_stripped_and_unique_per_user(async_client, probe):
    account = await make_account(async_client, "aikey-label")
    other = await make_account(async_client, "aikey-label-other")
    created = await _create(async_client, account, label="  Claude key  ")
    assert created.status_code == 201 and created.json()["label"] == "Claude key"
    taken = await _create(async_client, account, label="Claude key")
    assert taken.status_code == 409 and taken.json()["detail"] == "ai_key_label_taken"
    # Another user may use the same label.
    assert (await _create(async_client, other, label="Claude key")).status_code == 201
    # The 60-character limit applies after stripping.
    padded = await _create(async_client, account, label=f"  {'y' * 60}  ")
    assert padded.status_code == 201 and padded.json()["label"] == "y" * 60


@pytest.mark.asyncio
async def test_an_eleventh_key_is_refused(async_client, probe):
    account = await make_account(async_client, "aikey-limit")
    for number in range(10):
        await insert_ai_key(account.user_id, label=f"Key {number}")
    response = await _create(async_client, account, label="Key 10")
    assert response.status_code == 409 and response.json()["detail"] == "ai_key_limit"
    assert probe["targets"] == []


# --- R10: probe rate limit ---------------------------------------------------------------


@pytest.mark.asyncio
async def test_more_than_ten_probes_an_hour_are_refused(async_client, probe):
    account = await make_account(async_client, "aikey-rate")
    key_id = await insert_ai_key(account.user_id)
    async with db_session() as db:
        for _ in range(9):
            write_audit(db, account.user_id, ai_keys.PROBED_EVENT, None, {"result": "ok"})
        # An hour-old probe no longer counts.
        db.add(AuditEvent(
            created_at=utcnow() - timedelta(hours=1, minutes=1), event_type=ai_keys.PROBED_EVENT,
            actor_user_id=account.user_id, subject_user_id=account.user_id,
        ))
        await db.commit()
    tenth = await async_client.post(f"{URL}/{key_id}/test", headers=account.headers)
    assert tenth.status_code == 200
    refused = await async_client.post(f"{URL}/{key_id}/test", headers=account.headers)
    assert refused.status_code == 429 and refused.json()["detail"] == "ai_key_rate_limited"
    create = await _create(async_client, account, label="Another")
    assert create.status_code == 429 and create.json()["detail"] == "ai_key_rate_limited"
    assert len(probe["targets"]) == 1



@pytest.mark.asyncio
async def test_concurrent_probes_cannot_race_past_the_hourly_limit(async_client, probe, monkeypatch):
    account = await make_account(async_client, "aikey-race")
    key_id = await insert_ai_key(account.user_id)
    async with db_session() as db:
        for _ in range(ai_keys.PROBES_PER_HOUR - 1):
            write_audit(db, account.user_id, ai_keys.PROBED_EVENT, None, {"result": "ok"})
        await db.commit()
    stub = bedrock_module.bedrock_service.probe_key

    async def slow_probe(target):
        # Long enough for every other request to reach the count check.
        await asyncio.sleep(0.05)
        return await stub(target)

    monkeypatch.setattr(bedrock_module.bedrock_service, "probe_key", slow_probe)
    responses = await asyncio.gather(*(
        async_client.post(f"{URL}/{key_id}/test", headers=account.headers) for _ in range(4)
    ))
    assert sorted(r.status_code for r in responses) == [200, 429, 429, 429]
    assert len(probe["targets"]) == 1


@pytest.mark.asyncio
async def test_a_probe_needs_a_free_bedrock_slot_and_is_not_counted_without_one(async_client, probe, monkeypatch):
    account = await make_account(async_client, "aikey-busy")
    key_id = await insert_ai_key(account.user_id)

    async def no_slot(min_free=2):
        return None

    monkeypatch.setattr(ai_keys, "try_acquire_background_slot", no_slot)
    response = await async_client.post(f"{URL}/{key_id}/test", headers=account.headers)
    assert response.status_code == 429 and response.json()["detail"] == "ai_busy"
    assert probe["targets"] == []
    async with db_session() as db:
        assert await ai_keys._probes_in_last_hour(db, account.user_id) == 0


# --- R11: switching ----------------------------------------------------------------------


@pytest.mark.asyncio
async def test_switching_keeps_exactly_one_key_active(async_client, probe):
    account = await make_account(async_client, "aikey-switch")
    first = await insert_ai_key(account.user_id, label="First", active=True)
    second = await insert_ai_key(account.user_id, label="Second")

    response = await async_client.put(f"{URL}/active", json={"key_id": str(second)}, headers=account.headers)
    assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
    body = response.json()
    assert body["active_key_id"] == str(second)
    assert {k["id"]: k["active"] for k in body["keys"]} == {str(first): False, str(second): True}

    system = await async_client.put(f"{URL}/active", json={"key_id": None}, headers=account.headers)
    assert system.status_code == 200 and system.json()["active_key_id"] is None
    assert not any(k["active"] for k in system.json()["keys"])

    missing = await async_client.put(f"{URL}/active", json={"key_id": str(uuid.uuid4())}, headers=account.headers)
    assert missing.status_code == 404
    activated = [e.details for e in await _audit(account.user_id) if e.event_type == "hunter.ai_key.activated"]
    assert activated == [
        {"key_id": str(second), "label": "Second", "model_id": AI_MODEL_ID, "region": "us-west-2"},
        {"key_id": "system"},
    ]


@pytest.mark.asyncio
async def test_saving_with_activate_switches_to_the_new_key(async_client, probe):
    account = await make_account(async_client, "aikey-activate")
    old = await insert_ai_key(account.user_id, label="Old", active=True)
    created = await _create(async_client, account, activate=True)
    assert created.status_code == 201 and created.json()["active"] is True
    listing = (await async_client.get(URL, headers=account.headers)).json()
    assert listing["active_key_id"] == created.json()["id"]
    assert [k["id"] for k in listing["keys"]] == [str(old), created.json()["id"]]


@pytest.mark.asyncio
async def test_the_database_allows_one_active_key_per_user(async_client):
    """R1: the partial unique index, not just the service, refuses a second."""
    account = await make_account(async_client, "aikey-db")
    await insert_ai_key(account.user_id, label="First", active=True)
    with pytest.raises(IntegrityError):
        await insert_ai_key(account.user_id, label="Second", active=True)
    with pytest.raises(IntegrityError):
        await insert_ai_key(account.user_id, label="First")


# --- R12: delete and test ----------------------------------------------------------------


@pytest.mark.asyncio
async def test_deleting_the_active_key_leaves_the_system_key(async_client):
    account = await make_account(async_client, "aikey-delete")
    key_id = await insert_ai_key(account.user_id, active=True)
    response = await async_client.delete(f"{URL}/{key_id}", headers=account.headers)
    assert response.status_code == 204
    listing = (await async_client.get(URL, headers=account.headers)).json()
    assert listing["active_key_id"] is None and listing["keys"] == []
    assert (await async_client.delete(f"{URL}/{key_id}", headers=account.headers)).status_code == 404


@pytest.mark.asyncio
async def test_testing_a_key_reprobes_and_records_the_outcome(async_client, probe):
    account = await make_account(async_client, "aikey-test")
    key_id = await insert_ai_key(account.user_id, api_key=KEY, reads_documents=True, last_error="ai_key_throttled")
    probe["result"] = False
    passed = await async_client.post(f"{URL}/{key_id}/test", headers=account.headers)
    assert passed.status_code == 200 and passed.headers["cache-control"] == "no-store"
    body = passed.json()
    assert body["reads_documents"] is False and body["last_error"] is None and body["last_checked_at"]
    assert probe["targets"][-1].api_key == KEY and KEY not in passed.text

    probe["result"] = "ai_key_refused"
    failed = await async_client.post(f"{URL}/{key_id}/test", headers=account.headers)
    assert failed.status_code == 200 and failed.json()["last_error"] == "ai_key_refused"
    assert failed.json()["reads_documents"] is False
    [row] = await _rows(account.user_id)
    assert row.last_error == "ai_key_refused" and row.last_checked_at is not None


@pytest.mark.asyncio
async def test_testing_a_key_that_will_not_open_reports_it_unreadable(async_client, probe):
    account = await make_account(async_client, "aikey-unreadable")
    key_id = await insert_ai_key(account.user_id)
    async with db_session() as db:
        row = await db.get(HunterAIKey, key_id)
        row.region = "eu-west-1"  # the context binds the region: the seal no longer opens
        await db.commit()
    response = await async_client.post(f"{URL}/{key_id}/test", headers=account.headers)
    assert response.status_code == 200 and response.json()["last_error"] == "ai_key_unreadable"
    assert probe["targets"] == []


# --- R16: never logged, audited without the key -----------------------------------------


@pytest.mark.asyncio
async def test_the_key_is_never_logged_or_audited(async_client, probe, monkeypatch, caplog):
    import copy

    account = await make_account(async_client, "aikey-audit")
    calls = stub_converse(monkeypatch, lambda *_a, **_k: copy.deepcopy(SAMPLE_RESUME))
    caplog.set_level("DEBUG")
    with capture_logs() as logs:
        created = await _create(async_client, account, activate=True)
        assert created.status_code == 201
        await make_master(async_client, account)
        key_id = created.json()["id"]
        assert (await async_client.post(f"{URL}/{key_id}/test", headers=account.headers)).status_code == 200
        assert (await async_client.delete(f"{URL}/{key_id}", headers=account.headers)).status_code == 204
    assert calls and calls[0]["target"].api_key == KEY  # the parse ran on the key
    assert KEY not in caplog.text and KEY not in repr(logs)
    events = await _audit(account.user_id)
    assert [e.event_type for e in events] == [
        "hunter.ai_key.probed", "hunter.ai_key.created", "hunter.ai_key.activated",
        "hunter.ai_key.probed", "hunter.ai_key.deleted",
    ]
    for event in events:
        assert set(event.details) <= {"key_id", "label", "model_id", "region", "result"}
        assert event.details["key_id"] == key_id
        assert KEY not in json.dumps(event.details) and KEY[-4:] not in json.dumps(event.details)
    from server.utils.logging_config import _REGISTERED_SECRETS

    assert KEY in _REGISTERED_SECRETS


# --- R17: no KMS key for the `model` purpose ----------------------------------------------


class _NoModelSealer(LocalTestSealer):
    def has_purpose(self, purpose: str) -> bool:
        return purpose != "model"


@pytest.mark.asyncio
async def test_without_a_model_kms_key_keys_are_off_and_hunter_is_unchanged(async_client, probe, monkeypatch):
    import copy

    account = await make_account(async_client, "aikey-unconfigured")
    monkeypatch.setattr(vault_crypto, "_sealer", _NoModelSealer())
    listing = await async_client.get(URL, headers=account.headers)
    assert listing.status_code == 200 and listing.json()["configured"] is False
    created = await _create(async_client, account)
    assert created.status_code == 503 and created.json()["detail"] == "ai_keys_not_configured"
    assert probe["targets"] == []
    assert await _rows(account.user_id) == []
    # The System key still parses a resume.
    calls = stub_converse(monkeypatch, lambda *_a, **_k: copy.deepcopy(SAMPLE_RESUME))
    await make_master(async_client, account)
    assert len(calls) == 1 and calls[0]["target"] is None
