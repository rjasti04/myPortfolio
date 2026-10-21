"""Renders a structured resume as a single-column DOCX (R13).

One column of plain paragraphs - no tables, text boxes, headers, footers or
images - so an applicant tracking system extracts the text in reading order,
which is the point of an ATS-friendly resume. The document's own timestamps
are pinned, so they say nothing about when it was made; the sha256 recorded
for it is of the bytes actually stored.
"""

import io
from datetime import datetime, timezone
from typing import Optional

from docx import Document
from docx.shared import Pt

from server.services.hunter.documents import ResumeStructure

_FIXED_TIME = datetime(2000, 1, 1, tzinfo=timezone.utc)


def _dates(start, end) -> str:
    return " - ".join(part for part in (start, end) if part)


def render_docx(resume: ResumeStructure, headings: Optional[dict[str, str]] = None) -> bytes:
    """`headings` maps an English section heading to the one to print - a
    translated resume's (R119); any heading it omits stays English."""
    labels = headings or {}
    document = Document()
    normal = document.styles["Normal"]
    normal.font.name = "Calibri"
    normal.font.size = Pt(11)

    contact = resume.contact
    if contact.name:
        document.add_heading(contact.name, level=0)
    line = " | ".join(filter(None, [contact.email, contact.phone, contact.location, *contact.links]))
    if line:
        document.add_paragraph(line)

    if resume.summary:
        document.add_heading(labels.get("Summary", "Summary"), level=1)
        for bullet in resume.summary:
            document.add_paragraph(bullet.text)

    if resume.experience:
        document.add_heading(labels.get("Experience", "Experience"), level=1)
        for role in resume.experience:
            heading = document.add_paragraph()
            heading.add_run(" - ".join(filter(None, [role.title, role.employer]))).bold = True
            detail = " | ".join(filter(None, [role.location, _dates(role.start, role.end)]))
            if detail:
                document.add_paragraph(detail)
            for bullet in role.bullets:
                document.add_paragraph(bullet.text, style="List Bullet")

    if resume.projects:
        document.add_heading(labels.get("Projects", "Projects"), level=1)
        for project in resume.projects:
            document.add_paragraph().add_run(project.name).bold = True
            for bullet in project.bullets:
                document.add_paragraph(bullet.text, style="List Bullet")

    if resume.education:
        document.add_heading(labels.get("Education", "Education"), level=1)
        for entry in resume.education:
            degree = ", ".join(filter(None, [entry.degree, entry.field]))
            document.add_paragraph(" - ".join(filter(None, [degree, entry.institution])))
            if entry.start or entry.end:
                document.add_paragraph(_dates(entry.start, entry.end))

    if resume.certifications:
        document.add_heading(labels.get("Certifications", "Certifications"), level=1)
        for cert in resume.certifications:
            document.add_paragraph(" - ".join(filter(None, [cert.name, cert.issuer, cert.date])))

    if resume.skills:
        document.add_heading(labels.get("Skills", "Skills"), level=1)
        document.add_paragraph(", ".join(resume.skills))

    properties = document.core_properties
    properties.author = contact.name or ""
    properties.title = "Resume"
    properties.created = _FIXED_TIME
    properties.modified = _FIXED_TIME
    properties.last_modified_by = ""
    properties.revision = 1

    buffer = io.BytesIO()
    document.save(buffer)
    return buffer.getvalue()


def extract_text(content: bytes) -> list[str]:
    """The paragraphs of a DOCX in reading order - what an ATS would read."""
    return [p.text for p in Document(io.BytesIO(content)).paragraphs if p.text.strip()]
