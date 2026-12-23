"""R8 and R9: resume upload validation, activation, and the parse-once path."""

import copy
import hashlib
import io
import uuid
import zipfile

import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from server.models.hunter import (
    HunterApplication,
    HunterApplicationEvent,
    HunterDocument,
    HunterResumeExperiment,
    HunterTranslation,
)
from server.services.hunter import documents as documents_service
from tests.backend.hunter_helpers import (
    PDF_BYTES,
    SAMPLE_RESUME,
    db_session,
    docx_bytes,
    make_account,
    make_application,
    stub_converse,
)


@pytest.fixture
def bedrock(monkeypatch):
    return stub_converse(monkeypatch, lambda *_args, **_kwargs: copy.deepcopy(SAMPLE_RESUME))


async def _upload(async_client, account, content, name="resume.pdf", **form):
    return await async_client.post(
        "/api/hunter/documents",
        files={"file": (name, content, "application/octet-stream")},
        data={key: str(value).lower() if isinstance(value, bool) else value for key, value in form.items()},
        headers=account.headers,
    )


def _zip_with(entries) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, data in entries:
            archive.writestr(name, data)
    return buffer.getvalue()


@pytest.mark.asyncio
async def test_pdf_and_docx_are_accepted_by_their_bytes(async_client, bedrock):
    account = await make_account(async_client, "docs-ok")
    pdf = await _upload(async_client, account, PDF_BYTES, name="cv.pdf", label="Main")
    assert pdf.status_code == 201, pdf.text
    assert pdf.json()["mime"] == "application/pdf"
    assert pdf.json()["sha256"] == hashlib.sha256(PDF_BYTES).hexdigest()
    # The claimed name does not decide the type; the bytes do.
    docx = await _upload(async_client, account, docx_bytes(), name="cv.pdf")
    assert docx.status_code == 201, docx.text
    assert docx.json()["mime"].endswith("wordprocessingml.document")
    assert docx.json()["filename"].endswith(".docx")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "content",
    [b"\x89PNG\r\n\x1a\n" + b"0" * 100, b"plain text resume", _zip_with([("hello.txt", "x")])],
    ids=["png", "text", "zip-without-word-part"],
)
async def test_a_wrong_type_is_415(async_client, bedrock, content):
    account = await make_account(async_client, "docs-415")
    response = await _upload(async_client, account, content, name="resume.pdf")
    assert response.status_code == 415
    assert response.json()["detail"] == "unsupported_file_type"


@pytest.mark.asyncio
async def test_a_body_over_max_body_bytes_is_413(async_client, bedrock):
    from server.config.settings import MAX_BODY_BYTES

    account = await make_account(async_client, "docs-413")
    response = await _upload(async_client, account, b"%PDF-" + b"0" * (MAX_BODY_BYTES + 10))
    assert response.status_code == 413


@pytest.mark.asyncio
async def test_a_file_over_900_kb_is_413(async_client, bedrock):
    account = await make_account(async_client, "docs-900k")
    response = await _upload(async_client, account, b"%PDF-" + b"0" * 930_000)
    assert response.status_code == 413
    assert response.json()["detail"] == "file_too_large"


@pytest.mark.asyncio
async def test_a_docx_that_unpacks_past_20_mb_is_422(async_client, bedrock):
    account = await make_account(async_client, "docs-bomb")
    bomb = _zip_with([
        ("[Content_Types].xml", "<Types/>"),
        ("word/document.xml", "<w:document/>"),
        ("word/media/filler.bin", b"\0" * (21 * 1024 * 1024)),
    ])
    assert len(bomb) < 900_000
    response = await _upload(async_client, account, bomb, name="resume.docx")
    assert response.status_code == 422
    assert response.json()["detail"] == "docx_too_large_uncompressed"


@pytest.mark.asyncio
async def test_a_docx_with_over_1000_entries_is_422(async_client, bedrock):
    account = await make_account(async_client, "docs-entries")
    entries = [("[Content_Types].xml", "<Types/>"), ("word/document.xml", "<w:document/>")]
    entries += [(f"word/n{i}.xml", "") for i in range(1001)]
    response = await _upload(async_client, account, _zip_with(entries), name="resume.docx")
    assert response.status_code == 422
    assert response.json()["detail"] == "docx_too_many_entries"


@pytest.mark.asyncio
async def test_activation_keeps_one_active_master(async_client, bedrock):
    account = await make_account(async_client, "docs-active")
    first = (await _upload(async_client, account, PDF_BYTES, activate=True)).json()
    second = (await _upload(async_client, account, docx_bytes(), name="b.docx")).json()
    assert first["active"] is True and second["active"] is False

    swapped = await async_client.post(f"/api/hunter/documents/{second['id']}/activate", headers=account.headers)
    assert swapped.status_code == 200 and swapped.json()["active"] is True
    listing = (await async_client.get("/api/hunter/documents", headers=account.headers)).json()["items"]
    assert [item["id"] for item in listing if item["active"]] == [second["id"]]


@pytest.mark.asyncio
async def test_the_database_refuses_a_second_active_master(async_client, bedrock):
    account = await make_account(async_client, "docs-index")
    await _upload(async_client, account, PDF_BYTES, activate=True)
    async with db_session() as db:
        db.add(HunterDocument(
            id=uuid.uuid4(), user_id=account.user_id, kind="master_resume", mime="application/pdf",
            filename="x.pdf", content=PDF_BYTES, size_bytes=len(PDF_BYTES), sha256="0" * 64,
            active_since=documents_service.utcnow(),
        ))
        with pytest.raises(IntegrityError):
            await db.commit()


