"""R119-R121: translations, their consistency check, the DOCX, and LinkedIn text,
with Bedrock stubbed."""

import copy
import io
import json
import uuid
import zipfile

import pytest
from sqlalchemy import select

from server.models.hunter import HunterTranslation
from server.services.hunter import documents as documents_service
from server.services.hunter import translate as translate_service
from tests.backend.hunter_helpers import SAMPLE_RESUME, db_session, make_account, make_master, stub_converse


def _payload(messages) -> dict:
    return json.loads(messages[0]["content"])


def _responder(linkedin=None, parse=None):
    """Parse with SAMPLE_RESUME, translate by prefixing each item with "ES: "
    (numbers and names intact), and answer LinkedIn text with `linkedin`."""

    def respond(messages, documents=None, system=None):
        if system == documents_service.PARSE_SYSTEM_PROMPT:
            return copy.deepcopy(SAMPLE_RESUME) if parse is None else parse
        if system.startswith("You write a LinkedIn"):
            return copy.deepcopy(linkedin)
        items = _payload(messages)["items"]
        return {"items": [{"id": item["id"], "text": f"ES: {item['text']}"} for item in items]}

    return respond


async def _translate(async_client, account, **body):
    return await async_client.post("/api/hunter/translations", json=body, headers=account.headers)


@pytest.mark.asyncio
async def test_a_text_translation_is_stored_with_its_check(async_client, monkeypatch):
    calls = stub_converse(monkeypatch, _responder())
    account = await make_account(async_client, "tr-text")
    response = await _translate(
        async_client, account, source="text", text="Handled 40,000 events at Acme Payments.", target_lang="es"
    )
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["kind"] == "translation" and body["source_kind"] == "text" and body["target_lang"] == "es"
    assert body["output"] == {"text": "ES: Handled 40,000 events at Acme Payments."}
    assert body["passed"] is True
    assert body["check_result"]["numbers"] == {"missing": [], "extra": []}
    # The prompt is the server's, and names the language; the client sent only text.
    assert "Spanish" in calls[-1]["system"]
    async with db_session() as db:
        row = await db.get(HunterTranslation, uuid.UUID(body["id"]))
        assert len(row.source_sha256) == 64 and row.source_document_id is None


@pytest.mark.asyncio
async def test_a_document_translation_keeps_the_immutables_and_renders_a_docx(async_client, monkeypatch):
    calls = stub_converse(monkeypatch, _responder())
    account = await make_account(async_client, "tr-doc")
    document_id = await make_master(async_client, account)
    response = await _translate(async_client, account, source="document", document_id=document_id, target_lang="es")
    assert response.status_code == 201, response.text
    body = response.json()
    resume = body["output"]["resume"]
    role = resume["experience"][0]
    assert role["employer"] == "Acme Payments" and role["start"] == "Jan 2021"
    assert role["title"] == "ES: Senior Software Engineer"
    assert role["bullets"][0]["text"].startswith("ES: Built a Kafka")
    assert resume["skills"] == SAMPLE_RESUME["skills"]
    assert resume["education"][0]["institution"] == "State University"
    assert body["passed"] is True and body["check_result"]["untranslated"] == []
    # The glossary terms the items use went to the model as do-not-translate.
    assert "Kafka" in _payload(calls[-1]["messages"])["glossary"]

    listed = await async_client.get(
        "/api/hunter/translations", params={"document_id": document_id}, headers=account.headers
    )
    assert [item["id"] for item in listed.json()["items"]] == [body["id"]]
    assert "output" not in listed.json()["items"][0]

    docx = await async_client.get(f"/api/hunter/translations/{body['id']}/docx", headers=account.headers)
    assert docx.status_code == 200
    assert docx.headers["cache-control"] == "no-store"
    assert docx.headers["content-disposition"].startswith("attachment")
    with zipfile.ZipFile(io.BytesIO(docx.content)) as archive:
        xml = archive.read("word/document.xml").decode("utf-8")
    assert "Experiencia" in xml and "Acme Payments" in xml


@pytest.mark.asyncio
async def test_a_dropped_number_is_stored_as_a_failed_check(async_client, monkeypatch):
    stub_converse(monkeypatch, lambda messages, **_: {"items": [{"id": "t1", "text": "Gestioné eventos."}]})
    account = await make_account(async_client, "tr-fail")
    response = await _translate(async_client, account, source="text", text="Handled 40,000 events.", target_lang="es")
    assert response.status_code == 201
    assert response.json()["passed"] is False
    assert response.json()["check_result"]["numbers"]["missing"] == ["40000"]


