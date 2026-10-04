"""Hunter Resume DOCX Renderer (R13).

Renders a tailored resume as a clean, single-column DOCX whose text
extracts sequentially in reading order.
"""
import io
from typing import Any, Dict
import docx
from docx.shared import Inches, Pt, RGBColor


def render_resume_docx(structured: Dict[str, Any]) -> bytes:
    """Render structured resume JSON to a single-column DOCX in reading order (R13)."""
    doc = docx.Document()

    # 0.75 inch margins for standard single-column resume
    for section in doc.sections:
        section.top_margin = Inches(0.75)
        section.bottom_margin = Inches(0.75)
        section.left_margin = Inches(0.75)
        section.right_margin = Inches(0.75)

    # Name / Header
    name = structured.get("name") or "Candidate"
    title_p = doc.add_paragraph()
    title_run = title_p.add_run(name)
    title_run.font.size = Pt(20)
    title_run.font.bold = True
    title_run.font.color.rgb = RGBColor(0x11, 0x18, 0x27)
    title_p.paragraph_format.space_after = Pt(4)

    # Contact line
    contact = structured.get("contact", {})
    contact_parts = []
    if contact.get("email"):
        contact_parts.append(contact["email"])
    if contact.get("phone"):
        contact_parts.append(contact["phone"])
    if contact.get("location"):
        contact_parts.append(contact["location"])
    for link_val in contact.get("links", []):
        contact_parts.append(str(link_val))

    if contact_parts:
        contact_p = doc.add_paragraph(" | ".join(contact_parts))
        contact_p.paragraph_format.space_after = Pt(12)

    # Summary
    summary = structured.get("summary")
    if summary:
        h_sum = doc.add_heading(level=2)
        h_sum_run = h_sum.add_run("Professional Summary")
        h_sum_run.font.size = Pt(13)
        h_sum_run.font.bold = True
        h_sum.paragraph_format.space_after = Pt(4)

        sum_p = doc.add_paragraph(summary)
        sum_p.paragraph_format.space_after = Pt(12)

    # Experience
    work_exp = structured.get("work_experience", [])
    if work_exp:
        h_exp = doc.add_heading(level=2)
        h_exp_run = h_exp.add_run("Work Experience")
        h_exp_run.font.size = Pt(13)
        h_exp_run.font.bold = True
        h_exp.paragraph_format.space_after = Pt(4)

        for job in work_exp:
            job_p = doc.add_paragraph()
            title = job.get("title", "")
            employer = job.get("employer", "")
            dates = job.get("dates") or f"{job.get('start_date', '')} - {job.get('end_date', '')}"

            run_title = job_p.add_run(f"{title} - {employer}")
            run_title.bold = True
            if dates and dates.strip(" -"):
                run_dates = job_p.add_run(f" ({dates.strip()})")
                run_dates.italic = True
            job_p.paragraph_format.space_after = Pt(2)

            bullets = job.get("bullets", [])
            for b in bullets:
                b_text = b.get("text", "") if isinstance(b, dict) else str(b)
                if b_text:
                    bp = doc.add_paragraph(b_text, style="List Bullet")
                    bp.paragraph_format.space_after = Pt(2)

        doc.add_paragraph().paragraph_format.space_after = Pt(8)

    # Education
    education = structured.get("education", [])
    if education:
        h_edu = doc.add_heading(level=2)
        h_edu_run = h_edu.add_run("Education")
        h_edu_run.font.size = Pt(13)
        h_edu_run.font.bold = True
        h_edu.paragraph_format.space_after = Pt(4)

        for edu in education:
            edu_p = doc.add_paragraph()
            deg = edu.get("degree", "")
            inst = edu.get("institution", "")
            dates = edu.get("dates", "")
            edu_run = edu_p.add_run(f"{deg}, {inst}")
            edu_run.bold = True
            if dates:
                d_run = edu_p.add_run(f" ({dates})")
                d_run.italic = True
            edu_p.paragraph_format.space_after = Pt(2)

        doc.add_paragraph().paragraph_format.space_after = Pt(8)

    # Certifications
    certifications = structured.get("certifications", [])
    if certifications:
        h_cert = doc.add_heading(level=2)
        h_cert_run = h_cert.add_run("Certifications")
        h_cert_run.font.size = Pt(13)
        h_cert_run.font.bold = True
        h_cert.paragraph_format.space_after = Pt(4)

        for cert in certifications:
            cert_name = cert.get("name") if isinstance(cert, dict) else str(cert)
            cert_date = cert.get("date") if isinstance(cert, dict) else None
            cp = doc.add_paragraph(style="List Bullet")
            cp.add_run(cert_name)
            if cert_date:
                c_date = cp.add_run(f" ({cert_date})")
                c_date.italic = True

            cp.paragraph_format.space_after = Pt(2)

        doc.add_paragraph().paragraph_format.space_after = Pt(8)

    # Skills
    skills = structured.get("skills", [])
    if skills:
        h_sk = doc.add_heading(level=2)
        h_sk_run = h_sk.add_run("Skills")
        h_sk_run.font.size = Pt(13)
        h_sk_run.font.bold = True
        h_sk.paragraph_format.space_after = Pt(4)

        skill_text = ", ".join(str(s) for s in skills)
        sk_p = doc.add_paragraph(skill_text)
        sk_p.paragraph_format.space_after = Pt(8)

    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()
