"""R13: a tailored resume renders as single-column DOCX; locked rows stay put.

2026-10-27 follow-ups: the vendored DejaVu font (R1), Unicode PDF text (R2)
read back through the ToUnicode CMap (R3), Skills after the Summary (R4), and
honest metadata (R5).
"""

import ast
import copy
import hashlib
import io
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path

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
        "Skills",
        "Python, Kafka, PostgreSQL, AWS",
        "Experience",
        "Senior Software Engineer - Acme Payments",
        *[bullet.text for bullet in resume.experience[0].bullets],
        "Software Engineer - Initech",
        "Education",
        "Certifications",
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


def test_render_docx_has_honest_metadata_and_target_title(resume):
    # R5: the name, the PDF's title, the render time and revision 1 - nothing invented.
    resume.target_title = "Staff Backend Engineer"
    content = render.render_docx(resume)
    doc = Document(io.BytesIO(content))
    props = doc.core_properties
    assert props.author == "Ada Example"
    assert props.last_modified_by == "Ada Example"
    assert props.title == "Ada Example - Resume"
    assert props.revision == 1
    assert props.created == props.modified
    created = props.created if props.created.tzinfo else props.created.replace(tzinfo=timezone.utc)
    assert abs((datetime.now(timezone.utc) - created).total_seconds()) < 300
    assert all("Microsoft" not in value for value in (props.author, props.last_modified_by, props.title))
    paragraphs = [p.text for p in doc.paragraphs if p.text.strip()]
    assert "Staff Backend Engineer" in paragraphs
    assert paragraphs.index("Ada Example") < paragraphs.index("Staff Backend Engineer") < paragraphs.index("Summary")


def test_render_pdf_generates_valid_ats_pdf(resume):
    resume.target_title = "Staff Backend Engineer"
    content = render.render_pdf(resume)
    assert content.startswith(b"%PDF-")
    assert len(content) > 1000



# DejaVu 2.37, recorded in the spec's delivery plan when the files were vendored.
FONT_SHA256 = {
    "DejaVuSans.ttf": "7da195a74c55bef988d0d48f9508bd5d849425c1770dba5d7bfc6ce9ed848954",
    "DejaVuSans-Bold.ttf": "e6476c1b80502924294eed40894c5b18e06c181444ca953e5334262df9c27724",
}


def test_the_vendored_fonts_match_their_pins():
    # R1: the binaries are the reviewed release, and the licence ships beside them.
    for name, digest in FONT_SHA256.items():
        assert hashlib.sha256((render.FONT_DIR / name).read_bytes()).hexdigest() == digest, name
    assert (render.FONT_DIR / "LICENSE").is_file()


def test_the_pdf_round_trips_unicode(resume):
    # R2 + R3: set in DejaVu, read back through the ToUnicode CMap - no "?".
    resume.contact.name = "Zoë Łukasz Ωmega"
    resume.summary[0].text = "Cut p99 → 40 ms (≥ 2× faster)"
    resume.experience[0].bullets[0].text = "Cut p99 → 40 ms (≥ 2× faster)"
    lines = render.extract_text(render.render_pdf(resume))
    assert lines[0] == "Zoë Łukasz Ωmega"
    assert "Cut p99 → 40 ms (≥ 2× faster)" in lines
    assert "-  Cut p99 → 40 ms (≥ 2× faster)" in lines
    assert not any("?" in line for line in lines), lines


def test_a_glyph_the_font_lacks_does_not_raise(resume):
    # R2: DejaVu has no CJK; the glyph is drawn blank rather than crashing the render.
    resume.experience[0].bullets[0].text = "Built a 数据 pipeline"
    content = render.render_pdf(resume)
    assert content.startswith(b"%PDF-")
    assert any(line.startswith("-  Built a") for line in render.extract_text(content))


def test_a_missing_font_file_names_its_path(resume, monkeypatch, tmp_path):
    missing = tmp_path / "DejaVuSans.ttf"
    monkeypatch.setitem(render.FONT_FILES, "", missing)
    with pytest.raises(RuntimeError, match=str(missing)):
        render.render_pdf(resume)


