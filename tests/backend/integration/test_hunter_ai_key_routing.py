"""ADR-030: with a user's own key active, every Hunter AI call runs on it
(R13), skips the daily AI budget and counts usage on the key (R14), and fails
with an `ai_key_*` code - never retried on the System key (R15).
"""

import ast
import copy
import uuid
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace

import pytest
from sqlalchemy import select

from server.models.hunter import HunterAIKey, HunterAIUsage, HunterApplication, HunterDocument, HunterProfile
from server.models.user import User
from server.services import bedrock_service as bedrock_module
from server.services.bedrock_service import BedrockKeyError, ConverseJSONResult
from server.services.hunter import budget, mail_classify
from server.services.hunter import profile as profile_service
from tests.backend.hunter_helpers import (
    AI_KEY,
    AI_MODEL_ID,
    SAMPLE_RESUME,
    db_session,
    insert_ai_key,
    make_account,
    make_application,
    make_master,
)

TAILORED = {"experience": [{"ref": "e1", "bullets": [{"text": "Built a Kafka ingestion pipeline.", "sources": ["e1b1"]}]}]}
CALL_SITES = ["documents", "applications", "mail_classify", "postings", "briefs", "linkedin_text", "translate", "prep"]
HUNTER = Path(__file__).resolve().parents[3] / "server" / "services" / "hunter"


@pytest.fixture
def bedrock(monkeypatch):
    """Stubbed `converse_json`. `state["fail"]` is an `ai_key_*` code a
    user-key call raises - every one, or with `state["fail_from"]` = N only
    the Nth user-key call onwards; System-key calls always answer."""
    state = {"calls": [], "fail": None, "fail_from": None, "key_calls": 0}

    async def converse_json(messages, *, max_tokens, documents=None, system=None, target=None, **kwargs):
        state["calls"].append({"target": target, "documents": documents, "max_tokens": max_tokens, **kwargs})
        if target is not None:
            state["key_calls"] += 1
        if target is not None and state["fail"] and state["key_calls"] >= (state["fail_from"] or 1):
            raise BedrockKeyError(state["fail"])
        if documents:
            data = copy.deepcopy(SAMPLE_RESUME)
        elif "EMAIL" in str(messages):
            data = {"class": "rejection", "company": "Acme", "role": None, "confidence": 0.9}
        elif "decomposition" in str(system).lower():
            data = {
                "target_title": "Senior Engineer",
                "core_mission": "Build systems",
                "hard_requirements": ["Kafka"],
                "nice_to_haves": [],
                "primary_stack": ["Kafka"],
                "acronyms": {},
            }
        elif "blueprint" in str(system).lower():
            data = {
                "target_title": "Senior Engineer",
                "hero_roles": ["e1"],
                "executive_summary": [],
                "role_strategies": [],
            }
        elif "auditor" in str(system).lower() or "critic" in str(system).lower():
            data = {"score": 95, "passed": True, "critique": "All checks passed", "flagged_bullets": []}
        else:
            data = copy.deepcopy(TAILORED)
        return ConverseJSONResult(
            data=data, input_tokens=1000, output_tokens=500, model_id=target.model_id if target else "system-model"
        )

    monkeypatch.setattr(bedrock_module.bedrock_service, "converse_json", converse_json)
    return state


async def _key(key_id) -> HunterAIKey:
    async with db_session() as db:
        return await db.get(HunterAIKey, key_id)


async def _usage(user_id) -> list[HunterAIUsage]:
    async with db_session() as db:
        return list((await db.execute(select(HunterAIUsage).where(HunterAIUsage.user_id == user_id))).scalars())


async def _zero_budget(user_id) -> None:
    async with db_session() as db:
        user = await db.get(User, user_id)
        profile = await profile_service.get_or_create(db, user)
        day = budget.local_day(profile)
        usage = await budget._usage_row(db, user_id, day)
        usage.spent_micro_usd = budget.daily_budget_micro(profile)
        await db.commit()


async def _tailor(async_client, account, application_id):
    return await async_client.post(
        f"/api/hunter/applications/{application_id}/tailor", json={"rewrite_level": 2}, headers=account.headers
    )


async def _block_reason(application_id):
    async with db_session() as db:
        return (await db.get(HunterApplication, application_id)).block_reason