@pytest.mark.asyncio
async def test_parse_assigns_stable_ids_and_the_fingerprint_once(async_client, bedrock):
    account = await make_account(async_client, "docs-parse")
    created = (await _upload(async_client, account, PDF_BYTES)).json()
    assert created["parsed"] is True
    assert len(bedrock) == 1
    assert bedrock[0]["documents"][0]["format"] == "pdf"
    async with db_session() as db:
        row = await db.scalar(select(HunterDocument).where(HunterDocument.id == uuid.UUID(created["id"])))
        structured = row.structured
        resume = documents_service.ResumeStructure(**structured)
        assert [role["id"] for role in structured["experience"]] == ["e1", "e2"]
        assert [b["id"] for b in structured["experience"][0]["bullets"]] == ["e1b1", "e1b2", "e1b3"]
        assert structured["summary"][0]["id"] == "s1"
        assert row.immutable_fingerprint == documents_service.immutable_fingerprint(resume)
        # Parsed once: a second ask reads the stored structure.
        user = await db.get(documents_service.User, account.user_id)
        await documents_service.ensure_parsed(db, user, row)
    assert len(bedrock) == 1


@pytest.mark.asyncio
async def test_nulls_from_the_model_parse_as_absent(async_client, monkeypatch):
    # The prompt allows null for anything absent; a null list or name is not a failed parse.
    answer = copy.deepcopy(SAMPLE_RESUME)
    answer.update(projects=None, certifications=None, summary=None)
    answer["contact"]["links"] = None
    answer["experience"][1]["employer"] = None
    stub_converse(monkeypatch, lambda *_args, **_kwargs: answer)
    account = await make_account(async_client, "docs-nulls")
    created = (await _upload(async_client, account, PDF_BYTES)).json()
    assert created["parsed"] is True
    async with db_session() as db:
        structured = await db.scalar(
            select(HunterDocument.structured).where(HunterDocument.id == uuid.UUID(created["id"]))
        )
    assert structured["projects"] == [] and structured["contact"]["links"] == []
    assert structured["experience"][1]["employer"] == ""


def test_the_fingerprint_covers_exactly_the_immutables():
    resume = documents_service.assign_ids(documents_service.ResumeStructure(**copy.deepcopy(SAMPLE_RESUME)))
    base = documents_service.immutable_fingerprint(resume)
    reworded = resume.model_copy(deep=True)
    reworded.experience[0].bullets[0].text = "Something else entirely."
    reworded.skills.append("Rust")
    assert documents_service.immutable_fingerprint(reworded) == base
    for mutate in (
        lambda r: setattr(r.experience[0], "employer", "Acme Payments Inc"),
        lambda r: setattr(r.experience[0], "title", "Staff Software Engineer"),
        lambda r: setattr(r.experience[1], "start", "2017"),
        lambda r: setattr(r.education[0], "degree", "MS"),
        lambda r: setattr(r.education[0], "institution", "Other University"),
        lambda r: setattr(r.certifications[0], "name", "AWS Certified Architect"),
    ):
        changed = resume.model_copy(deep=True)
        mutate(changed)
        assert documents_service.immutable_fingerprint(changed) != base


@pytest.mark.asyncio
async def test_download_returns_the_exact_bytes(async_client, bedrock):
    account = await make_account(async_client, "docs-download")
    created = (await _upload(async_client, account, PDF_BYTES, name="My CV.pdf")).json()
    response = await async_client.get(f"/api/hunter/documents/{created['id']}/file", headers=account.headers)
    assert response.status_code == 200
    assert response.content == PDF_BYTES
    assert response.headers["content-disposition"] == 'attachment; filename="My CV.pdf"'


@pytest.mark.asyncio
async def test_another_users_document_is_not_found(async_client, bedrock):
    owner = await make_account(async_client, "docs-owner")
    other = await make_account(async_client, "docs-other")
    created = (await _upload(async_client, owner, PDF_BYTES)).json()
    for method, path in (
        ("get", f"/api/hunter/documents/{created['id']}/file"),
        ("post", f"/api/hunter/documents/{created['id']}/activate"),
        ("delete", f"/api/hunter/documents/{created['id']}"),
    ):
        response = await getattr(async_client, method)(path, headers=other.headers)
        assert response.status_code == 404, path


@pytest.mark.asyncio
async def test_a_locked_document_cannot_be_deleted(async_client, bedrock):
    account = await make_account(async_client, "docs-locked")
    created = (await _upload(async_client, account, PDF_BYTES)).json()
    async with db_session() as db:
        row = await db.get(HunterDocument, uuid.UUID(created["id"]))
        row.locked_at = documents_service.utcnow()
        await db.commit()
    response = await async_client.delete(f"/api/hunter/documents/{created['id']}", headers=account.headers)
    assert response.status_code == 409
    assert response.json()["detail"] == "document_in_use"


@pytest.mark.asyncio
async def test_an_unlocked_document_is_deleted(async_client, bedrock):
    account = await make_account(async_client, "docs-delete")
    created = (await _upload(async_client, account, PDF_BYTES)).json()
    response = await async_client.delete(f"/api/hunter/documents/{created['id']}", headers=account.headers)
    assert response.status_code == 204
    listing = (await async_client.get("/api/hunter/documents", headers=account.headers)).json()["items"]
    assert listing == []


@pytest.mark.asyncio
async def test_rename_document_success_and_locked_conflict(async_client, bedrock):
    account = await make_account(async_client, "docs-rename")
    created = (await _upload(async_client, account, PDF_BYTES, label="Original")).json()
    doc_id = created["id"]

    # Rename unlocked
    res = await async_client.patch(
        f"/api/hunter/documents/{doc_id}",
        json={"label": "Renamed Resume"},
        headers=account.headers,
    )
    assert res.status_code == 200, res.text
    assert res.json()["label"] == "Renamed Resume"

    # Lock document and verify rename returns 409
    async with db_session() as db:
        row = await db.get(HunterDocument, uuid.UUID(doc_id))
        row.locked_at = documents_service.utcnow()
        await db.commit()

    locked_res = await async_client.patch(
        f"/api/hunter/documents/{doc_id}",
        json={"label": "Try Renaming Locked"},
        headers=account.headers,
    )
    assert locked_res.status_code == 409
    assert locked_res.json()["detail"] == "document_locked"


