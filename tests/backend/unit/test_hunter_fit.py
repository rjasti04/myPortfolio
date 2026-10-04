"""Tests for Hunter Fit Scoring Service (R18)."""
from server.services.hunter.fit import (
    calculate_fit,
    score_seniority_and_location,
    score_skills,
    score_title,
)


def test_score_title_exact():
    score, reasons = score_title("Senior Software Engineer", "Senior Software Engineer")
    assert score == 40
    assert any("Exact" in r for r in reasons)


def test_score_title_partial():
    score, reasons = score_title("Senior Software Engineer", "Staff Software Engineer")
    assert score >= 24
    assert score <= 40


def test_score_title_domain_related():
    score, reasons = score_title("Full Stack Developer", "Backend Software Engineer")
    assert score >= 15


def test_score_title_unrelated():
    score, reasons = score_title("Software Engineer", "Executive Pastry Chef")
    assert score <= 10


def test_score_skills_match():
    skills = [
        {"name": "Python"},
        {"name": "FastAPI"},
        {"name": "PostgreSQL"},
        {"name": "Docker"},
        {"name": "AWS"},
    ]
    jd = "We are seeking a Python engineer skilled in FastAPI and PostgreSQL with AWS deployment experience."
    score, matched, unmatched, reasons = score_skills(skills, jd)
    assert score >= 25
    assert "Python" in matched
    assert "FastAPI" in matched
    assert "PostgreSQL" in matched
    assert "AWS" in matched
    assert "Docker" in unmatched


def test_score_seniority_and_location():
    # Senior vs Senior, remote
    score, reasons = score_seniority_and_location(
        candidate_title="Senior Engineer",
        posting_title="Senior Engineer",
        workplace_type="remote",
        posting_locations=[],
        candidate_regions=["US"],
    )
    assert score == 20  # 10 sen + 10 loc

    # Junior role for Lead, non-matching on-site
    score_mismatch, _ = score_seniority_and_location(
        candidate_title="Lead Architect",
        posting_title="Junior Associate",
        workplace_type="on_site",
        posting_locations=["Tokyo, Japan"],
        candidate_regions=["US"],
    )
    assert score_mismatch < 10


def test_overall_calculate_fit():
    candidate_skills = [
        {"name": "Python"},
        {"name": "FastAPI"},
        {"name": "SQLAlchemy"},
        {"name": "PostgreSQL"},
        {"name": "Docker"},
        {"name": "AWS"},
    ]
    jd_text = """
    Senior Python Developer
    We are hiring a Senior Python Developer to join our team.
    Requirements:
    - 5+ years of Python
    - FastAPI and SQLAlchemy experience
    - Strong database skills with PostgreSQL
    - Cloud infrastructure with AWS and Docker
    """
    total, detail = calculate_fit(
        candidate_title="Senior Python Developer",
        skills_inventory=candidate_skills,
        candidate_regions=["US"],
        posting_title="Senior Python Developer",
        jd_text=jd_text,
        workplace_type="remote",
        posting_locations=["Remote, US"],
    )
    assert total >= 85
    assert detail["title_score"] == 40
    assert detail["skills_score"] == 40
    assert detail["seniority_location_score"] == 20
    assert len(detail["matched_skills"]) >= 5
    assert len(detail["reasons"]) > 0
