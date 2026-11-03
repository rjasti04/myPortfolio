import json
import pytest
import httpx
from server.auth import dependencies as auth_dependencies
from server.services import log_service
from server.services.log_service import (
    sanitize_text,
    sanitize_data,
    _normalize_log_record,
    get_admin_logs,
)
from tests.backend.helpers import register_verified_account

ADMIN_EMAIL = "admin-logs-test@example.com"
USER_EMAIL = "regular-user-logs@example.com"
PASSWORD = "Str0ngPassw0rd!"


@pytest.fixture
def admin_configured(monkeypatch):
    monkeypatch.setattr(auth_dependencies, "ADMIN_EMAIL", ADMIN_EMAIL)


async def _login(async_client, email):
    await register_verified_account(async_client, email, PASSWORD)
    response = await async_client.post(
        "/api/auth/login", json={"email": email, "password": PASSWORD}
    )
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


def test_sanitize_text():
    # Bearer tokens scrubbed
    raw = "Request failed with Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.xyz"
    scrubbed = sanitize_text(raw)
    assert "eyJhbGci" not in scrubbed
    assert "Bearer [redacted]" in scrubbed

    # Passwords and secrets scrubbed
    raw_kv = 'User attempted login with password="mySuperSecretPassword123!" and token=abc123secret'
    scrubbed_kv = sanitize_text(raw_kv)
    assert "mySuperSecretPassword123!" not in scrubbed_kv
    assert "[redacted]" in scrubbed_kv

    # AWS Keys scrubbed
    raw_aws = "Failed to upload to S3 using AKIAIOSFODNN7EXAMPLE key"
    scrubbed_aws = sanitize_text(raw_aws)
    assert "AKIAIOSFODNN7EXAMPLE" not in scrubbed_aws
    assert "[redacted-aws-key]" in scrubbed_aws


def test_sanitize_data_dict():
    raw_dict = {
        "event": "login_attempt",
        "email": "user@example.com",
        "password": "plainPassword!",
        "auth_token": "secret-jwt-token",
        "nested": {"cookie": "session_id=12345", "status": 200},
    }
    cleaned = sanitize_data(raw_dict)
    assert cleaned["email"] == "user@example.com"
    assert cleaned["password"] == "[redacted]"
    assert cleaned["auth_token"] == "[redacted]"
    assert cleaned["nested"]["cookie"] == "[redacted]"
    assert cleaned["nested"]["status"] == 200


def test_normalize_log_record():
    entry_json = json.dumps({
        "service": "fastapi",
        "level": "INFO",
        "message": "GET /api/health 200 OK",
        "host": "ip-10-0-9-167",
        "timestamp": "2026-11-02T20:00:00Z",
        "client_ip": "1.2.3.4",
        "authorization": "Bearer secret-token",
    })
    item = _normalize_log_record(entry_json, "test-id-1")
    assert item.id == "test-id-1"
    assert item.service == "fastapi"
    assert item.level == "INFO"
    assert item.message == "GET /api/health 200 OK"
    assert item.host == "ip-10-0-9-167"
    assert item.raw["authorization"] == "[redacted]"


@pytest.mark.asyncio
async def test_get_admin_logs_filtering(monkeypatch):
    mock_data = [
        json.dumps({"service": "fastapi", "level": "INFO", "message": "Health check ok", "host": "srv-1"}),
        json.dumps({"service": "httpd", "level": "ERROR", "message": "File not found 404", "host": "srv-1"}),
        json.dumps({"service": "alembic", "level": "INFO", "message": "Running migration upgrade head", "host": "srv-1"}),
        json.dumps({"service": "system", "level": "WARNING", "message": "High memory usage detected", "host": "srv-1"}),
    ]

    async def mock_fetch(self, limit=100):
        return mock_data, len(mock_data), "logs:list"

    monkeypatch.setattr(log_service.ValkeyLogClient, "fetch_recent_logs", mock_fetch)

    # 1. No filter -> returns all
    res = await get_admin_logs()
    assert len(res.logs) == 4
    assert res.status == "connected"

    # 2. Filter by service
    res_httpd = await get_admin_logs(service="httpd")
    assert len(res_httpd.logs) == 1
    assert res_httpd.logs[0].service == "httpd"

    # 3. Filter by level threshold (ERROR only)
    res_error = await get_admin_logs(level="ERROR")
    assert len(res_error.logs) == 1
    assert res_error.logs[0].level == "ERROR"

    # 4. Search query substring
    res_query = await get_admin_logs(query="migration")
    assert len(res_query.logs) == 1
    assert res_query.logs[0].service == "alembic"


@pytest.mark.asyncio
async def test_admin_logs_auth_guards(async_client: httpx.AsyncClient, admin_configured):
    # 1. Anonymous -> 401
    resp_anon = await async_client.get("/api/admin/logs")
    assert resp_anon.status_code == 401

    # 2. Regular user -> 403
    user_headers = await _login(async_client, USER_EMAIL)
    resp_user = await async_client.get("/api/admin/logs", headers=user_headers)
    assert resp_user.status_code == 403

    # 3. Admin -> 200
    admin_headers = await _login(async_client, ADMIN_EMAIL)
    resp_admin = await async_client.get("/api/admin/logs", headers=admin_headers)
    assert resp_admin.status_code == 200
    data = resp_admin.json()
    assert "status" in data
    assert "logs" in data
