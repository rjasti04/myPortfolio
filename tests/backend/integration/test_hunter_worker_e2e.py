"""One application end to end (R57, R58, R66-R68): a scheduled Greenhouse
application, the real broker on a temporary socket, the real runner and the
real Greenhouse adapter in headless Chromium, against the fixture form served
at the real hostname. One `run_once` takes it to `submitted`.

Chromium runs unsandboxed: this environment is root, and Chromium cannot
sandbox as root. The sandboxed run is the operator's, on the host.
"""

import functools
import logging

import pytest
from sqlalchemy import select
from structlog.testing import capture_logs

from server.hunter_worker import store
from server.hunter_worker.broker_client import BrokerClient
from server.hunter_worker.config import WorkerConfig
from server.hunter_worker.runner import Runner
from server.models.hunter import HunterApplication, HunterApplicationEvent, HunterProfile
from server.models.user import User
from server.schemas.hunter import AnswerIn
from server.services.hunter import answers as answers_service
from server.services.hunter import applications as applications_service
from tests.backend.hunter_form_site import (
    LABELS,
    SECRET_ANSWER,
    SECRET_SALARY,
    VENDORS,
    FixtureBrowser,
    FormSite,
    launch_or_skip,
)
from tests.backend.hunter_helpers import db_session
from tests.backend.hunter_worker_helpers import add_profile, leased_application, running_broker, session_factory, staff

pytestmark = pytest.mark.browser

CONFIG = WorkerConfig(database_url="sqlite+aiosqlite://", worker_id="e2e-worker", lease_seconds=90)


def _saved(key: str, label: str, value) -> dict:
    return {"question_key": key, "question_text": label, "source": "saved", "answer_mode": "saved",
            "sensitivity": "normal", "value": value, "masked": False, "required": True}


PLAN = [
    _saved("custom:salary", LABELS["text"], SECRET_SALARY),
    _saved("custom:why", LABELS["textarea"], SECRET_ANSWER),
    _saved("custom:python_years", LABELS["select"], "2-5 years"),
    _saved("custom:office", LABELS["radio"], "Remote"),
    _saved("work_auth_us", LABELS["yesno"], "Yes"),
    _saved("custom:languages", LABELS["multi"], ["English", "Spanish"]),
]


@pytest.mark.asyncio
async def test_a_scheduled_application_is_submitted_end_to_end(async_client, caplog, monkeypatch):
    vendor = VENDORS["greenhouse"]
    account = await staff(async_client, "e2e")
    await add_profile(account.user_id)
    async with db_session() as db:
        user = await db.get(User, account.user_id)
        # A consent is ticked only on a saved answer to its exact wording.
        await answers_service.put_answer(db, user, "custom:privacy_consent", AnswerIn(
            answer_mode="saved", value="Yes", question_text=LABELS["consent"],
        ))
    application_id, _ = await leased_application(
        account.user_id, status="scheduled", plan=PLAN, apply_url=vendor.apply_url, scheduled_at=store.utcnow(),
    )

    site = FormSite(vendor)
    worker_browser = await launch_or_skip(pytest)

    async def fixture_browser():
        return FixtureBrowser(worker_browser, site)

    # The suites share one database per xdist worker, and the runner claims the
    # oldest due `scheduled` row of anyone's. Other tests leave rows scheduled
    # at a fixed past date, claimable whenever the clock is inside their
    # profile's pace window, so scope the claim to this test's user as every
    # other worker test does with `only_users`.
    monkeypatch.setattr(store, "claim_next", functools.partial(store.claim_next, only_users=[account.user_id]))

    caplog.set_level(logging.INFO)
    async with running_broker() as path:
        client = BrokerClient(path)
        runner = Runner(CONFIG, session_factory, client, browser_factory=fixture_browser)
        try:
            with capture_logs() as broker_logs:
                assert await runner.run_once() == "application"
        finally:
            await client.close()
            await runner.close()

    async with db_session() as db:
        application = await db.get(HunterApplication, application_id, populate_existing=True)
        events = (await db.execute(
            select(HunterApplicationEvent.event_type, HunterApplicationEvent.to_status)
            .where(HunterApplicationEvent.application_id == application_id)
            .order_by(HunterApplicationEvent.created_at, HunterApplicationEvent.id)
        )).all()
        user = await db.get(User, account.user_id)
        sealed = await applications_service.open_submitted_answers(db, user, application)
        profile = (await db.execute(select(HunterProfile).where(HunterProfile.user_id == account.user_id))).scalar_one()

    assert application.status == "submitted" and application.submitted_via == "auto"
    assert application.executor == "form_bot" and application.follow_up_due_at is not None
    # The lease token stays on the row: it is what makes a retried
    # `complete_submission` idempotent (R52).
    assert application.submit_clicked_at is not None and application.first_click_at is not None
    proof = application.submission_proof
    assert proof["adapter"] == "greenhouse" and proof["final_url_host"] == vendor.host
    assert proof["final_url_path"] == vendor.confirmation_path and proof["answers_count"] == 9

    # The ledger, in order: the claim, the journaled click, the transition.
    kinds = [kind for kind, _to in events]
    claimed = kinds.index("lease_claimed")
    clicked = kinds.index("submit_clicked", claimed)
    assert ("transition", "submitted") in events[clicked:]
    assert kinds.count("submit_clicked") == 1

    # What was sent is what was sealed: plan values, the declines, the consent.
    by_text = {entry["question_text"]: entry for entry in sealed["answers"]}
    assert by_text[LABELS["textarea"]]["value"] == SECRET_ANSWER
    assert by_text[LABELS["consent"]]["value"] == "Yes"
    assert by_text[LABELS["gender"]]["answer_mode"] == "decline"
    assert by_text[LABELS["gender"]]["value"] == "Decline to self-identify"
    sent = site.fields_sent()
    assert sent["question_1003"] == [SECRET_ANSWER] and sent["gender"] == ["3"] and sent["gdpr_consent"] == ["1"]

    # Ids, kinds and reason codes only: never an answer, a contact detail or a
    # value the confirmation hashed.
    text = caplog.text + repr(broker_logs)
    for secret in (SECRET_ANSWER, SECRET_SALARY, profile.contact_email, "+15125550100", "Ada"):
        assert secret not in text, secret
    assert any(entry.get("event") == "hunter_broker_op" for entry in broker_logs)
