"""R107: the statistics of a resume experiment, by hand-checkable numbers."""

import pytest

from server.services.hunter import abstats
from server.services.hunter.abstats import VariantCounts


def test_twenty_of_a_hundred_against_forty_of_a_hundred_is_p_0_0020():
    assert round(abstats.two_proportion_p(20, 100, 40, 100), 4) == 0.0020
    # Symmetric: the test is two-sided.
    assert abstats.two_proportion_p(40, 100, 20, 100) == pytest.approx(abstats.two_proportion_p(20, 100, 40, 100))


def test_equal_rates_have_p_one_and_empty_sides_are_no_evidence():
    assert abstats.two_proportion_p(10, 50, 10, 50) == pytest.approx(1.0)
    assert abstats.two_proportion_p(0, 0, 5, 10) == 1.0
    assert abstats.two_proportion_p(0, 10, 0, 10) == 1.0
    assert abstats.two_proportion_p(10, 10, 10, 10) == 1.0


def test_wilson_interval_matches_the_textbook_values():
    low, high = abstats.wilson_interval(20, 100)
    assert round(low, 4) == 0.1334
    assert round(high, 4) == 0.2888
    assert abstats.wilson_interval(0, 0) == (0.0, 1.0)
    low, high = abstats.wilson_interval(0, 10)
    assert low == 0.0 and 0 < high < 0.35
    low, high = abstats.wilson_interval(10, 10)
    assert high == pytest.approx(1.0) and 0.65 < low < 1


def test_bonferroni_multiplies_by_the_comparisons_and_caps_at_one():
    assert abstats.bonferroni(0.02, 2) == pytest.approx(0.04)
    assert abstats.bonferroni(0.6, 2) == 1.0
    assert abstats.bonferroni(0.03, 0) == 0.03


def test_two_variants_with_a_clear_gap_have_a_leader():
    outcome = abstats.results([VariantCounts("a", 110, 100, 20), VariantCounts("b", 105, 100, 40)], 20)
    assert outcome.verdict == abstats.LEADER
    assert outcome.leader == "b"
    assert round(outcome.p_value, 4) == 0.0020
    by_key = {row.key: row for row in outcome.variants}
    assert by_key["b"].p_value is None
    assert round(by_key["a"].p_value, 4) == 0.0020
    assert by_key["a"].response_rate == 0.2 and by_key["a"].assigned == 110


def test_collecting_until_every_variant_reaches_the_minimum():
    outcome = abstats.results([VariantCounts("a", 30, 19, 0), VariantCounts("b", 30, 30, 20)], 20)
    assert outcome.verdict == abstats.COLLECTING
    assert outcome.leader is None
    # The figures are still shown while collecting.
    assert outcome.p_value is not None


def test_zero_counts_collect_and_never_divide_by_zero():
    outcome = abstats.results([VariantCounts("a", 0, 0, 0), VariantCounts("b", 0, 0, 0)], 10)
    assert outcome.verdict == abstats.COLLECTING
    assert all(row.response_rate == 0.0 and (row.ci_low, row.ci_high) == (0.0, 1.0) for row in outcome.variants)
    assert outcome.p_value == 1.0


def test_a_tie_has_no_clear_winner_and_the_first_listed_is_the_reference():
    outcome = abstats.results([VariantCounts("a", 50, 50, 10), VariantCounts("b", 50, 50, 10)], 20)
    assert outcome.verdict == abstats.NO_CLEAR_WINNER
    assert outcome.variants[0].p_value is None
    assert outcome.variants[1].p_value == pytest.approx(1.0)


def test_three_variants_adjust_by_two_and_need_to_beat_both():
    # b beats a clearly, but c is close to b: the weakest comparison decides.
    outcome = abstats.results(
        [VariantCounts("a", 100, 100, 20), VariantCounts("b", 100, 100, 40), VariantCounts("c", 100, 100, 36)], 20
    )
    by_key = {row.key: row for row in outcome.variants}
    assert by_key["a"].p_value == pytest.approx(min(1.0, 2 * abstats.two_proportion_p(40, 100, 20, 100)))
    assert outcome.verdict == abstats.NO_CLEAR_WINNER
    assert outcome.p_value == by_key["c"].p_value and outcome.p_value > 0.05

    clear = abstats.results(
        [VariantCounts("a", 100, 100, 20), VariantCounts("b", 100, 100, 45), VariantCounts("c", 100, 100, 18)], 20
    )
    assert clear.verdict == abstats.LEADER and clear.leader == "b"
    assert clear.p_value == max(row.p_value for row in clear.variants if row.p_value is not None)


def test_no_variants_is_collecting():
    assert abstats.results([], 20).verdict == abstats.COLLECTING
