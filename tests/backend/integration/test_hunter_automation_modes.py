"""R60 (unlocking the automatic modes) and R61 (consent, pause, anomalies)."""

from datetime import timedelta

import pytest
from sqlalchemy import select

from server.models.hunter import HunterApplication
from server.services.hunter import autopilot, leases, profile as profile_service
from server.services.hunter.common import utcnow
from tests.backend.hunter_automation_helpers import (
    MONDAY_10,
    READY_PROFILE,
    add_event,
    add_master,
    enable_worker,
    events,
    get_profile,
    make_package,
    set_profile,
)
from tests.backend.hunter_helpers import db_session, make_account, step_up

PROFILE = "/api/hunter/profile"
STATUS = "/api/hunter/automation/status"


async def _put(async_client, account, body):
    return await async_client.put(PROFILE, json=body, headers=account.headers)


async def _status_of(application_id) -> str:
    async with db_session() as db:
        return (await db.get(HunterApplication, application_id)).status


# --- R60: the unlock ----------------------------------------------------------------------


@pytest.mark.asyncio
async def test_without_the_worker_the_auto_modes_stay_phase_2(async_client, monkeypatch):
    enable_worker(monkeypatch, False)
    account = await make_account(async_client, "auto-off")
    refused = await _put(async_client, account, {"apply_mode": "auto_all", "automation_terms_ack": True})
    assert refused.status_code == 409 and refused.json()["detail"] == "phase_unavailable"
    refused = await _put(async_client, account, {"apply_mode": "autonomous", "automation_terms_ack": True})
    assert refused.status_code == 409 and refused.json()["detail"] == "phase_unavailable"
    profile = (await async_client.get(PROFILE, headers=account.headers)).json()
    assert profile["available_modes"] == list(profile_service.PHASE1_MODES)
    assert "autonomous" not in profile["available_modes"]


def test_autonomous_is_an_auto_mode_everywhere_the_others_are():
    """R1: one list per layer, and `autonomous` sits beside the other auto modes in each."""
    from server.models.hunter._base import APPLY_MODES
    from server.schemas.hunter import ApplyMode
    from server.services.hunter import applications

    assert "autonomous" in APPLY_MODES and "autonomous" in ApplyMode.__args__
    assert set(APPLY_MODES) == set(ApplyMode.__args__) == set(profile_service.SETTABLE_MODES)
    assert leases.AUTO_MODES == profile_service.AUTO_MODES == {"auto_strong", "auto_all", "autonomous"}
    assert "autonomous" in applications.SCHEDULING_MODES
    assert "autonomous" not in profile_service.PHASE1_MODES


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["auto_strong", "auto_all", "autonomous"])
async def test_the_unlock_refuses_in_order_then_succeeds(async_client, monkeypatch, mode):
    enable_worker(monkeypatch)
    account = await make_account(async_client, "auto-unlock")
    body = {"apply_mode": mode, "automation_terms_ack": True}

    refused = await _put(async_client, account, body)
    assert refused.status_code == 422 and refused.json()["detail"] == "profile_incomplete"
    assert (await _put(async_client, account, READY_PROFILE)).status_code == 200

    refused = await _put(async_client, account, body)
    assert refused.status_code == 422 and refused.json()["detail"] == "no_active_resume"
    await add_master(account.user_id, active=True)

    refused = await _put(async_client, account, {"apply_mode": mode})
    assert refused.status_code == 422 and refused.json()["detail"] == "terms_not_acknowledged"

    refused = await _put(async_client, account, body)
    assert refused.status_code == 403 and refused.json()["detail"] == "step_up_required"
    assert (await get_profile(account.user_id)).apply_mode == "review_each"

    assert (await step_up(async_client, account)).status_code == 200
    unlocked = await _put(async_client, account, body)
    assert unlocked.status_code == 200, unlocked.text
    out = unlocked.json()
    assert out["apply_mode"] == mode
    assert out["auto_mode_confirmed_at"] is not None and out["warmup_remaining"] == 5
    assert out["available_modes"] == list(profile_service.SETTABLE_MODES)
    profile = await get_profile(account.user_id)
    assert profile.automation_terms_ack_at is not None

    # Between the auto modes, and back to a review mode: nothing to unlock.
    other = "auto_all" if mode == "auto_strong" else "auto_strong"
    assert (await _put(async_client, account, {"apply_mode": other})).status_code == 200
    assert (await _put(async_client, account, {"apply_mode": "review_each"})).status_code == 200


