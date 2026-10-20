"""R113, R114: text-only mock interviews on one application, with Bedrock stubbed."""

import pytest
from sqlalchemy import select

from server.config import settings
from server.models.hunter import HunterInterviewSession
from server.services.hunter import prep
from tests.backend.hunter_helpers import SAMPLE_RESUME, db_session, make_account, make_application, make_master, stub_converse

QUESTIONS = {"questions": [
    {"text": "Tell me about a Kafka pipeline you owned.", "competency": "ownership"},
    {"text": "Describe a disagreement with a teammate.", "competency": "collaboration"},
    {"text": "How do you tune a slow PostgreSQL query?", "competency": "databases"},
    {"text": "Why payments?", "competency": "motivation"},
    {"text": "How do you mentor engineers?", "competency": "mentoring"},
    {"text": "An extra question past the count.", "competency": "extra"},
]}
FEEDBACK = {
    "strengths": ["Clear situation", "Concrete numbers", "Owned the outcome", "A fourth is cut"],
    "improvements": ["Say what you learned"],
    "score": 4,
    "outline_hint": "Lead with the result, then walk back through the actions you took.",
}


def responder(feedback=None, questions=None):
    def respond(messages, *, documents=None, system=None):
        if documents:
            return SAMPLE_RESUME
        if system == prep.QUESTIONS_SYSTEM:
            return questions if questions is not None else QUESTIONS
        return feedback if feedback is not None else FEEDBACK

    return respond


async def _start(async_client, account, application_id, **body):
    return await async_client.post(
        "/api/hunter/prep/sessions",
        json={"application_id": str(application_id), "kind": "behavioral", **body},
        headers=account.headers,
    )


@pytest.mark.asyncio
async def test_a_session_asks_for_questions_from_the_posting_and_the_master(async_client, monkeypatch):
    calls = stub_converse(monkeypatch, responder())
    account = await make_account(async_client, "prep-create")
    await make_master(async_client, account)
    application_id = await make_application(account.user_id)

    response = await _start(async_client, account, application_id, question_count=5)
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["status"] == "active" and body["kind"] == "behavioral" and body["turns"] == []
    assert [q["id"] for q in body["questions"]] == ["q1", "q2", "q3", "q4", "q5"]
    assert body["questions"][0] == {"id": "q1", "text": QUESTIONS["questions"][0]["text"], "competency": "ownership"}

    asked = calls[-1]
    assert asked["system"] == prep.QUESTIONS_SYSTEM and "PRACTICE" in asked["system"]
    prompt = asked["messages"][0]["content"]
    assert "Kafka pipelines" in prompt and "Python" in prompt  # the posting and the master's skills
    assert asked["max_tokens"] == prep.QUESTIONS_MAX_TOKENS

    listed = await async_client.get(
        f"/api/hunter/prep/sessions?application_id={application_id}", headers=account.headers
    )
    assert listed.status_code == 200
    assert [(item["id"], item["question_count"], item["answered"]) for item in listed.json()["items"]] == [
        (body["id"], 5, 0)
    ]


@pytest.mark.asyncio
async def test_without_an_active_master_the_job_description_alone_is_used(async_client, monkeypatch):
    calls = stub_converse(monkeypatch, responder())
    account = await make_account(async_client, "prep-nomaster")
    application_id = await make_application(account.user_id)
    response = await _start(async_client, account, application_id, question_count=3)
    assert response.status_code == 201, response.text
    assert len(response.json()["questions"]) == 3
    assert '"titles": []' in calls[-1]["messages"][0]["content"]


@pytest.mark.asyncio
async def test_answering_returns_feedback_and_answering_again_replaces_it(async_client, monkeypatch):
    stub_converse(monkeypatch, responder())
    account = await make_account(async_client, "prep-answer")
    application_id = await make_application(account.user_id)
    session_id = (await _start(async_client, account, application_id, question_count=3)).json()["id"]
    url = f"/api/hunter/prep/sessions/{session_id}/answers"

    first = await async_client.post(url, json={"question_id": "q2", "answer": "We disagreed on retries."}, headers=account.headers)
    assert first.status_code == 200, first.text
    assert first.json()["feedback"] == {
        "strengths": ["Clear situation", "Concrete numbers", "Owned the outcome"],
        "improvements": ["Say what you learned"],
        "score": 4,
        "outline_hint": FEEDBACK["outline_hint"],
    }
    await async_client.post(url, json={"question_id": "q1", "answer": "I owned the pipeline."}, headers=account.headers)

    stub_converse(monkeypatch, responder(feedback={**FEEDBACK, "score": 2}))
    again = await async_client.post(url, json={"question_id": "q2", "answer": "A second try."}, headers=account.headers)
    assert again.status_code == 200 and again.json()["feedback"]["score"] == 2

    turns = (await async_client.get(f"/api/hunter/prep/sessions/{session_id}", headers=account.headers)).json()["turns"]
    assert [(t["question_id"], t["answer"], t["feedback"]["score"]) for t in turns] == [
        ("q1", "I owned the pipeline.", 4), ("q2", "A second try.", 2)
    ]

    unknown = await async_client.post(url, json={"question_id": "q9", "answer": "x"}, headers=account.headers)
    assert unknown.status_code == 404