@pytest.mark.asyncio
async def test_list_document_fields_and_relationships(async_client, bedrock):
    account = await make_account(async_client, "docs-list-fields")
    master = (await _upload(async_client, account, PDF_BYTES, label="Master CV", activate=True)).json()
    master_id = uuid.UUID(master["id"])

    # Create application with tailored draft
    app_id = await make_application(
        account.user_id,
        company="Acme",
        title="Staff Engineer",
        jd_text="Distributed systems in Go and Python",
    )

    tailored_id = uuid.uuid4()
    async with db_session() as db:
        tailored = HunterDocument(
            id=tailored_id,
            user_id=account.user_id,
            parent_id=master_id,
            kind="tailored_resume",
            mime="application/pdf",
            filename="tailored.pdf",
            content=PDF_BYTES,
            size_bytes=len(PDF_BYTES),
            sha256="1" * 64,
        )
        db.add(tailored)
        app_row = await db.get(HunterApplication, app_id)
        app_row.document_id = tailored_id
        await db.commit()

    items = (await async_client.get("/api/hunter/documents", headers=account.headers)).json()["items"]
    master_item = next(i for i in items if i["id"] == master["id"])
    assert master_item["tailored_count"] == 1
    assert master_item["deletable"] is True
    assert master_item["delete_blocked"] is None

    tailored_item = next(i for i in items if i["id"] == str(tailored_id))
    assert tailored_item["state"] == "draft"
    assert tailored_item["deletable"] is True
    assert tailored_item["delete_blocked"] is None
    assert tailored_item["application"]["id"] == str(app_id)
    assert tailored_item["application"]["company"] == "Acme"


@pytest.mark.asyncio
async def test_delete_draft_copy_clears_application_document_id(async_client, bedrock):
    account = await make_account(async_client, "docs-del-draft")
    master = (await _upload(async_client, account, PDF_BYTES)).json()
    master_id = uuid.UUID(master["id"])

    app_id = await make_application(
        account.user_id,
        company="Stripe",
        title="Engineer",
        jd_text="Python backend",
    )

    draft_id = uuid.uuid4()
    async with db_session() as db:
        draft = HunterDocument(
            id=draft_id,
            user_id=account.user_id,
            parent_id=master_id,
            kind="tailored_resume",
            mime="application/pdf",
            filename="draft.pdf",
            content=PDF_BYTES,
            size_bytes=len(PDF_BYTES),
            sha256="2" * 64,
        )
        db.add(draft)
        app_row = await db.get(HunterApplication, app_id)
        app_row.document_id = draft_id
        await db.commit()

    # Delete the draft copy
    del_res = await async_client.delete(f"/api/hunter/documents/{draft_id}", headers=account.headers)
    assert del_res.status_code == 204

    # Verify application.document_id was cleared
    async with db_session() as db:
        app_row = await db.get(HunterApplication, app_id)
        assert app_row.document_id is None


@pytest.mark.asyncio
async def test_delete_master_with_sent_copies_is_blocked(async_client, bedrock):
    account = await make_account(async_client, "docs-del-sent-block")
    master = (await _upload(async_client, account, PDF_BYTES)).json()
    master_id = uuid.UUID(master["id"])

    sent_copy_id = uuid.uuid4()
    async with db_session() as db:
        sent_doc = HunterDocument(
            id=sent_copy_id,
            user_id=account.user_id,
            parent_id=master_id,
            kind="tailored_resume",
            mime="application/pdf",
            filename="sent.pdf",
            content=PDF_BYTES,
            size_bytes=len(PDF_BYTES),
            sha256="3" * 64,
            locked_at=documents_service.utcnow(),
        )
        db.add(sent_doc)
        await db.commit()

    # Deleting master must be 409
    del_res = await async_client.delete(f"/api/hunter/documents/{master_id}", headers=account.headers)
    assert del_res.status_code == 409
    assert del_res.json()["detail"] == "document_in_use"

    # In listing, master should show delete_blocked="has_kept_copies"
    items = (await async_client.get("/api/hunter/documents", headers=account.headers)).json()["items"]
    master_item = next(i for i in items if i["id"] == str(master_id))
    assert master_item["deletable"] is False
    assert master_item["delete_blocked"] == "has_kept_copies"


@pytest.mark.asyncio
async def test_delete_master_with_draft_copies_cascades(async_client, bedrock):
    account = await make_account(async_client, "docs-del-cascade")
    master = (await _upload(async_client, account, PDF_BYTES)).json()
    master_id = uuid.UUID(master["id"])

    draft_id = uuid.uuid4()
    async with db_session() as db:
        draft = HunterDocument(
            id=draft_id,
            user_id=account.user_id,
            parent_id=master_id,
            kind="tailored_resume",
            mime="application/pdf",
            filename="draft.pdf",
            content=PDF_BYTES,
            size_bytes=len(PDF_BYTES),
            sha256="4" * 64,
        )
        db.add(draft)
        await db.commit()

    del_res = await async_client.delete(f"/api/hunter/documents/{master_id}", headers=account.headers)
    assert del_res.status_code == 204

    # Both master and draft are gone
    items = (await async_client.get("/api/hunter/documents", headers=account.headers)).json()["items"]
    assert items == []


@pytest.mark.asyncio
async def test_delete_active_master_leaves_none_active_and_promotes_nothing(async_client, bedrock):
    account = await make_account(async_client, "docs-del-active")
    master = (await _upload(async_client, account, PDF_BYTES, activate=True)).json()
    other = (await _upload(async_client, account, docx_bytes(), name="other.docx")).json()
    master_id = uuid.UUID(master["id"])

    del_res = await async_client.delete(f"/api/hunter/documents/{master_id}", headers=account.headers)
    assert del_res.status_code == 204

    setup_res = await async_client.get("/api/hunter/setup", headers=account.headers)
    assert setup_res.json()["active_resume"] is None
    items = (await async_client.get("/api/hunter/documents", headers=account.headers)).json()["items"]
    assert [(item["id"], item["active"]) for item in items] == [(other["id"], False)]



# --- R31/R32: the list and DELETE share one rule; rename is masters only -------------------


