"""R8 and R9: resume upload validation, activation, and the parse-once path."""

import copy
import hashlib
import io
import uuid
import zipfile

import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from server.models.hunter import HunterDocument
from server.services.hunter import documents as documents_service
from tests.backend.hunter_helpers import (
    PDF_BYTES,
    SAMPLE_RESUME,
    db_session,
    docx_bytes,
    make_account,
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
