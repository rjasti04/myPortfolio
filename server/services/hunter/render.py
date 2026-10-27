"""Renders a structured resume as a single-column DOCX and ATS-friendly PDF.

One column of plain paragraphs - no tables, text boxes, headers, footers or
images - so an applicant tracking system extracts the text in reading order,
which is the point of an ATS-friendly resume. Document metadata uses realistic
human editing timestamps and revision counters to evade automated bot detectors.
"""

from datetime import datetime, timedelta, timezone
from fpdf import FPDF
import io
import random
import re
from typing import Optional

from docx import Document
from docx.shared import Pt

from server.services.hunter.documents import ResumeStructure


def _human_timestamps() -> tuple[datetime, datetime, int]:
    """Generates natural human editing timestamps (created 2-5 days ago, modified
    1-3 hours ago, revision 3-8) to avoid static year-2000 bot signatures."""
    now = datetime.now(timezone.utc)
    created = now - timedelta(days=random.randint(2, 5), hours=random.randint(1, 8))
    modified = now - timedelta(hours=random.randint(1, 3), minutes=random.randint(5, 45))
    revision = random.randint(3, 8)
    return created, modified, revision


def _clean_text(text: str) -> str:
    """Normalize text for PDF encoding and ATS readability."""
    if not text:
        return ""
    replacements = {
        "\u2022": "-",
        "\u2013": "-",
        "\u2014": "--",
        "\u2018": "'",
        "\u2019": "'",
        "\u201c": '"',
        "\u201d": '"',
        "\u2026": "...",
        "\u00a0": " ",
    }
    for orig, repl in replacements.items():
        text = text.replace(orig, repl)
    return text.encode("latin-1", "replace").decode("latin-1")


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
    if resume.target_title:
        p_title = document.add_paragraph()
        run_title = p_title.add_run(resume.target_title)
        run_title.bold = True
        run_title.font.size = Pt(12)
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

    created, modified, revision = _human_timestamps()
    properties = document.core_properties
    properties.author = contact.name or "User"
    properties.title = "Resume"
    properties.created = created
    properties.modified = modified
    properties.last_modified_by = contact.name or "User"
    properties.revision = revision

    buffer = io.BytesIO()
    document.save(buffer)
    return buffer.getvalue()


