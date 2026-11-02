"""Integration tests for Hunter Domain Bridge & Multi-Channel Outreach Generation."""

import uuid
import pytest

from tests.backend.hunter_helpers import (
    make_account,
    make_application,
    make_master,
    stub_converse,
)


@pytest.mark.asyncio
async def test_generate_outreach_requires_superuser(async_client):
    app_id = uuid.uuid4()
    resp = await async_client.post(f"/api/hunter/applications/{app_id}/outreach")
    assert resp.status_code == 401


@pytest.mark.asyncio
async def test_generate_outreach_returns_404_for_unowned(async_client):
    account1 = await make_account(async_client, "outreach-owner-1")
    account2 = await make_account(async_client, "outreach-owner-2")
    app_id = await make_application(account1.user_id, status="ready_for_review")

    resp = await async_client.post(
        f"/api/hunter/applications/{app_id}/outreach",
        headers=account2.headers,
    )
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_generate_outreach_success_and_detail_persistence(async_client, monkeypatch):
    account = await make_account(async_client, "outreach-success")
    app_id = await make_application(account.user_id, status="ready_for_review")
    await make_master(async_client, account)

    def responder(_messages, system=None, **_kwargs):
        if system and "recruiter and career strategist" in system:
            return {
                "application_note": "Principal Data Engineer scaling real-time pricing APIs to 200k/min. Exact structural parallel to your streaming infrastructure. Looking forward to discussing technical parallels.",
                "linkedin_dm": "Hi Jordan, I noticed your search for a Principal Data Engineer. I lead data platform engineering at Nicholas & Co, scaling distributed APIs to 200k executions/min. Open to a brief 10-minute chat?",
                "cold_email": {
                    "subject": "Real-time Event Streaming Architecture & Scale",
                    "body": "Hi Jordan,\n\nI noticed your team is building out high-throughput distributed pipelines. Here are 3 areas of structural alignment from my background:\n- Real-time pricing API handling 200k exec/min\n- Replaced third-party pricing vendors with in-house platforms\n- Unified customer master data using Zoho MDM\n\nOpen to a brief conversation next week?",
                    "bullets": [
                        "Real-time pricing API handling 200k exec/min",
                        "Replaced third-party pricing vendors with in-house platforms",
                        "Unified customer master data using Zoho MDM",
                    ],
                },
            }
        if system and "decompose" in system.lower():
            return {
                "target_title": "Lead Distributed Systems Engineer",
                "core_mission": "Build streaming pipelines",
                "hard_requirements": ["Python", "AWS", "Kafka"],
                "nice_to_haves": [],
                "primary_stack": ["Python", "AWS", "Kafka"],
                "acronyms": {},
            }
        return {
            "target_title": "Lead Distributed Systems Engineer",
            "hero_roles": ["r1"],
            "executive_summary": [{"text": "Lead Engineer", "sources": ["b1"]}],
            "role_strategies": [],
        }

    stub_converse(monkeypatch, responder)

    resp = await async_client.post(
        f"/api/hunter/applications/{app_id}/outreach",
        headers=account.headers,
    )
    assert resp.status_code == 200, resp.text
    outreach = resp.json()
    assert outreach["application_note"]["char_count"] <= 400
    assert "linkedin_dm" in outreach
    assert len(outreach["cold_email"]["bullets"]) == 3

    # Check that detail endpoint GET /hunter/applications/{id} returns outreach_drafts
    detail_resp = await async_client.get(
        f"/api/hunter/applications/{app_id}",
        headers=account.headers,
    )
    assert detail_resp.status_code == 200
    detail_data = detail_resp.json()
    assert detail_data["outreach_drafts"] is not None
    assert detail_data["outreach_drafts"]["application_note"]["char_count"] <= 400


@pytest.mark.asyncio
async def test_profile_narrative_anchors_round_trip(async_client):
    account = await make_account(async_client, "profile-anchors")

    # Fetch initial profile
    resp = await async_client.get("/api/hunter/profile", headers=account.headers)
    assert resp.status_code == 200
    assert resp.json() is not None

    # Update narrative anchors
    new_anchors = [
        {
            "domain_trigger": "scale_realtime",
            "pain_point": "Scale, high throughput, low latency",
            "proof_points": "Handled 200k exec/min at <100ms latency.",
        },
        {
            "domain_trigger": "ai_ml",
            "pain_point": "AI integration and MCP tools",
            "proof_points": "Integrated Looker MCP and Amazon Bedrock.",
        },
    ]
    patch_resp = await async_client.put(
        "/api/hunter/profile",
        headers=account.headers,
        json={"narrative_anchors": new_anchors},
    )
    assert patch_resp.status_code == 200, patch_resp.text
    patched = patch_resp.json()
    assert len(patched["narrative_anchors"]) == 2
    assert patched["narrative_anchors"][0]["domain_trigger"] == "scale_realtime"
    assert patched["narrative_anchors"][1]["domain_trigger"] == "ai_ml"

    # Re-fetch and verify persistence
    get_again = await async_client.get("/api/hunter/profile", headers=account.headers)
    assert get_again.status_code == 200
    saved = get_again.json()
    assert len(saved["narrative_anchors"]) == 2
    assert saved["narrative_anchors"][0]["proof_points"] == "Handled 200k exec/min at <100ms latency."
