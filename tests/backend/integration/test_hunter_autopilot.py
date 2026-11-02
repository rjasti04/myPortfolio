"""R62 (the autopilot loop) and R63 (auto-approval, one case per condition).

Each step is driven on its own with the test session factory and a frozen
`now`, Monday 10:00 UTC, inside the default pace window.
"""

import copy
import uuid
from datetime import timedelta
from decimal import Decimal

import pytest
from sqlalchemy import select
from structlog.testing import capture_logs

from server.models.hunter import (
    HunterAIUsage,
    HunterApplication,
    HunterApplicationEvent,
    HunterDocument,
    HunterPortalAccount,
    HunterProfile,
    HunterStatusSuggestion,
)
from server.config import settings
from server.services.hunter import autopilot, budget, portal_accounts, portal_gate, portal_vendors, tailor
from server.services.hunter.documents import Bullet
from tests.backend.hunter_automation_helpers import (
    EMPLOYER_URL,
    MONDAY_10,
    WORKDAY_URL,
    enable_worker,
    events,
    make_package,
    set_profile,
)
from tests.backend.hunter_helpers import (
    SAMPLE_RESUME,
    db_session,
    insert_ai_key,
    make_account,
    make_application,
    make_master,
    stub_converse,
)
from tests.backend.hunter_portal_helpers import WORKDAY_URL as PORTAL_URL
from tests.backend.hunter_portal_helpers import make_portal_account, open_gate

NOW = MONDAY_10
AUTO = {"apply_mode": "auto_all", "auto_mode_confirmed_at": NOW - timedelta(days=1), "warmup_remaining": 0}


async def _app(application_id) -> HunterApplication:
    async with db_session() as db:
        return await db.get(HunterApplication, application_id)


async def _auto_user(async_client, label, **profile):
    account = await make_account(async_client, label)
    await set_profile(account.user_id, **{**AUTO, **profile})
    return account


# --- R63 ------------------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["auto_all", "auto_strong"])
async def test_a_clean_package_is_approved_by_the_system(async_client, monkeypatch, mode):
    enable_worker(monkeypatch)
    account = await _auto_user(async_client, "auto-approve", apply_mode=mode)
    application_id = await make_package(account.user_id)
    await autopilot.auto_approve(db_session, NOW)
    application = await _app(application_id)
    assert application.status == "scheduled"
    assert application.approved_by == "system" and application.executor == "form_bot"
    assert application.approved_snapshot_sha256 == application.package_sha256
    assert application.scheduled_at is not None
    trail = await events(application_id)
    assert ("auto_approved", None, "system", None) in trail
    assert ("transition", "scheduled", "system", None) in trail


def _plan(**item):
    base = {"question_key": "q", "question_text": "Q?", "source": "saved", "answer_mode": "saved",
            "sensitivity": "normal", "value": "yes", "masked": False, "required": True}
    return [{**base, **item}]


CONDITIONS = {
    "not_an_auto_mode": ({"apply_mode": "review_each"}, {}),
    "consent_lapsed": ({"auto_mode_confirmed_at": NOW - timedelta(days=31)}, {}),
    "no_consent": ({"auto_mode_confirmed_at": None}, {}),
    "paused": ({"paused_at": NOW, "paused_reason": "user"}, {}),
    "suspended": ({"admin_suspended_at": NOW}, {}),
    "warmup": ({"warmup_remaining": 2}, {}),
    "unverified_claims": ({}, {"unverified_claims": [{"id": "c1", "bullet_id": None, "text": "x", "reason": "r"}]}),
    "rewrite_level_3": ({}, {"rewrite_level": 3}),
    "verification_flagged": ({}, {"verification_status": "flagged"}),
    "answer_ask": ({}, {"answers_plan": _plan(source="ask", answer_mode="ask", value=None)}),
    "answer_ai_draft": ({}, {"answers_plan": _plan(source="ai_draft")}),
    "answer_empty": ({}, {"answers_plan": _plan(value=None)}),
    "special_without_value": ({}, {"answers_plan": _plan(sensitivity="special", masked=True, answer_mode="ask",
                                                          source="catalog_default", value=None)}),
    "embedded_form": ({}, {"apply_url": EMPLOYER_URL}),
    "workday": ({}, {"target": "workday", "apply_url": WORKDAY_URL}),
    "fit_below_minimum": ({"apply_mode": "auto_strong"}, {"fit_score": 50}),
    "no_fit_score": ({"apply_mode": "auto_strong"}, {"fit_score": None}),
}


@pytest.mark.asyncio
@pytest.mark.parametrize("case", sorted(CONDITIONS))
async def test_each_condition_holds_it_for_the_user(async_client, monkeypatch, case):
    enable_worker(monkeypatch)
    profile, package = CONDITIONS[case]
    account = await _auto_user(async_client, "auto-hold", **profile)
    application_id = await make_package(account.user_id, **package)
    await autopilot.auto_approve(db_session, NOW)
    application = await _app(application_id)
    assert application.status == "ready_for_review", case
    assert application.approved_by is None


@pytest.mark.asyncio
async def test_a_full_backlog_holds_it(async_client, monkeypatch):
    enable_worker(monkeypatch)
    account = await _auto_user(async_client, "auto-backlog", max_ready_backlog=1)
    await make_package(account.user_id, status="scheduled", approved_snapshot_sha256="a" * 64, scheduled_at=NOW)
    application_id = await make_package(account.user_id)
    await autopilot.auto_approve(db_session, NOW)
    assert (await _app(application_id)).status == "ready_for_review"


@pytest.mark.asyncio
async def test_a_company_cap_holds_it(async_client, monkeypatch):
    enable_worker(monkeypatch)
    account = await _auto_user(async_client, "auto-company", per_company_cap_30d=1)
    await make_package(account.user_id, status="submitted", submitted_at=NOW - timedelta(days=2), company="Acme")
    application_id = await make_package(account.user_id, company="Acme")
    await autopilot.auto_approve(db_session, NOW)
    assert (await _app(application_id)).status == "ready_for_review"


