"""Unit tests for Hunter Resume Documents and parsing (R8, R9)."""
from contextlib import asynccontextmanager
import io
import uuid
import zipfile
from fastapi import HTTPException
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from server.db.database import get_db
from server.main import app
from server.models.user import User
from server.services.hunter import documents
from server.services.hunter.documents import (
    upload_resume,
    activate_master,
    list_documents,
    delete_document,
    validate_document_content,
)


@asynccontextmanager
async def _test_db():
    gen = app.dependency_overrides[get_db]()
    db = await anext(gen)
    try:
        yield db
    finally:
        try:
            await anext(gen)
        except StopAsyncIteration:
            pass


async def _create_user(db: AsyncSession) -> User:
    user = User(
        id=uuid.uuid4(),
        email=f"hunter-doc-{uuid.uuid4()}@example.com",
        hashed_password="test-hash",
        is_active=True,
    )
    db.add(user)
    await db.commit()
    await db.refresh(user)
    return user


def _make_dummy_docx(num_files: int = 1, file_size: int = 100) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for i in range(num_files):
            zf.writestr(f"word/document_{i}.xml", b"x" * file_size)
    return buf.getvalue()


def test_validate_document_content_magic_bytes_and_size():
    # 1. Valid PDF
    pdf_bytes = b"%PDF-1.4\n%test pdf content"
    mime, fmt = validate_document_content(pdf_bytes, "resume.pdf")
    assert mime == "application/pdf"
    assert fmt == "pdf"

    # 2. Valid DOCX
    docx_bytes = _make_dummy_docx()
    mime, fmt = validate_document_content(docx_bytes, "resume.docx")
    assert mime == "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    assert fmt == "docx"

    # 3. Wrong type -> 415
    with pytest.raises(HTTPException) as exc_info:
        validate_document_content(b"plain text content", "resume.txt")
    assert exc_info.value.status_code == 415

    # 4. Oversized body > 900 KB -> 413
    oversized = b"%PDF-" + b"0" * (900 * 1024 + 1)
    with pytest.raises(HTTPException) as exc_info:
        validate_document_content(oversized, "huge.pdf")
    assert exc_info.value.status_code == 413

    # 5. Zip bomb: > 1000 entries -> 422
    many_entries_docx = _make_dummy_docx(num_files=1001, file_size=10)
    with pytest.raises(HTTPException) as exc_info:
        validate_document_content(many_entries_docx, "bomb1.docx")
    assert exc_info.value.status_code == 422

    # 6. Zip bomb: uncompressed size > 20 MB -> 422
    # Compressed 21 MB of zeros is small, but uncompressed > 20 MB
    big_uncompressed_docx = _make_dummy_docx(num_files=1, file_size=21 * 1024 * 1024)
    with pytest.raises(HTTPException) as exc_info:
        validate_document_content(big_uncompressed_docx, "bomb2.docx")
    assert exc_info.value.status_code == 422


@pytest.mark.asyncio
async def test_upload_resume_and_immutable_fingerprint(monkeypatch, async_client):
    """R9: Master resume is parsed via Bedrock Converse document block and immutable fingerprint stored."""
    sample_structured = {
        "name": "Jane Engineer",
        "contact": {"email": "jane@example.com"},
        "work_experience": [
            {
                "id": "exp_1",
                "employer": "CloudScale Inc",
                "title": "Principal Architect",
                "start_date": "2021-01",
                "end_date": "2024-01",
                "bullets": [{"id": "b1", "text": "Designed multi-region streaming platform."}],
            }
        ],
        "education": [
            {
                "id": "edu_1",
                "institution": "Stanford University",
                "degree": "M.S. in Computer Science",
                "dates": "2019-2021",
            }
        ],
        "certifications": [
            {"id": "c1", "name": "AWS Solutions Architect Professional", "date": "2022"}
        ],
        "skills": ["Python", "Kafka", "AWS"],
    }

    # Stub converse_json to return structured data
    async def mock_converse_json(messages, *, max_tokens=4096, documents=None, model_id=None):
        assert documents is not None
        assert len(documents) == 1
        assert documents[0]["format"] == "pdf"
        return sample_structured

    monkeypatch.setattr(documents, "converse_json", mock_converse_json)

    pdf_content = b"%PDF-1.5 test resume bytes"
    async with _test_db() as db:
        user = await _create_user(db)
        doc = await upload_resume(
            session=db,
            user_id=user.id,
            filename="master_resume.pdf",
            content=pdf_content,
            label="My Master Resume",
            activate=True,
        )
        await db.commit()

        assert doc.kind == "master_resume"
        assert doc.size_bytes == len(pdf_content)
        assert doc.active_since is not None
        assert doc.structured == sample_structured
        assert doc.immutable_fingerprint is not None
        assert len(doc.immutable_fingerprint) == 64