def test_the_pdf_text_reads_back_in_reading_order(resume):
    lines = render.extract_text(render.render_pdf(resume))
    expected_order = [
        "Ada Example",
        "Summary",
        "Skills",
        "Python, Kafka, PostgreSQL, AWS",
        "Experience",
        "Senior Software Engineer - Acme Payments",
        "Education",
        "Certifications",
    ]
    positions = [lines.index(text) for text in expected_order]
    assert positions == sorted(positions), lines


@pytest.mark.parametrize("fmt", ["pdf", "docx"])
def test_skills_follow_the_summary(resume, fmt):
    # R4: Skills sit after the Summary text and before Experience, in both formats.
    renderer = render.render_pdf if fmt == "pdf" else render.render_docx
    lines = render.extract_text(renderer(resume))
    summary_text = lines.index(resume.summary[0].text)
    assert summary_text < lines.index("Skills") < lines.index("Experience"), lines


@pytest.mark.parametrize("fmt", ["pdf", "docx"])
def test_with_no_summary_skills_follow_the_contact_block(resume, fmt):
    resume.summary = []
    renderer = render.render_pdf if fmt == "pdf" else render.render_docx
    lines = render.extract_text(renderer(resume))
    contact_line = next(index for index, line in enumerate(lines) if "ada@example.com" in line)
    assert lines.index("Skills") == contact_line + 1, lines
    assert lines.index("Skills") < lines.index("Experience")


@pytest.mark.parametrize("fmt", ["pdf", "docx"])
def test_translated_headings_still_apply(resume, fmt):
    labels = {"Summary": "Resumen", "Skills": "Habilidades", "Experience": "Experiencia"}
    renderer = render.render_pdf if fmt == "pdf" else render.render_docx
    lines = render.extract_text(renderer(resume, labels))
    assert lines.index("Resumen") < lines.index("Habilidades") < lines.index("Experiencia"), lines
    assert "Skills" not in lines


def test_the_pdf_metadata_is_honest(resume):
    # R5: no claimed creator, the name as author, "<name> - Resume" as title.
    content = render.render_pdf(resume)
    assert b"Microsoft" not in content
    assert b"/Title (Ada Example - Resume)" in content
    assert b"/Author (Ada Example)" in content
    stamp = datetime.now(timezone.utc).strftime("D:%Y%m%d").encode()
    assert b"/CreationDate (" + stamp in content


def test_render_carries_no_fake_provenance():
    # R5: no randomised history, no claimed creator, and nothing written to fool a detector.
    source = Path(render.__file__).read_text()
    assert "import random" not in source and "_human_timestamps" not in source
    assert "set_creator" not in source
    tree = ast.parse(source)
    nodes = [tree, *(n for n in ast.walk(tree) if isinstance(n, (ast.FunctionDef, ast.ClassDef)))]
    docstrings = " ".join(ast.get_docstring(node) or "" for node in nodes)
    assert not re.search(r"\b(evade|evading|bots?)\b", docstrings, re.IGNORECASE)


def test_a_huge_cmap_range_is_skipped_not_expanded():
    cmap = b"beginbfrange\n<00000000> <FFFFFFFF> <0041>\n<0001> <0003> <0041>\nendbfrange"
    mapping = render._parse_cmap(cmap)
    assert mapping == {1: "A", 2: "B", 3: "C"}


def test_a_stream_that_inflates_past_the_cap_is_dropped():
    import zlib

    bomb = zlib.compress(b"\0" * (render.MAX_STREAM_BYTES + 1))
    small = zlib.compress(b"BT ET")
    pdf = (
        b"1 0 obj\n<< /Length %d /Filter /FlateDecode >>\nstream\n" % len(bomb) + bomb + b"\nendstream\nendobj\n"
        + b"2 0 obj\n<< /Length %d /Filter /FlateDecode >>\nstream\n" % len(small) + small + b"\nendstream\nendobj\n"
    )
    objects = render._pdf_objects(pdf)
    assert objects[1][1] == b"" and objects[2][1] == b"BT ET"
