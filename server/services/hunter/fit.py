"""Hunter Fit Scoring Service (R18).

Calculates deterministic fit score:
- Title match (max 40 pts)
- Skills match (max 40 pts)
- Seniority & Location match (max 20 pts)
Total = 0..100, stored with fit_detail breakdown and reasons.
"""
import re
from typing import Any, Dict, List, Optional, Set, Tuple

SENIORITY_LEVELS = {
    "intern": 1,
    "entry": 2,
    "junior": 2,
    "associate": 2,
    "mid": 3,
    "senior": 4,
    "sr": 4,
    "lead": 5,
    "staff": 5,
    "principal": 6,
    "director": 7,
    "head": 7,
    "vp": 8,
}


def _tokenize(text: str) -> Set[str]:
    """Extract lowercase alphanumeric tokens of length >= 2."""
    return set(re.findall(r"\b[a-z0-9+#.]+\b", text.lower()))


def _extract_seniority(text: str) -> Optional[int]:
    """Detect seniority level from title or text."""
    tokens = _tokenize(text)
    highest = None
    for token in tokens:
        level = SENIORITY_LEVELS.get(token)
        if level is not None:
            if highest is None or level > highest:
                highest = level
    return highest


def score_title(candidate_title: str, posting_title: str) -> Tuple[int, List[str]]:
    """Score title match up to 40 points."""
    c_clean = candidate_title.strip().lower()
    p_clean = posting_title.strip().lower()

    if not c_clean or not p_clean:
        return 10, ["Insufficient title data for comparison"]

    if c_clean == p_clean:
        return 40, [f"Exact title match: '{posting_title}'"]

    c_tokens = _tokenize(c_clean)
    p_tokens = _tokenize(p_clean)

    # Remove generic filler words
    stopwords = {"and", "or", "the", "a", "an", "at", "for", "in", "of", "to", "with"}
    c_meaningful = c_tokens - stopwords
    p_meaningful = p_tokens - stopwords

    if not c_meaningful or not p_meaningful:
        return 15, ["Generic title match"]

    overlap = c_meaningful & p_meaningful
    overlap_ratio = len(overlap) / max(len(c_meaningful), len(p_meaningful))

    if overlap_ratio >= 0.7:
        score = 40
        reasons = [f"Strong title match ({len(overlap)} matching tokens)"]
    elif overlap_ratio >= 0.5:
        score = 32
        reasons = [f"Substantial title match ({len(overlap)} matching tokens)"]
    elif overlap_ratio >= 0.3 or len(overlap) >= 2:
        score = 24
        reasons = [f"Moderate title match ({len(overlap)} matching tokens: {', '.join(sorted(overlap))})"]
    elif len(overlap) == 1:
        score = 15
        reasons = [f"Partial title match on keyword: '{list(overlap)[0]}'"]
    else:
        # Check domain relatedness (software/engineer/developer)
        eng_tokens = {"software", "engineer", "developer", "backend", "frontend", "fullstack"}
        if (c_meaningful & eng_tokens) and (p_meaningful & eng_tokens):
            score = 18
            reasons = ["Related engineering domain, differing specialisation"]
        else:
            score = 5
            reasons = ["Low title relevance"]

    return score, reasons


def score_skills(
    skills_inventory: List[Dict[str, Any]],
    jd_text: str,
) -> Tuple[int, List[str], List[str], List[str]]:
    """Score skills match up to 40 points.

    Returns (skills_score, matched_skills, missing_skills, reasons).
    """
    if not skills_inventory or not jd_text:
        return 10, [], [], ["No candidate skills or job description text available"]

    jd_lower = jd_text.lower()
    matched: List[str] = []
    unmatched: List[str] = []

    for item in skills_inventory:
        name = item.get("name") if isinstance(item, dict) else str(item)
        if not name:
            continue
        # Use regex word boundaries when alphanumeric
        pattern = r"\b" + re.escape(name.lower()) + r"\b"
        if re.search(pattern, jd_lower):
            matched.append(name)
        else:
            unmatched.append(name)

    # Score based on how many candidate skills are present in the JD
    # Expect target of 5-8 matching skills for full 40 points
    target_count = min(max(len(skills_inventory), 1), 6)
    ratio = len(matched) / target_count
    score = min(40, round(ratio * 40))

    reasons = [
        f"Found {len(matched)} candidate skills in job description ({score}/40 pts)"
    ]
    return score, matched, unmatched[:5], reasons