async def _doc(user_id, kind="master_resume", parent_id=None, locked=False, label=None):
    doc_id = uuid.uuid4()
    async with db_session() as db:
        db.add(HunterDocument(
            id=doc_id, user_id=user_id, kind=kind, parent_id=parent_id, mime="application/pdf",
            filename=f"{kind}.pdf", label=label, content=PDF_BYTES, size_bytes=len(PDF_BYTES),
            sha256=hashlib.sha256(doc_id.bytes).hexdigest(),
            locked_at=documents_service.utcnow() if locked else None,
        ))
        await db.commit()
    return doc_id


# How the copy is used, per scenario: (copy locked, application status, application columns).
SCENARIOS = {
    "lone": None,
    "draft": (False, "ready_for_review", {}),
    # Approved but not yet locked: the case the first cut's list called a draft.
    "approved": (False, "awaiting_submission", {"approved_snapshot_sha256": "a" * 64}),
    "approved_locked": (True, "awaiting_submission", {"approved_snapshot_sha256": "a" * 64}),
    "sent": (True, "submitted", {"approved_snapshot_sha256": "a" * 64, "submitted_at": documents_service.utcnow()}),
}
# (scenario, target) -> (deletable, delete_blocked, state of the copy)
EXPECTED = {
    ("lone", "master"): (True, None, None),
    ("draft", "master"): (True, None, None),
    ("draft", "copy"): (True, None, "draft"),
    ("approved", "master"): (False, "has_kept_copies", None),
    ("approved", "copy"): (False, "kept_as_record", "approved"),
    ("approved_locked", "master"): (False, "has_kept_copies", None),
    ("approved_locked", "copy"): (False, "kept_as_record", "approved"),
    ("sent", "master"): (False, "has_kept_copies", None),
    ("sent", "copy"): (False, "kept_as_record", "sent"),
}


async def _scenario(user_id, name):
    """(master id, copy id or None, application id or None)."""
    master_id = await _doc(user_id, label="Main")
    usage = SCENARIOS[name]
    if usage is None:
        return master_id, None, None
    locked, status, columns = usage
    copy_id = await _doc(user_id, kind="tailored_resume", parent_id=master_id, locked=locked)
    if status == "submitted":
        columns = {**columns, "submitted_document_id": copy_id}
    application_id = await make_application(
        user_id, status=status, title="Staff Engineer", company="Acme", document_id=copy_id, **columns
    )
    return master_id, copy_id, application_id


@pytest.mark.asyncio
@pytest.mark.parametrize(("scenario", "target"), sorted(EXPECTED), ids=lambda value: str(value))
async def test_the_list_agrees_with_delete(async_client, scenario, target):
    account = await make_account(async_client, "docs-agree")
    master_id, copy_id, application_id = await _scenario(account.user_id, scenario)
    target_id = master_id if target == "master" else copy_id

    items = {
        item["id"]: item
        for item in (await async_client.get("/api/hunter/documents", headers=account.headers)).json()["items"]
    }
    item = items[str(target_id)]
    deletable, blocked, state = EXPECTED[(scenario, target)]
    assert (item["deletable"], item["delete_blocked"], item["state"]) == (deletable, blocked, state)
    if target == "master":
        assert item["tailored_count"] == (0 if copy_id is None else 1)
        assert item["application"] is None
    else:
        status = SCENARIOS[scenario][1]
        assert item["application"] == {
            "id": str(application_id), "title": "Staff Engineer", "company": "Acme", "status": status,
        }

    response = await async_client.delete(f"/api/hunter/documents/{target_id}", headers=account.headers)
    if deletable:
        assert response.status_code == 204, response.text
    else:
        assert response.status_code == 409, response.text
        assert response.json()["detail"] == "document_in_use"


@pytest.mark.asyncio
async def test_list_items_carry_no_file_bytes_fields_and_upload_returns_plain_document(async_client, bedrock):
    account = await make_account(async_client, "docs-shape")
    created = (await _upload(async_client, account, PDF_BYTES, label="Main")).json()
    assert not {"deletable", "delete_blocked", "state", "tailored_count", "application"} & set(created)
    item = (await async_client.get("/api/hunter/documents", headers=account.headers)).json()["items"][0]
    assert {"deletable", "delete_blocked", "state", "tailored_count", "application"} <= set(item)
    assert "content" not in item and "text_plain" not in item


async def _events_for(application_id):
    async with db_session() as db:
        return (
            await db.execute(
                select(HunterApplicationEvent).where(HunterApplicationEvent.application_id == application_id)
            )
        ).scalars().all()


@pytest.mark.asyncio
@pytest.mark.parametrize("status", ["ready_for_review", "needs_input"])
async def test_deleting_a_draft_moves_its_job_back_to_the_queue(async_client, status):
    account = await make_account(async_client, "docs-requeue")
    master_id = await _doc(account.user_id)
    draft_id = await _doc(account.user_id, kind="tailored_resume", parent_id=master_id)
    application_id = await make_application(account.user_id, status=status, document_id=draft_id)

    response = await async_client.delete(f"/api/hunter/documents/{draft_id}", headers=account.headers)
    assert response.status_code == 204, response.text
    async with db_session() as db:
        application = await db.get(HunterApplication, application_id)
        assert (application.status, application.document_id, application.version) == ("queued", None, 2)
    events = await _events_for(application_id)
    assert [(e.event_type, e.from_status, e.to_status, e.actor, e.details) for e in events] == [
        ("transition", status, "queued", "user", {"via": "document_deleted"}),
    ]


@pytest.mark.asyncio
async def test_deleting_a_master_requeues_the_jobs_of_its_drafts(async_client):
    account = await make_account(async_client, "docs-requeue-master")
    master_id = await _doc(account.user_id)
    draft_id = await _doc(account.user_id, kind="tailored_resume", parent_id=master_id)
    application_id = await make_application(account.user_id, status="needs_input", document_id=draft_id)
    # A job in another state keeps its status; only its reference is cleared.
    other_draft = await _doc(account.user_id, kind="tailored_resume", parent_id=master_id)
    discovered = await make_application(account.user_id, status="discovered", document_id=other_draft)

    response = await async_client.delete(f"/api/hunter/documents/{master_id}", headers=account.headers)
    assert response.status_code == 204, response.text
    async with db_session() as db:
        assert (await db.get(HunterApplication, application_id)).status == "queued"
        untouched = await db.get(HunterApplication, discovered)
        assert (untouched.status, untouched.document_id) == ("discovered", None)
    assert len(await _events_for(application_id)) == 1
    assert await _events_for(discovered) == []