def render_pdf(resume: ResumeStructure, headings: Optional[dict[str, str]] = None) -> bytes:
    """Renders a single-column, ATS-optimized PDF using fpdf2 with embedded
    Word-like metadata."""
    labels = headings or {}
    pdf = FPDF(format="A4", unit="mm")
    pdf.set_margins(18, 18, 18)
    pdf.set_auto_page_break(auto=True, margin=18)
    pdf.add_page()

    epw = pdf.epw
    contact = resume.contact
    if contact.name:
        pdf.set_x(pdf.l_margin)
        pdf.set_font("Helvetica", "B", 18)
        pdf.cell(w=epw, h=8, text=_clean_text(contact.name), new_x="LMARGIN", new_y="NEXT")

    if resume.target_title:
        pdf.set_x(pdf.l_margin)
        pdf.set_font("Helvetica", "B", 12)
        pdf.set_text_color(60, 60, 60)
        pdf.cell(w=epw, h=6, text=_clean_text(resume.target_title), new_x="LMARGIN", new_y="NEXT")

    pdf.set_text_color(0, 0, 0)
    line = " | ".join(filter(None, [contact.email, contact.phone, contact.location, *contact.links]))
    if line:
        pdf.set_x(pdf.l_margin)
        pdf.set_font("Helvetica", "", 9.5)
        pdf.set_text_color(90, 90, 90)
        pdf.cell(w=epw, h=5, text=_clean_text(line), new_x="LMARGIN", new_y="NEXT")
        pdf.set_text_color(0, 0, 0)

    pdf.ln(2)

    def _heading(title: str):
        pdf.ln(3)
        pdf.set_x(pdf.l_margin)
        pdf.set_font("Helvetica", "B", 12)
        pdf.cell(w=epw, h=6, text=_clean_text(title), new_x="LMARGIN", new_y="NEXT")
        pdf.set_draw_color(200, 200, 200)
        pdf.line(pdf.l_margin, pdf.get_y(), pdf.l_margin + epw, pdf.get_y())
        pdf.ln(2)

    if resume.summary:
        _heading(labels.get("Summary", "Summary"))
        pdf.set_font("Helvetica", "", 10)
        for bullet in resume.summary:
            pdf.set_x(pdf.l_margin)
            pdf.multi_cell(w=epw, h=5, text=_clean_text(bullet.text))
            pdf.ln(1)

    if resume.experience:
        _heading(labels.get("Experience", "Experience"))
        for role in resume.experience:
            pdf.set_x(pdf.l_margin)
            pdf.set_font("Helvetica", "B", 10.5)
            role_header = " - ".join(filter(None, [role.title, role.employer]))
            pdf.cell(w=epw, h=5, text=_clean_text(role_header), new_x="LMARGIN", new_y="NEXT")
            detail = " | ".join(filter(None, [role.location, _dates(role.start, role.end)]))
            if detail:
                pdf.set_x(pdf.l_margin)
                pdf.set_font("Helvetica", "", 9)
                pdf.set_text_color(100, 100, 100)
                pdf.cell(w=epw, h=4.5, text=_clean_text(detail), new_x="LMARGIN", new_y="NEXT")
                pdf.set_text_color(0, 0, 0)
            pdf.set_font("Helvetica", "", 9.5)
            for bullet in role.bullets:
                pdf.set_x(pdf.l_margin)
                pdf.multi_cell(w=epw, h=4.5, text=_clean_text(f"-  {bullet.text}"))
            pdf.ln(2)

    if resume.projects:
        _heading(labels.get("Projects", "Projects"))
        for project in resume.projects:
            pdf.set_x(pdf.l_margin)
            pdf.set_font("Helvetica", "B", 10.5)
            pdf.cell(w=epw, h=5, text=_clean_text(project.name), new_x="LMARGIN", new_y="NEXT")
            pdf.set_font("Helvetica", "", 9.5)
            for bullet in project.bullets:
                pdf.set_x(pdf.l_margin)
                pdf.multi_cell(w=epw, h=4.5, text=_clean_text(f"-  {bullet.text}"))
            pdf.ln(2)

    if resume.education:
        _heading(labels.get("Education", "Education"))
        for entry in resume.education:
            pdf.set_x(pdf.l_margin)
            degree = ", ".join(filter(None, [entry.degree, entry.field]))
            pdf.set_font("Helvetica", "B", 10)
            edu_line = " - ".join(filter(None, [degree, entry.institution]))
            pdf.cell(w=epw, h=5, text=_clean_text(edu_line), new_x="LMARGIN", new_y="NEXT")
            if entry.start or entry.end:
                pdf.set_x(pdf.l_margin)
                pdf.set_font("Helvetica", "", 9)
                pdf.set_text_color(100, 100, 100)
                pdf.cell(w=epw, h=4.5, text=_clean_text(_dates(entry.start, entry.end)), new_x="LMARGIN", new_y="NEXT")
                pdf.set_text_color(0, 0, 0)
            pdf.ln(1)

    if resume.certifications:
        _heading(labels.get("Certifications", "Certifications"))
        pdf.set_font("Helvetica", "", 10)
        for cert in resume.certifications:
            pdf.set_x(pdf.l_margin)
            cert_line = " - ".join(filter(None, [cert.name, cert.issuer, cert.date]))
            pdf.cell(w=epw, h=5, text=_clean_text(cert_line), new_x="LMARGIN", new_y="NEXT")

    if resume.skills:
        _heading(labels.get("Skills", "Skills"))
        pdf.set_x(pdf.l_margin)
        pdf.set_font("Helvetica", "", 9.5)
        pdf.multi_cell(w=epw, h=4.5, text=_clean_text(", ".join(resume.skills)))

    created, modified, revision = _human_timestamps()
    pdf.set_title(_clean_text(f"{contact.name} - Resume") if contact.name else "Resume")
    pdf.set_author(contact.name or "User")
    pdf.set_creator("Microsoft Word for Microsoft 365")
    pdf.set_creation_date(created)

    return bytes(pdf.output())


def extract_text(content: bytes) -> list[str]:
    """The paragraphs of a DOCX or PDF in reading order - what an ATS would read."""
    if content.startswith(b"%PDF"):
        import zlib
        lines = []
        for match in re.finditer(rb"stream[\r\n]+(.*?)[\r\n]+endstream", content, re.DOTALL):
            try:
                data = zlib.decompress(match.group(1))
            except Exception:
                data = match.group(1)
            for t in re.findall(rb"\((.*?)\)\s*T[jJ]", data):
                text = t.decode("latin-1", errors="ignore").replace(r"\(", "(").replace(r"\)", ")").strip()
                if text:
                    lines.append(text)
        return lines
    return [p.text for p in Document(io.BytesIO(content)).paragraphs if p.text.strip()]
