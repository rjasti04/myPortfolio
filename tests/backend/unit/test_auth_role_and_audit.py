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
from server.auth.permissions import ADMIN_PAGE_PERMISSIONS, PERMISSION_COLUMNS, Permission
from server.services import auth_service


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _user(email="admin@example.com", verified=True, superuser=False, permissions=None):
    """A superuser holds `permissions`, Owner analytics unless told otherwise
    (the database's CHECK would refuse a grant holding none)."""
    now = datetime.now(timezone.utc)
    if permissions is None:
        permissions = (Permission.OWNER_ANALYTICS,) if superuser else ()
    return SimpleNamespace(
        id=uuid.uuid4(),
        email=email,
        email_verified_at=now if verified else None,
        superuser_granted_at=now if superuser else None,
        **{column: permission in permissions for permission, column in PERMISSION_COLUMNS.items()},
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
# Permissions (ADR-037): R1, R2, R5 of the superuser-permissions spec
# ---------------------------------------------------------------------------


def test_the_five_permissions_their_order_and_columns():
    assert [p.value for p in Permission] == [
        "owner_analytics", "client_errors", "visitor_ips", "hunter", "quant",
    ]
    assert PERMISSION_COLUMNS == {p: f"perm_{p.value}" for p in Permission}
    assert list(PERMISSION_COLUMNS) == list(Permission)
    assert ADMIN_PAGE_PERMISSIONS == {
        Permission.OWNER_ANALYTICS, Permission.CLIENT_ERRORS, Permission.VISITOR_IPS,
    }
    from server.models.user import User

    for column in PERMISSION_COLUMNS.values():
        assert getattr(User, column).property.columns[0].nullable is False


def _role_cases():
    """(label, admin_email, user) for every role, each superuser holding one
    permission, plus one holding two."""
    cases = [
        ("admin", "admin@example.com", _user()),
        ("user", "admin@example.com", _user(email="other@example.com")),
        ("unverified-admin", "admin@example.com", _user(verified=False)),
    ]
    for permission in Permission:
        cases.append((f"superuser-{permission.value}", "admin@example.com",
                      _user(email="other@example.com", superuser=True, permissions=(permission,))))
    cases.append(("superuser-two", "admin@example.com",
                  _user(email="other@example.com", superuser=True,
                        permissions=(Permission.QUANT, Permission.CLIENT_ERRORS))))
    # The kill switch: the same accounts with ADMIN_EMAIL empty.
    return cases + [(f"{label}-killswitch", "", user) for label, _, user in cases]


@pytest.mark.parametrize("label, admin_email, user", _role_cases(), ids=lambda v: v if isinstance(v, str) else "")
@pytest.mark.parametrize("permission", list(Permission))
def test_has_permission_over_role_permission_and_kill_switch(monkeypatch, label, admin_email, user, permission):
    monkeypatch.setattr(dependencies, "ADMIN_EMAIL", admin_email)
    stored = getattr(user, PERMISSION_COLUMNS[permission])
    before = {column: getattr(user, column) for column in PERMISSION_COLUMNS.values()}
    if not admin_email:
        expected = False
    elif label == "admin":
        expected = True
    elif label.startswith("superuser"):
        expected = stored
    else:
        expected = False
    assert dependencies.has_permission(user, permission) is expected
    # permissions_of agrees, in canonical order.
    held = dependencies.permissions_of(user)
    assert held == [p for p in Permission if dependencies.has_permission(user, p)]
    assert held == sorted(held, key=list(Permission).index)
    # The kill switch ignores the columns; it never clears them.
    assert {column: getattr(user, column) for column in PERMISSION_COLUMNS.values()} == before


def test_permissions_of_is_everything_for_the_admin_and_nothing_under_the_kill_switch(monkeypatch):
    monkeypatch.setattr(dependencies, "ADMIN_EMAIL", "admin@example.com")
    assert dependencies.permissions_of(_user()) == list(Permission)
    superuser = _user(email="other@example.com", superuser=True,
                      permissions=(Permission.QUANT, Permission.OWNER_ANALYTICS))
    assert dependencies.permissions_of(superuser) == [Permission.OWNER_ANALYTICS, Permission.QUANT]
    monkeypatch.setattr(dependencies, "ADMIN_EMAIL", "")
    assert dependencies.permissions_of(_user()) == []
    assert dependencies.permissions_of(superuser) == []


def test_require_permission_is_one_dependency_per_permission():
    for permission in Permission:
        assert dependencies.require_permission(permission) is dependencies.require_permission(permission)
    assert len({dependencies.require_permission(p) for p in Permission}) == len(Permission)


@pytest.mark.asyncio
@pytest.mark.parametrize("permission", list(Permission))
async def test_require_permission_passes_holders_and_refuses_everyone_else(monkeypatch, permission):
    from fastapi import HTTPException

    gate = dependencies.require_permission(permission)
    monkeypatch.setattr(dependencies, "ADMIN_EMAIL", "admin@example.com")
    admin = _user()
    holder = _user(email="holder@example.com", superuser=True, permissions=(permission,))
    others = _user(email="others@example.com", superuser=True,
                   permissions=tuple(p for p in Permission if p is not permission))
    plain = _user(email="plain@example.com")
    assert await gate(current_user=admin) is admin
    assert await gate(current_user=holder) is holder
    for refused in (others, plain):
        with pytest.raises(HTTPException) as exc:
            await gate(current_user=refused)
        assert (exc.value.status_code, exc.value.detail) == (403, "Not permitted.")
    # Under the kill switch nobody passes, the admin and the holder included.
    monkeypatch.setattr(dependencies, "ADMIN_EMAIL", "")
    for refused in (admin, holder):
        with pytest.raises(HTTPException) as exc:
            await gate(current_user=refused)
        assert (exc.value.status_code, exc.value.detail) == (403, "Not permitted.")


def test_require_superuser_is_gone():
    from pathlib import Path

    assert not hasattr(dependencies, "require_superuser")
    server = Path(__file__).resolve().parents[3] / "server"
    offenders = [
        str(path) for path in server.rglob("*.py")
        if ".venv" not in path.parts and "require_superuser" in path.read_text(encoding="utf-8")
    ]
    assert offenders == []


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