@pytest.mark.asyncio
async def test_rename_strips_and_refuses_a_blank_label(async_client):
    account = await make_account(async_client, "docs-rename-blank")
    master_id = await _doc(account.user_id, label="Main")
    renamed = await async_client.patch(
        f"/api/hunter/documents/{master_id}", json={"label": "  Backend  "}, headers=account.headers
    )
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["label"] == "Backend"
    assert "deletable" not in renamed.json()
    for label in ("   ", "", "x" * 121):
        refused = await async_client.patch(
            f"/api/hunter/documents/{master_id}", json={"label": label}, headers=account.headers
        )
        assert refused.status_code == 422, label
    async with db_session() as db:
        assert (await db.get(HunterDocument, master_id)).label == "Backend"


@pytest.mark.asyncio
async def test_rename_is_masters_only_and_owner_only(async_client):
    owner = await make_account(async_client, "docs-rename-owner")
    other = await make_account(async_client, "docs-rename-other")
    master_id = await _doc(owner.user_id, label="Main")
    copy_id = await _doc(owner.user_id, kind="tailored_resume", parent_id=master_id)

    tailored = await async_client.patch(
        f"/api/hunter/documents/{copy_id}", json={"label": "Mine"}, headers=owner.headers
    )
    assert tailored.status_code == 409 and tailored.json()["detail"] == "not_a_master"
    foreign = await async_client.patch(
        f"/api/hunter/documents/{master_id}", json={"label": "Mine"}, headers=other.headers
    )
    assert foreign.status_code == 404
    missing = await async_client.patch(
        f"/api/hunter/documents/{uuid.uuid4()}", json={"label": "Mine"}, headers=owner.headers
    )
    assert missing.status_code == 404
    async with db_session() as db:
        assert (await db.get(HunterDocument, master_id)).label == "Main"


# --- Phase 3 references to a document (R105, R119) -------------------------------------


async def _experiment(user_id, variants, *, status="active", winner=None):
    async with db_session() as db:
        row = HunterResumeExperiment(
            id=uuid.uuid4(), user_id=user_id, name="A/B", status=status,
            variant_document_ids=[str(v) for v in variants], winner_document_id=winner,
        )
        db.add(row)
        await db.commit()
        return row.id


@pytest.mark.asyncio
async def test_a_variant_of_the_running_experiment_cannot_be_deleted(async_client, bedrock):
    account = await make_account(async_client, "docs-variant")
    first = (await _upload(async_client, account, PDF_BYTES)).json()
    second = (await _upload(async_client, account, PDF_BYTES, name="other.pdf")).json()
    await _experiment(account.user_id, [first["id"], second["id"]])
    response = await async_client.delete(f"/api/hunter/documents/{first['id']}", headers=account.headers)
    assert response.status_code == 409
    assert response.json()["detail"] == "variant_in_experiment"


@pytest.mark.asyncio
async def test_deleting_a_document_clears_phase3_references(async_client, bedrock):
    account = await make_account(async_client, "docs-phase3-refs")
    first = (await _upload(async_client, account, PDF_BYTES)).json()
    second = (await _upload(async_client, account, PDF_BYTES, name="other.pdf")).json()
    doc_id = uuid.UUID(first["id"])
    experiment_id = await _experiment(account.user_id, [first["id"], second["id"]], status="stopped", winner=doc_id)
    async with db_session() as db:
        translation = HunterTranslation(
            id=uuid.uuid4(), user_id=account.user_id, kind="translation", source_kind="document",
            source_document_id=doc_id, source_sha256="0" * 64, target_lang="es",
            output={"text": "hola"}, check_result={"passed": True}, passed=True,
        )
        db.add(translation)
        await db.commit()
        translation_id = translation.id
    response = await async_client.delete(f"/api/hunter/documents/{first['id']}", headers=account.headers)
    assert response.status_code == 204
    async with db_session() as db:
        assert (await db.get(HunterResumeExperiment, experiment_id)).winner_document_id is None
        assert (await db.get(HunterTranslation, translation_id)).source_document_id is None


@pytest.mark.asyncio
async def test_download_supports_on_the_fly_format_conversion(async_client, bedrock):
    account = await make_account(async_client, "docs-convert-download")
    uploaded = (await _upload(async_client, account, PDF_BYTES, name="CV.pdf")).json()
    doc_id = uploaded["id"]

    # 1. Download as docx (original was pdf)
    docx_resp = await async_client.get(
        f"/api/hunter/documents/{doc_id}/file?format=docx", headers=account.headers
    )
    assert docx_resp.status_code == 200
    assert docx_resp.headers["content-disposition"] == 'attachment; filename="CV.docx"'
    assert docx_resp.content.startswith(b"PK")  # Zip/Docx header

    # 2. Download as pdf (returns original or re-rendered pdf)
    pdf_resp = await async_client.get(
        f"/api/hunter/documents/{doc_id}/file?format=pdf", headers=account.headers
    )
    assert pdf_resp.status_code == 200
    assert pdf_resp.headers["content-disposition"] == 'attachment; filename="CV.pdf"'
    assert pdf_resp.content.startswith(b"%PDF")

    # 3. Invalid format returns 422
    bad_resp = await async_client.get(
        f"/api/hunter/documents/{doc_id}/file?format=invalid", headers=account.headers
    )
    assert bad_resp.status_code == 422


