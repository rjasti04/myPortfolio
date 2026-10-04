"""Hunter Question Catalog service (R10)."""
import json
from pathlib import Path
from typing import Any, Dict, List, Optional

_CATALOG_PATH = Path(__file__).parent / "question_catalog.json"
_CATALOG_DATA: Optional[Dict[str, Any]] = None

VALID_CATEGORIES = {
    "eeo_self_id",
    "logistics_availability",
    "consent_attestation",
    "identity_contact",
    "region_specific",
    "work_authorization",
    "compensation",
    "education_credentials",
    "compliance_legal",
    "experience_skills",
    "links_documents",
    "company_specific",
}

RESTRICTED_AI_DRAFT_CATEGORIES = {
    "eeo_self_id",
    "compliance_legal",
    "work_authorization",
    "consent_attestation",
}


def load_catalog() -> Dict[str, Any]:
    """Load the question catalog from JSON file."""
    global _CATALOG_DATA
    if _CATALOG_DATA is None:
        with open(_CATALOG_PATH, "r", encoding="utf-8") as f:
            _CATALOG_DATA = json.load(f)
    return _CATALOG_DATA


def get_catalog(regions: Optional[List[str]] = None) -> List[Dict[str, Any]]:
    """Return catalog questions, optionally filtered by user regions."""
    catalog = load_catalog()
    questions = catalog.get("questions", [])
    if not regions:
        return questions

    normalized_regions = {r.strip().upper() for r in regions if r and r.strip()}
    if not normalized_regions:
        return questions

    filtered = []
    for q in questions:
        q_regions = q.get("regions", [])
        if not q_regions:
            filtered.append(q)
        elif any(r.strip().upper() in normalized_regions for r in q_regions):
            filtered.append(q)
    return filtered


def get_question(key: str) -> Optional[Dict[str, Any]]:
    """Look up a single catalog question by key."""
    catalog = load_catalog()
    for q in catalog.get("questions", []):
        if q.get("key") == key:
            return q
    return None
