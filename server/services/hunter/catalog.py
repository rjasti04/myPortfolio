"""The pre-answered question catalog (R10).

`question_catalog.json` is built from the researched companion
(`.claude/specs/2026-10-03-hunter.catalog.json`). It is validated when first
loaded, and a catalog that breaks a rule below refuses to load rather than
shipping a special-category question that defaults to an answer.
"""

import json
import re
import unicodedata
from functools import lru_cache
from pathlib import Path
from typing import Iterable, Optional

CATALOG_PATH = Path(__file__).with_name("question_catalog.json")
MIN_QUESTIONS = 370

CATEGORIES = frozenset({
    "company_specific", "compensation", "compliance_legal", "consent_attestation",
    "education_credentials", "eeo_self_id", "experience_skills", "identity_contact",
    "links_documents", "logistics_availability", "region_specific", "work_authorization",
})
# Never drafted by a model: legal, EEO, work-authorization and consent answers
# are the user's own, every time (intent, non-goals).
NO_AI_CATEGORIES = frozenset({"eeo_self_id", "compliance_legal", "work_authorization", "consent_attestation"})
SENSITIVITIES = frozenset({"standard", "personal", "special_category"})
DEFAULT_MODES = frozenset({"ask", "decline", "saved"})
# Region codes that mean "every region".
UNIVERSAL_REGIONS = frozenset({"GLOBAL"})


class CatalogError(ValueError):
    pass


def validate(document: dict) -> list[dict]:
    """The questions, or CatalogError naming the first broken rule."""
    questions = document.get("questions")
    if not isinstance(questions, list) or len(questions) < MIN_QUESTIONS:
        raise CatalogError(f"expected at least {MIN_QUESTIONS} questions")
    seen: set[str] = set()
    for question in questions:
        key = question.get("key")
        if not key or key in seen:
            raise CatalogError(f"missing or duplicate key {key!r}")
        seen.add(key)
        if question.get("category") not in CATEGORIES:
            raise CatalogError(f"{key}: unknown category {question.get('category')!r}")
        if question.get("sensitivity") not in SENSITIVITIES:
            raise CatalogError(f"{key}: unknown sensitivity")
        if question.get("default_mode") not in DEFAULT_MODES:
            raise CatalogError(f"{key}: unknown default_mode")
        if question["sensitivity"] == "special_category" and question["default_mode"] != "decline":
            raise CatalogError(f"{key}: a special-category question must default to decline")
        if question["category"] in NO_AI_CATEGORIES and question.get("ai_may_draft"):
            raise CatalogError(f"{key}: {question['category']} answers are never AI-drafted")
        if any(len(region) > 8 for region in question.get("regions") or []):
            raise CatalogError(f"{key}: region codes are at most 8 characters")
    return questions


def fold(text: str) -> str:
    """Case, accents and punctuation folded away, for matching a form's own
    wording of a question to a catalog phrasing."""
    folded = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode("ascii").casefold()
    return re.sub(r"[^a-z0-9]+", " ", folded).strip()


@lru_cache(maxsize=1)
def load() -> dict:
    document = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    questions = validate(document)
    phrasings: dict[str, str] = {}
    for question in questions:
        for phrasing in question.get("typical_phrasings") or []:
            phrasings.setdefault(fold(phrasing), question["key"])
    return {
        "version": document.get("version", "unknown"),
        "questions": questions,
        "by_key": {question["key"]: question for question in questions},
        "by_phrasing": phrasings,
    }


def key_for_label(label: str) -> Optional[str]:
    """The catalog key a form's question label means, when it is worded the
    way the catalog's research saw it."""
    return load()["by_phrasing"].get(fold(label))


def question(key: str) -> Optional[dict]:
    return load()["by_key"].get(key)


def is_special(key: str) -> bool:
    entry = question(key)
    return bool(entry and entry["sensitivity"] == "special_category")


def normalise_regions(regions: Iterable[str]) -> list[str]:
    seen: list[str] = []
    for region in regions:
        code = region.strip().upper()
        if code == "UK":
            code = "GB"
        if code and code not in seen:
            seen.append(code)
    return seen


def for_regions(regions: Iterable[str]) -> list[dict]:
    """Questions that apply in any of `regions`: every question with no region,
    every GLOBAL one, and those naming one of the codes. No codes: everything."""
    wanted = set(normalise_regions(regions))
    questions = load()["questions"]
    if not wanted:
        return list(questions)
    return [
        entry
        for entry in questions
        if not entry["regions"]
        or UNIVERSAL_REGIONS.intersection(entry["regions"])
        or wanted.intersection(entry["regions"])
    ]