@pytest.mark.asyncio
async def test_update_target_title_lifecycle(async_client, bedrock):
    from server.services.hunter import render

    owner = await make_account(async_client, "docs-title-owner")
    other = await make_account(async_client, "docs-title-other")
    master = (await _upload(async_client, owner, PDF_BYTES, name="Master.pdf")).json()
    master_id = uuid.UUID(master["id"])

    # 1. Attempting to update target_title on master resume fails with 409
    res_master = await async_client.patch(
        f"/api/hunter/documents/{master_id}/target-title",
        json={"target_title": "Lead Software Engineer"},
        headers=owner.headers,
    )
    assert res_master.status_code == 409
    assert res_master.json()["detail"] == "not_a_tailored_resume"

    # Create a tailored resume draft
    struct = documents_service.assign_ids(documents_service.ResumeStructure(**copy.deepcopy(SAMPLE_RESUME)))
    struct.target_title = "Initial Target"
    pdf_content = render.render_pdf(struct)
    tailored_id = uuid.uuid4()
    async with db_session() as db:
        db.add(
            HunterDocument(
                id=tailored_id,
                user_id=owner.user_id,
                kind="tailored_resume",
                parent_id=master_id,
                mime="application/pdf",
                filename="Tailored.pdf",
                label="Tailored Draft",
                content=pdf_content,
                size_bytes=len(pdf_content),
                sha256=hashlib.sha256(pdf_content).hexdigest(),
                structured=struct.model_dump(mode="json"),
            )
        )
        await db.commit()

    # 2. Update target title on tailored draft succeeds and updates content
    res_update = await async_client.patch(
        f"/api/hunter/documents/{tailored_id}/target-title",
        json={"target_title": "Senior Staff Architect"},
        headers=owner.headers,
    )
    assert res_update.status_code == 200, res_update.text
    updated_data = res_update.json()
    assert updated_data["target_title"] == "Senior Staff Architect"
    async with db_session() as db:
        row = await db.get(HunterDocument, tailored_id)
        assert row.structured["target_title"] == "Senior Staff Architect"
        assert row.content.startswith(b"%PDF")
        assert any("Senior Staff Architect" in line for line in render.extract_text(row.content))

    # 3. Other user cannot update target title (404)
    res_other = await async_client.patch(
        f"/api/hunter/documents/{tailored_id}/target-title",
        json={"target_title": "Hacker"},
        headers=other.headers,
    )
    assert res_other.status_code == 404

    # 4. Locked document cannot be updated (409)
    async with db_session() as db:
        row = await db.get(HunterDocument, tailored_id)
        row.locked_at = documents_service.utcnow()
        await db.commit()

    res_locked = await async_client.patch(
        f"/api/hunter/documents/{tailored_id}/target-title",
        json={"target_title": "Post-Lock Title"},
        headers=owner.headers,
    )
    assert res_locked.status_code == 409
    assert res_locked.json()["detail"] == "document_locked"


HEADLINE_PLAN = [{
    "question_key": "work_auth", "question_text": "Are you authorised to work?", "source": "saved",
    "answer_mode": "saved", "sensitivity": "normal", "value": "Yes", "masked": False, "required": True,
}]


async def _package_to_review(async_client, owner):
    """A tailored copy and the job that waits for its approval: both ids, and the hash on screen."""
    from server.services.hunter import render, tailor

    master = (await _upload(async_client, owner, PDF_BYTES, name="Master.pdf")).json()
    struct = documents_service.assign_ids(documents_service.ResumeStructure(**copy.deepcopy(SAMPLE_RESUME)))
    struct.target_title = "Initial Target"
    content = render.render_pdf(struct)
    sha256 = hashlib.sha256(content).hexdigest()
    document_id = uuid.uuid4()
    async with db_session() as db:
        db.add(HunterDocument(
            id=document_id, user_id=owner.user_id, kind="tailored_resume", parent_id=uuid.UUID(master["id"]),
            mime="application/pdf", filename="Tailored.pdf", label="Tailored", content=content,
            size_bytes=len(content), sha256=sha256, structured=struct.model_dump(mode="json"), rewrite_level=2,
        ))
        await db.commit()
    shown = tailor.package_sha256(sha256, 2, [], HEADLINE_PLAN)
    application_id = await make_application(
        owner.user_id, status="ready_for_review", document_id=document_id, rewrite_level=2,
        answers_plan=HEADLINE_PLAN, unverified_claims=[], package_sha256=shown,
    )
    return document_id, application_id, shown


async def _new_headline(async_client, owner, document_id):
    return await async_client.patch(
        f"/api/hunter/documents/{document_id}/target-title",
        json={"target_title": "Senior Staff Architect"},
        headers=owner.headers,
    )


def _while_rendering(monkeypatch, change):
    """Runs `change(db)` once the new file is made and before it is written."""
    async def to_thread(function, *args):
        content = function(*args)
        async with db_session() as db:
            await change(db)
            await db.commit()
        return content

    monkeypatch.setattr(documents_service.asyncio, "to_thread", to_thread)


@pytest.mark.asyncio
async def test_a_new_headline_is_part_of_the_package_that_is_approved(async_client, bedrock):
    """The package hash covers the file. Before, it named the one from before the edit, so the
    worker refused the submission at the click (`package_changed`)."""
    from server.services.hunter import tailor

    owner = await make_account(async_client, "docs-title-package")
    document_id, application_id, shown = await _package_to_review(async_client, owner)
    other_id = await make_application(owner.user_id, status="ready_for_review", package_sha256=shown)
    async with db_session() as db:
        before = (await db.get(HunterApplication, application_id)).version

    renamed = await _new_headline(async_client, owner, document_id)
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["target_title"] == "Senior Staff Architect"

    async with db_session() as db:
        document = await db.get(HunterDocument, document_id)
        application = await db.get(HunterApplication, application_id)
        other = await db.get(HunterApplication, other_id)
        # As the broker computes it before the click (`op_pre_click`).
        assert application.package_sha256 == tailor.package_sha256(document.sha256, 2, [], HEADLINE_PLAN) != shown
        assert other.package_sha256 == shown
        version = application.version
        assert version == before + 1

    # A screen from before the edit approves nothing, with its version or without one.
    url = f"/api/hunter/applications/{application_id}/approve"
    for body, code in (({"version": before}, "version_conflict"), ({}, "snapshot_mismatch")):
        stale = await async_client.post(url, json={"package_sha256": shown, **body}, headers=owner.headers)
        assert (stale.status_code, stale.json()["detail"]) == (409, code)
    detail = (await async_client.get(f"/api/hunter/applications/{application_id}", headers=owner.headers)).json()
    assert detail["package"]["target_title"] == "Senior Staff Architect"
    approved = await async_client.post(
        url, json={"package_sha256": detail["package"]["package_sha256"], "version": version}, headers=owner.headers
    )
    assert approved.status_code == 200, approved.text
    async with db_session() as db:
        application = await db.get(HunterApplication, application_id)
        assert application.approved_snapshot_sha256 == application.package_sha256


