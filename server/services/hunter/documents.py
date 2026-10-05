"""Hunter Document Management & Resume Parsing Service (R8, R9)."""
from datetime import datetime, timezone
import hashlib
import io
from typing import Any, Dict, List, Optional
import uuid
import zipfile

from fastapi import HTTPException
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from server.config.settings import HUNTER_RESUME_MODEL_ID
from server.models.hunter.document import Document
from server.services.bedrock_service import converse_json
from server.services.hunter.verify import compute_immutable_fingerprint

MAX_DOCUMENT_BYTES = 900 * 1024  # 921,600 bytes
MAX_DOCX_UNCOMPRESSED_BYTES = 20 * 1024 * 1024  # 20 MB
MAX_DOCX_ENTRIES = 1000

RESUME_PARSE_PROMPT = (
    "Extract the provided resume document into structured JSON. Extract the candidate's name, "
    "contact details, professional summary, work experience with stable ids and bullet lists, "
    "education credentials, certifications, and skills. Return valid JSON only."
)


def validate_document_content(content: bytes, filename: str) -> tuple[str, str]:
    """Validate document size and magic bytes (R8).

    Returns (mime_type, format_str: 'pdf' | 'docx').
    Raises HTTPException 413 for oversized body, 415 for invalid type, 422 for zip bomb.
    """
    if len(content) > MAX_DOCUMENT_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"Payload too large: file size {len(content)} exceeds maximum {MAX_DOCUMENT_BYTES} bytes (900 KB)",
        )

    if content.startswith(b"%PDF-"):
        return "application/pdf", "pdf"

    if content.startswith(b"PK\x03\x04"):
        try:
            with zipfile.ZipFile(io.BytesIO(content)) as zf:
                infolist = zf.infolist()
                if len(infolist) > MAX_DOCX_ENTRIES:
                    raise HTTPException(
                        status_code=422,
                        detail=f"DOCX entry count ({len(infolist)}) exceeds maximum allowed ({MAX_DOCX_ENTRIES})",
                    )
                total_uncompressed = sum(info.file_size for info in infolist)
                if total_uncompressed > MAX_DOCX_UNCOMPRESSED_BYTES:
                    raise HTTPException(
                        status_code=422,
                        detail=(
                            f"DOCX uncompressed size ({total_uncompressed} bytes) exceeds "
                            f"maximum allowed {MAX_DOCX_UNCOMPRESSED_BYTES} bytes (20 MB)"
                        ),
                    )
        except zipfile.BadZipFile:
            raise HTTPException(status_code=415, detail="Invalid DOCX archive format") from None


        return "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "docx"

    raise HTTPException(
        status_code=415,
        detail="Unsupported media type: only PDF and DOCX documents are accepted",
    )


async def upload_resume(
    session: AsyncSession,
    user_id: uuid.UUID,
    filename: str,
    content: bytes,
    label: Optional[str] = None,
    activate: bool = False,
    model_id: Optional[str] = None,
) -> Document:
    """Upload and parse a master resume (R8, R9)."""
    mime, doc_format = validate_document_content(content, filename)
    content_sha256 = hashlib.sha256(content).hexdigest()

    target_model = model_id or HUNTER_RESUME_MODEL_ID

    # Parse resume into structured JSON via Bedrock Converse document block
    document_block = {
        "format": doc_format,
        "name": "resume",
        "bytes": content,
    }
    try:
        parsed = await converse_json(
            messages=RESUME_PARSE_PROMPT,
            documents=[document_block],
            max_tokens=8192,
            model_id=target_model,
        )
    except Exception as exc:
        if isinstance(exc, HTTPException):
            raise exc
        err_msg = str(exc)
        raise HTTPException(
            status_code=502,
            detail=f"Bedrock resume parsing failed ({target_model}): {err_msg}",
        ) from exc

    if not isinstance(parsed, dict):
        parsed = {"raw": str(parsed)}

    fingerprint = compute_immutable_fingerprint(parsed)
    doc_id = uuid.uuid4()

    active_since = None
    if activate:
        # Atomic swap in the same transaction
        await session.execute(
            update(Document)
            .where(Document.user_id == user_id, Document.active_since.is_not(None))
            .values(active_since=None)
        )
        active_since = datetime.now(timezone.utc)

    doc = Document(
        id=doc_id,
        user_id=user_id,
        kind="master_resume",
        label=label or filename,
        mime=mime,
        filename=filename,
        content=content,
        size_bytes=len(content),
        sha256=content_sha256,
        structured=parsed,
        immutable_fingerprint=fingerprint,
        active_since=active_since,
    )
    session.add(doc)
    await session.flush()
    await session.commit()
    return doc