@pytest.mark.asyncio
@pytest.mark.parametrize("lang", ["xx", "en"])
async def test_an_unsupported_language_is_422(async_client, monkeypatch, lang):
    calls = stub_converse(monkeypatch, _responder())
    account = await make_account(async_client, "tr-lang")
    response = await _translate(async_client, account, source="text", text="Hello", target_lang=lang)
    assert response.status_code == 422
    assert response.json()["detail"] == "unsupported_language"
    assert calls == []


@pytest.mark.asyncio
async def test_a_document_without_a_structured_resume_is_422(async_client, monkeypatch):
    stub_converse(monkeypatch, _responder(parse="not a resume"))
    account = await make_account(async_client, "tr-nostruct")
    document_id = await make_master(async_client, account)
    response = await _translate(async_client, account, source="document", document_id=document_id, target_lang="fr")
    assert response.status_code == 422
    assert response.json()["detail"] == "no_structured_resume"


@pytest.mark.asyncio
async def test_the_daily_cap_is_shared_and_429(async_client, monkeypatch):
    stub_converse(monkeypatch, _responder(linkedin={"headline": "Backend engineer", "about": "I build payments systems."}))
    monkeypatch.setattr(translate_service, "HUNTER_TRANSLATIONS_PER_DAY", 2)
    account = await make_account(async_client, "tr-cap")
    await make_master(async_client, account)
    assert (await _translate(async_client, account, source="text", text="One", target_lang="de")).status_code == 201
    # LinkedIn text writes two rows but counts once.
    linkedin = await async_client.post("/api/hunter/linkedin-text", json={"tone": "warm"}, headers=account.headers)
    assert linkedin.status_code == 201, linkedin.text
    refused = await _translate(async_client, account, source="text", text="Three", target_lang="de")
    assert refused.status_code == 429
    assert refused.json()["detail"] == "translation_limit"
    # Deleting what was made does not give a request back.
    listed = (await async_client.get("/api/hunter/translations", headers=account.headers)).json()["items"]
    for item in listed:
        assert (await async_client.delete(f"/api/hunter/translations/{item['id']}", headers=account.headers)).status_code == 204
    again = await _translate(async_client, account, source="text", text="Four", target_lang="de")
    assert again.status_code == 429 and again.json()["detail"] == "translation_limit"


@pytest.mark.asyncio
async def test_another_users_translation_is_not_found(async_client, monkeypatch):
    stub_converse(monkeypatch, _responder())
    owner = await make_account(async_client, "tr-owner")
    other = await make_account(async_client, "tr-other")
    created = (await _translate(async_client, owner, source="text", text="Hi there", target_lang="it")).json()
    path = f"/api/hunter/translations/{created['id']}"
    assert (await async_client.get(path, headers=other.headers)).status_code == 404
    assert (await async_client.get(f"{path}/docx", headers=other.headers)).status_code == 404
    assert (await async_client.delete(path, headers=other.headers)).status_code == 404
    assert (await async_client.get("/api/hunter/translations", headers=other.headers)).json() == {"items": []}
    # Nor is another user's document a source.
    document_id = await make_master(async_client, owner)
    response = await _translate(async_client, other, source="document", document_id=document_id, target_lang="it")
    assert response.status_code == 404


@pytest.mark.asyncio
async def test_a_text_translation_has_no_docx_and_can_be_deleted(async_client, monkeypatch):
    stub_converse(monkeypatch, _responder())
    account = await make_account(async_client, "tr-del")
    created = (await _translate(async_client, account, source="text", text="Hi there", target_lang="nl")).json()
    path = f"/api/hunter/translations/{created['id']}"
    refused = await async_client.get(f"{path}/docx", headers=account.headers)
    assert refused.status_code == 409 and refused.json()["detail"] == "docx_unavailable"
    assert (await async_client.delete(path, headers=account.headers)).status_code == 204
    assert (await async_client.get(path, headers=account.headers)).status_code == 404


def _about() -> str:
    return "I build payments infrastructure at Acme Payments with Kafka and PostgreSQL."


