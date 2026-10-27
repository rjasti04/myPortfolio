"""Unit tests for Hunter token limits and tailoring assembly (R1, R2, R5)."""

from types import SimpleNamespace

import pytest

from server.services.hunter import budget, tailor
from server.services.hunter.documents import ResumeStructure, assign_ids
from tests.backend.hunter_helpers import SAMPLE_RESUME

JD = "We need a backend engineer with Kafka, PostgreSQL and Python experience."


@pytest.fixture
def master():
    return assign_ids(ResumeStructure(**SAMPLE_RESUME))


def test_tailor_max_tokens_default():
    """R1: tailor.TAILOR_MAX_TOKENS is 8192."""
    assert tailor.TAILOR_MAX_TOKENS == 8192


def test_assemble_accepts_null_sources_and_null_bullets(master):
    """R2: tailor.assemble turns null sources and null bullets into empty lists."""
    data = {
        "summary": [{"text": "Experienced software engineer.", "sources": None}],
        "experience": [
            {"ref": "e1", "bullets": [{"text": "Scaled backend systems.", "sources": None}]},
            {"ref": "e2", "bullets": None},
        ],
        "projects": [
            {"ref": "p1", "bullets": None},
        ],
    }
    output = tailor.assemble(master, data, JD)
    assert output is not None
    assert output.summary[0].text == "Experienced software engineer."
    assert output.summary[0].sources == []
    assert output.experience[0].bullets[0].text == "Scaled backend systems."
    assert output.experience[0].bullets[0].sources == []
    # e2 had null bullets, so it falls back to master bullets with sources
    assert output.experience[1].bullets[0].text == master.experience[1].bullets[0].text


def test_assemble_rejects_non_dict_data(master):
    """R2: non-dict data raises TailoringRejected."""
    with pytest.raises(tailor.TailoringRejected):
        tailor.assemble(master, ["not", "a", "dict"], JD)
    with pytest.raises(tailor.TailoringRejected):
        tailor.assemble(master, "not a dict", JD)
    with pytest.raises(tailor.TailoringRejected):
        tailor.assemble(master, None, JD)


@pytest.mark.parametrize(
    ("stored_parse", "stored_tailor", "kind", "own_key_active", "expected"),
    [
        (None, None, "parse", False, 8192),
        (None, None, "tailor", False, 8192),
        (None, None, "parse", True, 8192),
        (None, None, "tailor", True, 8192),
        (500, None, "parse", False, 1000),
        (None, 500, "tailor", True, 1000),
        (4000, None, "parse", False, 4000),
        (None, 4000, "tailor", True, 4000),
        (8192, None, "parse", False, 8192),
        (10000, None, "parse", False, 8192),
        (10000, None, "parse", True, 10000),
        (None, 32000, "tailor", True, 32000),
        (None, 50000, "tailor", True, 32000),
        (None, 50000, "tailor", False, 8192),
    ],
)
def test_effective_max_tokens_clamping(stored_parse, stored_tailor, kind, own_key_active, expected):
    """R5: effective_max_tokens returns code default when stored is null, otherwise clamps."""
    profile = SimpleNamespace(parse_max_tokens=stored_parse, tailor_max_tokens=stored_tailor)
    assert budget.effective_max_tokens(profile, kind, own_key_active) == expected


def test_effective_max_tokens_with_none_profile():
    """R5: effective_max_tokens falls back to default when profile is None."""
    assert budget.effective_max_tokens(None, "parse", False) == 8192
    assert budget.effective_max_tokens(None, "tailor", True) == 8192
