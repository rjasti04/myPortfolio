"""R109-R112: contacts are the user's own (another user's id is a 404), capped,
validated and never fetched; interactions move `last_contacted_at`; the CSV
import reads Hunter's and LinkedIn's layouts and dedupes; drafts are fixed
templates that send nothing and never reach Bedrock."""

from datetime import timedelta
from urllib.parse import unquote, urlsplit

import pytest
from sqlalchemy import func, select

from server.models.hunter import HunterContactInteraction, HunterProfile
from server.services.hunter import contacts as contacts_service
from server.services.hunter.common import as_utc, utcnow
from tests.backend.hunter_helpers import db_session, make_account, make_application, stub_converse

pytestmark = pytest.mark.asyncio

BASE = "/api/hunter/contacts"
HUNTER_HEADER = "name,email,company,title,relationship,linkedin_url,notes"
LINKEDIN_PREAMBLE = (
    "Notes:\n"
    '"When exporting your connection data, you may notice that some of the email addresses are missing. '
    'You will only see email addresses for connections who have allowed it, see '
    'https://www.linkedin.com/psettings/privacy/email."\n'
    "\n"
)
LINKEDIN_HEADER = "First Name,Last Name,URL,Email Address,Company,Position,Connected On"


async def _create(async_client, account, **values):
    body = {"full_name": "Grace Hopper", **values}
    response = await async_client.post(BASE, json=body, headers=account.headers)
    assert response.status_code == 201, response.text
    return response.json()


async def _import(async_client, account, text, *, raw=None):
    content = raw if raw is not None else text.encode("utf-8")
    return await async_client.post(
        f"{BASE}/import", files={"file": ("contacts.csv", content, "text/csv")}, headers=account.headers
    )


async def _list(async_client, account, **params):
    response = await async_client.get(BASE, params=params, headers=account.headers)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    return response.json()["items"]


# --- CRUD -------------------------------------------------------------------------------


async def test_crud_round_trip(async_client):
    account = await make_account(async_client, "contacts-crud")
    created = await _create(
        async_client, account, email="Grace@Example.com", company_name="Acme Payments, Inc.", title="CTO",
        relationship="former_colleague", linkedin_url="https://www.linkedin.com/in/grace-hopper/",
        notes="Met at the 2019 conference.", tags=["navy", "compilers"],
    )
    assert created["company_key"] == "acme-payments"
    assert created["source"] == "manual" and created["last_contacted_at"] is None
    assert created["tags"] == ["navy", "compilers"]

    fetched = await async_client.get(f"{BASE}/{created['id']}", headers=account.headers)
    assert fetched.status_code == 200 and fetched.json() == created

    patched = await async_client.patch(
        f"{BASE}/{created['id']}", json={"company_name": "Initech", "email": "", "tags": None},
        headers=account.headers,
    )
    assert patched.status_code == 200, patched.text
    body = patched.json()
    assert body["company_key"] == "initech" and body["email"] is None and body["tags"] == []
    assert body["title"] == "CTO"  # unsent fields stay

    refused = await async_client.patch(f"{BASE}/{created['id']}", json={"full_name": None}, headers=account.headers)
    assert refused.status_code == 422

    archived = await async_client.patch(f"{BASE}/{created['id']}", json={"archived": True}, headers=account.headers)
    assert archived.json()["archived_at"] is not None
    assert await _list(async_client, account) == []
    assert [item["id"] for item in await _list(async_client, account, archived="true")] == [created["id"]]
    restored = await async_client.patch(f"{BASE}/{created['id']}", json={"archived": False}, headers=account.headers)
    assert restored.json()["archived_at"] is None

    logged = await async_client.post(
        f"{BASE}/{created['id']}/interactions", json={"kind": "note", "note": "Hello"}, headers=account.headers
    )
    assert logged.status_code == 201
    deleted = await async_client.delete(f"{BASE}/{created['id']}", headers=account.headers)
    assert deleted.status_code == 204
    assert (await async_client.get(f"{BASE}/{created['id']}", headers=account.headers)).status_code == 404
    async with db_session() as db:
        left = await db.scalar(
            select(func.count(HunterContactInteraction.id)).where(HunterContactInteraction.user_id == account.user_id)
        )
    assert left == 0


