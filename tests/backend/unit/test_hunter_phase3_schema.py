"""Phase 3's tables as the database enforces them (spec Revision 4, §3.5).

Written straight to the SQLite test database, so each CHECK and the
one-active-experiment index are proven to hold where the suite runs, not only
declared in `Base.metadata` (`test_hunter_schema.py` covers the declarations).
Also: the two S26 hooks are no-ops until their steps land.
"""

import copy
import uuid

import pytest
import pytest_asyncio
from sqlalchemy import delete, update
from sqlalchemy.exc import IntegrityError

from server.models.hunter import (
    HunterApplication,
    HunterCompanyBrief,
    HunterContact,
    HunterContactInteraction,
    HunterDocument,
    HunterInterviewSession,
    HunterPosting,
    HunterResumeExperiment,
    HunterRetargetReport,
    HunterSponsorEmployer,
    HunterSponsorImport,
    HunterTranslation,
)
from server.models.hunter._base import TARGETS
from server.schemas.hunter import LinkIn, SearchCriteria
from server.services.hunter import variants
from server.services.hunter.common import utcnow
from server.services.hunter.postings import INTAKE_VIAS
from tests.backend.hunter_helpers import SAMPLE_RESUME, db_session, make_account, make_application, make_master, stub_converse

SHA = "0" * 64


def _experiment(user_id, **values):
    return HunterResumeExperiment(
        user_id=user_id, name="A/B", variant_document_ids=[str(uuid.uuid4()), str(uuid.uuid4())], **values
    )


def _contact(user_id, **values):
    return HunterContact(user_id=user_id, full_name="Grace Example", **values)


def _interaction(user_id, **values):
    return HunterContactInteraction(user_id=user_id, contact_id=uuid.uuid4(), kind=values.pop("kind", "note"), **values)


def _session(user_id, **values):
    return HunterInterviewSession(
        user_id=user_id, application_id=uuid.uuid4(), kind=values.pop("kind", "behavioral"), questions=[], turns=[],
        **values,
    )


def _brief(user_id, **values):
    return HunterCompanyBrief(
        user_id=user_id, application_id=uuid.uuid4(), status=values.pop("status", "ready"), sources=[], sections=[],
        **values,
    )


def _import(_user_id, **values):
    return HunterSponsorImport(
        source=values.pop("source", "uscis_hub"), fiscal_year=values.pop("fiscal_year", 2024),
        filename="hub.csv", sha256=SHA, **values,
    )


def _employer(_user_id, **values):
    return HunterSponsorEmployer(
        import_id=uuid.uuid4(), source=values.pop("source", "dol_lca"), fiscal_year=2025,
        name_key=f"acme-{uuid.uuid4().hex[:8]}", display_name="Acme", **values,
    )


def _translation(user_id, **values):
    return HunterTranslation(
        user_id=user_id, kind=values.pop("kind", "translation"), source_kind=values.pop("source_kind", "text"),
        source_sha256=SHA, target_lang="es", output={}, check_result={}, **values,
    )


def _report(user_id, **values):
    now = utcnow()
    return HunterRetargetReport(user_id=user_id, period_start=now, period_end=now, **values)


# (label, factory, values) - every one of these must be refused by a CHECK.
REFUSED = [
    ("experiment status", _experiment, {"status": "paused"}),
    ("experiment minimum low", _experiment, {"min_per_variant": 9}),
    ("experiment minimum high", _experiment, {"min_per_variant": 201}),
    ("contact relationship", _contact, {"relationship": "boss"}),
    ("contact source", _contact, {"source": "scraped"}),
    ("contact notes", _contact, {"notes": "x" * 4001}),
    ("interaction kind", _interaction, {"kind": "tweet"}),
    ("interaction note", _interaction, {"note": "x" * 2001}),
    ("session kind", _session, {"kind": "voice"}),
    ("session status", _session, {"status": "paused"}),
    ("brief status", _brief, {"status": "draft"}),
    ("import source", _import, {"source": "h1bdata"}),
    ("import year low", _import, {"fiscal_year": 1999}),
    ("import year high", _import, {"fiscal_year": 2101}),
    ("employer source", _employer, {"source": "h1bdata"}),
    ("employer count", _employer, {"lca_withdrawn": -1}),
    ("translation kind", _translation, {"kind": "subtitle"}),
    ("translation source kind", _translation, {"source_kind": "url"}),
]

# The edges the same CHECKs accept, so a refusal above is the value, not the row.
ACCEPTED = [
    ("experiment minimum 10", _experiment, {"min_per_variant": 10, "status": "stopped"}),
    ("experiment minimum 200", _experiment, {"min_per_variant": 200, "status": "stopped"}),
    ("contact", _contact, {"relationship": "alumni", "source": "csv_import", "notes": "x" * 4000}),
    ("interaction", _interaction, {"kind": "referral_requested", "note": "x" * 2000}),
    ("session", _session, {"kind": "role_fit", "status": "completed"}),
    ("brief", _brief, {"status": "empty"}),
    ("import", _import, {"source": "dol_lca"}),
    ("employer", _employer, {"lca_certified": 3}),
    ("translation", _translation, {"kind": "linkedin_about", "source_kind": "document"}),
    ("report", _report, {"suggestions": [], "dismissed": []}),
]


async def _add(row):
    async with db_session() as db:
        db.add(row)
        await db.commit()


@pytest_asyncio.fixture(autouse=True)
async def _no_sponsor_rows_left_behind():
    """The sponsor tables are global, so a row left here would switch R118's
    filter on for every later test in the run."""
    yield
    async with db_session() as db:
        await db.execute(delete(HunterSponsorEmployer))
        await db.execute(delete(HunterSponsorImport))
        await db.commit()