@pytest.mark.asyncio
async def test_completing_returns_the_mean_and_the_weakest_competency(async_client, monkeypatch):
    stub_converse(monkeypatch, responder())
    account = await make_account(async_client, "prep-complete")
    application_id = await make_application(account.user_id)
    session_id = (await _start(async_client, account, application_id, question_count=3)).json()["id"]
    url = f"/api/hunter/prep/sessions/{session_id}"
    await async_client.post(f"{url}/answers", json={"question_id": "q1", "answer": "One."}, headers=account.headers)
    stub_converse(monkeypatch, responder(feedback={**FEEDBACK, "score": 1}))
    await async_client.post(f"{url}/answers", json={"question_id": "q3", "answer": "Three."}, headers=account.headers)

    done = await async_client.post(f"{url}/complete", headers=account.headers)
    assert done.status_code == 200, done.text
    assert done.json() == {"question_count": 3, "answered": 2, "mean_score": 2.5, "weakest_competency": "databases"}
    assert (await async_client.post(f"{url}/complete", headers=account.headers)).json() == done.json()

    session = (await async_client.get(url, headers=account.headers)).json()
    assert session["status"] == "completed" and session["completed_at"] and session["summary"] == done.json()
    late = await async_client.post(f"{url}/answers", json={"question_id": "q2", "answer": "Two."}, headers=account.headers)
    assert late.status_code == 409 and late.json()["detail"] == "invalid_transition"


@pytest.mark.asyncio
async def test_feedback_carries_no_scripted_answer(async_client, monkeypatch):
    """R114: an `answer` or `sample_answer` from the model never reaches storage or the reply."""
    scripted = {**FEEDBACK, "sample_answer": "SCRIPTED: In my last role I...", "answer": "SCRIPTED too", "model_answer": "SCRIPTED"}
    stub_converse(monkeypatch, responder(feedback=scripted))
    account = await make_account(async_client, "prep-script")
    application_id = await make_application(account.user_id)
    session_id = (await _start(async_client, account, application_id, question_count=3)).json()["id"]

    response = await async_client.post(
        f"/api/hunter/prep/sessions/{session_id}/answers",
        json={"question_id": "q1", "answer": "My own words."}, headers=account.headers,
    )
    assert response.status_code == 200
    assert set(response.json()["feedback"]) == {"strengths", "improvements", "score", "outline_hint"}
    assert "SCRIPTED" not in response.text
    async with db_session() as db:
        stored = await db.scalar(select(HunterInterviewSession).where(HunterInterviewSession.user_id == account.user_id))
        assert set(stored.turns[0]["feedback"]) == {"strengths", "improvements", "score", "outline_hint"}
        assert "SCRIPTED" not in str(stored.turns)


@pytest.mark.asyncio
@pytest.mark.parametrize("feedback", [
    {**FEEDBACK, "score": 6},
    {**FEEDBACK, "score": "4"},
    {**FEEDBACK, "score": True},
    {**FEEDBACK, "outline_hint": ""},
    {**FEEDBACK, "strengths": "not a list"},
    ["not", "an", "object"],
])
async def test_a_malformed_feedback_reply_is_a_502_and_stores_nothing(async_client, monkeypatch, feedback):
    stub_converse(monkeypatch, responder())
    account = await make_account(async_client, "prep-bad")
    application_id = await make_application(account.user_id)
    session_id = (await _start(async_client, account, application_id, question_count=3)).json()["id"]
    stub_converse(monkeypatch, responder(feedback=feedback))
    response = await async_client.post(
        f"/api/hunter/prep/sessions/{session_id}/answers",
        json={"question_id": "q1", "answer": "Mine."}, headers=account.headers,
    )
    assert response.status_code == 502 and response.json()["detail"] == "prep_failed"
    session = (await async_client.get(f"/api/hunter/prep/sessions/{session_id}", headers=account.headers)).json()
    assert session["turns"] == []