@pytest.mark.parametrize("values", [
    {"full_name": ""},
    {"full_name": "x" * 121},
    {"email": "not-an-email"},
    {"email": "a@b"},
    {"linkedin_url": "http://www.linkedin.com/in/grace"},
    {"linkedin_url": "https://www.linkedin.com/company/acme"},
    {"linkedin_url": "https://www.linkedin.com/in/grace?trk=x"},
    {"linkedin_url": "https://linkedin.com.evil.example/in/grace"},
    {"relationship": "boss"},
    {"notes": "x" * 4001},
    {"tags": ["t"] * 21},
])
async def test_create_validates(async_client, values):
    account = await make_account(async_client, "contacts-validate")
    response = await async_client.post(BASE, json={"full_name": "Grace", **values}, headers=account.headers)
    assert response.status_code == 422, response.text


async def test_the_caps_that_hold(async_client):
    account = await make_account(async_client, "contacts-caps")
    contact = await _create(async_client, account, notes="x" * 4000, linkedin_url="https://www.linkedin.com/in/g")
    assert len(contact["notes"]) == 4000
    too_long = await async_client.post(
        f"{BASE}/{contact['id']}/interactions", json={"kind": "note", "note": "x" * 2001}, headers=account.headers
    )
    assert too_long.status_code == 422


async def test_contacts_limit(async_client, monkeypatch):
    monkeypatch.setattr(contacts_service, "MAX_CONTACTS", 2)
    account = await make_account(async_client, "contacts-limit")
    await _create(async_client, account, full_name="One")
    await _create(async_client, account, full_name="Two")
    refused = await async_client.post(BASE, json={"full_name": "Three"}, headers=account.headers)
    assert refused.status_code == 422 and refused.json()["detail"] == "contacts_limit"

    imported = await _import(async_client, account, f"{HUNTER_HEADER}\nThree,,,,,,\n")
    assert imported.json() == {"created": 0, "updated": 0, "skipped": 0, "errors": [{"row": 2, "code": "contacts_limit"}]}


async def test_another_users_contact_is_404(async_client):
    owner = await make_account(async_client, "contacts-owner")
    other = await make_account(async_client, "contacts-other")
    contact = await _create(async_client, owner)
    path = f"{BASE}/{contact['id']}"
    for method, suffix, body in [
        ("GET", "", None), ("PATCH", "", {"title": "x"}), ("DELETE", "", None), ("GET", "/interactions", None),
        ("POST", "/interactions", {"kind": "note"}), ("POST", "/draft", {"template": "reconnect"}),
    ]:
        response = await async_client.request(method, path + suffix, json=body, headers=other.headers)
        assert response.status_code == 404, (method, suffix, response.text)
        assert response.json()["detail"] == "not_found"
    assert await _list(async_client, other) == []

    # The owner's contact with the other user's application is a 404 too.
    foreign = await make_application(other.user_id)
    for suffix, body in [
        ("/interactions", {"kind": "call", "application_id": str(foreign)}),
        ("/draft", {"template": "referral_request", "application_id": str(foreign)}),
    ]:
        response = await async_client.post(path + suffix, json=body, headers=owner.headers)
        assert response.status_code == 404, response.text


# --- interactions -----------------------------------------------------------------------


