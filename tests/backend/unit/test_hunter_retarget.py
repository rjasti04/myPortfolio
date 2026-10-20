"""R108: each retargeting rule fires at its threshold and stays quiet just below it."""

import pytest

from server.services.hunter import retarget
from server.services.hunter.retarget import ExperimentRow, Facts, SearchRow, SubmittedRow


def rows(count, responded=0, **values):
    """`count` submitted rows, the first `responded` of them answered."""
    return [SubmittedRow(
        search_id=values.get("search_id"), title=values.get("title"), rewrite_level=values.get("rewrite_level"),
        fit_score=values.get("fit_score"), responded=index < responded,
    ) for index in range(count)]


def rules_of(suggestions):
    return [item["rule"] for item in suggestions]


def by_rule(facts, rule):
    return [item for item in retarget.suggest(facts) if item["rule"] == rule]


@pytest.mark.parametrize("title, family", [
    ("Senior Backend Engineer II", "backend engineer"),
    ("Staff Software Engineer", "software engineer"),
    ("Sr. Data Scientist III", "data scientist"),
    ("Principal Engineer", "engineer"),
    ("Lead Site Reliability Engineer L5", "reliability engineer"),
    ("Junior Developer 2", "developer"),
    ("Senior", None),
    (None, None),
])
def test_title_families(title, family):
    assert retarget.title_family(title) == family


def test_experiment_leader():
    leader = ExperimentRow(id="e1", name="Short vs long", verdict="leader", leader_document_id="d2")
    [item] = by_rule(Facts(submitted=rows(5), experiment=leader), "experiment_leader")
    assert item["id"] == "experiment_leader:e1"
    assert item["action"] == {"kind": "adopt_winner", "target_id": "e1", "value": "d2"}
    collecting = ExperimentRow(id="e1", name="x", verdict="no_clear_winner", leader_document_id=None)
    assert by_rule(Facts(submitted=rows(5), experiment=collecting), "experiment_leader") == []


def test_search_no_response_at_eight_and_not_at_seven():
    search = SearchRow(id="s1", name="Backend roles", hide_ghost=True)
    [item] = by_rule(Facts(submitted=rows(8, search_id="s1"), searches=[search]), "search_no_response")
    assert item["id"] == "search_no_response:s1"
    assert item["evidence"] == {"submitted": 8, "responded": 0}
    assert item["action"] == {"kind": "edit_search", "target_id": "s1", "value": None}
    assert by_rule(Facts(submitted=rows(7, search_id="s1"), searches=[search]), "search_no_response") == []
    # One response and it is not "no response".
    assert by_rule(Facts(submitted=rows(8, 1, search_id="s1"), searches=[search]), "search_no_response") == []


def test_title_family_at_twice_the_overall_rate_with_five_submitted():
    # Family 2/5 = 40%; overall 4/20 = 20%: exactly twice.
    facts = Facts(submitted=rows(5, 2, title="Senior Backend Engineer") + rows(15, 2, title="Product Manager"))
    [item] = by_rule(facts, "title_family")
    assert item["id"] == "title_family:backend engineer"
    assert item["action"]["value"] == "backend engineer"
    assert item["evidence"]["submitted"] == 5 and item["evidence"]["responded"] == 2
    # Overall 4/18 = 22%: 40% is under twice that.
    assert by_rule(Facts(submitted=rows(5, 2, title="Backend Engineer") + rows(13, 2, title="Product Manager")),
                   "title_family") == []
    # Four submitted is below the floor, whatever the rate.
    assert by_rule(Facts(submitted=rows(4, 2, title="Backend Engineer") + rows(16, 0, title="Product Manager")),
                   "title_family") == []
    # A family with no responses never wins against a zero overall rate.
    assert by_rule(Facts(submitted=rows(10, 0, title="Backend Engineer")), "title_family") == []


