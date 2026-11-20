"""2FA recovery codes (spec 2026-11-19-review-followups, R19-R24).

Ten single-use codes per set, stored only as an HMAC. Accepted at sign-in and
at disable - on the same `CODE_TALLY` as a TOTP - and nowhere else: not at
regeneration, and not at Hunter's step-up.

The database is session-scoped and shared with every other suite, so each test
registers its own account and finds its rows by user id.
"""

import json
import re
import time
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone

import pyotp
import pytest
from sqlalchemy import select, update
from structlog.testing import capture_logs

from server.db.database import get_db
from server.main import app
from server.models.recovery_code import UserRecoveryCode
from server.models.user import User
from server.services import auth_service, recovery_codes
from tests.backend.helpers import register_verified_account

CODE_SHAPE = re.compile(r"^[0-9a-hjkmnp-tv-z]{5}-[0-9a-hjkmnp-tv-z]{5}$")

# Every queued mail, by sender, as (args) tuples. Reset per test.
SENT: dict[str, list[tuple]] = {}


@pytest.fixture(autouse=True)
def offline_mail(monkeypatch):
    """Record the notifications instead of opening an SMTP connection. The
    route's background tasks have run by the time the test client returns."""
    SENT.clear()

    def _recorder(name):
        async def _record(*args, **_kwargs):
            SENT.setdefault(name, []).append(args)
        return _record

    for name in (
        "send_2fa_change_notification",
        "send_recovery_code_used_notification",
        "send_recovery_codes_regenerated_notification",
        "send_security_notification_email",
    ):
        monkeypatch.setattr(auth_service, name, _recorder(name))

    async def _not_breached(_password):
        return False

    monkeypatch.setattr(auth_service, "check_password_breached", _not_breached)


# The clock `consume_totp` checks codes against, owned by the test (the same
# seam test_auth.py uses): a code is single-use within its step, so each TOTP
# a test needs moves the clock to a fresh one.
_CLOCK = [0.0]