@pytest.mark.asyncio
async def test_a_headline_comes_too_late_for_a_copy_approved_meanwhile(async_client, bedrock, monkeypatch):
    """What was approved stays as it was: the file, its hash and the package's."""
    owner = await make_account(async_client, "docs-title-approved")
    document_id, application_id, shown = await _package_to_review(async_client, owner)
    async with db_session() as db:
        document = await db.get(HunterDocument, document_id)
        before = (document.sha256, document.content, document.structured)

    async def approve(db):
        (await db.get(HunterDocument, document_id)).locked_at = documents_service.utcnow()

    _while_rendering(monkeypatch, approve)
    late = await _new_headline(async_client, owner, document_id)
    assert (late.status_code, late.json()["detail"]) == (409, "document_locked")
    async with db_session() as db:
        document = await db.get(HunterDocument, document_id)
        assert (document.sha256, document.content, document.structured) == before
        assert (await db.get(HunterApplication, application_id)).package_sha256 == shown


@pytest.mark.asyncio
@pytest.mark.parametrize("when", ["before", "meanwhile"])
async def test_a_headline_leaves_a_job_alone_that_is_being_tailored(async_client, bedrock, monkeypatch, when):
    """Tailoring ends with a compare-and-set on the version it read: with another one the job
    would stay in `tailoring`, which nothing leads out of."""
    owner = await make_account(async_client, f"docs-title-tailoring-{when}")
    document_id, application_id, shown = await _package_to_review(async_client, owner)
    async with db_session() as db:
        before = (await db.get(HunterDocument, document_id)).sha256
        version = (await db.get(HunterApplication, application_id)).version

    async def tailor_again(db):
        (await db.get(HunterApplication, application_id)).status = "tailoring"

    if when == "before":
        async with db_session() as db:
            await tailor_again(db)
            await db.commit()
    else:
        _while_rendering(monkeypatch, tailor_again)
    refused = await _new_headline(async_client, owner, document_id)
    assert (refused.status_code, refused.json()["detail"]) == (409, "invalid_transition")
    async with db_session() as db:
        assert (await db.get(HunterDocument, document_id)).sha256 == before
        application = await db.get(HunterApplication, application_id)
        assert (application.version, application.package_sha256) == (version, shown)


@pytest.mark.asyncio
async def test_a_headline_for_a_copy_deleted_meanwhile_is_not_found(async_client, bedrock, monkeypatch):
    owner = await make_account(async_client, "docs-title-deleted")
    document_id, application_id, _shown = await _package_to_review(async_client, owner)

    async def delete(db):
        (await db.get(HunterApplication, application_id)).document_id = None
        await db.flush()
        await db.delete(await db.get(HunterDocument, document_id))

    _while_rendering(monkeypatch, delete)
    assert (await _new_headline(async_client, owner, document_id)).status_code == 404


@pytest.mark.asyncio
async def test_normalize_resume_data_handles_loose_formats():
    """Verify normalize_resume_data converts non-standard LLM outputs into valid ResumeStructure."""
    raw = {
        "contact": "John Doe",
        "target_title": "Senior Engineer",
        "summary": "Experienced software architect with 10 years experience.",
        "experience": [
            {
                "employer": "Acme Corp",
                "title": "Lead Dev",
                "bullets": ["Engineered core microservices", "Reduced latency by 40%"],
            }
        ],
        "education": ["BS in Computer Science, University of Illinois"],
        "certifications": ["AWS Certified Solutions Architect"],
        "skills": "Python, PostgreSQL, Docker, Kubernetes; Go",
        "projects": [
            {
                "name": "Side Project",
                "bullets": "Created open source CLI tool",
            }
        ],
    }
    normalized = documents_service.normalize_resume_data(raw)
    resume = documents_service.ResumeStructure(**normalized)
    assigned = documents_service.assign_ids(resume)

    assert assigned.contact.name == "John Doe"
    assert len(assigned.summary) == 1
    assert assigned.summary[0].text.startswith("Experienced software architect")
    assert assigned.summary[0].id == "s1"
    assert len(assigned.experience) == 1
    assert assigned.experience[0].employer == "Acme Corp"
    assert len(assigned.experience[0].bullets) == 2
    assert assigned.experience[0].bullets[0].id == "e1b1"
    assert len(assigned.education) == 1
    assert assigned.education[0].institution == "BS in Computer Science, University of Illinois"
    assert len(assigned.certifications) == 1
    assert assigned.certifications[0].name == "AWS Certified Solutions Architect"
    assert "Python" in assigned.skills and "PostgreSQL" in assigned.skills and "Go" in assigned.skills
    assert len(assigned.projects) == 1
    assert assigned.projects[0].name == "Side Project"
    assert assigned.projects[0].bullets[0].id == "p1b1"


@pytest.mark.asyncio
async def test_normalize_resume_data_clamps_excess_items():
    """List counts and text lengths exceeding schema limits are gracefully clamped."""
    raw = {
        "contact": {"name": "A" * 300, "links": [f"https://link{i}.com" for i in range(20)]},
        "summary": [f"Summary point {i}" for i in range(25)],
        "experience": [
            {"employer": f"Company {i}", "title": "Dev", "bullets": [f"B {j}" for j in range(50)]}
            for i in range(60)
        ],
        "education": [f"Degree {i}" for i in range(30)],
        "certifications": [f"Cert {i}" for i in range(50)],
        "skills": [f"Skill_{i}" for i in range(300)],
        "projects": [{"name": f"Proj {i}", "bullets": ["A"]} for i in range(30)],
    }
    normalized = documents_service.normalize_resume_data(raw)
    resume = documents_service.ResumeStructure(**normalized)
    assert len(resume.summary) <= 10
    assert len(resume.experience) <= 40
    assert len(resume.experience[0].bullets) <= 30
    assert len(resume.education) <= 20
    assert len(resume.certifications) <= 40
    assert len(resume.skills) <= 200
    assert len(resume.projects) <= 20
    assert len(resume.contact.links) <= 10
    assert len(resume.contact.name) <= 200