# --- R13: every call site forwards the target ----------------------------------------------


@pytest.mark.asyncio
async def test_parse_tailoring_and_mail_run_on_the_active_key(async_client, bedrock):
    account = await make_account(async_client, "aikey-route")
    key_id = await insert_ai_key(account.user_id, active=True, region="eu-west-1")
    await make_master(async_client, account)
    application_id = await make_application(account.user_id)
    assert (await _tailor(async_client, account, application_id)).status_code == 200
    async with db_session() as db:
        user = await db.get(User, account.user_id)
        profile = await profile_service.get_or_create(db, user)
        facts = SimpleNamespace(subject="Your application", body="We regret to inform you", from_domain="acme.com")
        connection = SimpleNamespace(sync_cursor={})
        assert await mail_classify.classify_with_model(db, profile, connection, facts) is not None

    parse = bedrock["calls"][0]
    tailoring_calls = bedrock["calls"][1:-1]
    mail = bedrock["calls"][-1]
    assert parse["documents"] and all(t["documents"] is None for t in tailoring_calls)
    for call in (parse, *tailoring_calls, mail):
        target = call["target"]
        assert target is not None and target.key_id == key_id
        assert (target.api_key, target.region, target.model_id) == (AI_KEY, "eu-west-1", AI_MODEL_ID)


@pytest.mark.asyncio
async def test_with_no_key_active_the_system_key_is_used(async_client, bedrock):
    account = await make_account(async_client, "aikey-system")
    await insert_ai_key(account.user_id, active=False)
    await make_master(async_client, account)
    application_id = await make_application(account.user_id)
    assert (await _tailor(async_client, account, application_id)).status_code == 200
    assert all(call["target"] is None for call in bedrock["calls"])
    [usage] = await _usage(account.user_id)
    assert usage.calls == 2


def _converse_calls(node: ast.AST) -> list[ast.Call]:
    return [
        call
        for call in ast.walk(node)
        if isinstance(call, ast.Call)
        and isinstance(call.func, ast.Attribute)
        and call.func.attr == "converse_json"
        and isinstance(call.func.value, ast.Attribute)
        and call.func.value.attr == "bedrock_service"
    ]


@pytest.mark.parametrize("module", CALL_SITES)
def test_every_call_site_forwards_the_target(module):
    tree = ast.parse((HUNTER / f"{module}.py").read_text(encoding="utf-8"))
    calls = _converse_calls(tree)
    assert calls
    # One metered `call(target)` wrapper may hold a fallback call too, so every
    # call must sit inside a wrapper and forward that wrapper's target.
    wrappers = [
        fn
        for fn in ast.walk(tree)
        if isinstance(fn, ast.AsyncFunctionDef) and fn.name == "call" and [a.arg for a in fn.args.args][:1] == ["target"]
    ]
    assert 1 <= len(wrappers) <= len(calls)
    wrapped = {id(call) for fn in wrappers for call in _converse_calls(fn)}
    for call in calls:
        assert id(call) in wrapped, f"{module}:{call.lineno}"
        target = next((kw.value for kw in call.keywords if kw.arg == "target"), None)
        assert isinstance(target, ast.Name) and target.id == "target", f"{module}:{call.lineno}"
    assert "run_metered(" in ast.unparse(tree)


def test_no_hunter_module_calls_bedrock_outside_those_sites():
    callers = {path.stem for path in HUNTER.glob("*.py") if "converse_json(" in path.read_text(encoding="utf-8")}
    assert callers == set(CALL_SITES)


# --- R14: the user's key bills the user, not the budget ------------------------------------


@pytest.mark.asyncio
async def test_a_key_call_skips_the_budget_and_counts_on_the_key(async_client, bedrock):
    account = await make_account(async_client, "aikey-budget")
    key_id = await insert_ai_key(account.user_id, active=True, last_error="ai_key_throttled")
    document_id = await make_master(async_client, account)

    async with db_session() as db:
        assert (await db.get(HunterDocument, uuid.UUID(document_id))).structured is not None
    assert len(bedrock["calls"]) == 1 and bedrock["calls"][0]["target"].key_id == key_id
    assert await _usage(account.user_id) == []
    row = await _key(key_id)
    assert (row.calls, row.input_tokens, row.output_tokens) == (1, 1000, 500)
    assert row.last_used_at is not None and row.last_error is None

    application_id = await make_application(account.user_id)
    assert (await _tailor(async_client, account, application_id)).status_code == 200
    # One metered call for the run, whose tokens are every tailoring call's sum.
    tailoring_calls = len(bedrock["calls"]) - 1
    row = await _key(key_id)
    assert (row.calls, row.input_tokens, row.output_tokens) == (
        2, 1000 + 1000 * tailoring_calls, 500 + 500 * tailoring_calls
    )
    assert await _usage(account.user_id) == []