@pytest.mark.asyncio
async def test_nothing_is_approved_without_the_worker(async_client, monkeypatch):
    enable_worker(monkeypatch, False)
    account = await _auto_user(async_client, "auto-off")
    application_id = await make_package(account.user_id)
    await autopilot.auto_approve(db_session, NOW)
    assert (await _app(application_id)).status == "ready_for_review"


@pytest.mark.asyncio
async def test_one_users_failure_stops_nobody_else(async_client, monkeypatch):
    enable_worker(monkeypatch)
    broken = await _auto_user(async_client, "auto-broken")
    fine = await _auto_user(async_client, "auto-fine")
    broken_app = await make_package(broken.user_id)
    fine_app = await make_package(fine.user_id)
    real = autopilot.auto_approve_reason

    async def flaky(db, profile, application, now):
        if profile.user_id == broken.user_id:
            raise RuntimeError("boom")
        return await real(db, profile, application, now)

    monkeypatch.setattr(autopilot, "auto_approve_reason", flaky)
    await autopilot.auto_approve(db_session, NOW)
    assert (await _app(broken_app)).status == "ready_for_review"
    assert (await _app(fine_app)).status == "scheduled"


# --- R62: background tailoring ----------------------------------------------------------------


@pytest.fixture
def bedrock(monkeypatch):
    return stub_converse(monkeypatch, lambda messages, documents=None, system=None: copy.deepcopy(SAMPLE_RESUME))


async def _tailoring_user(async_client, label, **profile):
    account = await make_account(async_client, label)
    await make_master(async_client, account)
    await set_profile(account.user_id, **{**AUTO, **profile})
    return account


@pytest.mark.asyncio
async def test_queued_applications_are_tailored_in_the_background(async_client, monkeypatch, bedrock):
    enable_worker(monkeypatch)
    account = await _tailoring_user(async_client, "auto-tailor")
    application_id = await make_application(account.user_id, status="queued")
    await autopilot.tailor_queued(db_session, NOW)
    application = await _app(application_id)
    assert application.status == "ready_for_review"
    assert application.rewrite_level == 1 and application.document_id is not None


@pytest.mark.asyncio
@pytest.mark.parametrize("profile, enabled", [
    ({"max_ready_backlog": 1}, True),
    ({"apply_mode": "copilot"}, True),
    ({"apply_mode": "paused"}, True),
    ({"paused_at": NOW, "paused_reason": "user"}, True),
    ({}, False),
])
async def test_tailoring_waits(async_client, monkeypatch, bedrock, profile, enabled):
    enable_worker(monkeypatch, enabled)
    account = await _tailoring_user(async_client, "auto-tailor-wait", **profile)
    if profile.get("max_ready_backlog") == 1:
        await make_package(account.user_id)
    application_id = await make_application(account.user_id, status="queued")
    await autopilot.tailor_queued(db_session, NOW)
    assert (await _app(application_id)).status == "queued"


@pytest.mark.asyncio
async def test_tailoring_waits_for_the_ai_budget(async_client, monkeypatch, bedrock):
    enable_worker(monkeypatch)
    account = await _tailoring_user(async_client, "auto-tailor-budget")
    async with db_session() as db:
        profile = await db.scalar(select(HunterProfile).where(HunterProfile.user_id == account.user_id))
        day = budget.local_day(profile, NOW)
        db.add(HunterAIUsage(
            id=uuid.uuid4(), user_id=account.user_id, usage_date=day,
            spent_micro_usd=budget.daily_budget_micro(profile),
        ))
        await db.commit()
    application_id = await make_application(account.user_id, status="queued")
    await autopilot.tailor_queued(db_session, NOW)
    assert (await _app(application_id)).status == "queued"


@pytest.mark.asyncio
async def test_tailoring_on_the_users_own_key_ignores_the_ai_budget(async_client, monkeypatch, bedrock):
    # ADR-030: the user's own key bills their account, so a spent daily budget does not hold it back.
    enable_worker(monkeypatch)
    account = await _tailoring_user(async_client, "auto-tailor-own-key")
    async with db_session() as db:
        profile = await db.scalar(select(HunterProfile).where(HunterProfile.user_id == account.user_id))
        day = budget.local_day(profile, NOW)
        db.add(HunterAIUsage(
            id=uuid.uuid4(), user_id=account.user_id, usage_date=day,
            spent_micro_usd=budget.daily_budget_micro(profile),
        ))
        await db.commit()
    await insert_ai_key(account.user_id, active=True)
    application_id = await make_application(account.user_id, status="queued")
    await autopilot.tailor_queued(db_session, NOW)
    assert (await _app(application_id)).status == "ready_for_review"


@pytest.mark.asyncio
async def test_autopilot_recovers_ai_busy_applications(async_client, monkeypatch, bedrock):
    enable_worker(monkeypatch)
    account = await _tailoring_user(async_client, "auto-tailor-busy")
    application_id = await make_application(account.user_id, status="needs_input")
    async with db_session() as db:
        app = await db.scalar(select(HunterApplication).where(HunterApplication.id == application_id))
        app.block_reason = "ai_busy"
        await db.commit()
    await autopilot.tailor_queued(db_session, NOW)
    application = await _app(application_id)
    assert application.status == "ready_for_review"
    assert application.rewrite_level == 1 and application.document_id is not None


@pytest.mark.asyncio
async def test_autopilot_ai_busy_requeues_instead_of_blocking(async_client, monkeypatch, bedrock):
    from fastapi import HTTPException
    from server.models.user import User
    from server.schemas.hunter import TailorIn
    from server.services.hunter import applications as applications_service

    account = await _tailoring_user(async_client, "auto-requeue-busy")
    application_id = await make_application(account.user_id, status="queued")

    async def fake_model(*_args, **_kwargs):
        raise budget.SlotUnavailable()

    monkeypatch.setattr(applications_service, "_model_tailoring", fake_model)
    async with db_session() as db:
        user = await db.get(User, account.user_id)
        with pytest.raises(HTTPException):
            await applications_service.tailor_application(
                db, user, application_id, TailorIn(rewrite_level=2), is_autopilot=True
            )
    application = await _app(application_id)
    assert application.status == "queued"