@pytest.fixture(autouse=True)
def totp_clock(monkeypatch):
    _CLOCK[0] = float((int(time.time()) // 30) * 30 + 1)
    monkeypatch.setattr(auth_service, "_totp_time", lambda: _CLOCK[0])


def _totp_next(secret):
    _CLOCK[0] += 30
    return pyotp.TOTP(secret).at(datetime.fromtimestamp(_CLOCK[0], timezone.utc))


@asynccontextmanager
async def _session():
    gen = app.dependency_overrides[get_db]()
    db = await gen.__anext__()
    try:
        yield db
    finally:
        await gen.aclose()


async def _user(email):
    async with _session() as db:
        return (await db.execute(select(User).where(User.email == email))).scalar_one()


async def _rows(user_id):
    async with _session() as db:
        return (
            await db.execute(select(UserRecoveryCode).where(UserRecoveryCode.user_id == user_id))
        ).scalars().all()


async def _bearer(async_client, email, password):
    response = await async_client.post("/api/auth/login", json={"email": email, "password": password})
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


async def _enrolled(async_client):
    """A verified account with 2FA on. Returns email, password, secret, the
    ten codes from the enable response, and a bearer header."""
    email, password = await register_verified_account(
        async_client, f"recovery-{uuid.uuid4().hex[:12]}@example.com", "Rec0very-Codes-Pass!"
    )
    headers = await _bearer(async_client, email, password)
    secret = (await async_client.post("/api/auth/2fa/setup", headers=headers)).json()["secret"]
    enabled = await async_client.post(
        "/api/auth/2fa/enable",
        headers=headers,
        json={"current_password": password, "code": _totp_next(secret)},
    )
    assert enabled.status_code == 200, enabled.text
    body = enabled.json()
    assert body["message"] == "2FA successfully enabled"
    return email, password, secret, body["recovery_codes"], headers


async def _challenge(async_client, email, password):
    response = await async_client.post("/api/auth/login", json={"email": email, "password": password})
    assert response.status_code == 200, response.text
    assert response.json()["requires_2fa"] is True
    return response.json()["pre_auth_token"]


async def _verify(async_client, email, password, code):
    return await async_client.post(
        "/api/auth/2fa/verify",
        json={"pre_auth_token": await _challenge(async_client, email, password), "code": code},
    )


def _unused_code(codes):
    """Well-formed, and not in the set."""
    while True:
        candidate = recovery_codes._generate()
        if candidate not in codes:
            return candidate


# --- generation and storage --------------------------------------------------


@pytest.mark.asyncio
async def test_enable_returns_ten_codes_stored_only_as_hmacs(async_client):
    email, _password, _secret, codes, _headers = await _enrolled(async_client)

    assert len(codes) == recovery_codes.CODES_PER_SET == 10
    assert len(set(codes)) == 10
    assert all(CODE_SHAPE.fullmatch(code) for code in codes), codes

    user = await _user(email)
    rows = await _rows(user.id)
    assert len(rows) == 10
    assert all(row.used_at is None for row in rows)
    stored = {row.code_hash for row in rows}
    assert stored == {recovery_codes.hash_code(recovery_codes.normalise(c)) for c in codes}
    for code in codes:
        plain = code.replace("-", "")
        assert all(plain not in h and code not in h for h in stored)
    # Keyed, not a bare digest: a dump alone cannot be walked offline.
    import hashlib

    assert all(
        hashlib.sha256(recovery_codes.normalise(c).encode()).hexdigest() not in stored for c in codes
    )


@pytest.mark.parametrize(
    "raw, expected",
    [
        ("abcde-fghjk", "abcdefghjk"),
        ("ABCDE-FGHJK", "abcdefghjk"),
        ("  abcde fghjk ", "abcdefghjk"),
        ("abcdefghjk", "abcdefghjk"),
        ("0O1IL-23456", "0011123456"),
        ("oooo-oiiill", "0000011111"),
        ("abcde-fghju", None),  # u is not in Crockford's alphabet
        ("abcde-fghj", None),
        ("abcde-fghjkm", None),
        ("123456", None),
        ("a" * 17, None),
        ("", None),
    ],
)
def test_normalisation(raw, expected):
    assert recovery_codes.normalise(raw) == expected


def test_lookalikes_hash_the_same():
    assert recovery_codes.hash_code(recovery_codes.normalise("0o1il-abcde")) == recovery_codes.hash_code(
        recovery_codes.normalise("00111-ABCDE")
    )


# --- sign-in ----------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_recovery_code_signs_in_once_and_a_reuse_counts_as_a_failure(async_client):
    email, password, _secret, codes, _headers = await _enrolled(async_client)

    first = await _verify(async_client, email, password, codes[0].upper())
    assert first.status_code == 200, first.text
    assert first.json()["access_token"] and first.json()["refresh_token"]
    assert SENT["send_recovery_code_used_notification"] == [(email, str((await _user(email)).id), 9)]

    replay = await _verify(async_client, email, password, codes[0])
    assert replay.status_code == 400
    assert replay.json()["detail"] == "Invalid 2FA code"
    assert (await _user(email)).totp_failed_attempts == 1
    assert len(SENT["send_recovery_code_used_notification"]) == 1


@pytest.mark.asyncio
async def test_the_remaining_count_falls_with_each_use(async_client):
    email, password, _secret, codes, _headers = await _enrolled(async_client)
    for code in codes[:3]:
        assert (await _verify(async_client, email, password, code)).status_code == 200
    assert [args[2] for args in SENT["send_recovery_code_used_notification"]] == [9, 8, 7]


@pytest.mark.asyncio
async def test_wrong_recovery_codes_count_toward_the_lockout(async_client):
    email, password, secret, codes, _headers = await _enrolled(async_client)

    for attempt in range(1, auth_service.LOCKOUT_THRESHOLD + 1):
        wrong = await _verify(async_client, email, password, _unused_code(codes))
        assert wrong.status_code == 400
        assert (await _user(email)).totp_failed_attempts == attempt

    # The same tally a TOTP is held to: a live TOTP is refused now as well.
    locked = await _verify(async_client, email, password, _totp_next(secret))
    assert locked.status_code == 400
    assert "locked" in locked.text.lower()


@pytest.mark.asyncio
async def test_a_locked_account_refuses_even_a_valid_recovery_code(async_client):
    email, password, _secret, codes, _headers = await _enrolled(async_client)
    async with _session() as db:
        await db.execute(
            update(User)
            .where(User.email == email)
            .values(totp_locked_until=datetime.now(timezone.utc) + timedelta(minutes=10))
        )
        await db.commit()

    refused = await _verify(async_client, email, password, codes[0])
    assert refused.status_code == 400
    assert refused.json()["detail"] == auth_service.CODE_LOCKED_DETAIL
    # Not spent: the lock refused it before it was checked.
    assert all(row.used_at is None for row in await _rows((await _user(email)).id))
    assert "send_recovery_code_used_notification" not in SENT


@pytest.mark.asyncio
@pytest.mark.parametrize("bad", ["12345", "1234567", "abcde-fghju", "abcde", "x" * 17, ""])
async def test_a_malformed_code_is_a_422_and_not_a_guess(async_client, bad):
    email, password, _secret, _codes, _headers = await _enrolled(async_client)
    response = await _verify(async_client, email, password, bad)
    assert response.status_code == 422
    assert (await _user(email)).totp_failed_attempts == 0


@pytest.mark.asyncio
async def test_a_totp_still_signs_in(async_client):
    email, password, secret, _codes, _headers = await _enrolled(async_client)
    ok = await _verify(async_client, email, password, _totp_next(secret))
    assert ok.status_code == 200, ok.text
    assert "send_recovery_code_used_notification" not in SENT


# --- disable ----------------------------------------------------------------


@pytest.mark.asyncio
async def test_disable_with_a_recovery_code_turns_2fa_off_and_deletes_the_set(async_client):
    email, password, _secret, codes, headers = await _enrolled(async_client)
    user_id = (await _user(email)).id

    disabled = await async_client.post(
        "/api/auth/2fa/disable",
        headers=headers,
        json={"current_password": password, "code": codes[4]},
    )
    assert disabled.status_code == 200, disabled.text

    user = await _user(email)
    assert user.is_totp_enabled is False and user.totp_secret is None
    assert await _rows(user_id) == []
    assert SENT["send_2fa_change_notification"][-1] == (email, str(user_id), False)
    assert SENT["send_recovery_code_used_notification"] == [(email, str(user_id), 0)]


@pytest.mark.asyncio
async def test_disable_with_a_totp_deletes_the_set_too(async_client):
    email, password, secret, _codes, headers = await _enrolled(async_client)
    user_id = (await _user(email)).id
    disabled = await async_client.post(
        "/api/auth/2fa/disable",
        headers=headers,
        json={"current_password": password, "code": _totp_next(secret)},
    )
    assert disabled.status_code == 200, disabled.text
    assert await _rows(user_id) == []
    assert "send_recovery_code_used_notification" not in SENT


@pytest.mark.asyncio
async def test_a_wrong_recovery_code_at_disable_counts_and_changes_nothing(async_client):
    email, password, _secret, codes, headers = await _enrolled(async_client)
    refused = await async_client.post(
        "/api/auth/2fa/disable",
        headers=headers,
        json={"current_password": password, "code": _unused_code(codes)},
    )
    assert refused.status_code == 400
    assert refused.json()["detail"] == "Invalid 2FA code"
    user = await _user(email)
    assert user.is_totp_enabled is True
    assert user.totp_failed_attempts == 1
    assert len(await _rows(user.id)) == 10


# --- regeneration -----------------------------------------------------------

URL = "/api/auth/2fa/recovery-codes"


@pytest.mark.asyncio
async def test_regeneration_needs_a_bearer_token(async_client):
    response = await async_client.post(URL, json={"current_password": "x", "code": "123456"})
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_regeneration_refuses_a_wrong_password(async_client):
    email, _password, secret, codes, headers = await _enrolled(async_client)
    response = await async_client.post(
        URL, headers=headers, json={"current_password": "not-the-password", "code": _totp_next(secret)}
    )
    assert response.status_code == 400
    assert response.json()["detail"] == "Incorrect current password"
    assert {r.code_hash for r in await _rows((await _user(email)).id)} == {
        recovery_codes.hash_code(recovery_codes.normalise(c)) for c in codes
    }


@pytest.mark.asyncio
async def test_regeneration_takes_a_totp_only(async_client):
    _email, password, _secret, codes, headers = await _enrolled(async_client)
    response = await async_client.post(
        URL, headers=headers, json={"current_password": password, "code": codes[0]}
    )
    assert response.status_code == 422


@pytest.mark.asyncio
async def test_regeneration_with_a_wrong_totp_counts_toward_the_lockout(async_client):
    email, password, secret, _codes, headers = await _enrolled(async_client)
    current = pyotp.TOTP(secret)
    accepted = {
        current.at(datetime.fromtimestamp(_CLOCK[0] + offset, timezone.utc)) for offset in (-30, 0, 30)
    }
    wrong = next(c for c in (f"{n:06d}" for n in range(1_000_000)) if c not in accepted)
    response = await async_client.post(
        URL, headers=headers, json={"current_password": password, "code": wrong}
    )
    assert response.status_code == 400
    assert response.json()["detail"] == "Invalid 2FA code"
    assert (await _user(email)).totp_failed_attempts == 1


@pytest.mark.asyncio
async def test_regeneration_is_refused_when_2fa_is_off(async_client):
    email, password = await register_verified_account(
        async_client, f"recovery-off-{uuid.uuid4().hex[:10]}@example.com", "Rec0very-Codes-Pass!"
    )
    headers = await _bearer(async_client, email, password)
    response = await async_client.post(
        URL, headers=headers, json={"current_password": password, "code": "123456"}
    )
    assert response.status_code == 400
    assert response.json()["detail"] == "2FA is not enabled"
    # A state error, not a guess.
    assert (await _user(email)).totp_failed_attempts == 0


@pytest.mark.asyncio
async def test_regeneration_replaces_the_set(async_client):
    email, password, secret, old, headers = await _enrolled(async_client)

    response = await async_client.post(
        URL, headers=headers, json={"current_password": password, "code": _totp_next(secret)}
    )
    assert response.status_code == 200, response.text
    new = response.json()["recovery_codes"]
    assert len(new) == 10 and all(CODE_SHAPE.fullmatch(c) for c in new)
    assert not set(new) & set(old)
    user_id = (await _user(email)).id
    assert len(await _rows(user_id)) == 10
    assert SENT["send_recovery_codes_regenerated_notification"] == [(email, str(user_id))]

    stale = await _verify(async_client, email, password, old[0])
    assert stale.status_code == 400
    fresh = await _verify(async_client, email, password, new[0])
    assert fresh.status_code == 200, fresh.text


@pytest.mark.asyncio
async def test_regeneration_signs_out_a_session_minted_with_a_leaked_code(async_client):
    """The likely reason to regenerate is a "recovery code used" mail the owner
    did not expect. The session that leaked code bought must not survive the
    new set; the owner's own session, which asked for it, does."""
    email, password, secret, codes, headers = await _enrolled(async_client)
    intruder = await _verify(async_client, email, password, codes[0])
    assert intruder.status_code == 200, intruder.text

    response = await async_client.post(
        URL, headers=headers, json={"current_password": password, "code": _totp_next(secret)}
    )
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store", "the body holds plaintext codes"

    refreshed = await async_client.post(
        "/api/auth/refresh", json={"refresh_token": intruder.json()["refresh_token"]}
    )
    assert refreshed.status_code == 401
    assert (await async_client.get("/api/auth/me", headers=headers)).status_code == 200


@pytest.mark.asyncio
async def test_the_enable_response_is_not_cached(async_client):
    email, password = await register_verified_account(
        async_client, f"recovery-{uuid.uuid4().hex[:12]}@example.com", "Rec0very-Codes-Pass!"
    )
    headers = await _bearer(async_client, email, password)
    secret = (await async_client.post("/api/auth/2fa/setup", headers=headers)).json()["secret"]
    enabled = await async_client.post(
        "/api/auth/2fa/enable",
        headers=headers,
        json={"current_password": password, "code": _totp_next(secret)},
    )
    assert enabled.status_code == 200, enabled.text
    assert enabled.headers["cache-control"] == "no-store"


# --- what never leaks -------------------------------------------------------


@pytest.mark.asyncio
async def test_no_code_reaches_the_logs(async_client, capsys, caplog):
    with capture_logs() as logs:
        email, password, secret, codes, headers = await _enrolled(async_client)
        assert (await _verify(async_client, email, password, codes[0])).status_code == 200
        assert (await _verify(async_client, email, password, codes[0])).status_code == 400
        regenerated = await async_client.post(
            URL, headers=headers, json={"current_password": password, "code": _totp_next(secret)}
        )
        assert regenerated.status_code == 200
        codes = codes + regenerated.json()["recovery_codes"]

    captured = capsys.readouterr()
    text = json.dumps(logs, default=str) + captured.out + captured.err + caplog.text
    for code in codes:
        assert code not in text
        assert code.replace("-", "") not in text
        assert recovery_codes.hash_code(recovery_codes.normalise(code)) not in text


@pytest.mark.asyncio
async def test_the_notification_names_no_code_and_logs_no_address(capsys, caplog):
    """The real sender, with only the SMTP call patched."""
    from unittest.mock import AsyncMock, patch

    import aiosmtplib

    from server.services import notification_service

    email = f"leak-{uuid.uuid4().hex[:8]}@example.com"
    for outcome in ("sent", "refused"):
        send = (
            AsyncMock(return_value=({}, "OK"))
            if outcome == "sent"
            else AsyncMock(side_effect=aiosmtplib.SMTPRecipientRefused(550, f"<{email}> refused", email))
        )
        with patch.object(notification_service.aiosmtplib, "send", send), capture_logs() as logs:
            await notification_service.send_recovery_code_used_notification(email, "user-1", 3)
            await notification_service.send_recovery_codes_regenerated_notification(email, "user-1")
        assert send.await_count == 2
        message = send.await_args_list[0].args[0]
        assert "3 recovery codes remain" in message.get_body(("plain",)).get_content()
        captured = capsys.readouterr()
        text = json.dumps(logs, default=str) + captured.out + captured.err + caplog.text
        assert email not in text
        assert any(e.get("user_id") == "user-1" for e in logs)


# --- Hunter step-up takes a TOTP only ----------------------------------------


@pytest.mark.asyncio
async def test_hunter_step_up_does_not_accept_a_recovery_code(async_client):
    from tests.backend.hunter_helpers import PASSWORD, make_account

    account = await make_account(async_client, "stepup-recovery")
    async with _session() as db:
        user = await db.scalar(select(User).where(User.id == account.user_id))
        codes = await recovery_codes.replace_set(db, user.id)
        await db.commit()

    response = await async_client.post(
        "/api/hunter/step-up", json={"password": PASSWORD, "code": codes[0]}, headers=account.headers
    )
    assert response.status_code in (400, 422)
    assert response.status_code != 200
    assert all(row.used_at is None for row in await _rows(account.user_id))
