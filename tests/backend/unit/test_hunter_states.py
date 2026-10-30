"""R54: the state machine as data, shared by the API and the browser worker.

`states.py` is standard library only so the worker can import it (R48); the
Phase-1 table is frozen here so moving it out of `pipeline.py` changed nothing.
"""

import ast
from pathlib import Path

import pytest

from server.models.hunter._base import APPLICATION_STATUSES
from server.services.hunter import pipeline, states

ROOT = Path(__file__).resolve().parents[3]

PHASE_1 = {
    "discovered": {"queued", "needs_input", "skipped", "filtered_out"},
    "filtered_out": {"queued", "skipped"},
    "queued": {"tailoring", "skipped"},
    "tailoring": {"ready_for_review", "needs_input", "failed"},
    "ready_for_review": {"awaiting_submission", "needs_input", "queued", "skipped"},
    "needs_input": {"queued", "ready_for_review", "awaiting_submission", "skipped"},
    "awaiting_submission": {"submitted", "ready_for_review", "skipped"},
    "submitted": {"responded", "interviewing", "offer", "rejected", "withdrawn"},
    "responded": {"interviewing", "offer", "rejected", "withdrawn"},
    "interviewing": {"offer", "rejected", "withdrawn"},
    "offer": {"withdrawn", "rejected"},
}
# Statuses nothing leaves: closed outcomes and terminal states.
FINAL = {"rejected", "withdrawn", "skipped", "failed"}


def test_the_phase_1_table_is_unchanged_and_re_exported():
    assert {state: set(targets) for state, targets in states.TRANSITIONS.items()} == PHASE_1
    assert pipeline.TRANSITIONS is states.TRANSITIONS
    assert pipeline.LIFECYCLE_TRANSITIONS is states.LIFECYCLE_TRANSITIONS
    assert pipeline.EVENT_DETAIL_KEYS is states.EVENT_DETAIL_KEYS
    assert states.LIFECYCLE_TRANSITIONS == {"scheduled": frozenset({"ready_for_review"})}


def test_every_status_has_an_entry():
    known = set(APPLICATION_STATUSES)
    reachable_from = set(states.TRANSITIONS) | {
        status for table in states.PHASE2_TRANSITIONS.values() for status in table
    }
    assert known - FINAL <= reachable_from
    for table in [states.TRANSITIONS, *states.PHASE2_TRANSITIONS.values()]:
        for source, targets in table.items():
            assert source in known and targets <= known, source


def test_phase_1_still_enters_no_phase_2_state():
    assert not set(states.PHASE2_STATUSES) & set().union(*states.TRANSITIONS.values())


def test_the_worker_can_never_submit_or_schedule():
    worker = states.allowed_moves("worker")
    assert all("submitted" not in targets for targets in worker.values())
    assert "scheduled" not in worker.get("ready_for_review", frozenset())
    assert not states.is_allowed("awaiting_submission", "submitted", "worker")
    assert not states.is_allowed("ready_for_review", "scheduled", "worker")
    assert states.is_allowed("scheduled", "submitting", "worker")
    assert not states.is_allowed("scheduled", "submitting", "user")


def test_submit_uncertain_is_left_only_by_the_user():
    for actor in ("system", "worker", "mail", "admin"):
        assert not states.allowed_moves(actor).get("submit_uncertain"), actor
    assert states.allowed_moves("user")["submit_uncertain"] == {"submitted", "ready_for_review", "skipped"}


def test_phase_1_actors_keep_every_phase_1_move():
    for actor in ("user", "system", "mail"):
        moves = states.allowed_moves(actor)
        for source, targets in states.TRANSITIONS.items():
            assert targets <= moves[source], (actor, source)


def test_the_worker_event_allowlist_is_a_subset_of_the_api_one():
    assert states.WORKER_EVENT_DETAIL_KEYS <= pipeline.EVENT_DETAIL_KEYS
    assert {"executor", "adapter", "attempt", "worker_id", "scheduled_at", "confirmation_sha256"} <= (
        pipeline.EVENT_DETAIL_KEYS
    )
    assert states.WORKER_EVENT_TYPES <= set(states.EVENT_TYPES)