@pytest.mark.asyncio
async def test_every_tailoring_call_is_metered_on_the_key(async_client, bedrock):
    # 2026-10-27 R9: the run's 3-5 converse_json calls all reach the key's counters.
    account = await make_account(async_client, "aikey-meter")
    await make_master(async_client, account)  # parsed on the System key
    key_id = await insert_ai_key(account.user_id, active=True)
    before = await _key(key_id)
    calls_before = len(bedrock["calls"])
    application_id = await make_application(account.user_id)

    assert (await _tailor(async_client, account, application_id)).status_code == 200
    tailoring = bedrock["calls"][calls_before:]
    n = len(tailoring)
    assert n >= 3 and all(call["target"] is not None and call["target"].key_id == key_id for call in tailoring)
    after = await _key(key_id)
    assert after.input_tokens - before.input_tokens == 1000 * n
    assert after.output_tokens - before.output_tokens == 500 * n
    assert after.calls - before.calls == 1


# --- R15: fail with a code, never on the System key ----------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("code, status", [
    ("ai_key_refused", 502),
    ("ai_key_throttled", 429),
    ("ai_key_model_unavailable", 502),
])
async def test_a_key_failure_blocks_tailoring_with_its_code(async_client, bedrock, code, status):
    account = await make_account(async_client, f"aikey-fail-{code[7:12]}")
    await make_master(async_client, account)  # parsed on the System key, before any key is active
    key_id = await insert_ai_key(account.user_id, active=True)
    usage_before = [(u.calls, u.spent_micro_usd) for u in await _usage(account.user_id)]
    bedrock["fail"] = code
    application_id = await make_application(account.user_id)

    response = await _tailor(async_client, account, application_id)
    assert response.status_code == status and response.json()["detail"] == code
    assert await _block_reason(application_id) == code
    assert (await _key(key_id)).last_error == code
    # One user-key attempt, no retry on the System key, nothing booked to the budget.
    after_parse = bedrock["calls"][1:]
    assert len(after_parse) == 1 and after_parse[0]["target"] is not None
    assert [(u.calls, u.spent_micro_usd) for u in await _usage(account.user_id)] == usage_before


@pytest.mark.asyncio
async def test_a_key_failure_partway_still_meters_the_calls_that_returned(async_client, bedrock):
    # Round 2 R17: decompose and blueprint answer, the synthesis fails on the key.
    account = await make_account(async_client, "aikey-partial")
    await make_master(async_client, account)  # parsed on the System key
    key_id = await insert_ai_key(account.user_id, active=True)
    before = await _key(key_id)
    bedrock["fail"], bedrock["fail_from"] = "ai_key_throttled", 3
    application_id = await make_application(account.user_id)

    response = await _tailor(async_client, account, application_id)
    assert response.status_code == 429 and response.json()["detail"] == "ai_key_throttled"
    assert bedrock["key_calls"] == 3
    after = await _key(key_id)
    assert after.input_tokens - before.input_tokens == 1000 * 2
    assert after.output_tokens - before.output_tokens == 500 * 2
    assert after.last_error == "ai_key_throttled"
    assert await _block_reason(application_id) == "ai_key_throttled"


