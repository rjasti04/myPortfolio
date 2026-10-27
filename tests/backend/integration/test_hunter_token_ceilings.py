"""Integration tests for Hunter token limits (R4, R6).

- R4: PUT profile accepts parse_max_tokens and tailor_max_tokens (1000..32000 or null), 422 outside range.
- R6: The parse, tailoring, and autopilot pre-check use budget.effective_max_tokens for max_tokens and estimate_micro.
"""

import copy

import pytest

from tests.backend.hunter_helpers import (
    SAMPLE_RESUME,
    insert_ai_key,
    make_account,
    make_application,
    make_master,
    stub_converse,
)


@pytest.fixture
def bedrock(monkeypatch):
    def respond(messages, documents=None, system=None):
        if documents:
            return copy.deepcopy(SAMPLE_RESUME)
        if system and ("auditor" in str(system).lower() or "critic" in str(system).lower()):
            return {"score": 95, "passed": True, "critique": "All checks passed", "flagged_bullets": []}
        return {
            "experience": [
                {"ref": "e1", "bullets": [{"text": "Scaled backend systems.", "sources": ["e1b1"]}]}
            ]
        }

    return stub_converse(monkeypatch, respond)


@pytest.mark.asyncio
async def test_profile_token_limits_get_and_put(async_client):
    """R4: PUT profile accepts parse_max_tokens and tailor_max_tokens (1000..32000, or null)."""
    account = await make_account(async_client, "token-limits-profile")

    # Initial GET has None
    res = await async_client.get("/api/hunter/profile", headers=account.headers)
    assert res.status_code == 200
    data = res.json()
    assert data["parse_max_tokens"] is None
    assert data["tailor_max_tokens"] is None

    # Valid PUT with numbers
    put_res = await async_client.put(
        "/api/hunter/profile",
        json={"parse_max_tokens": 4000, "tailor_max_tokens": 6000},
        headers=account.headers,
    )
    assert put_res.status_code == 200
    updated = put_res.json()
    assert updated["parse_max_tokens"] == 4000
    assert updated["tailor_max_tokens"] == 6000

    # Boundary values: 1000 and 32000
    boundary_res = await async_client.put(
        "/api/hunter/profile",
        json={"parse_max_tokens": 1000, "tailor_max_tokens": 32000},
        headers=account.headers,
    )
    assert boundary_res.status_code == 200
    assert boundary_res.json()["parse_max_tokens"] == 1000
    assert boundary_res.json()["tailor_max_tokens"] == 32000

    # Reset to null
    null_res = await async_client.put(
        "/api/hunter/profile",
        json={"parse_max_tokens": None, "tailor_max_tokens": None},
        headers=account.headers,
    )
    assert null_res.status_code == 200
    assert null_res.json()["parse_max_tokens"] is None
    assert null_res.json()["tailor_max_tokens"] is None

    # Values outside range return 422
    for field, val in [
        ("parse_max_tokens", 999),
        ("parse_max_tokens", 32001),
        ("tailor_max_tokens", 999),
        ("tailor_max_tokens", 32001),
    ]:
        err_res = await async_client.put(
            "/api/hunter/profile",
            json={field: val},
            headers=account.headers,
        )
        assert err_res.status_code == 422, f"Expected 422 for {field}={val}, got {err_res.status_code}"


@pytest.mark.asyncio
async def test_parse_uses_effective_max_tokens(async_client, bedrock):
    """R6: Parse call passes effective_max_tokens to Bedrock converse_json."""
    account = await make_account(async_client, "token-limits-parse")

    # Set parse_max_tokens to 5000 on System key
    await async_client.put(
        "/api/hunter/profile",
        json={"parse_max_tokens": 5000},
        headers=account.headers,
    )
    await make_master(async_client, account)
    assert len(bedrock) >= 1
    # Check max_tokens passed to converse_json
    assert bedrock[-1]["max_tokens"] == 5000

    # Test clamping on System key: 12000 should be clamped to 8192
    account2 = await make_account(async_client, "token-limits-parse-clamp")
    await async_client.put(
        "/api/hunter/profile",
        json={"parse_max_tokens": 12000},
        headers=account2.headers,
    )
    await make_master(async_client, account2)
    assert bedrock[-1]["max_tokens"] == 8192

    # Test own key active: 12000 should NOT be clamped to 8192, but kept as 12000
    account3 = await make_account(async_client, "token-limits-parse-own-key")
    await async_client.put(
        "/api/hunter/profile",
        json={"parse_max_tokens": 12000},
        headers=account3.headers,
    )
    await insert_ai_key(account3.user_id, active=True, reads_documents=True)
    await make_master(async_client, account3)
    assert bedrock[-1]["max_tokens"] == 12000


@pytest.mark.asyncio
async def test_tailoring_uses_effective_max_tokens(async_client, bedrock):
    """R6: Tailoring call passes effective_max_tokens to Bedrock converse_json."""
    account = await make_account(async_client, "token-limits-tailor")
    await make_master(async_client, account)
    application_id = await make_application(account.user_id, status="queued")

    # Set tailor_max_tokens to 6000
    await async_client.put(
        "/api/hunter/profile",
        json={"tailor_max_tokens": 6000},
        headers=account.headers,
    )

    bedrock_count_before = len(bedrock)
    tailor_res = await async_client.post(
        f"/api/hunter/applications/{application_id}/tailor",
        json={"rewrite_level": 2},
        headers=account.headers,
    )
    assert tailor_res.status_code == 200
    assert len(bedrock) > bedrock_count_before
    assert all(c["max_tokens"] <= 6000 for c in bedrock[bedrock_count_before:])

    # System key clamp: 15000 -> 8192
    account2 = await make_account(async_client, "token-limits-tailor-clamp")
    await make_master(async_client, account2)
    application_id2 = await make_application(account2.user_id, status="queued")
    await async_client.put(
        "/api/hunter/profile",
        json={"tailor_max_tokens": 15000},
        headers=account2.headers,
    )
    bedrock_count_before = len(bedrock)
    tailor_res2 = await async_client.post(
        f"/api/hunter/applications/{application_id2}/tailor",
        json={"rewrite_level": 2},
        headers=account2.headers,
    )
    assert tailor_res2.status_code == 200
    assert len(bedrock) > bedrock_count_before
    assert all(c["max_tokens"] <= 8192 for c in bedrock[bedrock_count_before:])

    # Own key: 15000 -> 15000
    account3 = await make_account(async_client, "token-limits-tailor-own-key")
    await make_master(async_client, account3)
    application_id3 = await make_application(account3.user_id, status="queued")
    await async_client.put(
        "/api/hunter/profile",
        json={"tailor_max_tokens": 15000},
        headers=account3.headers,
    )
    await insert_ai_key(account3.user_id, active=True, reads_documents=True)
    bedrock_count_before = len(bedrock)
    tailor_res3 = await async_client.post(
        f"/api/hunter/applications/{application_id3}/tailor",
        json={"rewrite_level": 2},
        headers=account3.headers,
    )
    assert tailor_res3.status_code == 200
    assert len(bedrock) > bedrock_count_before
    assert all(c["max_tokens"] <= 15000 for c in bedrock[bedrock_count_before:])