@pytest.mark.asyncio
async def test_too_few_questions_is_a_502_and_creates_no_session(async_client, monkeypatch):
    stub_converse(monkeypatch, responder(questions={"questions": QUESTIONS["questions"][:2]}))
    account = await make_account(async_client, "prep-few")
    application_id = await make_application(account.user_id)
    response = await _start(async_client, account, application_id, question_count=3)
    assert response.status_code == 502
    assert (await async_client.get("/api/hunter/prep/sessions", headers=account.headers)).json()["items"] == []


@pytest.mark.asyncio
async def test_a_posting_with_no_job_description_is_422(async_client, monkeypatch):
    calls = stub_converse(monkeypatch, responder())
    account = await make_account(async_client, "prep-nojd")
    application_id = await make_application(account.user_id, jd_text=None)
    response = await _start(async_client, account, application_id)
    assert response.status_code == 422 and response.json()["detail"] == "jd_text_required"
    assert calls == []


@pytest.mark.asyncio
async def test_question_count_is_bounded(async_client, monkeypatch):
    stub_converse(monkeypatch, responder())
    account = await make_account(async_client, "prep-count")
    application_id = await make_application(account.user_id)
    for count in (2, 9):
        assert (await _start(async_client, account, application_id, question_count=count)).status_code == 422


@pytest.mark.asyncio
async def test_sessions_are_capped_per_local_day_and_deleting_frees_no_slot(async_client, monkeypatch):
    monkeypatch.setattr(settings, "HUNTER_PREP_SESSIONS_PER_DAY", 2)
    calls = stub_converse(monkeypatch, responder())
    account = await make_account(async_client, "prep-cap")
    application_id = await make_application(account.user_id)
    first = await _start(async_client, account, application_id, question_count=3)
    await _start(async_client, account, application_id, question_count=3)
    deleted = await async_client.delete(f"/api/hunter/prep/sessions/{first.json()['id']}", headers=account.headers)
    assert deleted.status_code == 204
    asked = len(calls)

    refused = await _start(async_client, account, application_id, question_count=3)
    assert refused.status_code == 429 and refused.json()["detail"] == "prep_limit"
    assert len(calls) == asked


@pytest.mark.asyncio
async def test_another_users_session_and_application_are_404(async_client, monkeypatch):
    stub_converse(monkeypatch, responder())
    owner = await make_account(async_client, "prep-owner")
    other = await make_account(async_client, "prep-other")
    application_id = await make_application(owner.user_id)
    session_id = (await _start(async_client, owner, application_id, question_count=3)).json()["id"]
    url = f"/api/hunter/prep/sessions/{session_id}"

    assert (await async_client.get(url, headers=other.headers)).status_code == 404
    assert (await async_client.post(f"{url}/answers", json={"question_id": "q1", "answer": "x"}, headers=other.headers)).status_code == 404
    assert (await async_client.post(f"{url}/complete", headers=other.headers)).status_code == 404
    assert (await async_client.delete(url, headers=other.headers)).status_code == 404
    assert (await _start(async_client, other, application_id)).status_code == 404
    assert (await async_client.get("/api/hunter/prep/sessions", headers=other.headers)).json()["items"] == []
    assert (await async_client.get(url, headers=owner.headers)).status_code == 200


@pytest.mark.asyncio
async def test_a_budget_refusal_answers_as_the_budget_does(async_client, monkeypatch):
    from server.services.hunter import budget

    calls = stub_converse(monkeypatch, responder())
    account = await make_account(async_client, "prep-budget")
    application_id = await make_application(account.user_id)

    async def refuse(*_args, **_kwargs):
        raise budget.BudgetExhausted()

    monkeypatch.setattr(budget, "run_metered", refuse)
    response = await _start(async_client, account, application_id, question_count=3)
    assert response.status_code == 429 and response.json()["detail"] == "ai_budget_exhausted"
    assert calls == []


def test_the_daily_cap_starts_at_the_users_local_midnight():
    from datetime import datetime, timezone
    from types import SimpleNamespace

    late_evening_in_chicago = datetime(2026, 10, 20, 3, 30, tzinfo=timezone.utc)  # 22:30 on the 19th, CDT
    chicago = SimpleNamespace(pace_timezone="America/Chicago")
    assert prep.local_day_start(chicago, late_evening_in_chicago) == datetime(2026, 10, 19, 5, 0, tzinfo=timezone.utc)
    broken = SimpleNamespace(pace_timezone="Not/AZone")
    assert prep.local_day_start(broken, late_evening_in_chicago) == datetime(2026, 10, 20, 0, 0, tzinfo=timezone.utc)