@pytest.mark.asyncio
async def test_tailoring_model_failure_falls_back_to_l1(async_client, monkeypatch, bedrock):
    from server.models.user import User
    from server.schemas.hunter import TailorIn
    from server.services.hunter import applications as applications_service

    account = await _tailoring_user(async_client, "tailor-fallback-l1")
    application_id = await make_application(account.user_id, status="queued")

    async def failing_model(*_args, **_kwargs):
        raise ValueError("Model inference timed out or returned invalid tokens")

    monkeypatch.setattr(applications_service, "_model_tailoring", failing_model)
    async with db_session() as db:
        user = await db.get(User, account.user_id)
        await applications_service.tailor_application(
            db, user, application_id, TailorIn(rewrite_level=2)
        )
    application = await _app(application_id)
    assert application.status == "ready_for_review"
    assert application.document_id is not None
    async with db_session() as db:
        document = await db.get(HunterDocument, application.document_id)
    assert (application.rewrite_level, document.rewrite_level, document.verification["level"]) == (1, 1, 1)
    assert document.verification["tailoring"]["requested_level"] == 2
    assert document.verification["tailoring"]["applied_level"] == 1
    assert document.verification["tailoring"]["fallback_reason"] == tailor.MODEL_FAILED
    assert len(document.verification["tailoring"]["jd_sha256"]) == 64
    assert document.verification["tailoring"]["jd_truncated"] is False


def _model_answering(fallback_reason=None, invented=False):
    """A `_model_tailoring` whose resume is the L1 reorder, as a real run's
    baseline is, or a draft the verifier must reject."""

    async def model(_db, _profile, master, jd_text, _level):
        resume = tailor.select_and_reorder(master, jd_text, [])
        if invented:
            resume.experience[0].bullets = [Bullet(id="new", text="Won a Nobel prize.", sources=[])]
        return tailor.TailoringOutcome(resume, None, [], fallback_reason)

    return model


async def _tailor_at(account, application_id, level):
    """The application and document after tailoring, and the package shown."""
    from server.models.user import User
    from server.schemas.hunter import TailorIn
    from server.services.hunter import applications as applications_service

    async with db_session() as db:
        user = await db.get(User, account.user_id)
        shown = await applications_service.tailor_application(db, user, application_id, TailorIn(rewrite_level=level))
    application = await _app(application_id)
    async with db_session() as db:
        return application, await db.get(HunterDocument, application.document_id), shown.package


@pytest.mark.asyncio
@pytest.mark.parametrize("reason", tailor.FALLBACK_REASONS)
async def test_a_fallback_is_recorded_as_the_l1_it_is(async_client, monkeypatch, bedrock, reason):
    from server.services.hunter import applications as applications_service

    account = await _tailoring_user(async_client, f"fallback-{reason}")
    application_id = await make_application(account.user_id, status="queued")
    monkeypatch.setattr(applications_service, "_model_tailoring", _model_answering(reason))
    with capture_logs() as logs:
        application, document, package = await _tailor_at(account, application_id, 3)

    assert (application.rewrite_level, document.rewrite_level, document.verification["level"]) == (1, 1, 1)
    assert package.rewrite_level == 1
    assert package.verification["tailoring"]["requested_level"] == 3
    assert package.verification["tailoring"]["applied_level"] == 1
    assert package.verification["tailoring"]["fallback_reason"] == reason
    assert len(package.verification["tailoring"]["jd_sha256"]) == 64
    assert package.verification["tailoring"]["jd_truncated"] is False
    assert application.package_sha256 == tailor.package_sha256(
        document.sha256, application.rewrite_level, application.unverified_claims or [], application.answers_plan or [],
    )
    fell_back = [entry for entry in logs if entry["event"] == "hunter_tailoring_fell_back"]
    assert [(entry["requested_level"], entry["reason"]) for entry in fell_back] == [(3, reason)]

    async with db_session() as db:
        ready = [
            event for event in (await db.scalars(
                select(HunterApplicationEvent).where(HunterApplicationEvent.application_id == application_id)
            )).all()
            if (event.details or {}).get("rewrite_level") is not None and event.to_status == "ready_for_review"
        ]
        assert [event.details["rewrite_level"] for event in ready] == [1]
        profile = await db.scalar(select(HunterProfile).where(HunterProfile.user_id == account.user_id))
        blocker = await autopilot.auto_approve_reason(db, profile, application, NOW)
    assert blocker not in ("rewrite_level", "unverified_claims", "verification")


@pytest.mark.asyncio
async def test_a_draft_failing_the_final_verification_is_recorded_as_l1(async_client, monkeypatch, bedrock):
    from server.services.hunter import applications as applications_service

    account = await _tailoring_user(async_client, "fallback-rejected")
    application_id = await make_application(account.user_id, status="queued")
    monkeypatch.setattr(applications_service, "_model_tailoring", _model_answering(invented=True))
    application, document, _ = await _tailor_at(account, application_id, 2)
    assert (application.rewrite_level, document.rewrite_level) == (1, 1)
    assert document.verification["tailoring"]["fallback_reason"] == tailor.FAILED_VERIFICATION


@pytest.mark.asyncio
async def test_a_kept_draft_stays_at_its_level_with_no_fallback(async_client, monkeypatch, bedrock):
    from server.services.hunter import applications as applications_service

    account = await _tailoring_user(async_client, "fallback-none")
    application_id = await make_application(account.user_id, status="queued")
    monkeypatch.setattr(applications_service, "_model_tailoring", _model_answering())
    application, document, _ = await _tailor_at(account, application_id, 2)
    assert (application.rewrite_level, document.rewrite_level) == (2, 2)
    assert document.verification["tailoring"]["requested_level"] == 2
    assert document.verification["tailoring"]["applied_level"] == 2
    assert document.verification["tailoring"]["fallback_reason"] is None
    assert len(document.verification["tailoring"]["jd_sha256"]) == 64
    assert document.verification["tailoring"]["jd_truncated"] is False


