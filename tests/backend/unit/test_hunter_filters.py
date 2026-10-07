"""R80: the ghost-job score and the salary filters (`services/hunter/filters.py`)."""

from datetime import datetime, timedelta, timezone
from decimal import Decimal

import pytest

from server.services.hunter import filters
from server.services.hunter.filters import GHOST_THRESHOLD, PostingFacts, evaluate, ghost_assessment

NOW = datetime(2026, 10, 7, 12, 0, tzinfo=timezone.utc)


def facts(**values) -> PostingFacts:
    return PostingFacts(now=NOW, **values)


def test_a_fresh_posting_with_an_apply_url_scores_zero():
    assert ghost_assessment(facts(posted_at=NOW - timedelta(days=3))) == (0, [])
    assert GHOST_THRESHOLD == 60


@pytest.mark.parametrize("days, score, reasons", [
    (60, 0, []),
    (60.01, 30, ["age_over_60_days"]),
    (90, 30, ["age_over_60_days"]),
    (90.01, 45, ["age_over_90_days"]),
    (400, 45, ["age_over_90_days"]),
])
def test_age_counts_once_over_60_or_over_90_days(days, score, reasons):
    assert ghost_assessment(facts(posted_at=NOW - timedelta(days=days))) == (score, reasons)


def test_age_falls_back_to_first_seen_and_prefers_posted_at():
    assert ghost_assessment(facts(first_seen_at=NOW - timedelta(days=61)))[0] == 30
    assert ghost_assessment(facts(posted_at=NOW - timedelta(days=5), first_seen_at=NOW - timedelta(days=200)))[0] == 0
    assert ghost_assessment(facts())[0] == 0


def test_a_naive_timestamp_reads_as_utc():
    naive = (NOW - timedelta(days=91)).replace(tzinfo=None)
    assert ghost_assessment(facts(posted_at=naive))[0] == 45


@pytest.mark.parametrize("phrase", filters.EVERGREEN_PHRASES)
def test_each_evergreen_phrase_scores_25(phrase):
    text = f"About us.\nJoin our {phrase.upper().replace(' ', '  ')} today."
    assert ghost_assessment(facts(jd_text=text)) == (25, ["evergreen_text"])


@pytest.mark.parametrize("values, score, reason", [
    ({"reposted": True}, 25, "reposted"),
    ({"relisted": True}, 10, "relisted"),
    ({"has_apply_url": False}, 10, "no_apply_url"),
])
def test_each_signal_has_its_weight(values, score, reason):
    assert ghost_assessment(facts(**values)) == (score, [reason])


def test_the_threshold_edge():
    # 30 + 25 = 55: under; 45 + 25 = 70 and 30 + 25 + 10 = 65: over.
    below = facts(posted_at=NOW - timedelta(days=70), reposted=True)
    assert ghost_assessment(below)[0] == 55
    over = facts(posted_at=NOW - timedelta(days=70), reposted=True, has_apply_url=False)
    assert ghost_assessment(over)[0] == 65
    sixty = facts(reposted=True, jd_text="our talent pool", has_apply_url=False)
    assert ghost_assessment(sixty)[0] == GHOST_THRESHOLD
    assert evaluate(sixty, {"hide_ghost": True}, user_pasted=False).reason_code == "ghost_suspected"
    fifty = facts(reposted=True, jd_text="our talent pool")
    assert evaluate(fifty, {"hide_ghost": True}, user_pasted=False).filtered_out is False


def test_the_score_is_capped_at_100_and_reasons_keep_their_order():
    everything = facts(
        posted_at=NOW - timedelta(days=120), reposted=True, jd_text="always looking", relisted=True,
        has_apply_url=False,
    )
    assert ghost_assessment(everything) == (
        100, ["age_over_90_days", "reposted", "evergreen_text", "relisted", "no_apply_url"],
    )


def test_title_key_folds_case_and_punctuation():
    assert filters.title_key("Sr. Backend Engineer (Remote)") == filters.title_key("sr backend  engineer remote")
    assert filters.title_key("  ") is None
    assert filters.title_key(None) is None


GHOSTLY = {"posted_at": NOW - timedelta(days=100), "reposted": True}


def test_a_discovered_ghost_is_filtered_only_when_the_search_hides_ghosts():
    result = evaluate(facts(**GHOSTLY), {"hide_ghost": True}, user_pasted=False)
    assert (result.filtered_out, result.reason_code, result.ghost_score) == (True, "ghost_suspected", 70)
    assert result.ghost_reasons == ["age_over_90_days", "reposted"]
    kept = evaluate(facts(**GHOSTLY), {"hide_ghost": False}, user_pasted=False)
    assert (kept.filtered_out, kept.reason_code, kept.ghost_score) == (False, None, 70)
    assert evaluate(facts(**GHOSTLY), {}, user_pasted=False).filtered_out is False
    assert evaluate(facts(**GHOSTLY), None, user_pasted=False).filtered_out is False


@pytest.mark.parametrize("salary_max, min_salary, filtered", [
    (Decimal("90000"), 100_000, True),
    (Decimal("100000"), 100_000, False),
    (Decimal("150000"), 100_000, False),
    (None, 100_000, False),
    (Decimal("90000"), None, False),
])
def test_salary_below_the_floor(salary_max, min_salary, filtered):
    result = evaluate(facts(salary_min=Decimal("50000"), salary_max=salary_max), {"min_salary": min_salary},
                      user_pasted=False)
    assert result.filtered_out is filtered
    assert result.reason_code == ("salary_below_min" if filtered else None)


def test_a_missing_range_is_filtered_only_when_the_search_requires_one():
    bare = facts()
    assert evaluate(bare, {"require_salary": True}, user_pasted=False).reason_code == "salary_missing"
    assert evaluate(bare, {"require_salary": False}, user_pasted=False).filtered_out is False
    assert evaluate(bare, {"min_salary": 100_000}, user_pasted=False).filtered_out is False
    half = facts(salary_min=Decimal("120000"))
    assert evaluate(half, {"require_salary": True}, user_pasted=False).filtered_out is False


def test_ghost_wins_over_salary_when_both_apply():
    both = facts(**GHOSTLY)
    result = evaluate(both, {"hide_ghost": True, "require_salary": True}, user_pasted=False)
    assert result.reason_code == "ghost_suspected"


def test_a_pasted_link_is_labelled_never_filtered():
    criteria = {"hide_ghost": True, "require_salary": True, "min_salary": 500_000}
    result = evaluate(facts(**GHOSTLY, salary_max=Decimal("90000")), criteria, user_pasted=True)
    assert result.filtered_out is False
    assert result.reason_code is None
    assert result.ghost_score == 70 and result.ghost_reasons == ["age_over_90_days", "reposted"]


def test_store_sets_both_columns_and_clamps():
    class Row:
        ghost_score = None
        ghost_reasons = None

    row = Row()
    filters.store(row, 140, ["reposted"])
    assert (row.ghost_score, row.ghost_reasons) == (100, ["reposted"])
