"""R13: a tailored resume renders as single-column DOCX; locked rows stay put."""

import copy
import io
import uuid

import pytest
from docx import Document
from docx.oxml.ns import qn

from server.models.hunter.document import HunterDocument, LockedDocumentError
from server.services.hunter import render
from server.services.hunter.documents import ResumeStructure, assign_ids
from tests.backend.hunter_helpers import SAMPLE_RESUME, db_session, make_account


@pytest.fixture
def resume():
    return assign_ids(ResumeStructure(**copy.deepcopy(SAMPLE_RESUME)))


def test_the_docx_reads_back_in_reading_order(resume):
    content = render.render_docx(resume)
    paragraphs = render.extract_text(content)
    expected_order = [
        "Ada Example",
        "Summary",
        resume.summary[0].text,
        "Experience",
        "Senior Software Engineer - Acme Payments",
        *[bullet.text for bullet in resume.experience[0].bullets],
        "Software Engineer - Initech",
        "Education",
        "Certifications",
        "Skills",
        "Python, Kafka, PostgreSQL, AWS",
    ]
    positions = [paragraphs.index(text) for text in expected_order]
    assert positions == sorted(positions), paragraphs


def test_the_docx_is_a_single_column_of_paragraphs(resume):
    document = Document(io.BytesIO(render.render_docx(resume)))
    assert document.tables == []
    assert len(document.sections) == 1
    section = document.sections[0]
    columns = section._sectPr.find(qn("w:cols"))
    assert columns is None or columns.get(qn("w:num")) in (None, "1")
    assert all(not paragraph.text for paragraph in section.header.paragraphs)
    assert all(not paragraph.text for paragraph in section.footer.paragraphs)
    # No text boxes or drawings an ATS could skip.
    body = document.element.body.xml
    assert "w:txbxContent" not in body and "w:drawing" not in body


@pytest.mark.asyncio
async def test_a_locked_document_is_never_updated(async_client, resume):
    account = await make_account(async_client, "render-locked")
    content = render.render_docx(resume)
    async with db_session() as db:
        master = HunterDocument(
            id=uuid.uuid4(), user_id=account.user_id, kind="master_resume", mime="application/pdf",
            filename="m.pdf", content=b"%PDF-1.4", size_bytes=8, sha256="a" * 64,
        )
        db.add(master)
        await db.flush()
        tailored = HunterDocument(
            id=uuid.uuid4(), user_id=account.user_id, kind="tailored_resume", parent_id=master.id,
            mime="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            filename="t.docx", content=content, size_bytes=len(content), sha256="b" * 64, rewrite_level=1,
        )
        db.add(tailored)
        await db.commit()
        # Locking is the one update allowed.
        tailored.locked_at = master.created_at or tailored.created_at
        await db.commit()
        tailored.label = "edited after the fact"
        with pytest.raises(LockedDocumentError):
            await db.commit()
        await db.rollback()


def test_render_docx_has_natural_metadata_and_target_title(resume):
    resume.target_title = "Staff Backend Engineer"
    content = render.render_docx(resume)
    doc = Document(io.BytesIO(content))
    props = doc.core_properties
    assert props.author == "Ada Example"
    assert props.last_modified_by == "Ada Example"
    assert props.revision >= 3
    assert props.created.year >= 2026
    assert props.modified.year >= 2026
    paragraphs = [p.text for p in doc.paragraphs if p.text.strip()]
    assert "Staff Backend Engineer" in paragraphs
    assert paragraphs.index("Ada Example") < paragraphs.index("Staff Backend Engineer") < paragraphs.index("Summary")


def test_render_pdf_generates_valid_ats_pdf(resume):
    resume.target_title = "Staff Backend Engineer"
    content = render.render_pdf(resume)
    assert content.startswith(b"%PDF-")
    assert len(content) > 1000