@pytest.mark.asyncio
async def test_a_level_that_uses_no_model_records_no_tailoring(async_client, bedrock):
    account = await _tailoring_user(async_client, "fallback-l1")
    application_id = await make_application(account.user_id, status="queued")
    _, document, package = await _tailor_at(account, application_id, 1)
    assert "tailoring" not in document.verification
    assert package.verification["tailoring"] is None


# --- R62: Workday promotion and R74's exact suggestions --------------------------------------


async def _portal_account(user_id, state):
    async with db_session() as db:
        row = HunterPortalAccount(
            id=uuid.uuid4(), user_id=user_id, vendor="workday", portal_key=f"workday:{uuid.uuid4().hex}",
            login_email="ada@example.com", origin="bot_created", state=state,
        )
        db.add(row)
        await db.commit()
        return row.id


@pytest.mark.asyncio
@pytest.mark.parametrize("state, expected", [("active", "scheduled"), ("awaiting_verification", "awaiting_verification")])
async def test_verified_workday_applications_are_scheduled(async_client, monkeypatch, state, expected):
    enable_worker(monkeypatch)
    account = await _auto_user(async_client, "auto-promote")
    portal_id = await _portal_account(account.user_id, state)
    application_id = await make_package(
        account.user_id, status="awaiting_verification", target="workday", apply_url=WORKDAY_URL,
        approved_snapshot_sha256="a" * 64, approved_by="user", portal_account_id=portal_id,
    )
    await autopilot.promote_verified(db_session, NOW)
    application = await _app(application_id)
    assert application.status == expected
    if expected == "scheduled":
        assert application.scheduled_at is not None


async def _suggestion(user_id, application_id, to_state, confidence, source="portal", from_state="submitted"):
    async with db_session() as db:
        row = HunterStatusSuggestion(
            id=uuid.uuid4(), user_id=user_id, application_id=application_id, source=source, to_state=to_state,
            from_state=from_state, confidence=Decimal(confidence), status="pending",
        )
        db.add(row)
        await db.commit()
        return row.id


async def _suggestion_status(suggestion_id) -> str:
    async with db_session() as db:
        return (await db.get(HunterStatusSuggestion, suggestion_id)).status


@pytest.mark.asyncio
async def test_exact_portal_suggestions_apply(async_client, monkeypatch):
    enable_worker(monkeypatch)
    account = await _auto_user(async_client, "auto-suggest")
    portal_id = await _portal_account(account.user_id, "active")
    submitted = {"status": "submitted", "submitted_at": NOW - timedelta(days=3)}
    exact = await make_package(account.user_id, portal_account_id=portal_id, **submitted)
    fuzzy = await make_package(account.user_id, portal_account_id=portal_id, **submitted)
    mail = await make_package(account.user_id, portal_account_id=portal_id, **submitted)
    late = await make_package(account.user_id, status="interviewing", portal_account_id=portal_id,
                              submitted_at=NOW - timedelta(days=9))
    applied = await _suggestion(account.user_id, exact, "interviewing", "1.00")
    held = await _suggestion(account.user_id, fuzzy, "interviewing", "0.60")
    other_source = await _suggestion(account.user_id, mail, "interviewing", "1.00", source="mail")
    backwards = await _suggestion(account.user_id, late, "responded", "1.00", from_state="interviewing")

    await autopilot.apply_portal_suggestions(db_session, NOW)
    assert (await _app(exact)).status == "interviewing"
    assert await _suggestion_status(applied) == "auto_applied"
    for suggestion, application, status in ((held, fuzzy, "submitted"), (other_source, mail, "submitted"),
                                            (backwards, late, "interviewing")):
        assert await _suggestion_status(suggestion) == "pending"
        assert (await _app(application)).status == status


@pytest.mark.asyncio
async def test_a_portal_suggestion_outside_what_the_scraper_can_mean_stays_pending(async_client, monkeypatch):
    """The database lets the worker insert only these rows (R50); the autopilot checks the same on its side, so a
    row that got in some other way cannot drive an application."""
    enable_worker(monkeypatch)
    account = await _auto_user(async_client, "auto-suggest-forged")
    portal_id = await _portal_account(account.user_id, "active")
    submitted = {"status": "submitted", "submitted_at": NOW - timedelta(days=3)}
    to_submitted = await make_package(account.user_id, portal_account_id=portal_id, status="awaiting_submission")
    no_portal = await make_package(account.user_id, **submitted)
    wrong_state = await make_package(account.user_id, portal_account_id=portal_id, **submitted)
    cases = [
        (to_submitted, await _suggestion(account.user_id, to_submitted, "submitted", "1.00",
                                         from_state="awaiting_submission"), "awaiting_submission"),
        (no_portal, await _suggestion(account.user_id, no_portal, "interviewing", "1.00"), "submitted"),
        (wrong_state, await _suggestion(account.user_id, wrong_state, "interviewing", "1.00",
                                        from_state="awaiting_submission"), "submitted"),
    ]

    await autopilot.apply_portal_suggestions(db_session, NOW)
    for application, suggestion, status in cases:
        assert await _suggestion_status(suggestion) == "pending"
        assert (await _app(application)).status == status


# --- R62: the pass ------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_failing_step_stops_nothing_else(async_client, monkeypatch):
    enable_worker(monkeypatch)
    account = await _auto_user(async_client, "auto-pass")
    application_id = await make_package(account.user_id)

    async def boom(session_factory, now):
        raise RuntimeError("step failed")

    monkeypatch.setattr(autopilot, "STEPS", (boom, autopilot.consent_sweep, autopilot.auto_approve))
    await autopilot.run_pass(db_session, NOW)
    assert (await _app(application_id)).status == "scheduled"


@pytest.mark.asyncio
async def test_without_the_worker_only_the_reaper_and_the_sweep_act(async_client, monkeypatch):
    enable_worker(monkeypatch, False)
    account = await _auto_user(async_client, "auto-pass-off")
    ready = await make_package(account.user_id)
    expired = await make_package(
        account.user_id, status="submitting", approved_snapshot_sha256="a" * 64, lease_token=uuid.uuid4().hex,
        lease_expires_at=NOW - timedelta(seconds=1), attempt_count=1,
    )
    await autopilot.run_pass(db_session, NOW)
    assert (await _app(ready)).status == "ready_for_review"
    assert (await _app(expired)).status == "scheduled"


