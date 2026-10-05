"""R18: the deterministic fit score - title 40, skills 40, seniority and
location 20 - and the reasons stored with it."""

from server.services.hunter import fit

JD = "We use Python, Kafka and PostgreSQL on AWS. Kubernetes is a plus."
CRITERIA = [{"roles": ["Senior Backend Engineer"], "workplace_types": ["remote"], "seniority": ["senior"]}]


def _score(**overrides):
    values = {
        "title": "Senior Backend Engineer",
        "jd_text": JD,
        "locations": ["Remote - US"],
        "workplace_type": "remote",
        "criteria": CRITERIA,
        "skills": ["Python", "Kafka", "PostgreSQL", "AWS", "Kubernetes"],
        "current_title": "Software Engineer",
    }
    values.update(overrides)
    return fit.score(**values)


def test_a_perfect_match_scores_100_with_reasons():
    value, detail = _score()
    assert value == 100
    assert set(detail) == {"title", "skills", "seniority", "location"}
    assert detail["title"]["max"] == 40 and detail["skills"]["max"] == 40
    assert detail["seniority"]["max"] + detail["location"]["max"] == 20
    assert detail["skills"]["missing"] == []


def test_missing_skills_are_named_and_cost_points():
    value, detail = _score(skills=["Python"])
    assert value < 100
    assert "python" in detail["skills"]["matched"]
    assert {"kafka", "postgresql"} <= set(detail["skills"]["missing"])
    assert detail["skills"]["points"] < 40


def test_an_unrelated_title_scores_nothing_for_title():
    value, detail = _score(title="Registered Nurse")
    assert detail["title"]["points"] == 0
    assert detail["title"]["reason"] == "no_role_match"


def test_seniority_and_location_mismatch():
    _, detail = _score(title="Junior Backend Engineer", workplace_type="onsite", locations=["Berlin"])
    assert detail["seniority"]["reason"] == "level_mismatch"
    assert detail["location"]["points"] == 0


def test_no_preferences_are_neutral_not_zero():
    value, detail = _score(criteria=[], current_title=None, title="Backend Engineer")
    assert detail["title"]["reason"] == "no_target_roles"
    assert detail["location"]["reason"] == "no_preference"
    assert 0 < value < 100


def test_the_score_is_bounded():
    for title in ("", "Principal Staff Senior Lead Engineer", "Intern"):
        value, _ = _score(title=title, jd_text="", skills=[])
        assert 0 <= value <= 100
