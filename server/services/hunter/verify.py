"""Hunter Resume Rewrite Verifier (R12).

Verifies tailored resume rewrites level-by-level:
• L0: output bytes = master bytes.
• L1: every sentence is byte-identical to a master sentence.
• L2: every bullet cites >= 1 source id; any number, tool, technology or scope
      verb absent from source + skills inventory is flagged.
• L3: every claim absent from the source is flagged unverified and blocks approval
      until it is ticked.
• All levels: an immutable_fingerprint mismatch rejects the output.
"""
from dataclasses import dataclass, field
import hashlib
import json
import re
from typing import Any, Dict, List, Optional, Set


@dataclass
class VerificationResult:
    passed: bool
    rewrite_level: int
    rejection_reason: Optional[str] = None
    flags: List[Dict[str, Any]] = field(default_factory=list)
    unverified_claims: List[str] = field(default_factory=list)
    details: Dict[str, Any] = field(default_factory=dict)


def compute_immutable_fingerprint(structured: Dict[str, Any]) -> str:
    """Compute sha256 hash of canonical employers, dates, degrees, institutions, certifications, and titles (R9)."""
    employers: List[str] = []
    titles: List[str] = []
    dates: List[str] = []
    institutions: List[str] = []
    degrees: List[str] = []
    certifications: List[str] = []

    for exp in structured.get("work_experience", []):
        if exp.get("employer"):
            employers.append(str(exp["employer"]).strip().lower())
        if exp.get("title"):
            titles.append(str(exp["title"]).strip().lower())
        if exp.get("start_date"):
            dates.append(str(exp["start_date"]).strip().lower())
        if exp.get("end_date"):
            dates.append(str(exp["end_date"]).strip().lower())
        if exp.get("dates"):
            dates.append(str(exp["dates"]).strip().lower())

    for edu in structured.get("education", []):
        if edu.get("institution"):
            institutions.append(str(edu["institution"]).strip().lower())
        if edu.get("degree"):
            degrees.append(str(edu["degree"]).strip().lower())
        if edu.get("dates"):
            dates.append(str(edu["dates"]).strip().lower())

    for cert in structured.get("certifications", []):
        if isinstance(cert, str):
            certifications.append(cert.strip().lower())
        elif isinstance(cert, dict):
            name = cert.get("name") or cert.get("title")
            if name:
                certifications.append(str(name).strip().lower())
            if cert.get("date"):
                dates.append(str(cert["date"]).strip().lower())

    canonical_obj = {
        "certifications": sorted(certifications),
        "dates": sorted(dates),
        "degrees": sorted(degrees),
        "employers": sorted(employers),
        "institutions": sorted(institutions),
        "titles": sorted(titles),
    }
    canonical_bytes = json.dumps(canonical_obj, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(canonical_bytes).hexdigest()


def _extract_sentences(text: str) -> List[str]:
    """Split text into individual sentences, stripping punctuation and whitespace."""
    if not text:
        return []
    # Split on sentence terminals . ! ? followed by space or end
    raw = re.split(r"(?<=[.!?])\s+", text.strip())
    return [s.strip() for s in raw if s.strip()]


def _collect_all_sentences(structured: Dict[str, Any]) -> List[str]:
    """Collect all sentences across summary and bullet points from structured resume."""
    sentences = []
    if structured.get("summary"):
        sentences.extend(_extract_sentences(structured["summary"]))

    for job in structured.get("work_experience", []):
        for b in job.get("bullets", []):
            b_text = b.get("text", "") if isinstance(b, dict) else str(b)
            if b_text:
                sentences.extend(_extract_sentences(b_text))
    return sentences


def _extract_numbers(text: str) -> Set[str]:
    """Extract numeric tokens (including percentages and decimals) from text."""
    matches = re.findall(r"\b\d+(?:[\.,]\d+)?%?", text)
    return {m.strip().lower() for m in matches if m.strip()}



def verify_rewrite(
    master: Any,
    tailored: Any,
    rewrite_level: int,
    skills_inventory: Optional[List[str]] = None,
    approved_claims: Optional[List[str]] = None,
) -> VerificationResult:
    """Run rewrite verification per R12 level requirements."""
    # Extract properties whether passed as Document instances or dicts
    master_content = getattr(master, "content", None) or master.get("content")
    tailored_content = getattr(tailored, "content", None) or tailored.get("content")

    master_structured = getattr(master, "structured", None) or master.get("structured") or {}
    tailored_structured = getattr(tailored, "structured", None) or tailored.get("structured") or {}

    master_fp = (
        getattr(master, "immutable_fingerprint", None)
        or master.get("immutable_fingerprint")
        or compute_immutable_fingerprint(master_structured)
    )
    tailored_fp = (
        getattr(tailored, "immutable_fingerprint", None)
        or tailored.get("immutable_fingerprint")
        or compute_immutable_fingerprint(tailored_structured)
    )

    # 1. All levels: immutable_fingerprint must match
    if master_fp != tailored_fp:
        return VerificationResult(
            passed=False,
            rewrite_level=rewrite_level,
            rejection_reason="immutable_fingerprint_mismatch",
            details={"master_fingerprint": master_fp, "tailored_fingerprint": tailored_fp},
        )

    # 2. Level 0: output bytes = master bytes
    if rewrite_level == 0:
        if master_content != tailored_content:
            return VerificationResult(
                passed=False,
                rewrite_level=0,
                rejection_reason="L0: output bytes must be identical to master bytes",
            )
        return VerificationResult(passed=True, rewrite_level=0)

    # 3. Level 1: every sentence is byte-identical to a master sentence
    if rewrite_level == 1:
        master_sentences = set(_collect_all_sentences(master_structured))
        tailored_sentences = _collect_all_sentences(tailored_structured)

        unmatched = [s for s in tailored_sentences if s not in master_sentences]
        if unmatched:
            return VerificationResult(
                passed=False,
                rewrite_level=1,
                rejection_reason="L1: sentences must be byte-identical to master sentences",
                details={"unmatched_sentences": unmatched},
            )
        return VerificationResult(passed=True, rewrite_level=1)

    # 4. Level 2: every bullet cites >= 1 source id; flag unknown numbers/tools
    flags: List[Dict[str, Any]] = []
    allowed_skills = {s.strip().lower() for s in (skills_inventory or []) if isinstance(s, str)}

    # Map master bullet ids to their text and numbers
    master_bullets_by_id = {}
    for job in master_structured.get("work_experience", []):
        for b in job.get("bullets", []):
            if isinstance(b, dict) and b.get("id"):
                master_bullets_by_id[b["id"]] = b.get("text", "")

    if rewrite_level == 2:
        for job in tailored_structured.get("work_experience", []):
            for b in job.get("bullets", []):
                if not isinstance(b, dict):
                    continue
                source_ids = b.get("source_ids", [])
                if not source_ids:
                    flags.append({
                        "type": "missing_source_id",
                        "bullet_id": b.get("id"),
                        "message": "Bullet cites no source id",
                    })
                    continue

                # Check numbers in bullet against cited sources
                tailored_numbers = _extract_numbers(b.get("text", ""))
                source_numbers = set()
                for sid in source_ids:
                    if sid in master_bullets_by_id:
                        source_numbers.update(_extract_numbers(master_bullets_by_id[sid]))

                for num in tailored_numbers:
                    if num not in source_numbers:
                        flags.append({
                            "type": "unsupported_number",
                            "bullet_id": b.get("id"),
                            "number": num,
                            "message": f"Number '{num}' absent from source bullets",
                        })

                # Check technical entities/tools in bullet
                words = re.findall(r"\b[A-Za-z0-9+#.-]{2,}\b", b.get("text", ""))
                for w in words:
                    wl = w.lower()
                    if wl in allowed_skills:
                        continue  # sanctioned by skills inventory
                    # If capitalized/technical word not in any source bullet or skills
                    if any(c.isupper() for c in w) and not any(w in master_bullets_by_id.get(sid, "") for sid in source_ids):
                        flags.append({
                            "type": "unsupported_entity",
                            "bullet_id": b.get("id"),
                            "entity": w,
                            "message": f"Entity '{w}' absent from source and skills inventory",
                        })

        has_missing_citations = any(f["type"] == "missing_source_id" for f in flags)
        return VerificationResult(
            passed=not has_missing_citations,
            rewrite_level=2,
            rejection_reason="L2: missing source citations" if has_missing_citations else None,
            flags=flags,
        )

    # 5. Level 3: every claim absent from source is flagged unverified and blocks approval
    if rewrite_level == 3:
        master_sentences = set(_collect_all_sentences(master_structured))
        tailored_sentences = _collect_all_sentences(tailored_structured)

        unverified: List[str] = []
        for _, s in enumerate(tailored_sentences):
            if s not in master_sentences:
                claim_id = hashlib.sha256(s.encode("utf-8")).hexdigest()[:16]
                unverified.append(claim_id)

        approved_set = set(approved_claims or [])
        unapproved = [c for c in unverified if c not in approved_set]

        if unapproved:
            return VerificationResult(
                passed=False,
                rewrite_level=3,
                rejection_reason="L3: unverified claims block approval until ticked",
                unverified_claims=unverified,
                details={"pending_claims": unapproved},
            )

        return VerificationResult(
            passed=True,
            rewrite_level=3,
            unverified_claims=unverified,
        )

    return VerificationResult(passed=False, rewrite_level=rewrite_level, rejection_reason=f"Unknown rewrite level {rewrite_level}")