@pytest.mark.asyncio
async def test_a_system_key_failure_partway_settles_more_than_the_estimate(async_client):
    # Round 2 R17: the failure settles the calls that returned plus the one-call estimate.
    account = await make_account(async_client, "sys-partial")
    async with db_session() as db:
        user = await db.get(User, account.user_id)
        profile = await profile_service.get_or_create(db, user)
        estimate = budget.estimate_micro(1000, 500)
        metered = (3000, 1500)

        async def call(target):
            assert target is None
            exc = RuntimeError("synthesis failed")
            exc.metered = metered
            raise exc

        with pytest.raises(RuntimeError):
            await budget.run_metered(db, profile, estimate, call)
    estimated_in, estimated_out = budget._estimate_tokens(estimate)
    [usage] = await _usage(account.user_id)
    assert (usage.input_tokens, usage.output_tokens) == (3000 + estimated_in, 1500 + estimated_out)
    assert usage.spent_micro_usd == budget.cost_micro(3000 + estimated_in, 1500 + estimated_out)
    assert usage.spent_micro_usd > budget.cost_micro(*budget._estimate_tokens(estimate))
    assert usage.reserved_micro_usd == 0


@pytest.mark.asyncio
async def test_a_non_key_failure_partway_still_meters_the_key(async_client):
    # The user-key twin of the test above: a failure that is not the key's still
    # counts the calls that returned, and leaves no key error behind.
    account = await make_account(async_client, "key-partial-other")
    key_id = await insert_ai_key(account.user_id, active=True)
    before = await _key(key_id)
    async with db_session() as db:
        user = await db.get(User, account.user_id)
        profile = await profile_service.get_or_create(db, user)

        async def call(target):
            assert target is not None and target.key_id == key_id
            exc = RuntimeError("assembly bug")
            exc.metered = (2000, 1000)
            raise exc

        with pytest.raises(RuntimeError):
            await budget.run_metered(db, profile, 1, call)
    after = await _key(key_id)
    assert (after.input_tokens - before.input_tokens, after.output_tokens - before.output_tokens) == (2000, 1000)
    assert after.last_error is None


@pytest.mark.asyncio
async def test_a_key_that_cannot_read_documents_never_reaches_bedrock_for_a_parse(async_client, bedrock):
    account = await make_account(async_client, "aikey-nodocs-route")
    key_id = await insert_ai_key(account.user_id, active=True, reads_documents=False)
    await make_master(async_client, account)  # the upload succeeds; its parse is deferred
    assert bedrock["calls"] == []
    assert (await _key(key_id)).last_error == "ai_key_no_documents"

    application_id = await make_application(account.user_id)
    response = await _tailor(async_client, account, application_id)
    assert response.status_code == 502 and response.json()["detail"] == "ai_key_no_documents"
    assert await _block_reason(application_id) == "ai_key_no_documents"
    assert bedrock["calls"] == []


@pytest.mark.asyncio
async def test_translating_an_unparsed_resume_keeps_the_key_code(async_client, bedrock):
    account = await make_account(async_client, "aikey-nodocs-translate")
    await insert_ai_key(account.user_id, active=True, reads_documents=False)
    document_id = await make_master(async_client, account)  # its parse is deferred
    response = await async_client.post(
        "/api/hunter/translations",
        json={"source": "document", "document_id": document_id, "target_lang": "fr"},
        headers=account.headers,
    )
    assert response.status_code == 502 and response.json()["detail"] == "ai_key_no_documents"
    assert bedrock["calls"] == []


@pytest.mark.asyncio
async def test_a_key_that_will_not_open_fails_unreadable(async_client, bedrock):
    account = await make_account(async_client, "aikey-seal-route")
    await make_master(async_client, account)
    key_id = await insert_ai_key(account.user_id, active=True)
    async with db_session() as db:
        row = await db.get(HunterAIKey, key_id)
        row.version = 2  # the context binds the version: the seal no longer opens
        await db.commit()
    calls_before = len(bedrock["calls"])
    application_id = await make_application(account.user_id)
    response = await _tailor(async_client, account, application_id)
    assert response.status_code == 502 and response.json()["detail"] == "ai_key_unreadable"
    assert await _block_reason(application_id) == "ai_key_unreadable"
    assert (await _key(key_id)).last_error == "ai_key_unreadable"
    assert len(bedrock["calls"]) == calls_before