async def test_interactions_move_last_contacted_at(async_client):
    account = await make_account(async_client, "contacts-touch")
    contact = await _create(async_client, account)
    path = f"{BASE}/{contact['id']}/interactions"
    now = utcnow()

    async def log(kind, when=None, **extra):
        body = {"kind": kind, **extra}
        if when is not None:
            body["occurred_at"] = when.isoformat()
        response = await async_client.post(path, json=body, headers=account.headers)
        assert response.status_code == 201, response.text
        return response.json()

    noted = await log("note", now)
    assert noted["contact"]["last_contacted_at"] is None
    drafted = await log("email_drafted", now)
    assert drafted["contact"]["last_contacted_at"] is None

    sent = await log("email_sent", now - timedelta(days=2))
    assert as_utc_iso(sent["contact"]["last_contacted_at"]) == now - timedelta(days=2)
    earlier = await log("call", now - timedelta(days=5))
    assert as_utc_iso(earlier["contact"]["last_contacted_at"]) == now - timedelta(days=2)
    application_id = await make_application(account.user_id)
    later = await log("meeting", now - timedelta(hours=1), application_id=str(application_id), note="Coffee")
    assert as_utc_iso(later["contact"]["last_contacted_at"]) == now - timedelta(hours=1)
    assert later["interaction"]["application_id"] == str(application_id)
    defaulted = await log("message")
    assert as_utc_iso(defaulted["contact"]["last_contacted_at"]) >= now

    missing = await async_client.post(
        path, json={"kind": "call", "application_id": "00000000-0000-4000-8000-000000000000"}, headers=account.headers
    )
    assert missing.status_code == 404
    bad_kind = await async_client.post(path, json={"kind": "lunch"}, headers=account.headers)
    assert bad_kind.status_code == 422

    listed = await async_client.get(path, headers=account.headers)
    kinds = [item["kind"] for item in listed.json()["items"]]
    assert kinds[0] == "message" and kinds[-1] == "call" and len(kinds) == 6


def as_utc_iso(value):
    from datetime import datetime

    return as_utc(datetime.fromisoformat(value))


# --- list filters (R109, R112) ----------------------------------------------------------


async def test_list_filters_and_order(async_client):
    account = await make_account(async_client, "contacts-filter")
    now = utcnow()
    zed = await _create(async_client, account, full_name="Zed Due", next_follow_up_at=(now - timedelta(days=1)).isoformat())
    await _create(async_client, account, full_name="amy Later", next_follow_up_at=(now + timedelta(days=3)).isoformat())
    await _create(async_client, account, full_name="Bob Recruiter", company_name="Globex", title="Talent Partner")
    await _create(async_client, account, full_name="Pct 100% Sure")

    names = [item["full_name"] for item in await _list(async_client, account)]
    assert names == ["Zed Due", "amy Later", "Bob Recruiter", "Pct 100% Sure"]
    assert [item["id"] for item in await _list(async_client, account, due="true")] == [zed["id"]]
    assert [item["full_name"] for item in await _list(async_client, account, q="GLOBEX")] == ["Bob Recruiter"]
    assert [item["full_name"] for item in await _list(async_client, account, q="talent")] == ["Bob Recruiter"]
    assert [item["full_name"] for item in await _list(async_client, account, q="0% s")] == ["Pct 100% Sure"]
    assert [item["full_name"] for item in await _list(async_client, account, q="%")] == ["Pct 100% Sure"]

    await async_client.patch(f"{BASE}/{zed['id']}", json={"archived": True}, headers=account.headers)
    assert await _list(async_client, account, due="true") == []


async def test_company_filter(async_client):
    account = await make_account(async_client, "contacts-company")
    other = await make_account(async_client, "contacts-company-other")
    await _create(async_client, account, full_name="A", company_name="Acme Payments, Inc.")
    await _create(async_client, account, full_name="B", company_name="ACME Payments")
    await _create(async_client, account, full_name="C", company_name="Acme Payments Europe")
    await _create(async_client, other, full_name="D", company_name="Acme Payments")
    items = await _list(async_client, account, company_key="acme-payments")
    assert sorted(item["full_name"] for item in items) == ["A", "B"]


# --- import (R110) ----------------------------------------------------------------------