def test_the_shared_modules_import_the_standard_library_only():
    """The worker shares these and must not pull in settings, boto3 or SQLAlchemy (R48)."""
    # `portal_vendors` (R92) is shared too, and `executors` reads it: the one
    # first-party import a shared module may make.
    shared = {"server.services.hunter.portal_vendors"}
    for name in ("states.py", "executors.py", "broker_protocol.py", "portal_vendors.py"):
        tree = ast.parse((ROOT / "server/services/hunter" / name).read_text(encoding="utf-8"))
        imported = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                imported |= {alias.name.split(".")[0] for alias in node.names}
            elif isinstance(node, ast.ImportFrom):
                module = node.module or ""
                if module in shared or (module == "server.services.hunter"
                                        and {f"{module}.{alias.name}" for alias in node.names} <= shared):
                    continue
                imported.add(module.split(".")[0])
        allowed = {"asyncio", "json", "struct", "typing", "urllib", "hashlib", "re", "dataclasses"}
        assert imported <= allowed, (name, imported)


# --- spec 2026-10-22: board corrections and undo (R1, R2, R9) ------------------------------------


POST = ("submitted", "responded", "interviewing", "offer", "rejected", "withdrawn")


def test_corrections_are_pinned():
    assert states.POST_SUBMISSION == POST
    assert {status: set(targets) for status, targets in states.CORRECTIONS.items()} == {
        "submitted": {"awaiting_submission"},
        "responded": {"submitted"},
        "interviewing": {"submitted", "responded"},
        "offer": {"submitted", "responded", "interviewing"},
        "rejected": {"submitted", "responded", "interviewing", "offer", "withdrawn"},
        "withdrawn": {"submitted", "responded", "interviewing", "offer", "rejected"},
        "skipped": {"queued"},
        "failed": {"queued"},
    }
    # Together with the forward table, every post-submission status reaches
    # every other.
    for status in POST:
        assert set(POST) - {status} <= states.TRANSITIONS.get(status, frozenset()) | states.CORRECTIONS[status]


@pytest.mark.parametrize("actor", ["user", "system", "mail", "worker"])
def test_no_actor_may_make_a_correction(actor):
    """R2: corrections live outside every actor's table, so a mail suggestion,
    an outcome or the worker can never make one."""
    moves = states.allowed_moves(actor)
    for source, targets in states.CORRECTIONS.items():
        assert not targets & moves.get(source, frozenset()), (actor, source)
        for target in targets:
            assert not states.is_allowed(source, target, actor), (actor, source, target)


def test_undoable_pairs_are_pinned():
    post_pairs = {(a, b) for a in POST for b in POST if a != b}
    assert states.UNDOABLE == post_pairs | {
        ("discovered", "skipped"), ("filtered_out", "skipped"), ("queued", "skipped"), ("needs_input", "skipped"),
        ("ready_for_review", "skipped"), ("awaiting_submission", "skipped"),
        ("filtered_out", "queued"), ("needs_input", "queued"), ("ready_for_review", "queued"),
        ("skipped", "queued"), ("failed", "queued"),
    }
    assert states.is_allowed("queued", "skipped", "user") is True
    # Never un-apply, never a requeue out of Applying, never an approval.
    assert ("submitted", "awaiting_submission") not in states.UNDOABLE
    assert ("awaiting_submission", "ready_for_review") not in states.UNDOABLE
    assert not {target for _, target in states.UNDOABLE} & {"scheduled", "submitting", "tailoring"}


def test_only_the_claim_log_keeps_its_structure():
    """ADR-032: `unconfirmed_claims` is stored as its list; every other value is still flattened."""
    claims = [{"id": "c1", "text": "t", "reason": "r"}]
    cleaned = pipeline._clean({
        "autonomous": True, "unconfirmed_claims": claims, "executor": "form_bot",
        "via": ["not", "kept", "as", "a", "list"], "answer": "never stored",
    })
    assert cleaned == {"autonomous": True, "unconfirmed_claims": claims, "executor": "form_bot",
                       "via": "['not', 'kept', 'as', 'a', 'list']"}
    assert states.STRUCTURED_DETAIL_KEYS <= states.EVENT_DETAIL_KEYS
    assert not states.STRUCTURED_DETAIL_KEYS & states.WORKER_EVENT_DETAIL_KEYS
