import pytest
from httpx import AsyncClient


@pytest.mark.asyncio
async def test_seed_endpoint_success(async_client: AsyncClient):
    payload = {
        "user_count": 2,
        "sessions_per_user": 1,
        "anonymous_sessions": 1,
        "events_per_session": 2,
        "conversations_per_user": 1,
    }
    response = await async_client.post("/api/dev/seed", json=payload)
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "success"
    assert "counts" in data
    assert data["counts"]["users"] == 2
    assert data["counts"]["user_sessions"] == 3  # 2 authed + 1 anon
    assert data["counts"]["user_activity_events"] == 6  # 3 sessions * 2 events
    assert "duration_ms" in data


@pytest.mark.asyncio
async def test_seed_endpoint_forbidden_in_production(async_client: AsyncClient, monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "production")
    response = await async_client.post("/api/dev/seed", json={"user_count": 1})
    assert response.status_code == 403
    assert "production" in response.json()["detail"].lower()


@pytest.mark.asyncio
async def test_seed_endpoint_validation_error(async_client: AsyncClient):
    # Exceeding le=100
    response = await async_client.post("/api/dev/seed", json={"user_count": 500})
    assert response.status_code == 422


@pytest.mark.asyncio
async def test_seed_endpoint_forbidden_outside_dev_or_testing(async_client: AsyncClient, monkeypatch):
    monkeypatch.setenv("TESTING", "false")
    monkeypatch.delenv("ALLOW_DEV_SEED", raising=False)
    response = await async_client.post("/api/dev/seed", json={"user_count": 1})
    assert response.status_code == 403
    assert "disabled outside" in response.json()["detail"].lower()