# --- review #7: ineligible old rows do not starve newer eligible ones -------------------------


@pytest.mark.asyncio
async def test_old_ineligible_rows_do_not_starve_new_ones(async_client, monkeypatch):
    enable_worker(monkeypatch)
    account = await _auto_user(async_client, "auto-starve")
    for _ in range(autopilot.AUTO_APPROVE_PER_PASS + 1):
        await make_package(account.user_id, rewrite_level=3)
    eligible = await make_package(account.user_id)
    await autopilot.auto_approve(db_session, NOW)
    assert (await _app(eligible)).status == "scheduled"


# --- review #18: the pause is re-read in the approval's own transaction ----------------------


@pytest.mark.asyncio
async def test_a_pause_landing_mid_pass_stops_the_approval(async_client, monkeypatch):
    from sqlalchemy import update

    from server.models.hunter import HunterProfile
    from server.services.hunter import leases

    enable_worker(monkeypatch)
    account = await _auto_user(async_client, "auto-midpause")
    application_id = await make_package(account.user_id)
    real = leases.slot_for

    async def pause_meanwhile(db, profile, application, now):
        # The user pauses after the loop read the profile.
        await db.execute(update(HunterProfile).where(HunterProfile.user_id == account.user_id)
                         .values(paused_at=NOW, paused_reason="user"))
        return await real(db, profile, application, now)

    monkeypatch.setattr(autopilot.leases, "slot_for", pause_meanwhile)
    await autopilot.auto_approve(db_session, NOW)
    assert (await _app(application_id)).status == "ready_for_review"


# --- review #20 and the portal and suggestion sweeps -----------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("profile", [
    {"paused_at": NOW, "paused_reason": "user"}, {"admin_suspended_at": NOW}, {"apply_mode": "paused"},
])
async def test_nothing_stays_scheduled_while_paused(async_client, monkeypatch, profile):
    enable_worker(monkeypatch, False)
    account = await _auto_user(async_client, "auto-pause-sweep", **profile)
    scheduled = await make_package(account.user_id, status="scheduled", approved_snapshot_sha256="a" * 64,
                                   scheduled_at=NOW)
    await autopilot.pause_sweep(db_session, NOW)
    assert (await _app(scheduled)).status == "ready_for_review"
    assert ("auto_paused", None, "system", profile.get("paused_reason") or "paused") in await events(scheduled)


@pytest.mark.asyncio
async def test_an_active_users_schedule_is_left_alone(async_client):
    account = await _auto_user(async_client, "auto-pause-sweep-off")
    scheduled = await make_package(account.user_id, status="scheduled", approved_snapshot_sha256="a" * 64,
                                   scheduled_at=NOW)
    await autopilot.pause_sweep(db_session, NOW)
    assert (await _app(scheduled)).status == "scheduled"


@pytest.mark.asyncio
async def test_work_waiting_on_an_account_needing_attention_goes_to_the_user(async_client):
    account = await _auto_user(async_client, "auto-attention")
    broken = await _portal_account(account.user_id, "needs_attention")
    fine = await _portal_account(account.user_id, "active")
    waiting = await make_package(account.user_id, status="awaiting_verification", target="workday",
                                 apply_url=WORKDAY_URL, approved_snapshot_sha256="a" * 64, portal_account_id=broken)
    scheduled = await make_package(account.user_id, status="scheduled", target="workday", apply_url=WORKDAY_URL,
                                   approved_snapshot_sha256="b" * 64, executor="portal_bot",
                                   portal_account_id=broken, scheduled_at=NOW)
    untouched = await make_package(account.user_id, status="awaiting_verification", target="workday",
                                   apply_url=WORKDAY_URL, approved_snapshot_sha256="c" * 64, portal_account_id=fine)
    await autopilot.portal_attention_sweep(db_session, NOW)
    for application_id in (waiting, scheduled):
        application = await _app(application_id)
        assert application.status == "awaiting_submission"
        assert application.block_reason == "portal_login_failed"
        assert any(event[1] == "awaiting_submission" for event in await events(application_id))
    assert (await _app(untouched)).status == "awaiting_verification"


@pytest.mark.asyncio
async def test_older_duplicate_portal_suggestions_are_superseded(async_client):
    account = await _auto_user(async_client, "auto-dupes")
    submitted = {"status": "submitted", "submitted_at": NOW - timedelta(days=3)}
    application_id = await make_package(account.user_id, **submitted)
    older = await _suggestion(account.user_id, application_id, "interviewing", "0.60")
    newer = await _suggestion(account.user_id, application_id, "interviewing", "0.60")
    async with db_session() as db:
        row = await db.get(HunterStatusSuggestion, older)
        row.created_at = NOW - timedelta(hours=2)
        await db.commit()
    other_state = await _suggestion(account.user_id, application_id, "rejected", "0.60")
    mail = await _suggestion(account.user_id, application_id, "interviewing", "0.60", source="mail")
    await autopilot.supersede_portal_suggestions(db_session, NOW)
    assert await _suggestion_status(older) == "superseded"
    for kept in (newer, other_state, mail):
        assert await _suggestion_status(kept) == "pending"


# --- R2, R3: autonomous (ADR-032) ---------------------------------------------------------

AUTONOMOUS = {**AUTO, "apply_mode": "autonomous", "auto_min_fit_score": 75}
CLAIMS = [
    {"id": "c1", "bullet_id": None, "text": "Cut p99 latency by 40%", "reason": "number not in master"},
    {"id": "c2", "bullet_id": "b2", "text": "Led Kafka migration", "reason": "tool not in master"},
]
# The R2 application: an L3 rewrite with claims and a flagged verification.
L3 = {"rewrite_level": 3, "unverified_claims": CLAIMS, "verification_status": "flagged"}


async def _reason(user_id, application_id):
    async with db_session() as db:
        profile = await db.scalar(select(HunterProfile).where(HunterProfile.user_id == user_id))
        application = await db.get(HunterApplication, application_id)
        return await autopilot.auto_approve_reason(db, profile, application, NOW)