@pytest.mark.asyncio
async def test_a_key_failure_on_a_direct_feature_is_its_code(async_client, bedrock):
    """The non-tailoring sites answer through `budget.as_http` too: a brief."""
    account = await make_account(async_client, "aikey-brief")
    application_id = await make_application(account.user_id)
    await insert_ai_key(account.user_id, active=True)
    bedrock["fail"] = "ai_key_throttled"
    response = await async_client.post(
        "/api/hunter/prep/briefs", json={"application_id": str(application_id), "include_wikipedia": False},
        headers=account.headers,
    )
    assert response.status_code == 429 and response.json()["detail"] == "ai_key_throttled"
    assert all(call["target"] is not None for call in bedrock["calls"])


@pytest.mark.asyncio
async def test_the_system_key_is_not_blocked_by_exhausted_budget(async_client, bedrock):
    """With AI daily budget limits removed, an exhausted budget does not refuse calls."""
    account = await make_account(async_client, "aikey-budget-system")
    await make_master(async_client, account)
    await _zero_budget(account.user_id)
    calls_before = len(bedrock["calls"])
    application_id = await make_application(account.user_id)
    response = await _tailor(async_client, account, application_id)
    assert response.status_code == 200
    assert len(bedrock["calls"]) > calls_before
    async with db_session() as db:
        profile = await db.scalar(select(HunterProfile).where(HunterProfile.user_id == account.user_id))
        assert profile.ai_daily_budget_usd == Decimal("5.00")


@pytest.mark.asyncio
async def test_a_key_failure_on_a_parse_is_not_retried_as_text(async_client, bedrock):
    """The plain-text fallback is for a model that cannot read the document
    block; a failed user key would fail again and be billed twice."""
    account = await make_account(async_client, "aikey-parse-noretry")
    await insert_ai_key(account.user_id, active=True)
    bedrock["fail"] = "ai_key_throttled"
    document_id = await make_master(async_client, account)  # its parse is deferred
    calls_before = len(bedrock["calls"])

    response = await async_client.post(f"/api/hunter/documents/{document_id}/parse", headers=account.headers)
    assert response.status_code == 429 and response.json()["detail"] == "ai_key_throttled"
    new_calls = bedrock["calls"][calls_before:]
    assert len(new_calls) == 1 and new_calls[0]["documents"]
    async with db_session() as db:
        assert (await db.get(HunterDocument, uuid.UUID(document_id))).structured is None


# --- Coverage: the tailored document records its requirement coverage --------------------


@pytest.mark.asyncio
async def test_a_tailored_document_stores_its_coverage(async_client, bedrock):
    account = await make_account(async_client, "aikey-coverage")
    await make_master(async_client, account)
    application_id = await make_application(account.user_id)
    assert (await _tailor(async_client, account, application_id)).status_code == 200
    async with db_session() as db:
        application = await db.get(HunterApplication, application_id)
        document = await db.get(HunterDocument, application.document_id)
    report = document.verification["coverage"]
    assert set(report) == {"supported", "covered", "in_bullets", "missing", "score", "bullet_score"}
    assert 0.0 <= report["score"] <= 1.0 and 0.0 <= report["bullet_score"] <= 1.0
    assert "kafka" in report["supported"]


@pytest.mark.asyncio
async def test_the_application_detail_exposes_coverage(async_client, bedrock):
    # 2026-10-27 R10: the review card reads coverage from package.verification.
    account = await make_account(async_client, "aikey-coverage-out")
    await make_master(async_client, account)
    application_id = await make_application(account.user_id)
    assert (await _tailor(async_client, account, application_id)).status_code == 200
    response = await async_client.get(f"/api/hunter/applications/{application_id}", headers=account.headers)
    assert response.status_code == 200, response.text
    report = response.json()["package"]["verification"]["coverage"]
    assert set(report) == {"supported", "covered", "in_bullets", "missing", "score", "bullet_score"}
    assert "kafka" in report["supported"]


@pytest.mark.asyncio
async def test_a_package_without_coverage_reports_none(async_client, bedrock):
    # L0 sends the master as-is: nothing measured, so coverage is null, not absent.
    account = await make_account(async_client, "aikey-coverage-l0")
    await make_master(async_client, account)
    application_id = await make_application(account.user_id)
    response = await async_client.post(
        f"/api/hunter/applications/{application_id}/tailor", json={"rewrite_level": 0}, headers=account.headers
    )
    assert response.status_code == 200, response.text
    verification = response.json()["package"]["verification"]
    assert "coverage" in verification and verification["coverage"] is None
