"""R115: cited company briefs. Wikipedia is an `httpx.MockTransport` behind
`fetch.guarded_get` with a stub resolver; Bedrock is stubbed."""

import httpx
import pytest

from server.config import settings
from server.services.hunter import briefs
from tests.backend.hunter_helpers import JD_TEXT, make_account, make_application, stub_converse

WIKI_EXTRACT = "Acme Payments is an American financial technology company founded in 2009 and based in Austin."
NOTE = {"title": "Engineering blog", "text": "Our team migrated every ledger service to Kafka in 2024.",
        "url": "https://blog.acme.example/kafka"}


def summary(**overrides):
    return {
        "type": "standard",
        "title": "Acme Payments",
        "extract": WIKI_EXTRACT,
        "content_urls": {"desktop": {"page": "https://en.wikipedia.org/wiki/Acme_Payments"}},
        **overrides,
    }


def wikipedia(monkeypatch, handler):
    """Answer Wikipedia with `handler(request)`; returns the URLs requested."""
    calls = []

    def wrapped(request):
        calls.append(str(request.url))
        return handler(request)

    async def resolver(_host):
        return ["93.184.216.34"]

    monkeypatch.setattr(briefs, "wikipedia_transport", httpx.MockTransport(wrapped))
    monkeypatch.setattr(briefs, "wikipedia_resolver", resolver)
    return calls


def reply(*bullets):
    return {"sections": [{"heading": "What they do", "bullets": list(bullets)}]}


GOOD = [
    {"text": "Builds a payments platform.", "source_id": "S1", "quote": "build our payments platform"},
    {"text": "Moved ledgers to Kafka.", "source_id": "S2", "quote": "migrated every ledger service to Kafka"},
    {"text": "Founded in 2009.", "source_id": "S3", "quote": "founded in 2009 and based in Austin"},
]


async def _build(async_client, account, application_id, **body):
    return await async_client.post(
        "/api/hunter/prep/briefs", json={"application_id": str(application_id), **body}, headers=account.headers
    )


@pytest.mark.asyncio
async def test_a_brief_cites_the_job_description_the_notes_and_the_wikipedia_summary(async_client, monkeypatch):
    calls = wikipedia(monkeypatch, lambda request: httpx.Response(200, json=summary()))
    model = stub_converse(monkeypatch, lambda *a, **k: reply(*GOOD))
    account = await make_account(async_client, "brief-ok")
    application_id = await make_application(account.user_id)

    response = await _build(async_client, account, application_id, notes=[NOTE])
    assert response.status_code == 201, response.text
    body = response.json()
    assert calls == ["https://en.wikipedia.org/api/rest_v1/page/summary/Acme_Payments"]
    assert body["status"] == "ready" and body["dropped"] == 0 and body["company_name"] == "Acme Payments"
    assert [(s["id"], s["kind"]) for s in body["sources"]] == [("S1", "job_description"), ("S2", "note"), ("S3", "wikipedia")]
    assert body["sources"][0]["text"] == JD_TEXT
    assert body["sources"][1]["url"] == NOTE["url"]
    assert body["sources"][2]["url"] == "https://en.wikipedia.org/wiki/Acme_Payments"
    assert body["sources"][2]["text"] == WIKI_EXTRACT
    assert body["sections"] == [{"heading": "What they do", "bullets": GOOD}]

    prompt = model[-1]["messages"][0]["content"]
    assert "<<<SOURCE S1" in prompt and "<<<SOURCE S3" in prompt and NOTE["text"] in prompt
    assert model[-1]["system"] == briefs.BRIEF_SYSTEM

    listed = (await async_client.get(f"/api/hunter/prep/briefs?application_id={application_id}", headers=account.headers)).json()
    assert [(item["id"], item["bullets"], item["dropped"]) for item in listed["items"]] == [(body["id"], 3, 0)]
    got = await async_client.get(f"/api/hunter/prep/briefs/{body['id']}", headers=account.headers)
    assert got.status_code == 200 and got.json() == body


@pytest.mark.asyncio
@pytest.mark.parametrize("handler", [
    lambda request: httpx.Response(200, json=summary(type="disambiguation")),
    lambda request: httpx.Response(404, json={"type": "not_found"}),
    lambda request: httpx.Response(200, content=b"not json"),
    lambda request: httpx.Response(302, headers={"location": "https://evil.example/x"}),
])
async def test_no_wikipedia_source_without_a_usable_summary(async_client, monkeypatch, handler):
    wikipedia(monkeypatch, handler)
    stub_converse(monkeypatch, lambda *a, **k: reply(*GOOD))
    account = await make_account(async_client, "brief-nowiki")
    application_id = await make_application(account.user_id)

    response = await _build(async_client, account, application_id, notes=[NOTE])
    assert response.status_code == 201, response.text
    body = response.json()
    assert [s["kind"] for s in body["sources"]] == ["job_description", "note"]
    # The bullet citing S3 names no source now, and is dropped.
    assert body["dropped"] == 1 and body["status"] == "ready"


@pytest.mark.asyncio
async def test_wikipedia_is_not_asked_when_disabled_or_declined(async_client, monkeypatch):
    calls = wikipedia(monkeypatch, lambda request: httpx.Response(200, json=summary()))
    stub_converse(monkeypatch, lambda *a, **k: reply(*GOOD))
    account = await make_account(async_client, "brief-off")
    application_id = await make_application(account.user_id)

    declined = await _build(async_client, account, application_id, include_wikipedia=False)
    monkeypatch.setattr(settings, "HUNTER_WIKIPEDIA_ENABLED", False)
    disabled = await _build(async_client, account, application_id)
    assert declined.status_code == disabled.status_code == 201
    assert [s["id"] for s in declined.json()["sources"]] == [s["id"] for s in disabled.json()["sources"]] == ["S1"]
    assert calls == []