@pytest.mark.asyncio
async def test_a_second_unlock_keeps_the_warmup(async_client, monkeypatch):
    enable_worker(monkeypatch)
    account = await make_account(async_client, "auto-relock")
    await set_profile(account.user_id, **READY_PROFILE, auto_mode_confirmed_at=utcnow() - timedelta(days=40),
                      warmup_remaining=0)
    await add_master(account.user_id, active=True)
    await step_up(async_client, account)
    unlocked = await _put(async_client, account, {"apply_mode": "auto_all", "automation_terms_ack": True})
    assert unlocked.status_code == 200, unlocked.text
    assert unlocked.json()["warmup_remaining"] == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["review_each", "review_documents", "copilot", "paused"])
async def test_the_review_modes_need_nothing(async_client, monkeypatch, mode):
    enable_worker(monkeypatch)
    account = await make_account(async_client, "auto-review")
    response = await _put(async_client, account, {"apply_mode": mode, "follow_up_after_days": 14})
    assert response.status_code == 200, response.text
    assert response.json()["follow_up_after_days"] == 14


@pytest.mark.asyncio
@pytest.mark.parametrize("days", [0, 61])
async def test_follow_up_days_are_bounded(async_client, days):
    account = await make_account(async_client, "auto-followup")
    assert (await _put(async_client, account, {"follow_up_after_days": days})).status_code == 422


# --- R61: consent ---------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("age_days, state", [(1, "ok"), (26, "expiring"), (31, "expired"), (None, "expired")])
async def test_consent_state(async_client, monkeypatch, age_days, state):
    enable_worker(monkeypatch)
    account = await make_account(async_client, "auto-consent")
    confirmed = utcnow() - timedelta(days=age_days) if age_days is not None else None
    await set_profile(account.user_id, apply_mode="auto_all", auto_mode_confirmed_at=confirmed, warmup_remaining=0)
    body = (await async_client.get(STATUS, headers=account.headers)).json()
    assert body["consent_state"] == state
    assert body["worker_enabled"] is True and body["worker_online"] is False
    assert body["effective_mode"] == ("auto_all" if state != "expired" else "review_each")
    assert body["clicks_today"] == 0 and body["portal_automation_available"] is False
    assert set(body) >= {"next_slot", "consent_expires_at", "paused_at", "paused_reason", "warmup_remaining", "last_ping_at"}


@pytest.mark.asyncio
async def test_confirm_needs_terms_then_a_step_up(async_client, monkeypatch):
    enable_worker(monkeypatch)
    account = await make_account(async_client, "auto-confirm")
    await set_profile(account.user_id, apply_mode="auto_all", auto_mode_confirmed_at=utcnow() - timedelta(days=40),
                      warmup_remaining=0)
    url = "/api/hunter/automation/confirm"
    refused = await async_client.post(url, json={}, headers=account.headers)
    assert refused.status_code == 422 and refused.json()["detail"] == "terms_not_acknowledged"
    refused = await async_client.post(url, json={"automation_terms_ack": True}, headers=account.headers)
    assert refused.status_code == 403 and refused.json()["detail"] == "step_up_required"
    await step_up(async_client, account)
    confirmed = await async_client.post(url, json={"automation_terms_ack": True}, headers=account.headers)
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json()["consent_state"] == "ok" and confirmed.json()["effective_mode"] == "auto_all"


@pytest.mark.asyncio
async def test_confirm_without_the_worker_is_phase_2(async_client, monkeypatch):
    enable_worker(monkeypatch, False)
    account = await make_account(async_client, "auto-confirm-off")
    refused = await async_client.post("/api/hunter/automation/confirm", json={"automation_terms_ack": True},
                                      headers=account.headers)
    assert refused.status_code == 409 and refused.json()["detail"] == "phase_unavailable"


@pytest.mark.asyncio
async def test_lapsed_consent_returns_only_system_approvals(async_client, monkeypatch):
    account = await make_account(async_client, "auto-lapse")
    await set_profile(account.user_id, apply_mode="auto_all", auto_mode_confirmed_at=MONDAY_10 - timedelta(days=31))
    system = await make_package(account.user_id, status="scheduled", approved_snapshot_sha256="a" * 64,
                                approved_by="system", scheduled_at=MONDAY_10)
    mine = await make_package(account.user_id, status="scheduled", approved_snapshot_sha256="b" * 64,
                              approved_by="user", scheduled_at=MONDAY_10)
    # The sweep runs even without the worker: it only ever hands work back.
    enable_worker(monkeypatch, False)
    await autopilot.consent_sweep(db_session, MONDAY_10)
    async with db_session() as db:
        swept = await db.get(HunterApplication, system)
        assert swept.status == "ready_for_review" and swept.block_reason == "consent_expired"
        assert swept.approved_snapshot_sha256 is None
    assert await _status_of(mine) == "scheduled"
    assert ("consent_expired", None, "system", "consent_expired") in await events(system)