def test_rewrite_level_at_one_and_a_half_times_with_five_each():
    # Level 2 at 3/5 = 60% against level 1 at 2/5 = 40%: exactly 1.5x.
    facts = Facts(submitted=rows(5, 3, rewrite_level=2) + rows(5, 2, rewrite_level=1), default_rewrite_level=1)
    [item] = by_rule(facts, "rewrite_level")
    assert item["id"] == "rewrite_level:2"
    assert item["action"] == {"kind": "set_rewrite_level", "target_id": None, "value": 2}
    # 60% against 3/7 = 43%: under 1.5x.
    assert by_rule(Facts(submitted=rows(5, 3, rewrite_level=2) + rows(7, 3, rewrite_level=1),
                         default_rewrite_level=1), "rewrite_level") == []
    # Four submitted at level 1 is below the floor.
    assert by_rule(Facts(submitted=rows(5, 3, rewrite_level=2) + rows(4, 0, rewrite_level=1),
                         default_rewrite_level=1), "rewrite_level") == []
    # Already the default: nothing to change.
    assert by_rule(Facts(submitted=rows(5, 3, rewrite_level=2) + rows(5, 2, rewrite_level=1),
                         default_rewrite_level=2), "rewrite_level") == []


def test_fit_threshold_at_five_responses_and_ten_below():
    answered = rows(5, 5, fit_score=80)
    facts = Facts(submitted=answered + rows(10, 0, fit_score=60), auto_min_fit_score=70)
    [item] = by_rule(facts, "fit_threshold")
    assert item["id"] == "fit_threshold:80"
    assert item["action"] == {"kind": "set_auto_min_fit_score", "target_id": None, "value": 80}
    assert item["evidence"] == {"responses": 5, "submitted_below": 10, "responded_below": 0}
    assert by_rule(Facts(submitted=answered + rows(9, 0, fit_score=60), auto_min_fit_score=70), "fit_threshold") == []
    assert by_rule(Facts(submitted=rows(4, 4, fit_score=80) + rows(10, 0, fit_score=60), auto_min_fit_score=70),
                   "fit_threshold") == []
    # Never a suggestion to lower the minimum or keep it.
    assert by_rule(Facts(submitted=answered + rows(10, 0, fit_score=60), auto_min_fit_score=80), "fit_threshold") == []


def test_low_volume_below_five():
    [item] = by_rule(Facts(submitted=rows(4)), "low_volume")
    assert item["id"] == "low_volume:all" and item["evidence"] == {"submitted": 4}
    assert item["action"]["kind"] == "add_searches"
    assert by_rule(Facts(submitted=rows(5)), "low_volume") == []


def test_ghosting_at_half_for_each_unpaused_search_with_hide_ghost_off():
    searches = [
        SearchRow(id="s1", name="One", hide_ghost=False),
        SearchRow(id="s2", name="Two", hide_ghost=True),
        SearchRow(id="s3", name="Three", hide_ghost=False, paused=True),
    ]
    [item] = by_rule(Facts(searches=searches, discovered=4, ghost_suspected=2), "ghosting")
    assert item["id"] == "ghosting:s1"
    assert item["action"] == {"kind": "enable_hide_ghost", "target_id": "s1", "value": None}
    assert by_rule(Facts(searches=searches, discovered=5, ghost_suspected=2), "ghosting") == []
    assert by_rule(Facts(searches=searches, discovered=0, ghost_suspected=0), "ghosting") == []


def test_rule_order_and_the_cap_of_eight():
    searches = [SearchRow(id=f"s{i}", name=f"S{i}", hide_ghost=False) for i in range(10)]
    leader = ExperimentRow(id="e1", name="x", verdict="leader", leader_document_id="d1")
    facts = Facts(submitted=rows(8, search_id="s0"), searches=searches, discovered=2, ghost_suspected=2,
                  experiment=leader)
    out = retarget.suggest(facts)
    assert len(out) == retarget.MAX_SUGGESTIONS
    assert rules_of(out)[:2] == ["experiment_leader", "search_no_response"]
    assert set(rules_of(out)[2:]) == {"ghosting"}
    assert [item["id"] for item in out[2:]] == [f"ghosting:s{i}" for i in range(6)]


def test_evidence_is_counts_only():
    facts = Facts(submitted=rows(8, search_id="s1"), searches=[SearchRow(id="s1", name="Mine", hide_ghost=False)],
                  discovered=2, ghost_suspected=2)
    for item in retarget.suggest(facts):
        assert all(isinstance(value, int) for value in item["evidence"].values())
        assert set(item) == {"id", "rule", "title", "detail", "evidence", "action"}