async def test_import_hunter_header_with_bom(async_client):
    account = await make_account(async_client, "contacts-import")
    text = (
        f"{HUNTER_HEADER}\r\n"
        "Grace Hopper,grace@example.com,Acme Payments,CTO,Former_Colleague,https://www.linkedin.com/in/grace,\r\n"
        "\r\n"
        "Alan Turing,,Bletchley,,,,\"Notes, with a comma\"\r\n"
        "GRACE H,GRACE@EXAMPLE.COM,,,,,later note\r\n"
        "Bad Email,nope,,,,,\r\n"
        ",,,,,,lonely note\r\n"
        "Formula,=cmd|' /C calc'!A0,,,,,=HYPERLINK(\"x\")\r\n"
        "Odd,,,,boss,,\r\n"
        "Short Row\r\n"
    )
    response = await _import(async_client, account, None, raw=b"\xef\xbb\xbf" + text.encode("utf-8"))
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["created"] == 3 and body["updated"] == 1 and body["skipped"] == 0
    assert body["errors"] == [
        {"row": 6, "code": "invalid_email"}, {"row": 7, "code": "name_required"},
        {"row": 8, "code": "invalid_email"}, {"row": 9, "code": "invalid_relationship"},
    ]
    items = {item["full_name"]: item for item in await _list(async_client, account)}
    assert set(items) == {"Grace Hopper", "Alan Turing", "Short Row"}
    grace = items["Grace Hopper"]
    assert grace["relationship"] == "former_colleague" and grace["source"] == "csv_import"
    assert grace["notes"] == "later note"  # an empty field filled by the duplicate row
    assert items["Alan Turing"]["notes"] == "Notes, with a comma"
    assert items["Alan Turing"]["company_key"] == "bletchley"

    again = await _import(async_client, account, f"{HUNTER_HEADER}\nGrace Hopper,grace@example.com,,,,,\n")
    assert again.json() == {"created": 0, "updated": 0, "skipped": 1, "errors": []}


async def test_import_stores_formula_values_as_text(async_client):
    account = await make_account(async_client, "contacts-formula")
    response = await _import(async_client, account, f"{HUNTER_HEADER}\n=SUM(A1),,+Acme,-CTO,,,@note\n")
    assert response.json()["created"] == 1
    item = (await _list(async_client, account))[0]
    assert (item["full_name"], item["company_name"], item["title"], item["notes"]) == ("=SUM(A1)", "+Acme", "-CTO", "@note")


async def test_import_linkedin_connections_with_notes_preamble(async_client):
    account = await make_account(async_client, "contacts-linkedin")
    existing = await _create(async_client, account, full_name="Ada Lovelace", company_name="Analytical Engines")
    text = (
        LINKEDIN_PREAMBLE + LINKEDIN_HEADER + "\n"
        "Ada,Lovelace,https://www.linkedin.com/in/ada-l,,Analytical Engines Ltd,Mathematician,01 Jan 2020\n"
        "Charles,Babbage,https://www.linkedin.com/in/cbabbage,charles@example.com,Difference Co,Founder,02 Feb 2021\n"
        "Bad,Url,https://example.com/in/x,,,,03 Mar 2022\n"
    )
    response = await _import(async_client, account, text)
    assert response.status_code == 200, response.text
    assert response.json() == {
        "created": 1, "updated": 1, "skipped": 0, "errors": [{"row": 7, "code": "invalid_linkedin_url"}],
    }
    items = {item["full_name"]: item for item in await _list(async_client, account)}
    ada = items["Ada Lovelace"]
    assert ada["id"] == existing["id"] and ada["source"] == "manual"
    assert ada["title"] == "Mathematician" and ada["linkedin_url"] == "https://www.linkedin.com/in/ada-l"
    charles = items["Charles Babbage"]
    assert charles["email"] == "charles@example.com" and charles["company_key"] == "difference"
    assert charles["relationship"] == "other"


@pytest.mark.parametrize("raw, code, status", [
    (b"name\n" + b"x" * contacts_service.MAX_IMPORT_BYTES, "import_too_large", 413),
    ("name\n" + "Someone\n" * (contacts_service.MAX_IMPORT_ROWS + 1), "import_too_large", 413),
    (b"name,email\n\xff\xfe broken\n", "invalid_csv", 422),
    ("full name,mail\nGrace,g@example.com\n", "invalid_csv", 422),
    ("note\n" * 10 + "name\nGrace\n", "invalid_csv", 422),
    ("", "invalid_csv", 422),
])
async def test_import_refusals(async_client, raw, code, status):
    account = await make_account(async_client, "contacts-refuse")
    content = raw if isinstance(raw, bytes) else raw.encode("utf-8")
    response = await _import(async_client, account, None, raw=content)
    assert response.status_code == status, response.text
    assert response.json()["detail"] == code
    assert await _list(async_client, account) == []


