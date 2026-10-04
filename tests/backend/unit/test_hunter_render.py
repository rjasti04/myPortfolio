"""Tests for Hunter Resume DOCX rendering (R13)."""
import io
import docx
from server.services.hunter.render import render_resume_docx


def test_render_resume_single_column_reading_order():
    structured_resume = {
        "name": "Jane Doe",
        "contact": {
            "email": "jane@example.com",
            "phone": "+1 555-0100",
            "location": "New York, NY",
        },
        "summary": "Experienced Software Engineer with a focus on distributed systems.",
        "work_experience": [
            {
                "id": "exp_1",
                "title": "Senior Engineer",
                "employer": "Tech Corp",
                "dates": "2021 - Present",
                "bullets": [
                    {"id": "exp_1_b_1", "text": "Architected low-latency microservices handling 10k rps."},
                    {"id": "exp_1_b_2", "text": "Mentored 5 junior and mid-level developers."},
                ],
            },
            {
                "id": "exp_2",
                "title": "Software Developer",
                "employer": "Startup Labs",
                "dates": "2018 - 2021",
                "bullets": [
                    {"id": "exp_2_b_1", "text": "Built real-time web applications with FastAPI and PostgreSQL."},
                ],
            },
        ],
        "education": [
            {
                "id": "edu_1",
                "degree": "B.S. in Computer Science",
                "institution": "Columbia University",
                "dates": "2014 - 2018",
            }
        ],
        "skills": ["Python", "FastAPI", "PostgreSQL", "Docker", "AWS"],
    }

    docx_bytes = render_resume_docx(structured_resume)
    assert docx_bytes.startswith(b"PK\x03\x04")

    # Read back with python-docx and verify sequential reading order
    doc = docx.Document(io.BytesIO(docx_bytes))
    paragraphs_text = [p.text.strip() for p in doc.paragraphs if p.text.strip()]

    # Verify key sections in sequential reading order
    assert paragraphs_text[0] == "Jane Doe"
    assert "jane@example.com" in paragraphs_text[1]
    assert "Professional Summary" in paragraphs_text[2]
    assert "Experienced Software Engineer" in paragraphs_text[3]
    assert "Work Experience" in paragraphs_text[4]
    assert "Senior Engineer - Tech Corp" in paragraphs_text[5]
    assert "Architected low-latency" in paragraphs_text[6]
    assert "Mentored 5 junior" in paragraphs_text[7]
    assert "Software Developer - Startup Labs" in paragraphs_text[8]
    assert "Built real-time web" in paragraphs_text[9]
    assert "Education" in paragraphs_text[10]
    assert "B.S. in Computer Science, Columbia University" in paragraphs_text[11]
    assert "Skills" in paragraphs_text[12]
    assert "Python, FastAPI, PostgreSQL" in paragraphs_text[13]