@pytest.mark.asyncio
async def test_linkedin_text_from_the_active_master_passes_its_checks(async_client, monkeypatch):
    calls = stub_converse(monkeypatch, _responder(linkedin={
        "headline": "Senior Software Engineer at Acme Payments | Kafka, PostgreSQL",
        "about": _about() + " I hold the AWS Certified Developer certification.",
        "mentions": ["Acme Payments", "AWS Certified Developer"],
    }))
    account = await make_account(async_client, "li-ok")
    document_id = await make_master(async_client, account)
    response = await async_client.post(
        "/api/hunter/linkedin-text", json={"tone": "confident", "target_lang": "en"}, headers=account.headers
    )
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["headline"]["kind"] == "linkedin_headline" and body["about"]["kind"] == "linkedin_about"
    assert body["headline"]["source_document_id"] == document_id
    assert body["headline"]["passed"] is True, body["headline"]["check_result"]
    assert body["about"]["passed"] is True, body["about"]["check_result"]
    assert body["about"]["check_result"]["consistency"] is None
    # The contact block never reaches the model.
    assert "ada@example.com" not in calls[-1]["messages"][0]["content"]


@pytest.mark.asyncio
async def test_linkedin_an_invented_number_fails_the_check(async_client, monkeypatch):
    stub_converse(monkeypatch, _responder(linkedin={
        "headline": "Engineer with 12 years of payments experience",
        "about": _about() + " I studied at Stanford University.",
        "mentions": ["Acme Payments"],
    }))
    account = await make_account(async_client, "li-number")
    await make_master(async_client, account)
    body = (await async_client.post("/api/hunter/linkedin-text", json={}, headers=account.headers)).json()
    assert body["headline"]["passed"] is False
    assert body["headline"]["check_result"]["numbers"]["invented"] == ["12"]
    assert body["about"]["passed"] is False
    assert body["about"]["check_result"]["entities"]["invented"] == ["Stanford University"]


@pytest.mark.asyncio
async def test_linkedin_an_over_long_headline_is_cut_at_a_word_and_flagged(async_client, monkeypatch):
    headline = " ".join(["Backend"] * 40)  # 319 characters
    stub_converse(monkeypatch, _responder(linkedin={"headline": headline, "about": _about()}))
    account = await make_account(async_client, "li-long")
    await make_master(async_client, account)
    body = (await async_client.post("/api/hunter/linkedin-text", json={}, headers=account.headers)).json()
    text = body["headline"]["output"]["text"]
    assert len(text) <= 220 and text.endswith("Backend") and headline.startswith(text)
    assert body["headline"]["check_result"]["length"] == {"limit": 220, "original": len(headline), "truncated": True}
    assert body["headline"]["passed"] is False
    assert body["about"]["passed"] is True


@pytest.mark.asyncio
async def test_linkedin_another_language_is_checked_against_its_english_rendering(async_client, monkeypatch):
    stub_converse(monkeypatch, _responder(linkedin={
        "headline": "Ingeniero de software sénior en Acme Payments",
        "about": "Construyo infraestructura de pagos en Acme Payments con Kafka.",
        "headline_en": "Senior Software Engineer at Acme Payments",
        "about_en": "I build payments infrastructure at Acme Payments with Kafka, 40,000 events per second.",
    }))
    account = await make_account(async_client, "li-es")
    await make_master(async_client, account)
    response = await async_client.post("/api/hunter/linkedin-text", json={"target_lang": "es"}, headers=account.headers)
    body = response.json()
    assert body["headline"]["passed"] is True, body["headline"]["check_result"]
    assert body["headline"]["output"]["english"] == "Senior Software Engineer at Acme Payments"
    # The Spanish About dropped a number its English rendering has.
    assert body["about"]["check_result"]["consistency"]["numbers"]["missing"] == ["40000"]
    assert body["about"]["passed"] is False


@pytest.mark.asyncio
async def test_linkedin_needs_a_master_and_a_known_language(async_client, monkeypatch):
    stub_converse(monkeypatch, _responder())
    account = await make_account(async_client, "li-none")
    missing = await async_client.post("/api/hunter/linkedin-text", json={}, headers=account.headers)
    assert missing.status_code == 422 and missing.json()["detail"] == "no_master_resume"
    unknown = await async_client.post("/api/hunter/linkedin-text", json={"target_lang": "xx"}, headers=account.headers)
    assert unknown.status_code == 422 and unknown.json()["detail"] == "unsupported_language"
    async with db_session() as db:
        rows = await db.execute(select(HunterTranslation).where(HunterTranslation.user_id == account.user_id))
        assert rows.scalars().all() == []