async def test_import_at_the_row_cap_is_accepted(async_client):
    account = await make_account(async_client, "contacts-rows")
    text = "name\n" + "".join(f"Person {i}\n" for i in range(contacts_service.MAX_IMPORT_ROWS))
    response = await _import(async_client, account, text)
    assert response.status_code == 200, response.text
    assert response.json()["created"] == contacts_service.MAX_IMPORT_ROWS


async def test_import_reports_at_most_twenty_errors(async_client):
    account = await make_account(async_client, "contacts-errors")
    response = await _import(async_client, account, "name,email\n" + "X,bad\n" * 30)
    assert len(response.json()["errors"]) == contacts_service.MAX_IMPORT_ERRORS


# --- drafts (R111) ----------------------------------------------------------------------


async def _with_names(user_id, preferred=None, legal_first=None):
    async with db_session() as db:
        db.add(HunterProfile(
            user_id=user_id, contact_email="me@example.com", regions=[], skills_inventory=[], links=[],
            preferred_name=preferred, legal_first_name=legal_first,
        ))
        await db.commit()


async def test_draft_with_an_application(async_client, monkeypatch):
    calls = stub_converse(monkeypatch, lambda messages, documents=None, system=None: {})
    account = await make_account(async_client, "contacts-draft")
    await _with_names(account.user_id, preferred="Ada", legal_first="Augusta")
    contact = await _create(async_client, account, email="grace@example.com", company_name="Acme Payments")
    application_id = await make_application(account.user_id, title="Staff Engineer")
    response = await async_client.post(
        f"{BASE}/{contact['id']}/draft",
        json={"template": "referral_request", "application_id": str(application_id)},
        headers=account.headers,
    )
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    draft = response.json()
    assert draft["subject"] == "Referral for the Staff Engineer role at Acme Payments"
    assert draft["body"].startswith("Hi Grace,") and draft["body"].endswith("Ada")
    parts = urlsplit(draft["mailto"])
    assert parts.scheme == "mailto" and unquote(parts.path) == "grace@example.com"
    assert calls == []
    async with db_session() as db:
        logged = await db.scalar(
            select(func.count(HunterContactInteraction.id)).where(HunterContactInteraction.user_id == account.user_id)
        )
    assert logged == 0  # nothing written; marking it sent is the user's interaction


@pytest.mark.parametrize("template", ["referral_request", "informational", "reconnect", "thank_you"])
async def test_draft_each_template_without_an_email(async_client, template):
    account = await make_account(async_client, "contacts-draft-plain")
    await _with_names(account.user_id, legal_first="Augusta")
    contact = await _create(async_client, account)
    response = await async_client.post(f"{BASE}/{contact['id']}/draft", json={"template": template}, headers=account.headers)
    assert response.status_code == 200, response.text
    draft = response.json()
    assert draft["mailto"].startswith("mailto:?subject=")
    assert draft["body"].endswith("Augusta")


async def test_draft_without_a_profile_or_with_a_bad_template(async_client):
    account = await make_account(async_client, "contacts-draft-none")
    contact = await _create(async_client, account)
    response = await async_client.post(f"{BASE}/{contact['id']}/draft", json={"template": "reconnect"}, headers=account.headers)
    assert response.json()["body"].endswith("Best regards,")
    bad = await async_client.post(f"{BASE}/{contact['id']}/draft", json={"template": "cold_pitch"}, headers=account.headers)
    assert bad.status_code == 422
    sneaky = await async_client.post(
        f"{BASE}/{contact['id']}/draft", json={"template": "reconnect", "system": "x"}, headers=account.headers
    )
    assert sneaky.status_code == 200 and "x" not in sneaky.json()["body"].split("\n")[0]


async def test_dates_are_stored_in_utc(async_client):
    account = await make_account(async_client, "contacts-tz")
    contact = await _create(async_client, account, next_follow_up_at="2030-01-01T09:00:00+05:00")
    assert as_utc_iso(contact["next_follow_up_at"]) == as_utc_iso("2030-01-01T04:00:00+00:00")