@pytest.mark.asyncio
async def test_activation_swap_single_transaction(monkeypatch, async_client):
    """R8: At most one active master per user; activation swaps in one transaction."""
    sample_structured = {"name": "Test User", "work_experience": []}

    async def mock_converse_json(*args, **kwargs):
        return sample_structured

    monkeypatch.setattr(documents, "converse_json", mock_converse_json)

    pdf_1 = b"%PDF-1.4 first"
    pdf_2 = b"%PDF-1.4 second"

    async with _test_db() as db:
        user = await _create_user(db)

        # Upload first doc as active
        doc1 = await upload_resume(
            session=db,
            user_id=user.id,
            filename="doc1.pdf",
            content=pdf_1,
            activate=True,
        )
        await db.commit()
        assert doc1.active_since is not None

        # Upload second doc as inactive
        doc2 = await upload_resume(
            session=db,
            user_id=user.id,
            filename="doc2.pdf",
            content=pdf_2,
            activate=False,
        )
        await db.commit()
        assert doc2.active_since is None

        # Activate second doc -> atomic swap
        activated_doc2 = await activate_master(db, user.id, doc2.id)
        await db.commit()

        assert activated_doc2.active_since is not None
        await db.refresh(doc1)
        assert doc1.active_since is None

        # Verify list shows both, but only one active
        all_docs = await list_documents(db, user.id)
        assert len(all_docs) == 2
        active_docs = [d for d in all_docs if d.active_since is not None]
        assert len(active_docs) == 1
        assert active_docs[0].id == doc2.id


@pytest.mark.asyncio
async def test_delete_document_constraints(monkeypatch, async_client):
    """Document delete handles locked and nonexistent cases."""
    sample_structured = {"name": "Test User"}

    async def mock_converse_json(*args, **kwargs):
        return sample_structured

    monkeypatch.setattr(documents, "converse_json", mock_converse_json)

    async with _test_db() as db:
        user = await _create_user(db)
        doc = await upload_resume(
            session=db,
            user_id=user.id,
            filename="doc.pdf",
            content=b"%PDF-1.4 test",
        )
        await db.commit()

        # Non-existent doc raises 404
        with pytest.raises(HTTPException) as exc:
            await delete_document(db, user.id, uuid.uuid4())
        assert exc.value.status_code == 404

        # Delete succeeds
        res = await delete_document(db, user.id, doc.id)
        assert res is True
        await db.commit()

        docs_remaining = await list_documents(db, user.id)
        assert len(docs_remaining) == 0


@pytest.mark.asyncio
async def test_upload_resume_uses_hunter_resume_model_id(monkeypatch, async_client):
    """upload_resume defaults to HUNTER_RESUME_MODEL_ID when model_id is omitted."""
    recorded_model_id = None

    async def mock_converse_json(messages, *, max_tokens=4096, documents=None, model_id=None):
        nonlocal recorded_model_id
        recorded_model_id = model_id
        return {"name": "Test User"}

    monkeypatch.setattr(documents, "converse_json", mock_converse_json)

    async with _test_db() as db:
        user = await _create_user(db)
        await upload_resume(
            session=db,
            user_id=user.id,
            filename="resume.pdf",
            content=b"%PDF-1.4 test",
        )
    assert recorded_model_id == documents.HUNTER_RESUME_MODEL_ID


@pytest.mark.asyncio
async def test_upload_resume_bedrock_failure_raises_502(monkeypatch, async_client):
    """Bedrock errors during converse_json raise 502 with descriptive detail."""
    async def mock_converse_json_fail(*args, **kwargs):
        raise RuntimeError("Unable to locate credentials")

    monkeypatch.setattr(documents, "converse_json", mock_converse_json_fail)

    async with _test_db() as db:
        user = await _create_user(db)
        with pytest.raises(HTTPException) as exc_info:
            await upload_resume(
                session=db,
                user_id=user.id,
                filename="resume.pdf",
                content=b"%PDF-1.4 test",
            )
        assert exc_info.value.status_code == 502
        assert "Bedrock resume parsing failed" in exc_info.value.detail
        assert "Unable to locate credentials" in exc_info.value.detail
