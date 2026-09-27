"""Guards for resolve_role semantics and the login/refresh audit boundary.

resolve_role must be fail-closed: no ADMIN_EMAIL → no admin, no superuser.
_write_sign_in_audit must fire on full sign-ins and never on token rotation.
"""

import uuid
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from server.auth import dependencies
from server.services import auth_service


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _user(email="admin@example.com", verified=True, superuser=False):
    now = datetime.now(timezone.utc)
    return SimpleNamespace(
        id=uuid.uuid4(),
        email=email,
        email_verified_at=now if verified else None,
        superuser_granted_at=now if superuser else None,
    )


# ---------------------------------------------------------------------------
# resolve_role
# ---------------------------------------------------------------------------


def test_admin_requires_admin_email_set(monkeypatch):
    monkeypatch.setattr(dependencies, "ADMIN_EMAIL", "")
    assert dependencies.resolve_role(_user()) == "user"


def test_admin_requires_verified_email(monkeypatch):
    monkeypatch.setattr(dependencies, "ADMIN_EMAIL", "admin@example.com")
    assert dependencies.resolve_role(_user(verified=False)) == "user"


def test_admin_granted_when_email_matches_and_verified(monkeypatch):
    monkeypatch.setattr(dependencies, "ADMIN_EMAIL", "admin@example.com")
    assert dependencies.resolve_role(_user()) == "admin"


def test_admin_match_is_case_insensitive(monkeypatch):
    monkeypatch.setattr(dependencies, "ADMIN_EMAIL", "admin@example.com")
    assert dependencies.resolve_role(_user(email="ADMIN@EXAMPLE.COM")) == "admin"


def test_superuser_requires_admin_email_set(monkeypatch):
    monkeypatch.setattr(dependencies, "ADMIN_EMAIL", "")
    assert dependencies.resolve_role(_user(superuser=True)) == "user"


def test_superuser_granted_when_admin_email_set(monkeypatch):
    monkeypatch.setattr(dependencies, "ADMIN_EMAIL", "admin@example.com")
    u = _user(email="other@example.com", superuser=True)
    assert dependencies.resolve_role(u) == "superuser"


def test_unmatched_email_is_plain_user(monkeypatch):
    monkeypatch.setattr(dependencies, "ADMIN_EMAIL", "admin@example.com")
    assert dependencies.resolve_role(_user(email="other@example.com")) == "user"


# ---------------------------------------------------------------------------
# require_admin: fail-closed when ADMIN_EMAIL is empty
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_require_admin_denies_when_admin_email_empty(monkeypatch):
    from fastapi import HTTPException

    monkeypatch.setattr(dependencies, "ADMIN_EMAIL", "")
    user = _user()
    with pytest.raises(HTTPException) as exc:
        await dependencies.require_admin(current_user=user)
    assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_require_admin_denies_non_admin(monkeypatch):
    from fastapi import HTTPException

    monkeypatch.setattr(dependencies, "ADMIN_EMAIL", "admin@example.com")
    user = _user(email="other@example.com", superuser=True)
    with pytest.raises(HTTPException) as exc:
        await dependencies.require_admin(current_user=user)
    assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_require_admin_allows_verified_admin(monkeypatch):
    monkeypatch.setattr(dependencies, "ADMIN_EMAIL", "admin@example.com")
    user = _user()
    result = await dependencies.require_admin(current_user=user)
    assert result is user


# ---------------------------------------------------------------------------
# ADMIN_EMAIL resolution: a default, a legacy name, and an explicit kill switch
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("env", "expected"),
    [
        ({}, "inboxtorj@gmail.com"),
        ({"ADMIN_EMAIL": " Someone@Example.com "}, "someone@example.com"),
        ({"ADMIN_EMAIL": ""}, ""),
        ({"OWNER_EMAIL": "owner@example.com"}, "owner@example.com"),
        ({"OWNER_EMAIL": ""}, ""),
        ({"ADMIN_EMAIL": "a@example.com", "OWNER_EMAIL": "b@example.com"}, "a@example.com"),
        ({"ADMIN_EMAIL": "", "OWNER_EMAIL": "b@example.com"}, ""),
    ],
)
def test_admin_email_resolution(env, expected):
    from server.config.settings import _resolve_admin_email

    assert _resolve_admin_email(env) == expected


# ---------------------------------------------------------------------------
# Audit: sign-in writes on login/2fa/magic-link, never on refresh
# ---------------------------------------------------------------------------


def test_write_sign_in_audit_adds_event():
    db = MagicMock()
    user = SimpleNamespace(id="test-id")
    auth_service._write_sign_in_audit(db, user, "password", request=None)
    db.add.assert_called_once()
    event = db.add.call_args[0][0]
    assert event.event_type == "sign_in"
    assert event.details == {"method": "password"}


def test_refresh_user_token_does_not_call_write_sign_in_audit():
    """Token rotation must never record a sign_in audit event."""
    import inspect

    source = inspect.getsource(auth_service.refresh_user_token)
    assert "_write_sign_in_audit" not in source, (
        "refresh_user_token must not write a sign_in audit event"
    )


def test_authenticate_user_calls_write_sign_in_audit():
    import inspect

    source = inspect.getsource(auth_service.authenticate_user)
    assert "_write_sign_in_audit" in source


def test_verify_2fa_login_calls_write_sign_in_audit():
    import inspect

    source = inspect.getsource(auth_service.verify_2fa_login)
    assert "_write_sign_in_audit" in source


def test_verify_magic_link_calls_write_sign_in_audit():
    import inspect

    source = inspect.getsource(auth_service.verify_magic_link)
    assert "_write_sign_in_audit" in source