@pytest.mark.asyncio
async def test_valid_consent_keeps_system_approvals(async_client):
    account = await make_account(async_client, "auto-valid")
    await set_profile(account.user_id, apply_mode="auto_all", auto_mode_confirmed_at=MONDAY_10 - timedelta(days=2))
    system = await make_package(account.user_id, status="scheduled", approved_snapshot_sha256="a" * 64,
                                approved_by="system", scheduled_at=MONDAY_10)
    await autopilot.consent_sweep(db_session, MONDAY_10)
    assert await _status_of(system) == "scheduled"


# --- R61: pause and resume ------------------------------------------------------------------


@pytest.mark.asyncio
async def test_pause_unschedules_and_resume_needs_a_step_up(async_client, monkeypatch):
    enable_worker(monkeypatch)
    account = await make_account(async_client, "auto-pause")
    await set_profile(account.user_id, apply_mode="auto_all", auto_mode_confirmed_at=utcnow(), warmup_remaining=0)
    scheduled = await make_package(account.user_id, status="scheduled", approved_snapshot_sha256="a" * 64,
                                   scheduled_at=utcnow())
    paused = await async_client.post("/api/hunter/automation/pause", headers=account.headers)
    assert paused.status_code == 200, paused.text
    assert paused.json()["paused_reason"] == "user" and paused.json()["effective_mode"] == "paused"
    assert await _status_of(scheduled) == "ready_for_review"
    assert ("unscheduled", None, "system", "user") in await events(scheduled)

    refused = await async_client.post("/api/hunter/automation/resume", headers=account.headers)
    assert refused.status_code == 403 and refused.json()["detail"] == "step_up_required"
    await step_up(async_client, account)
    resumed = await async_client.post("/api/hunter/automation/resume", headers=account.headers)
    assert resumed.status_code == 200, resumed.text
    assert resumed.json()["paused_at"] is None and resumed.json()["warmup_remaining"] == 0


@pytest.mark.asyncio
async def test_resume_after_an_anomaly_restarts_the_warmup(async_client, monkeypatch):
    enable_worker(monkeypatch)
    account = await make_account(async_client, "auto-resume-anomaly")
    await set_profile(account.user_id, paused_at=utcnow(), paused_reason="auto_anomaly", warmup_remaining=0)
    await step_up(async_client, account)
    resumed = await async_client.post("/api/hunter/automation/resume", headers=account.headers)
    assert resumed.status_code == 200 and resumed.json()["warmup_remaining"] == 3


@pytest.mark.asyncio
async def test_the_account_inactive_pause_is_not_the_users(async_client):
    account = await make_account(async_client, "auto-inactive")
    await set_profile(account.user_id, paused_at=utcnow(), paused_reason="account_inactive")
    await step_up(async_client, account)
    refused = await async_client.post("/api/hunter/automation/resume", headers=account.headers)
    assert refused.status_code == 409 and refused.json()["detail"] == "paused"
    paused = await async_client.post("/api/hunter/automation/pause", headers=account.headers)
    assert paused.json()["paused_reason"] == "account_inactive"


# --- R61: anomalies -------------------------------------------------------------------------


async def _outcome(application_id, user_id, reason, to_status="scheduled", actor="worker", at=None):
    await add_event(application_id, user_id, actor=actor, from_status="submitting", to_status=to_status,
                    reason_code=reason, created_at=at)


async def _check(user_id) -> bool:
    async with db_session() as db:
        paused = await leases.check_anomalies(db, user_id)
        await db.commit()
        return paused