def score_seniority_and_location(
    candidate_title: str,
    posting_title: str,
    workplace_type: Optional[str],
    posting_locations: List[str],
    candidate_regions: List[str],
    candidate_city: Optional[str] = None,
) -> Tuple[int, List[str]]:
    """Score seniority (10 pts) and location (10 pts) match."""
    reasons: List[str] = []

    # 1. Seniority (10 pts)
    c_sen = _extract_seniority(candidate_title)
    p_sen = _extract_seniority(posting_title)

    if c_sen is None or p_sen is None:
        sen_score = 8
        reasons.append("Seniority level not strictly specified; assumed compatible (8/10)")
    elif c_sen == p_sen:
        sen_score = 10
        reasons.append("Exact seniority level match (10/10)")
    elif abs(c_sen - p_sen) == 1:
        sen_score = 7
        reasons.append("Adjacent seniority level match (7/10)")
    else:
        sen_score = 2
        reasons.append("Seniority level divergence between candidate and role (2/10)")

    # 2. Location (10 pts)
    loc_score = 0
    if workplace_type == "remote":
        loc_score = 10
        reasons.append("Fully remote role (10/10)")
    else:
        matched_loc = False
        norm_post_locs = [loc.lower() for loc in posting_locations]
        norm_regions = [r.lower() for r in (candidate_regions or [])]
        c_city = (candidate_city or "").lower()

        for p_loc in norm_post_locs:
            if c_city and c_city in p_loc:
                matched_loc = True
                break
            for reg in norm_regions:
                if reg in p_loc or p_loc in reg:
                    matched_loc = True
                    break

        if matched_loc:
            loc_score = 10
            reasons.append("Posting location matches candidate preferred regions (10/10)")
        elif workplace_type == "hybrid":
            loc_score = 4
            reasons.append("Hybrid role with no direct region match (4/10)")
        elif not posting_locations:
            loc_score = 5
            reasons.append("Location unspecified (5/10)")
        else:
            loc_score = 1
            reasons.append("On-site / specific location outside preferred regions (1/10)")

    total_sen_loc = sen_score + loc_score
    return total_sen_loc, reasons


def calculate_fit(
    *,
    candidate_title: str,
    skills_inventory: List[Dict[str, Any]],
    candidate_regions: List[str],
    candidate_city: Optional[str] = None,
    posting_title: str,
    jd_text: str,
    workplace_type: Optional[str] = None,
    posting_locations: Optional[List[str]] = None,
) -> Tuple[int, Dict[str, Any]]:
    """Compute overall fit score (0..100) and detailed breakdown (R18)."""
    locations = posting_locations or []

    title_score, title_reasons = score_title(candidate_title, posting_title)
    skills_score, matched_skills, missing_skills, skills_reasons = score_skills(
        skills_inventory, jd_text
    )
    sen_loc_score, sen_loc_reasons = score_seniority_and_location(
        candidate_title,
        posting_title,
        workplace_type,
        locations,
        candidate_regions,
        candidate_city,
    )

    total_score = min(100, max(0, title_score + skills_score + sen_loc_score))

    all_reasons = title_reasons + skills_reasons + sen_loc_reasons
    fit_detail = {
        "title_score": title_score,
        "skills_score": skills_score,
        "seniority_location_score": sen_loc_score,
        "matched_skills": matched_skills,
        "missing_skills": missing_skills,
        "reasons": all_reasons,
    }

    return total_score, fit_detail
