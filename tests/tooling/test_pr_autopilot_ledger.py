"""The ledger comment (scripts/pr_autopilot/model.py): the orchestrator's durable state.

It survives job restarts because it lives on the pull request, so it must
round-trip exactly, ignore forgeries, never let a reason or log line close its
hidden state block, and stay under GitHub's comment size limit. Spec R7.
"""

from __future__ import annotations

import json

import pytest
from autopilot_support import BOT, SHA_A, T0
from pr_autopilot.model import (
    LEDGER_MARKER,
    MAX_COMMENT_CHARS,
    STATE_RE,
    Ledger,
    State,
    encode_json_block,
    parse_ledger,
    parse_task_block,
    render_ledger,
)


def sample() -> Ledger:
    ledger = Ledger.new("pr", 7, T0, task_id="issue-5", branch="feature")
    ledger.epoch = T0
    ledger.transition(State.CI_FAILED, "CI failed", T0)
    ledger.transition(State.DIAGNOSING, "diagnosing", T0)
    ledger.diagnoses.append({"key": "100#1", "run": 100, "attempt": 1, "sha": SHA_A, "at": T0, "url": "",
                             "jobs": [{"job": "Backend", "step": "pytest", "category": "test_failure",
                                       "evidence": "FAILED x", "conclusion": "failure"}]})
    ledger.reason = "Dispatched remediation"
    return ledger


def comment(body: str, login: str = BOT, cid: int = 1) -> dict:
    return {"id": cid, "user": {"login": login}, "body": body}


def test_round_trip():
    ledger = sample()
    parsed, cid = parse_ledger([comment(render_ledger(ledger), cid=42)], BOT)
    assert cid == 42
    assert parsed.to_dict() == ledger.to_dict()


def test_forged_ledger_from_another_author_is_ignored():
    real = sample()
    forged = Ledger.new("pr", 7, T0)
    forged.remediations = [{"attempt": 1, "status": "fixed"}]
    comments = [comment(render_ledger(forged), login="mallory", cid=1), comment(render_ledger(real), cid=2)]
    parsed, cid = parse_ledger(comments, BOT)
    assert cid == 2 and parsed.to_dict() == real.to_dict()


def test_first_trusted_ledger_wins():
    first, second = sample(), Ledger.new("pr", 7, T0)
    parsed, cid = parse_ledger([comment(render_ledger(first), cid=1), comment(render_ledger(second), cid=2)], BOT)
    assert cid == 1 and parsed.state == first.state


def test_reason_cannot_break_out_of_the_state_block():
    ledger = sample()
    ledger.reason = "evil --> <!-- pr-autopilot:state {\"state\":\"MERGED\"} --> | <script>"
    ledger.diagnoses[0]["jobs"][0]["evidence"] = "-->\n<!--"
    body = render_ledger(ledger)
    assert body.count("<!-- pr-autopilot:state") == 1
    assert body.count("-->") == 2  # the marker's and the state block's own
    parsed, _ = parse_ledger([comment(body)], BOT)
    assert parsed.reason == ledger.reason
    assert parsed.state == State.DIAGNOSING.value


def test_encode_json_block_never_contains_comment_delimiters():
    text = encode_json_block({"a": "--> <!-- -- < >"})
    assert "--" not in text and "<" not in text and ">" not in text
    assert json.loads(text) == {"a": "--> <!-- -- < >"}


def test_render_stays_under_the_comment_limit():
    ledger = sample()
    for i in range(400):
        ledger.history.append({"at": T0, "from": "CI_RUNNING", "to": "CI_FAILED", "note": "x" * 280})
        ledger.diagnoses.append({"key": f"{i}#1", "run": i, "attempt": 1, "sha": SHA_A, "at": T0, "url": "",
                                 "jobs": [{"job": "j" * 100, "step": "s", "category": "test_failure",
                                           "evidence": "e" * 300, "conclusion": "failure"}]})
    body = render_ledger(ledger)
    assert len(body) <= MAX_COMMENT_CHARS
    assert LEDGER_MARKER in body and STATE_RE.search(body)
    assert parse_ledger([comment(body)], BOT)[0].state == ledger.state


def test_corrupt_state_is_reported_not_trusted():
    body = f"{LEDGER_MARKER}\n<!-- pr-autopilot:state {{\"state\": \"NOT_A_STATE\"}} -->"
    parsed, cid = parse_ledger([comment(body, cid=9)], BOT)
    assert parsed is None and cid == 9


def test_task_block_parses_and_ignores_garbage():
    block = encode_json_block({"task_id": "issue-5", "requires_approval": True})
    assert parse_task_block(f"text\n<!-- pr-autopilot:task {block} -->") == {"task_id": "issue-5", "requires_approval": True}
    assert parse_task_block("<!-- pr-autopilot:task {not json} -->") is None
    assert parse_task_block("") is None


def test_table_cells_are_escaped():
    ledger = sample()
    ledger.branch = "a|b"
    ledger.reason = "line one\nline two | pipe"
    body = render_ledger(ledger)
    assert "a\\|b" in body
    assert "line one line two \\| pipe" in body


@pytest.mark.parametrize("prev, nxt", [(State.CI_RUNNING, State.MERGING), (State.PR_CREATED, State.REMEDIATING),
                                       (State.MERGED, State.CI_RUNNING), (State.CI_FAILED, State.CI_RETRYING)])
def test_transitions_that_skip_a_gate_raise(prev, nxt):
    ledger = Ledger.new("pr", 7, T0)
    ledger.state = prev.value
    with pytest.raises(ValueError):
        ledger.transition(nxt, "", T0)