@pytest.mark.asyncio
async def test_three_anomalies_in_a_row_pause(async_client):
    account = await make_account(async_client, "auto-anomaly")
    await set_profile(account.user_id, apply_mode="auto_all")
    application_id = await make_package(account.user_id)
    scheduled = await make_package(account.user_id, status="scheduled", approved_snapshot_sha256="a" * 64,
                                   scheduled_at=utcnow())
    for reason in ("form_changed", "page_timeout"):
        await _outcome(application_id, account.user_id, reason)
    assert await _check(account.user_id) is False
    await _outcome(application_id, account.user_id, "captcha_present", to_status="awaiting_submission")
    assert await _check(account.user_id) is True
    profile = await get_profile(account.user_id)
    assert profile.paused_reason == "auto_anomaly"
    assert await _status_of(scheduled) == "ready_for_review"
    assert ("auto_paused", None, "system", "auto_anomaly") in await events(scheduled)


@pytest.mark.asyncio
async def test_a_success_or_a_plain_outcome_resets_the_run(async_client):
    account = await make_account(async_client, "auto-reset")
    await set_profile(account.user_id, apply_mode="auto_all")
    application_id = await make_package(account.user_id)
    await _outcome(application_id, account.user_id, "form_changed")
    await _outcome(application_id, account.user_id, "adapter_error")
    await _outcome(application_id, account.user_id, None, to_status="submitted", actor="system")
    await _outcome(application_id, account.user_id, "login_wall")
    assert await _check(account.user_id) is False
    # A non-anomaly reason breaks the run as well.
    await _outcome(application_id, account.user_id, "form_question_unanswered", to_status="needs_input")
    await _outcome(application_id, account.user_id, "page_timeout")
    await _outcome(application_id, account.user_id, "navigation_blocked")
    assert await _check(account.user_id) is False


@pytest.mark.asyncio
async def test_a_resume_starts_a_new_run(async_client, monkeypatch):
    enable_worker(monkeypatch)
    account = await make_account(async_client, "auto-new-run")
    await set_profile(account.user_id, apply_mode="auto_all")
    application_id = await make_package(account.user_id)
    old = utcnow() - timedelta(minutes=10)
    for reason in ("form_changed", "page_timeout", "adapter_error"):
        await _outcome(application_id, account.user_id, reason, at=old)
    assert await _check(account.user_id) is True
    await step_up(async_client, account)
    assert (await async_client.post("/api/hunter/automation/resume", headers=account.headers)).status_code == 200
    await _outcome(application_id, account.user_id, "login_wall", at=utcnow() + timedelta(seconds=1))
    assert await _check(account.user_id) is False


@pytest.mark.asyncio
async def test_anomaly_reasons_are_the_specs():
    assert leases.ANOMALY_REASONS == {
        "adapter_error", "form_changed", "page_timeout", "navigation_blocked", "confirmation_missing",
        "captcha_present", "login_wall", "portal_login_failed",
    }



# --- R61: the autopilot's anomaly sweep -----------------------------------------------------


async def _sweep():
    await autopilot.anomaly_sweep(db_session, utcnow() + timedelta(seconds=5))


@pytest.mark.asyncio
async def test_the_sweep_pauses_after_three_anomalies(async_client):
    account = await make_account(async_client, "sweep-anomaly")
    await set_profile(account.user_id, apply_mode="auto_all")
    application_id = await make_package(account.user_id)
    scheduled = await make_package(account.user_id, status="scheduled", approved_snapshot_sha256="a" * 64,
                                   scheduled_at=utcnow())
    await _outcome(application_id, account.user_id, "form_changed")
    await _outcome(application_id, account.user_id, "page_timeout")
    await _sweep()
    assert (await get_profile(account.user_id)).paused_at is None
    await _outcome(application_id, account.user_id, "login_wall", to_status="awaiting_submission")
    await _sweep()
    profile = await get_profile(account.user_id)
    assert profile.paused_at is not None and profile.paused_reason == "auto_anomaly"
    assert await _status_of(scheduled) == "ready_for_review"


@pytest.mark.asyncio
async def test_the_sweep_lets_a_success_reset_the_run(async_client):
    account = await make_account(async_client, "sweep-reset")
    await set_profile(account.user_id, apply_mode="auto_all")
    application_id = await make_package(account.user_id)
    await _outcome(application_id, account.user_id, "form_changed")
    await _outcome(application_id, account.user_id, "page_timeout")
    await _outcome(application_id, account.user_id, None, to_status="submitted", actor="system")
    await _outcome(application_id, account.user_id, "adapter_error")
    await _sweep()
    assert (await get_profile(account.user_id)).paused_at is None