@pytest.mark.asyncio
async def test_reparse_endpoint(async_client, monkeypatch):
    """POST /documents/{id}/parse re-parses an unparsed master resume."""
    account = await make_account(async_client, "docs-reparse")
    # First upload fails parse deferred
    def fail_first(*_args, **_kwargs):
        raise ValueError("Model transient failure")
    stub_converse(monkeypatch, fail_first)

    doc = (await _upload(async_client, account, PDF_BYTES)).json()
    assert doc["parsed"] is False

    # Now make Bedrock succeed and call the reparse endpoint
    stub_converse(monkeypatch, lambda *_args, **_kwargs: copy.deepcopy(SAMPLE_RESUME))
    reparse_res = await async_client.post(f"/api/hunter/documents/{doc['id']}/parse", headers=account.headers)
    assert reparse_res.status_code == 200
    assert reparse_res.json()["parsed"] is True

    # Re-reading listing shows parsed is True
    listing = (await async_client.get("/api/hunter/documents", headers=account.headers)).json()["items"]
    matched = next(item for item in listing if item["id"] == doc["id"])
    assert matched["parsed"] is True


@pytest.mark.asyncio
async def test_parse_fallback_to_plain_text(async_client, monkeypatch):
    """When Bedrock DocumentBlock fails, ensure_parsed falls back to text prompt if text is available."""
    account = await make_account(async_client, "docs-fallback")
    call_log = []

    def mock_converse(*_args, **kwargs):
        call_log.append(kwargs)
        # If documents passed (first try), simulate Bedrock DocumentBlock decode failure
        if kwargs.get("documents"):
            raise RuntimeError("The document could not be decoded.")
        # If no documents, fallback succeeded with text prompt
        return copy.deepcopy(SAMPLE_RESUME)

    stub_converse(monkeypatch, mock_converse)

    # Use DOCX which has text_plain extracted on upload
    docx_data = docx_bytes("Candidate Name\nSummary of experience\nLead Engineer at Acme Corp")
    doc = (await _upload(async_client, account, docx_data, name="resume.docx")).json()
    assert doc["parsed"] is True
    assert len(call_log) == 2
    assert bool(call_log[0].get("documents")) is True
    assert not call_log[1].get("documents")


def test_sniff_handles_bom_and_offset_headers():
    """ISO 32000-1 §7.5.2 allows %PDF- within the first 1024 bytes. _sniff slices content to %PDF-."""
    bom_pdf = b"\xef\xbb\xbf%PDF-1.7\n1 0 obj\n<<>>\nendobj"
    mime, sliced = documents_service._sniff(bom_pdf)
    assert mime == documents_service.PDF_MIME
    assert sliced.startswith(b"%PDF-")
    assert sliced == b"%PDF-1.7\n1 0 obj\n<<>>\nendobj"

    comment_pdf = b"%!Header-Comment\r\n\n   %PDF-1.4\ntrailer\n<<>>"
    mime, sliced = documents_service._sniff(comment_pdf)
    assert mime == documents_service.PDF_MIME
    assert sliced.startswith(b"%PDF-")


@pytest.mark.asyncio
async def test_upload_accepts_bom_pdf_and_uppercase_extensions(async_client, bedrock):
    """Uploading PDFs with UTF-8 BOM or uppercase .PDF/.DOCX succeeds."""
    account = await make_account(async_client, "docs-bom")
    bom_content = b"\xef\xbb\xbf" + PDF_BYTES
    res_pdf = await _upload(async_client, account, bom_content, name="MY_RESUME.PDF")
    assert res_pdf.status_code == 201, res_pdf.text
    assert res_pdf.json()["mime"] == documents_service.PDF_MIME
    assert res_pdf.json()["filename"] == "MY_RESUME.PDF"

    res_docx = await _upload(async_client, account, docx_bytes(), name="MY_RESUME.DOCX")
    assert res_docx.status_code == 201, res_docx.text
    assert res_docx.json()["mime"] == documents_service.DOCX_MIME
    assert res_docx.json()["filename"] == "MY_RESUME.DOCX"


def test_resume_coercion_and_bullet_bounds():
    """Ensure Bullet handles strings >1500 chars and integer dates without ValidationError."""
    long_text = "Led architecture " + "x" * 1600
    bullet = documents_service.Bullet(text=long_text)
    assert len(bullet.text) == 1500

    raw = {
        "summary": "Seasoned software engineer with 10 years experience",
        "experience": [
            {
                "id": "e1",
                "employer": "Tech Co",
                "title": "Staff Engineer",
                "start": 2015,
                "end": 2021,
                "bullets": [long_text, {"id": "e1b2", "text": "Built data pipelines", "sources": ["s1"]}],
            }
        ],
        "education": [{"institution": "MIT", "start": 2011, "end": 2015}],
        "skills": {"languages": ["Python", "Rust"], "cloud": "AWS, GCP"},
    }
    resume = documents_service.ResumeStructure.model_validate(raw)
    assert len(resume.summary) == 1
    assert resume.summary[0].text.startswith("Seasoned software engineer")
    assert resume.experience[0].start == "2015"
    assert resume.experience[0].end == "2021"
    assert resume.experience[0].id == "e1"
    assert len(resume.experience[0].bullets[0].text) == 1500
    assert resume.experience[0].bullets[1].id == "e1b2"
    assert resume.experience[0].bullets[1].sources == ["s1"]
    assert "Python" in resume.skills and "GCP" in resume.skills