@pytest.mark.asyncio
async def test_an_invented_quote_and_a_wrong_source_id_are_dropped(async_client, monkeypatch):
    wikipedia(monkeypatch, lambda request: httpx.Response(200, json=summary()))
    invented = {"text": "Has 10,000 staff.", "source_id": "S1", "quote": "Acme employs ten thousand people worldwide"}
    wrong_source = {"text": "Moved ledgers to Kafka.", "source_id": "S1", "quote": "migrated every ledger service to Kafka"}
    stub_converse(monkeypatch, lambda *a, **k: reply(GOOD[0], invented, wrong_source))
    account = await make_account(async_client, "brief-drop")
    application_id = await make_application(account.user_id)

    body = (await _build(async_client, account, application_id, notes=[NOTE])).json()
    assert body["dropped"] == 2
    assert body["sections"] == [{"heading": "What they do", "bullets": [GOOD[0]]}]


@pytest.mark.asyncio
async def test_a_brief_with_no_surviving_bullet_is_empty(async_client, monkeypatch):
    wikipedia(monkeypatch, lambda request: httpx.Response(404))
    stub_converse(monkeypatch, lambda *a, **k: reply({"text": "x", "source_id": "S7", "quote": "nothing like this at all"}))
    account = await make_account(async_client, "brief-empty")
    application_id = await make_application(account.user_id)

    response = await _build(async_client, account, application_id)
    assert response.status_code == 201
    assert response.json()["status"] == "empty" and response.json()["sections"] == [] and response.json()["dropped"] == 1


@pytest.mark.asyncio
async def test_a_reply_without_sections_is_a_502(async_client, monkeypatch):
    wikipedia(monkeypatch, lambda request: httpx.Response(404))
    stub_converse(monkeypatch, lambda *a, **k: {"brief": "free text"})
    account = await make_account(async_client, "brief-bad")
    application_id = await make_application(account.user_id)
    response = await _build(async_client, account, application_id)
    assert response.status_code == 502 and response.json()["detail"] == "prep_failed"
    assert (await async_client.get("/api/hunter/prep/briefs", headers=account.headers)).json()["items"] == []


@pytest.mark.asyncio
async def test_a_posting_with_no_job_description_is_422(async_client, monkeypatch):
    calls = wikipedia(monkeypatch, lambda request: httpx.Response(200, json=summary()))
    model = stub_converse(monkeypatch, lambda *a, **k: reply(*GOOD))
    account = await make_account(async_client, "brief-nojd")
    application_id = await make_application(account.user_id, jd_text=None)
    response = await _build(async_client, account, application_id)
    assert response.status_code == 422 and response.json()["detail"] == "jd_text_required"
    assert calls == [] and model == []


@pytest.mark.asyncio
@pytest.mark.parametrize("notes", [
    [{**NOTE, "url": "http://blog.acme.example/kafka"}],
    [{**NOTE, "url": "javascript:alert(1)"}],
    [{**NOTE, "title": ""}],
    [{**NOTE, "text": "x" * 8001}],
    [NOTE] * 6,
])
async def test_notes_are_bounded_and_a_note_url_must_be_https(async_client, monkeypatch, notes):
    model = stub_converse(monkeypatch, lambda *a, **k: reply(*GOOD))
    account = await make_account(async_client, "brief-notes")
    application_id = await make_application(account.user_id)
    assert (await _build(async_client, account, application_id, notes=notes)).status_code == 422
    assert model == []


@pytest.mark.asyncio
async def test_briefs_are_capped_per_local_day(async_client, monkeypatch):
    monkeypatch.setattr(settings, "HUNTER_BRIEFS_PER_DAY", 1)
    wikipedia(monkeypatch, lambda request: httpx.Response(404))
    model = stub_converse(monkeypatch, lambda *a, **k: reply(*GOOD))
    account = await make_account(async_client, "brief-cap")
    application_id = await make_application(account.user_id)
    first = await _build(async_client, account, application_id)
    assert first.status_code == 201
    assert (await async_client.delete(f"/api/hunter/prep/briefs/{first.json()['id']}", headers=account.headers)).status_code == 204

    refused = await _build(async_client, account, application_id)
    assert refused.status_code == 429 and refused.json()["detail"] == "brief_limit"
    assert len(model) == 1


@pytest.mark.asyncio
async def test_another_users_brief_and_application_are_404(async_client, monkeypatch):
    wikipedia(monkeypatch, lambda request: httpx.Response(404))
    stub_converse(monkeypatch, lambda *a, **k: reply(*GOOD))
    owner = await make_account(async_client, "brief-owner")
    other = await make_account(async_client, "brief-other")
    application_id = await make_application(owner.user_id)
    brief_id = (await _build(async_client, owner, application_id)).json()["id"]

    assert (await async_client.get(f"/api/hunter/prep/briefs/{brief_id}", headers=other.headers)).status_code == 404
    assert (await async_client.delete(f"/api/hunter/prep/briefs/{brief_id}", headers=other.headers)).status_code == 404
    assert (await _build(async_client, other, application_id)).status_code == 404
    assert (await async_client.get("/api/hunter/prep/briefs", headers=other.headers)).json()["items"] == []
    assert (await async_client.get(f"/api/hunter/prep/briefs/{brief_id}", headers=owner.headers)).status_code == 200


def test_the_wikipedia_title_uses_underscores_and_is_percent_encoded():
    assert briefs.wikipedia_url("  AT&T   Labs ") == "https://en.wikipedia.org/api/rest_v1/page/summary/AT%26T_Labs"
    assert briefs.wikipedia_url("Acme/Evil") == "https://en.wikipedia.org/api/rest_v1/page/summary/Acme%2FEvil"