@pytest.mark.asyncio
async def test_the_sweep_is_rearmed_by_a_resume(async_client, monkeypatch):
    enable_worker(monkeypatch)
    account = await make_account(async_client, "sweep-rearm")
    await set_profile(account.user_id, apply_mode="auto_all")
    application_id = await make_package(account.user_id)
    before = utcnow() - timedelta(minutes=5)
    for reason in ("form_changed", "page_timeout", "adapter_error"):
        await _outcome(application_id, account.user_id, reason, at=before)
    await _sweep()
    assert (await get_profile(account.user_id)).paused_reason == "auto_anomaly"

    await step_up(async_client, account)
    assert (await async_client.post("/api/hunter/automation/resume", headers=account.headers)).status_code == 200
    # The run that caused the pause does not pause again ...
    await _sweep()
    assert (await get_profile(account.user_id)).paused_at is None
    # ... but a fresh run of three does.
    after = utcnow() + timedelta(seconds=1)
    for reason in ("captcha_present", "navigation_blocked", "confirmation_missing"):
        await _outcome(application_id, account.user_id, reason, at=after)
    await _sweep()
    assert (await get_profile(account.user_id)).paused_reason == "auto_anomaly"


@pytest.mark.asyncio
async def test_the_sweep_ignores_old_outcomes(async_client):
    account = await make_account(async_client, "sweep-old")
    await set_profile(account.user_id, apply_mode="auto_all")
    application_id = await make_package(account.user_id)
    for reason in ("form_changed", "page_timeout", "adapter_error"):
        await _outcome(application_id, account.user_id, reason, at=utcnow() - timedelta(hours=25))
    await _sweep()
    assert (await get_profile(account.user_id)).paused_at is None


