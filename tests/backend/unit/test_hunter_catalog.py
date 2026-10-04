"""Tests for Hunter Question Catalog (R10)."""
import json
from pathlib import Path
from server.services.hunter.catalog import (
    load_catalog,
    get_catalog,
    get_question,
    VALID_CATEGORIES,
    RESTRICTED_AI_DRAFT_CATEGORIES,
)


def test_question_catalog_count_and_keys():
    catalog_path = Path("server/services/hunter/question_catalog.json")
    assert catalog_path.exists()

    with open(catalog_path, "r", encoding="utf-8") as f:
        data = json.load(f)

    questions = data["questions"]
    assert len(questions) >= 370

    keys = set()
    for q in questions:
        key = q.get("key")
        assert key, "Every question must have a non-empty key"
        assert key not in keys, f"Duplicate question key found: {key}"
        keys.add(key)


def test_question_catalog_valid_categories():
    data = load_catalog()
    questions = data["questions"]

    for q in questions:
        category = q.get("category")
        assert category in VALID_CATEGORIES, f"Question {q.get('key')} has invalid category: {category}"


def test_question_catalog_special_category_defaults_to_decline():
    data = load_catalog()
    questions = data["questions"]

    special_entries = [q for q in questions if q.get("sensitivity") == "special_category"]
    assert len(special_entries) > 0, "Expected at least one special_category question"

    for q in special_entries:
        assert q.get("default_mode") == "decline" or q.get("default_answer_mode") == "decline", (
            f"Special category question {q.get('key')} must default to decline"
        )


def test_question_catalog_ai_may_draft_restrictions():
    data = load_catalog()
    questions = data["questions"]

    restricted_entries = [
        q for q in questions if q.get("category") in RESTRICTED_AI_DRAFT_CATEGORIES
    ]
    assert len(restricted_entries) > 0

    for q in restricted_entries:
        assert q.get("ai_may_draft") is False, (
            f"Question {q.get('key')} in {q.get('category')} must have ai_may_draft=False"
        )


def test_catalog_filtering_by_region():
    all_qs = get_catalog()
    assert len(all_qs) >= 370

    us_qs = get_catalog(["US"])
    assert len(us_qs) > 0
    assert len(us_qs) <= len(all_qs)

    q = get_question("additional_information")
    assert q is not None
    assert q["key"] == "additional_information"
