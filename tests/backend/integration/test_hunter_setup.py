"""R33: /hunter/setup endpoint returning setup checklist state."""

import copy
import pytest

from tests.backend.hunter_helpers import (
    PDF_BYTES,
    SAMPLE_RESUME,
    make_account,
    make_application,
    stub_converse,
)


@pytest.fixture
def bedrock(monkeypatch):
    return stub_converse(monkeypatch, lambda *_args, **_kwargs: copy.deepcopy(SAMPLE_RESUME))


@pytest.mark.asyncio
async def test_setup_checklist_initial_state(async_client):
    account = await make_account(async_client, "setup-init")
    response = await async_client.get("/api/hunter/setup", headers=account.headers)
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["profile_ready"] is False
    assert data["active_resume"] is None
    assert data["resumes"] == 0
    assert data["core_answers"] == {"answered": 0, "total": 14}
    assert data["mail"]["connected"] is False
    assert data["mail"]["state"] is None
    assert data["applications"] == 0


@pytest.mark.asyncio
async def test_setup_checklist_progress(async_client, bedrock):
    account = await make_account(async_client, "setup-prog")

    # 1. Complete profile basics
    prof = await async_client.put(
        "/api/hunter/profile",
        json={"legal_first_name": "Ada", "legal_last_name": "Lovelace", "contact_email": account.email},
        headers=account.headers,
    )
    assert prof.status_code == 200, prof.text

    # 2. Upload an active resume
    up = await async_client.post(
        "/api/hunter/documents",
        files={"file": ("my_resume.pdf", PDF_BYTES, "application/octet-stream")},
        data={"activate": "true", "label": "Engineering Master"},
        headers=account.headers,
    )
    assert up.status_code == 201, up.text

    # 3. Answer a core question and another core question
    ans1 = await async_client.put(
        "/api/hunter/answers/work_auth_us",
        json={"answer_mode": "saved", "value": "Yes"},
        headers=account.headers,
    )
    assert ans1.status_code == 200, ans1.text
    ans2 = await async_client.put(
        "/api/hunter/answers/linkedin_url",
        json={"answer_mode": "saved", "value": "https://linkedin.com/in/test"},
        headers=account.headers,
    )
    assert ans2.status_code == 200, ans2.text

    # 4. Create an application
    await make_application(
        account.user_id,
        company="Stripe",
        title="Staff Backend Engineer",
        jd_text="Python distributed systems",
    )

    response = await async_client.get("/api/hunter/setup", headers=account.headers)
    assert response.status_code == 200
    data = response.json()
    assert data["profile_ready"] is True
    assert data["active_resume"] is not None
    assert data["active_resume"]["label"] == "Engineering Master"
    assert data["resumes"] == 1
    # work_auth_us and linkedin_url are both in CORE_QUESTION_KEYS
    assert data["core_answers"]["answered"] == 2
    assert data["core_answers"]["total"] == 14
    assert data["applications"] == 1