async def activate_master(
    session: AsyncSession,
    user_id: uuid.UUID,
    document_id: uuid.UUID,
) -> Document:
    """Swap active master resume in a single transaction (R8)."""
    stmt = select(Document).where(Document.id == document_id, Document.user_id == user_id)
    result = await session.execute(stmt)
    target = result.scalar_one_or_none()
    if not target:
        raise HTTPException(status_code=404, detail="Document not found")

    if target.kind != "master_resume" or target.archived_at is not None:
        raise HTTPException(
            status_code=422,
            detail="Only non-archived master resumes can be activated",
        )

    # Deactivate existing active master in the same transaction
    await session.execute(
        update(Document)
        .where(Document.user_id == user_id, Document.active_since.is_not(None))
        .values(active_since=None)
    )
    target.active_since = datetime.now(timezone.utc)
    await session.flush()
    await session.commit()
    return target


async def list_documents(
    session: AsyncSession,
    user_id: uuid.UUID,
    kind: Optional[str] = None,
) -> List[Document]:
    """List documents belonging to the user."""
    stmt = select(Document).where(Document.user_id == user_id)
    if kind:
        stmt = stmt.where(Document.kind == kind)
    stmt = stmt.order_by(Document.created_at.desc())
    result = await session.execute(stmt)
    return list(result.scalars().all())


async def get_document(
    session: AsyncSession,
    user_id: uuid.UUID,
    document_id: uuid.UUID,
) -> Optional[Document]:
    """Get a single document belonging to user."""
    stmt = select(Document).where(Document.id == document_id, Document.user_id == user_id)
    result = await session.execute(stmt)
    return result.scalar_one_or_none()


async def delete_document(
    session: AsyncSession,
    user_id: uuid.UUID,
    document_id: uuid.UUID,
) -> bool:
    """Delete a document if unlocked and unreferenced (R8)."""
    stmt = select(Document).where(Document.id == document_id, Document.user_id == user_id)
    result = await session.execute(stmt)
    doc = result.scalar_one_or_none()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found")

    if doc.locked_at is not None:
        raise HTTPException(
            status_code=409,
            detail="Locked documents cannot be deleted while referenced",
        )

    # Check if tailored resumes reference this document as parent
    ref_stmt = select(Document.id).where(
        Document.parent_id == document_id,
        Document.user_id == user_id,
    )
    ref_res = await session.execute(ref_stmt)
    if ref_res.scalars().first():
        raise HTTPException(
            status_code=409,
            detail="Document is referenced by tailored resumes and cannot be deleted",
        )

    await session.delete(doc)
    await session.flush()
    await session.commit()
    return True


def document_to_dict(doc: Document) -> Dict[str, Any]:
    """Serialize Document instance for API responses."""
    return {
        "id": str(doc.id),
        "user_id": str(doc.user_id),
        "kind": doc.kind,
        "label": doc.label,
        "parent_id": str(doc.parent_id) if doc.parent_id else None,
        "mime": doc.mime,
        "filename": doc.filename,
        "size_bytes": doc.size_bytes,
        "sha256": doc.sha256,
        "structured": doc.structured,
        "immutable_fingerprint": doc.immutable_fingerprint,
        "rewrite_level": doc.rewrite_level,
        "active_since": doc.active_since.isoformat() if doc.active_since else None,
        "archived_at": doc.archived_at.isoformat() if doc.archived_at else None,
        "locked_at": doc.locked_at.isoformat() if doc.locked_at else None,
        "created_at": doc.created_at.isoformat() if doc.created_at else None,
    }