@pytest.mark.asyncio
@pytest.mark.parametrize("mode, package, expected", [
    ("autonomous", {**L3, "fit_score": 80}, None),
    ("autonomous", {**L3, "fit_score": 75}, None),
    ("auto_all", {**L3, "fit_score": 80}, "unverified_claims"),
    ("auto_strong", {**L3, "fit_score": 80}, "unverified_claims"),
    ("autonomous", {**L3, "fit_score": 74}, "fit_below_minimum"),
    ("autonomous", {**L3, "fit_score": None}, "fit_below_minimum"),
    ("autonomous", {**L3, "fit_score": 90, "verification_status": "rejected"}, "verification"),
    # The brakes it does not lift (R2): the answers and the executor.
    ("autonomous", {**L3, "fit_score": 90, "answers_plan": _plan(source="ask", answer_mode="ask", value=None)},
     "answers_unresolved"),
    ("autonomous", {**L3, "fit_score": 90, "apply_url": EMPLOYER_URL}, "no_executor"),
    # A clean package under autonomous still needs the fit.
    ("autonomous", {"fit_score": 50}, "fit_below_minimum"),
    ("autonomous", {"fit_score": 90}, None),
])
async def test_autonomous_lifts_only_the_claim_brakes(async_client, monkeypatch, mode, package, expected):
    enable_worker(monkeypatch)
    account = await _auto_user(async_client, "auto-autonomous", **{**AUTONOMOUS, "apply_mode": mode})
    application_id = await make_package(account.user_id, **package)
    assert await _reason(account.user_id, application_id) == expected


@pytest.mark.asyncio
@pytest.mark.parametrize("profile, reason", [
    ({"auto_mode_confirmed_at": NOW - timedelta(days=31)}, "not_auto_mode"),
    ({"auto_mode_confirmed_at": None}, "not_auto_mode"),
    # A pause makes the effective mode `paused`, so it is refused as no auto mode.
    ({"paused_at": NOW, "paused_reason": "user"}, "not_auto_mode"),
    ({"warmup_remaining": 2}, "warmup"),
])
async def test_autonomous_keeps_consent_pause_and_warmup(async_client, monkeypatch, profile, reason):
    enable_worker(monkeypatch)
    account = await _auto_user(async_client, "auto-autonomous-guard", **{**AUTONOMOUS, **profile})
    application_id = await make_package(account.user_id, **L3, fit_score=90)
    assert await _reason(account.user_id, application_id) == reason


@pytest.mark.asyncio
async def test_an_autonomous_approval_logs_every_claim_it_sends(async_client, monkeypatch):
    enable_worker(monkeypatch)
    account = await _auto_user(async_client, "auto-autonomous-log", **AUTONOMOUS)
    long_claim = {"id": "c3", "bullet_id": None, "text": "x" * 900, "reason": "r"}
    application_id = await make_package(account.user_id, **{**L3, "unverified_claims": [*CLAIMS, long_claim]},
                                        fit_score=80)
    await autopilot.auto_approve(db_session, NOW)
    application = await _app(application_id)
    assert application.status == "scheduled" and application.approved_by == "system"
    assert application.apply_mode_at_decision == "autonomous"
    async with db_session() as db:
        event = await db.scalar(select(HunterApplicationEvent).where(
            HunterApplicationEvent.application_id == application_id,
            HunterApplicationEvent.event_type == "auto_approved",
        ))
    assert event.details["autonomous"] is True
    assert event.details["unconfirmed_claims"] == [
        {"id": "c1", "text": "Cut p99 latency by 40%", "reason": "number not in master"},
        {"id": "c2", "text": "Led Kafka migration", "reason": "tool not in master"},
        {"id": "c3", "text": "x" * 500, "reason": "r"},
    ]
    assert event.details["package_sha256"] == application.package_sha256

    # The application detail carries the log on its event timeline.
    response = await async_client.get(f"/api/hunter/applications/{application_id}", headers=account.headers)
    assert response.status_code == 200, response.text
    timeline = response.json()["events"]
    (approved,) = [item for item in timeline if item["event_type"] == "auto_approved"]
    assert approved["details"]["autonomous"] is True
    assert [claim["id"] for claim in approved["details"]["unconfirmed_claims"]] == ["c1", "c2", "c3"]
    assert all(item["details"] is None for item in timeline if item["event_type"] != "auto_approved")


@pytest.mark.asyncio
async def test_the_claim_log_is_capped_at_200():
    claims = [{"id": f"c{n}", "text": "t", "reason": "r", "bullet_id": None} for n in range(250)]
    log = autopilot.claim_log(claims)
    assert len(log) == 200 and log[-1]["id"] == "c199"
    assert set(log[0]) == {"id", "text", "reason"}


@pytest.mark.asyncio
async def test_an_auto_all_approval_logs_no_claims(async_client, monkeypatch):
    enable_worker(monkeypatch)
    account = await _auto_user(async_client, "auto-all-nolog")
    application_id = await make_package(account.user_id)
    await autopilot.auto_approve(db_session, NOW)
    async with db_session() as db:
        event = await db.scalar(select(HunterApplicationEvent).where(
            HunterApplicationEvent.application_id == application_id,
            HunterApplicationEvent.event_type == "auto_approved",
        ))
    assert "autonomous" not in event.details and "unconfirmed_claims" not in event.details


@pytest.mark.asyncio
async def test_leaving_autonomous_mid_pass_keeps_the_claim_brakes(async_client, monkeypatch):
    """The pass read the profile in Autonomous; the user switches to
    auto_strong before the approval lands. The claims must not go out."""
    from sqlalchemy import update

    from server.models.hunter import HunterProfile
    from server.services.hunter import leases

    enable_worker(monkeypatch)
    account = await _auto_user(async_client, "auto-autonomous-midswitch", **AUTONOMOUS)
    application_id = await make_package(account.user_id, **L3, fit_score=90)
    real = leases.slot_for

    async def switch_meanwhile(db, profile, application, now):
        await db.execute(update(HunterProfile).where(HunterProfile.user_id == account.user_id)
                         .values(apply_mode="auto_strong"))
        return await real(db, profile, application, now)

    monkeypatch.setattr(autopilot.leases, "slot_for", switch_meanwhile)
    await autopilot.auto_approve(db_session, NOW)
    assert (await _app(application_id)).status == "ready_for_review"


