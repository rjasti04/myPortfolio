"""R10: the question catalog Hunter ships, and the rules it is held to."""

import copy
import json

import pytest

from server.services.hunter import catalog
from server.services.hunter.catalog import CATALOG_PATH, CatalogError

RESTRICTED = {"eeo_self_id", "compliance_legal", "work_authorization", "consent_attestation"}


@pytest.fixture(scope="module")
def document():
    return json.loads(CATALOG_PATH.read_text(encoding="utf-8"))


def test_catalog_has_at_least_370_unique_questions(document):
    keys = [q["key"] for q in document["questions"]]
    assert len(keys) >= 370
    assert len(keys) == len(set(keys))
    assert document["count"] == len(keys)


def test_every_category_is_valid(document):
    assert {q["category"] for q in document["questions"]} <= catalog.CATEGORIES


def test_every_special_category_question_defaults_to_decline(document):
    special = [q for q in document["questions"] if q["sensitivity"] == "special_category"]
    assert special, "the catalog must carry special-category questions"
    assert all(q["default_mode"] == "decline" for q in special)


def test_no_eeo_legal_work_authorization_or_consent_question_is_ai_drafted(document):
    restricted = [q for q in document["questions"] if q["category"] in RESTRICTED]
    assert restricted
    assert not [q["key"] for q in restricted if q["ai_may_draft"]]


def test_the_catalog_loads_and_indexes_by_key():
    loaded = catalog.load()
    assert catalog.question("work_auth_us")["category"] == "work_authorization"
    assert catalog.is_special("race_ethnicity")
    assert not catalog.is_special("additional_information")
    assert len(loaded["by_key"]) == len(loaded["questions"])


@pytest.mark.parametrize(
    "mutate, message",
    [
        (lambda q: q.update(default_mode="ask"), "decline"),
        (lambda q: q.update(category="astrology"), "category"),
    ],
)
def test_a_catalog_that_breaks_a_rule_refuses_to_load(document, mutate, message):
    broken = copy.deepcopy(document)
    special = next(q for q in broken["questions"] if q["sensitivity"] == "special_category")
    mutate(special)
    with pytest.raises(CatalogError, match=message):
        catalog.validate(broken)


def test_ai_drafting_of_a_restricted_question_refuses_to_load(document):
    broken = copy.deepcopy(document)
    next(q for q in broken["questions"] if q["category"] == "eeo_self_id")["ai_may_draft"] = True
    with pytest.raises(CatalogError, match="never AI-drafted"):
        catalog.validate(broken)


def test_region_filter_keeps_universal_and_matching_questions():
    us = {q["key"] for q in catalog.for_regions(["US"])}
    gb = {q["key"] for q in catalog.for_regions(["uk"])}
    everything = {q["key"] for q in catalog.for_regions([])}
    assert "work_auth_us" in us and "work_auth_us" not in gb
    assert "uk_right_to_work" in gb and "uk_right_to_work" not in us
    # A question with no region applies everywhere.
    assert "additional_information" in us and "additional_information" in gb
    assert us < everything and gb < everything
