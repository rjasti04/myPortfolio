"""Unit tests for Hunter rewrite verifier (R12)."""
import copy
from server.services.hunter.verify import (
    compute_immutable_fingerprint,
    verify_rewrite,
)


def _get_base_master():
    structured = {
        "name": "Alex Developer",
        "contact": {"email": "alex@example.com"},
        "summary": "Full stack software engineer with 5 years experience.",
        "work_experience": [
            {
                "id": "exp_1",
                "employer": "TechCorp",
                "title": "Senior Engineer",
                "start_date": "2020-01",
                "end_date": "2023-01",
                "bullets": [
                    {"id": "b1", "text": "Engineered microservices reducing latency by 25%."},
                    {"id": "b2", "text": "Maintained PostgreSQL databases and Docker deployments."},
                ],
            }
        ],
        "education": [
            {
                "id": "edu_1",
                "institution": "University of Tech",
                "degree": "B.S. in Computer Science",
                "dates": "2016-2020",
            }
        ],
        "certifications": [
            {"id": "c1", "name": "AWS Certified Solutions Architect", "date": "2022"}
        ],
    }
    content = b"master-resume-bytes-content"
    fp = compute_immutable_fingerprint(structured)
    return {
        "content": content,
        "structured": structured,
        "immutable_fingerprint": fp,
    }


def test_immutable_fingerprint_mismatch_rejects():
    master = _get_base_master()
    tailored = copy.deepcopy(master)
    # Fabricate a different employer
    tailored["structured"]["work_experience"][0]["employer"] = "Fabricated Corp"
    tailored["immutable_fingerprint"] = compute_immutable_fingerprint(tailored["structured"])

    # Any level must reject on fingerprint mismatch
    for level in (0, 1, 2, 3):
        res = verify_rewrite(master, tailored, rewrite_level=level)
        assert res.passed is False
        assert res.rejection_reason == "immutable_fingerprint_mismatch"


def test_level_0_byte_identity():
    master = _get_base_master()
    tailored_identical = copy.deepcopy(master)

    res_pass = verify_rewrite(master, tailored_identical, rewrite_level=0)
    assert res_pass.passed is True

    tailored_different_bytes = copy.deepcopy(master)
    tailored_different_bytes["content"] = b"different-bytes"
    res_fail = verify_rewrite(master, tailored_different_bytes, rewrite_level=0)
    assert res_fail.passed is False
    assert "output bytes must be identical" in res_fail.rejection_reason


def test_level_1_sentence_byte_identity():
    master = _get_base_master()
    tailored = copy.deepcopy(master)
    # Tailored has reordered bullets or subset, but all sentences are byte-identical
    res_pass = verify_rewrite(master, tailored, rewrite_level=1)
    assert res_pass.passed is True

    # Tailored introduces a modified sentence
    tailored_modified = copy.deepcopy(master)
    tailored_modified["structured"]["work_experience"][0]["bullets"][0]["text"] = (
        "Engineered microservices reducing latency by 40%."
    )
    res_fail = verify_rewrite(master, tailored_modified, rewrite_level=1)
    assert res_fail.passed is False
    assert "sentences must be byte-identical" in res_fail.rejection_reason


def test_level_2_bullet_citations_and_flags():
    master = _get_base_master()
    tailored = copy.deepcopy(master)

    # Valid L2: cites b1, uses existing numbers (25%) and allowed skills
    tailored["structured"]["work_experience"][0]["bullets"][0] = {
        "id": "tb1",
        "source_ids": ["b1"],
        "text": "Engineered microservices reducing latency by 25%.",
    }
    tailored["structured"]["work_experience"][0]["bullets"][1] = {
        "id": "tb2",
        "source_ids": ["b2"],
        "text": "Maintained PostgreSQL databases using Kubernetes.",
    }

    # "Kubernetes" in skills_inventory
    skills_inv = ["Kubernetes", "PostgreSQL", "Docker"]
    res = verify_rewrite(master, tailored, rewrite_level=2, skills_inventory=skills_inv)
    assert res.passed is True
    # No unsupported numbers or entities

    # Missing citation fails L2
    tailored_missing_citation = copy.deepcopy(tailored)
    tailored_missing_citation["structured"]["work_experience"][0]["bullets"][0]["source_ids"] = []
    res_no_cite = verify_rewrite(master, tailored_missing_citation, rewrite_level=2)
    assert res_no_cite.passed is False
    assert any(f["type"] == "missing_source_id" for f in res_no_cite.flags)

    # Fabricated number (50%) gets flagged
    tailored_fab_num = copy.deepcopy(tailored)
    tailored_fab_num["structured"]["work_experience"][0]["bullets"][0]["text"] = (
        "Engineered microservices reducing latency by 50%."
    )
    res_num_flag = verify_rewrite(master, tailored_fab_num, rewrite_level=2, skills_inventory=skills_inv)
    assert any(f["type"] == "unsupported_number" and f["number"] == "50%" for f in res_num_flag.flags)


def test_level_3_unverified_claims_and_approval_tick():
    master = _get_base_master()
    tailored = copy.deepcopy(master)

    # L3 introduces an entirely new claim/sentence
    new_sentence = "Spearheaded company-wide migration to serverless architecture."
    tailored["structured"]["work_experience"][0]["bullets"].append(
        {"id": "tb_new", "text": new_sentence}
    )

    # Without approval tick, blocks approval
    res_blocked = verify_rewrite(master, tailored, rewrite_level=3)
    assert res_blocked.passed is False
    assert "unverified claims block approval" in res_blocked.rejection_reason
    assert len(res_blocked.unverified_claims) == 1

    claim_id = res_blocked.unverified_claims[0]

    # When ticked in approved_claims, passes!
    res_approved = verify_rewrite(master, tailored, rewrite_level=3, approved_claims=[claim_id])
    assert res_approved.passed is True