def test_the_claim_log_bounds_the_id():
    (entry,) = autopilot.claim_log([{"id": "c" * 500, "text": "t", "reason": "r"}])
    assert entry["id"] == "c" * 64
    (entry,) = autopilot.claim_log([{"id": None, "text": "t", "reason": "r"}])
    assert entry["id"] == ""


# --- spec 2026-10-28, R18-R20: Autonomous portal approval ----------------------------------

PORTAL_PACKAGE = {"target": "workday", "apply_url": PORTAL_URL, "fit_score": 90}


def _autonomous_entry(at=NOW, version=None) -> dict:
    return {"enabled": True, "autonomous_version": version or portal_vendors.autonomous_version("workday"),
            "autonomous_at": at.isoformat()}


async def _portal_user(async_client, monkeypatch, label, *, mode="autonomous", opted_in=True, **entry):
    """An autonomous user past warm-up, with Workday automation open and
    (unless `opted_in` is False) the Autonomous opt-in for Workday."""
    enable_worker(monkeypatch)
    account = await _auto_user(async_client, label, **{**AUTONOMOUS, "apply_mode": mode},
                               contact_email="ada.auto@example.com")
    await open_gate(monkeypatch, account.user_id)
    if opted_in:
        await set_profile(account.user_id, portal_automation={"workday": _autonomous_entry(**entry)})
    return account


async def _accounts_of(user_id) -> list[HunterPortalAccount]:
    async with db_session() as db:
        return list((await db.execute(
            select(HunterPortalAccount).where(HunterPortalAccount.user_id == user_id)
        )).scalars())


async def _auto_approved(application_id) -> HunterApplicationEvent:
    async with db_session() as db:
        return await db.scalar(select(HunterApplicationEvent).where(
            HunterApplicationEvent.application_id == application_id,
            HunterApplicationEvent.event_type == "auto_approved",
        ))


@pytest.mark.asyncio
async def test_autonomous_portal_account_active_schedules_the_portal_bot(async_client, monkeypatch):
    account = await _portal_user(async_client, monkeypatch, "auto-portal-active")
    account_id = await make_portal_account(account.user_id, state="active")
    application_id = await make_package(account.user_id, **PORTAL_PACKAGE)
    assert await _reason(account.user_id, application_id) is None
    await autopilot.auto_approve(db_session, NOW)
    application = await _app(application_id)
    assert application.status == "scheduled" and application.executor == "portal_bot"
    assert application.approved_by == "system" and application.portal_account_id == account_id
    assert application.approved_snapshot_sha256 == application.package_sha256 and application.scheduled_at
    assert application.apply_mode_at_decision == "autonomous"
    event = await _auto_approved(application_id)
    assert event.actor == "system" and event.details["executor"] == "portal_bot"
    assert event.details["autonomous"] is True
    assert len(await _accounts_of(account.user_id)) == 1


@pytest.mark.asyncio
async def test_autonomous_portal_account_created_then_verified_is_scheduled(async_client, monkeypatch):
    account = await _portal_user(async_client, monkeypatch, "auto-portal-create")
    application_id = await make_package(account.user_id, **PORTAL_PACKAGE)
    await autopilot.auto_approve(db_session, NOW)
    application = await _app(application_id)
    assert application.status == "awaiting_verification"
    assert application.block_reason == "portal_account_pending" and application.executor == "portal_bot"
    assert application.approved_by == "system" and application.approved_at is not None
    assert application.approved_snapshot_sha256 == application.package_sha256
    (created,) = await _accounts_of(account.user_id)
    assert created.origin == "bot_created" and created.state == "pending_creation"
    assert created.login_email == "ada.auto@example.com" and application.portal_account_id == created.id
    assert (await _auto_approved(application_id)).details["executor"] == "portal_bot"
    trail = await events(application_id)
    assert ("transition", "awaiting_verification", "system", "portal_account_pending") in trail

    # Nothing is scheduled while the account is not active.
    await autopilot.promote_verified(db_session, NOW)
    assert (await _app(application_id)).status == "awaiting_verification"

    # The worker creates it, the verification mail confirms it, the autopilot schedules.
    async with db_session() as db:
        row = await db.get(HunterPortalAccount, created.id)
        assert await portal_accounts.mark_created(db, row, {"consent_text_sha256": "a" * 64, "fields_used": ["email"]},
                                                  NOW)
        assert row.state == "awaiting_verification"
        row.state = "active"
        await db.commit()
    await autopilot.promote_verified(db_session, NOW)
    application = await _app(application_id)
    assert application.status == "scheduled" and application.executor == "portal_bot"
    assert application.scheduled_at is not None and application.portal_account_id == created.id


@pytest.mark.asyncio
@pytest.mark.parametrize("case", ["no_opt_in", "stale_version", "lapsed", "vendor_gate_closed", "operator_switch"])
async def test_autonomous_portal_needs_its_own_opt_in(async_client, monkeypatch, case):
    entry = {}
    if case == "stale_version":
        entry = {"version": "2026-10-01.00000000"}
    elif case == "lapsed":
        entry = {"at": NOW - timedelta(days=30, seconds=1)}
    account = await _portal_user(async_client, monkeypatch, f"auto-portal-{case}", opted_in=case != "no_opt_in",
                                 **entry)
    if case == "vendor_gate_closed":
        await set_profile(account.user_id, portal_consent_at=NOW - timedelta(days=60))
    elif case == "operator_switch":
        monkeypatch.setattr(settings, "HUNTER_PORTAL_AUTOMATION_ENABLED", False)
    application_id = await make_package(account.user_id, **PORTAL_PACKAGE)
    assert await _reason(account.user_id, application_id) == "no_executor"
    await autopilot.auto_approve(db_session, NOW)
    assert (await _app(application_id)).status == "ready_for_review"
    assert await _accounts_of(account.user_id) == []


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["auto_all", "auto_strong"])
async def test_auto_all_portal_still_waits(async_client, monkeypatch, mode):
    """R18: only `autonomous` routes a portal job by itself, even with every opt-in given."""
    account = await _portal_user(async_client, monkeypatch, f"auto-portal-{mode}", mode=mode)
    await make_portal_account(account.user_id, state="active")
    application_id = await make_package(account.user_id, **PORTAL_PACKAGE)
    assert await _reason(account.user_id, application_id) == "no_executor"
    await autopilot.auto_approve(db_session, NOW)
    application = await _app(application_id)
    assert application.status == "ready_for_review" and application.approved_by is None