@pytest.mark.asyncio
@pytest.mark.parametrize("label, factory, values", REFUSED, ids=[label for label, _, _ in REFUSED])
async def test_each_phase_3_check_refuses_its_bad_value(async_client, label, factory, values):
    account = await make_account(async_client, "p3-check")
    with pytest.raises(IntegrityError):
        await _add(factory(account.user_id, **values))


@pytest.mark.asyncio
@pytest.mark.parametrize("label, factory, values", ACCEPTED, ids=[label for label, _, _ in ACCEPTED])
async def test_each_phase_3_check_accepts_its_edges(async_client, label, factory, values):
    account = await make_account(async_client, "p3-ok")
    await _add(factory(account.user_id, **values))


@pytest.mark.asyncio
async def test_defaults_fill_what_the_service_may_omit(async_client):
    account = await make_account(async_client, "p3-defaults")
    experiment, contact = _experiment(account.user_id), _contact(account.user_id)
    async with db_session() as db:
        db.add_all([experiment, contact])
        await db.commit()
        await db.refresh(experiment)
        await db.refresh(contact)
    assert (experiment.status, experiment.min_per_variant, experiment.started_at is not None) == ("active", 20, True)
    assert (contact.relationship, contact.source) == ("other", "manual")


@pytest.mark.asyncio
async def test_one_active_experiment_per_user(async_client):
    first = await make_account(async_client, "p3-exp-a")
    second = await make_account(async_client, "p3-exp-b")
    await _add(_experiment(first.user_id))
    with pytest.raises(IntegrityError):
        await _add(_experiment(first.user_id))
    # Stopped ones do not count, and another user has an active one of their own.
    await _add(_experiment(first.user_id, status="stopped"))
    await _add(_experiment(first.user_id, status="stopped"))
    await _add(_experiment(second.user_id))


@pytest.mark.asyncio
@pytest.mark.parametrize("target", ["successfactors", "oracle"])
async def test_the_target_checks_take_the_phase_3_targets(async_client, target):
    assert target in TARGETS
    account = await make_account(async_client, f"p3-target-{target}")
    application_id = await make_application(account.user_id, target=target)
    async with db_session() as db:
        application = await db.get(HunterApplication, application_id)
        assert application.target == target and application.resume_experiment_id is None
        posting = await db.get(HunterPosting, application.posting_id)
        assert posting.target == target


@pytest.mark.asyncio
@pytest.mark.parametrize("model", [HunterPosting, HunterApplication])
async def test_the_target_checks_still_refuse_an_unknown_target(async_client, model):
    account = await make_account(async_client, "p3-target-bad")
    application_id = await make_application(account.user_id)
    async with db_session() as db:
        application = await db.get(HunterApplication, application_id)
        row_id = application.id if model is HunterApplication else application.posting_id
        with pytest.raises(IntegrityError):
            await db.execute(update(model).where(model.id == row_id).values(target="bamboohr"))
            await db.commit()


def test_the_s26_schema_literals():
    assert SearchCriteria().require_sponsor is False
    # A version-2 row stored before Phase 3 has no such key and still parses.
    assert SearchCriteria(**{"boards": [], "hide_ghost": True, "require_salary": False}).require_sponsor is False
    assert "require_sponsor" in SearchCriteria(require_sponsor=True).model_dump(mode="json")
    assert LinkIn(url="https://jobs.lever.co/acme/x", via="extension").via == "extension"
    assert "extension" in INTAKE_VIAS


# --- hooks: no-ops until S29 / S32 -----------------------------------------------------


@pytest.mark.asyncio
async def test_tailoring_asks_the_experiment_hook_and_still_uses_the_active_master(async_client, monkeypatch):
    stub_converse(monkeypatch, lambda messages, documents=None, system=None: copy.deepcopy(SAMPLE_RESUME))
    asked = []
    original = variants.pick_master

    async def spy(db, user, application):
        asked.append(application.id)
        return await original(db, user, application)

    monkeypatch.setattr(variants, "pick_master", spy)
    account = await make_account(async_client, "p3-variant")
    master_id = await make_master(async_client, account)
    application_id = await make_application(account.user_id, status="queued")
    tailored = await async_client.post(
        f"/api/hunter/applications/{application_id}/tailor", json={"rewrite_level": 0}, headers=account.headers
    )
    assert tailored.status_code == 200, tailored.text
    assert asked == [application_id]
    async with db_session() as db:
        application = await db.get(HunterApplication, application_id)
        document = await db.get(HunterDocument, application.document_id)
    assert str(document.parent_id) == master_id
    assert application.resume_experiment_id is None


@pytest.mark.asyncio
async def test_an_explicit_master_never_asks_the_experiment_hook(async_client, monkeypatch):
    stub_converse(monkeypatch, lambda messages, documents=None, system=None: copy.deepcopy(SAMPLE_RESUME))
    asked = []

    async def spy(db, user, application):
        asked.append(application.id)

    monkeypatch.setattr(variants, "pick_master", spy)
    account = await make_account(async_client, "p3-variant-explicit")
    master_id = await make_master(async_client, account)
    application_id = await make_application(account.user_id, status="queued")
    tailored = await async_client.post(
        f"/api/hunter/applications/{application_id}/tailor",
        json={"rewrite_level": 0, "master_document_id": master_id},
        headers=account.headers,
    )
    assert tailored.status_code == 200, tailored.text
    assert asked == []