async def _uncertain_audits(user_id) -> list:
    from server.models.audit_event import AuditEvent

    async with db_session() as db:
        return list(
            (
                await db.execute(
                    select(AuditEvent.details).where(
                        AuditEvent.subject_user_id == user_id,
                        AuditEvent.event_type == "hunter.worker.submit_uncertain",
                    )
                )
            ).scalars()
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("actor", ["worker", "system"])
async def test_the_sweep_pauses_and_audits_any_uncertain_move(async_client, actor):
    account = await make_account(async_client, "sweep-uncertain")
    await set_profile(account.user_id, apply_mode="auto_all")
    application_id = await make_package(account.user_id)
    scheduled = await make_package(account.user_id, status="scheduled", approved_snapshot_sha256="a" * 64,
                                   scheduled_at=utcnow())
    # One event is enough: no run of three is needed for an uncertain click.
    await _outcome(application_id, account.user_id, "confirmation_missing", to_status="submit_uncertain", actor=actor)
    await _sweep()
    profile = await get_profile(account.user_id)
    assert profile.paused_at is not None and profile.paused_reason == "auto_anomaly"
    assert await _status_of(scheduled) == "ready_for_review"
    assert await _uncertain_audits(account.user_id) == [{"application_id": str(application_id)}]
    # Idempotent: a second pass writes no second row.
    await _sweep()
    assert len(await _uncertain_audits(account.user_id)) == 1


@pytest.mark.asyncio
async def test_the_sweep_does_not_duplicate_the_reapers_audit(async_client):
    account = await make_account(async_client, "sweep-reaped")
    await set_profile(account.user_id, apply_mode="auto_all")
    application_id = await make_package(
        account.user_id, status="submitting", approved_snapshot_sha256="a" * 64, lease_token="t" * 32,
        lease_expires_at=utcnow() - timedelta(seconds=1), attempt_count=1, submit_clicked_at=utcnow(),
    )
    async with db_session() as db:
        await leases.reap(db, utcnow())
    await _sweep()
    assert await _uncertain_audits(account.user_id) == [{"application_id": str(application_id), "attempt": 1}]


@pytest.mark.asyncio
async def test_a_resume_is_not_undone_by_the_uncertain_move_that_caused_it(async_client):
    account = await make_account(async_client, "sweep-uncertain-resume")
    await set_profile(account.user_id, apply_mode="auto_all")
    application_id = await make_package(account.user_id)
    await _outcome(application_id, account.user_id, None, to_status="submit_uncertain",
                   at=utcnow() - timedelta(minutes=2))
    await _sweep()
    assert (await get_profile(account.user_id)).paused_at is not None
    await step_up(async_client, account)
    assert (await async_client.post("/api/hunter/automation/resume", headers=account.headers)).status_code == 200
    await _sweep()
    assert (await get_profile(account.user_id)).paused_at is None


# --- review #8: a racing row never rolls the pause back --------------------------------------


@pytest.mark.asyncio
async def test_a_row_changing_mid_pause_does_not_undo_the_pause(async_client, monkeypatch):
    from sqlalchemy import update

    from server.services.hunter import pipeline

    account = await make_account(async_client, "pause-race")
    await set_profile(account.user_id, apply_mode="auto_all")
    scheduled = await make_package(account.user_id, status="scheduled", approved_snapshot_sha256="a" * 64,
                                   scheduled_at=utcnow())
    real = pipeline.transition
    raced = []

    async def racing(db, application, to_status, **kwargs):
        if not raced:
            # The worker touches the row between the pause's read and its write.
            raced.append(True)
            await db.execute(update(HunterApplication).where(HunterApplication.id == application.id)
                             .values(version=application.version + 1))
        return await real(db, application, to_status, **kwargs)

    monkeypatch.setattr(leases.pipeline, "transition", racing)
    paused = await async_client.post("/api/hunter/automation/pause", headers=account.headers)
    assert paused.status_code == 200, paused.text
    assert raced
    profile = await get_profile(account.user_id)
    assert profile.paused_at is not None and profile.paused_reason == "user"
    assert await _status_of(scheduled) == "ready_for_review"


# --- review #15 and #17: uncertain clicks while paused, and after downtime -------------------


@pytest.mark.asyncio
async def test_an_uncertain_click_upgrades_a_user_pause(async_client):
    account = await make_account(async_client, "sweep-upgrade")
    await set_profile(account.user_id, apply_mode="auto_all", paused_at=utcnow() - timedelta(minutes=5),
                      paused_reason="user")
    application_id = await make_package(account.user_id)
    await _outcome(application_id, account.user_id, None, to_status="submit_uncertain")
    await _sweep()
    profile = await get_profile(account.user_id)
    assert profile.paused_reason == "auto_anomaly"
    assert len(await _uncertain_audits(account.user_id)) == 1


@pytest.mark.asyncio
async def test_an_uncertain_click_during_api_downtime_still_pauses(async_client):
    account = await make_account(async_client, "sweep-downtime")
    await set_profile(account.user_id, apply_mode="auto_all")
    application_id = await make_package(account.user_id)
    await _outcome(application_id, account.user_id, None, to_status="submit_uncertain",
                   at=utcnow() - timedelta(hours=3))
    await _sweep()
    assert (await get_profile(account.user_id)).paused_reason == "auto_anomaly"
    assert await _uncertain_audits(account.user_id) == [{"application_id": str(application_id)}]


# --- the operator's portal switch in the status -----------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("offered", [True, False])
async def test_status_reports_the_operators_portal_switch(async_client, monkeypatch, offered):
    from server.config import settings

    monkeypatch.setattr(settings, "HUNTER_PORTAL_AUTOMATION_ENABLED", offered)
    account = await make_account(async_client, "status-offered")
    body = (await async_client.get(STATUS, headers=account.headers)).json()
    assert body["portal_automation_offered"] is offered
    assert body["portal_automation_available"] is False


@pytest.mark.asyncio
@pytest.mark.parametrize("current", ["auto_strong", "auto_all"])
async def test_entering_autonomous_from_another_auto_mode_is_its_own_unlock(async_client, monkeypatch, current):
    """ADR-032: the terms and step-up given for the other auto modes do not
    carry over to the one mode that sends unconfirmed claims."""
    enable_worker(monkeypatch)
    account = await make_account(async_client, "auto-to-autonomous")
    await set_profile(account.user_id, **{**READY_PROFILE, "apply_mode": current}, auto_mode_confirmed_at=utcnow(),
                      automation_terms_ack_at=utcnow(), warmup_remaining=0)
    await add_master(account.user_id, active=True)

    refused = await _put(async_client, account, {"apply_mode": "autonomous"})
    assert refused.status_code == 422 and refused.json()["detail"] == "terms_not_acknowledged"
    refused = await _put(async_client, account, {"apply_mode": "autonomous", "automation_terms_ack": True})
    assert refused.status_code == 403 and refused.json()["detail"] == "step_up_required"
    assert (await get_profile(account.user_id)).apply_mode == current

    await step_up(async_client, account)
    unlocked = await _put(async_client, account, {"apply_mode": "autonomous", "automation_terms_ack": True})
    assert unlocked.status_code == 200, unlocked.text
    assert unlocked.json()["apply_mode"] == "autonomous"
    # Leaving it for another auto mode needs nothing.
    assert (await _put(async_client, account, {"apply_mode": current})).status_code == 200