@pytest.mark.asyncio
async def test_autonomous_account_cap(async_client, monkeypatch):
    monkeypatch.setattr(settings, "HUNTER_AUTONOMOUS_ACCOUNTS_PER_DAY", 2)
    account = await _portal_user(async_client, monkeypatch, "auto-portal-cap")
    # Two accounts created today (local day: UTC here), one yesterday that no longer counts.
    for host, created_at in (("one", NOW - timedelta(hours=1)), ("two", NOW - timedelta(hours=2)),
                             ("old", NOW - timedelta(days=1, hours=1))):
        await make_portal_account(account.user_id, state="active", tenant_host=f"{host}.wd1.myworkdayjobs.com",
                                  created_at=created_at)
    application_id = await make_package(account.user_id, **PORTAL_PACKAGE)
    # An account already there needs no new one, so the cap does not hold it.
    existing_id = await make_package(
        account.user_id, target="workday", fit_score=90,
        apply_url="https://one.wd1.myworkdayjobs.com/en-US/External/job/Austin/Engineer_R2",
    )
    await autopilot.auto_approve(db_session, NOW)
    held = await _app(application_id)
    assert held.status == "ready_for_review" and held.approved_by is None
    assert (await _app(existing_id)).status == "scheduled"
    assert len(await _accounts_of(account.user_id)) == 3
    # Warm-up is not touched by a system approval.
    async with db_session() as db:
        profile = await db.scalar(select(HunterProfile).where(HunterProfile.user_id == account.user_id))
        assert profile.warmup_remaining == 0
        # The cap is a named brake of its own (R20).
        held = await db.get(HunterApplication, application_id)
        assert await autopilot.auto_approve_reason(db, profile, held, NOW) == "account_cap"
        assert await autopilot.auto_approve_reason(db, profile, held, NOW + timedelta(days=1)) is None

    # The next local day has room again.
    await autopilot.auto_approve(db_session, NOW + timedelta(days=1))
    assert (await _app(application_id)).status == "awaiting_verification"
    assert len(await _accounts_of(account.user_id)) == 4


@pytest.mark.asyncio
async def test_autonomous_account_cap_counts_a_revived_tombstone(async_client, monkeypatch):
    """R20: bringing a forgotten account's tombstone back is a creation. The row
    keeps its first `created_at`, so the cap counts the creation ledger (the
    `hunter.vault.account_created` audit row every creation writes)."""
    from server.services.hunter import common

    monkeypatch.setattr(settings, "HUNTER_AUTONOMOUS_ACCOUNTS_PER_DAY", 1)
    account = await _portal_user(async_client, monkeypatch, "auto-portal-revive")
    tombstone_id = await make_portal_account(
        account.user_id, state="purged", password=None, created_at=NOW - timedelta(days=30),
    )
    revived_id = await make_package(account.user_id, **PORTAL_PACKAGE)
    monkeypatch.setattr(common, "utcnow", lambda: NOW)  # the audit row's clock, as the pass's
    await autopilot.auto_approve(db_session, NOW)
    assert (await _app(revived_id)).status == "awaiting_verification"
    [revived] = await _accounts_of(account.user_id)
    assert revived.id == tombstone_id and revived.state == "pending_creation"

    # An hour on, a job on another tenant: the revival was the window's one account.
    other_id = await make_package(
        account.user_id, target="workday", fit_score=90,
        apply_url="https://two.wd1.myworkdayjobs.com/en-US/External/job/Austin/Engineer_R2",
    )
    await autopilot.auto_approve(db_session, NOW + timedelta(hours=1))
    held = await _app(other_id)
    assert held.status == "ready_for_review" and held.approved_by is None
    assert len(await _accounts_of(account.user_id)) == 1


@pytest.mark.asyncio
async def test_autonomous_account_cap_is_a_rolling_window(async_client, monkeypatch):
    """R20: the window is the last 24 hours, not the pace's local day, so
    moving the pace's timezone to one whose midnight just passed opens no
    fresh allowance."""
    monkeypatch.setattr(settings, "HUNTER_AUTONOMOUS_ACCOUNTS_PER_DAY", 1)
    account = await _portal_user(async_client, monkeypatch, "auto-portal-tz")
    await make_portal_account(account.user_id, tenant_host="one.wd1.myworkdayjobs.com",
                              created_at=NOW - timedelta(hours=2))
    # 10:00 UTC is midnight in Kiritimati (UTC+14): its local day began after that account.
    await set_profile(account.user_id, pace_timezone="Pacific/Kiritimati")
    application_id = await make_package(account.user_id, **PORTAL_PACKAGE)
    await autopilot.auto_approve(db_session, NOW)
    held = await _app(application_id)
    assert held.status == "ready_for_review" and held.approved_by is None

    # 23 hours on, the account is 25 hours old: the window has room.
    await autopilot.auto_approve(db_session, NOW + timedelta(hours=23))
    assert (await _app(application_id)).status == "awaiting_verification"


def test_autonomous_gate_is_per_vendor(monkeypatch):
    monkeypatch.setattr(settings, "HUNTER_PORTAL_AUTOMATION_ENABLED", True)
    profile = HunterProfile(
        portal_automation={"workday": _autonomous_entry()}, portal_consent_at=NOW,
        portal_consent_version=portal_gate.CURRENT_PORTAL_CONSENT_VERSION,
    )
    assert portal_gate.autonomous_accounts_available(profile, "workday", NOW) is True
    assert portal_gate.autonomous_accounts_available(profile, "icims", NOW) is False
