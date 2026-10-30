"""The application state machine as data (R16, R54; spec §2.4 and §2.4a).

Standard library only. The Phase-2 worker (`server/hunter_worker/`) imports
this module and must never import `server.config.settings`, boto3 or the
sealer (R48), so nothing here may reach for them. `pipeline.py` re-exports
`TRANSITIONS` and `EVENT_DETAIL_KEYS` and holds the database side.

`TRANSITIONS` is the Phase-1 table and stays exactly as §2.4 fixes it: no
Phase-1 path enters a Phase-2 state. `PHASE2_TRANSITIONS` adds the moves the
scheduler, the broker and the worker make, keyed by the actor allowed to make
each one, so the worker can never reach `submitted` and only a person or the
autopilot can schedule.
"""

TRANSITIONS: dict[str, frozenset[str]] = {
    "discovered": frozenset({"queued", "needs_input", "skipped", "filtered_out"}),
    "filtered_out": frozenset({"queued", "skipped"}),
    "queued": frozenset({"tailoring", "skipped"}),
    "tailoring": frozenset({"ready_for_review", "needs_input", "failed"}),
    "ready_for_review": frozenset({"awaiting_submission", "needs_input", "queued", "skipped"}),
    "needs_input": frozenset({"queued", "ready_for_review", "awaiting_submission", "skipped"}),
    "awaiting_submission": frozenset({"submitted", "ready_for_review", "skipped"}),
    "submitted": frozenset({"responded", "interviewing", "offer", "rejected", "withdrawn"}),
    "responded": frozenset({"interviewing", "offer", "rejected", "withdrawn"}),
    "interviewing": frozenset({"offer", "rejected", "withdrawn"}),
    "offer": frozenset({"withdrawn", "rejected"}),
}

# Only the account lifecycle uses these: an account that stops being staff
# must leave nothing scheduled for the Phase-2 worker (R7).
LIFECYCLE_TRANSITIONS: dict[str, frozenset[str]] = {
    "scheduled": frozenset({"ready_for_review"}),
}

# Only the employer match uses this (spec 2026-10-28, R12): a queued LinkedIn
# application whose job the user already has on the employer's ATS is skipped
# before it is tailored, so one job never has two live applications.
EMPLOYER_DUPLICATE_TRANSITIONS: dict[str, frozenset[str]] = {
    "queued": frozenset({"skipped"}),
}

# §2.4a. `submit_uncertain` is left only by the user: nothing automatic may
# guess whether a click it cannot confirm reached the employer.
PHASE2_TRANSITIONS: dict[str, dict[str, frozenset[str]]] = {
    "user": {
        # `awaiting_verification`: a Workday application approved before its
        # portal account exists waits for the account (R70).
        "ready_for_review": frozenset({"scheduled", "awaiting_verification"}),
        "scheduled": frozenset({"ready_for_review"}),
        "submit_uncertain": frozenset({"submitted", "ready_for_review", "skipped"}),
        "awaiting_verification": frozenset({"ready_for_review", "skipped"}),
    },
    # The autopilot loop, the lease reaper and the broker.
    "system": {
        "ready_for_review": frozenset({"scheduled", "awaiting_verification"}),
        "scheduled": frozenset({"ready_for_review", "awaiting_submission"}),
        "submitting": frozenset({
            "submitted", "scheduled", "needs_input", "awaiting_submission",
            "awaiting_verification", "submit_uncertain",
        }),
        "awaiting_verification": frozenset({"scheduled", "awaiting_submission"}),
    },
    # The browser worker. Never `submitted`: only the broker's
    # `complete_submission` records a submission, after sealing what was sent.
    "worker": {
        # `ready_for_review`: a claim that finds the auto-approval's consent
        # lapsed hands the application back instead of submitting it (R57).
        "scheduled": frozenset({"submitting", "ready_for_review"}),
        "submitting": frozenset({
            "scheduled", "needs_input", "awaiting_submission", "submit_uncertain", "awaiting_verification",
        }),
    },
}

PHASE2_STATUSES = ("scheduled", "submitting", "submit_uncertain", "awaiting_verification")

# The statuses after a submission, in board order.
POST_SUBMISSION = ("submitted", "responded", "interviewing", "offer", "rejected", "withdrawn")

# Board corrections (spec 2026-10-22, R1): the moves `TRANSITIONS` refuses
# that a person may still make from the board's "Move to" - and only there.
# No actor's `allowed_moves()` includes them, so a mail suggestion, an outcome
# or the worker can never make one (R2); `applications.move` and
# `applications.undo` name them through `pipeline.transition(allowed=...)`.
# Any post-submission status to any other; un-apply (`submitted ->
# awaiting_submission`, for a user-reported submission only); and reopening a
# skipped or failed job.
CORRECTIONS: dict[str, frozenset[str]] = {
    **{
        status: frozenset(POST_SUBMISSION) - {status} - TRANSITIONS.get(status, frozenset())
        for status in POST_SUBMISSION
    },
    "skipped": frozenset({"queued"}),
    "failed": frozenset({"queued"}),
}
CORRECTIONS["submitted"] = CORRECTIONS["submitted"] | {"awaiting_submission"}

# The (from, to) moves an undo may reverse (R9): each reverse lands in a state
# the normal flow could have produced. Never un-apply, and never a requeue out
# of Applying, whose approval the requeue cleared.
UNDOABLE: frozenset[tuple[str, str]] = frozenset(
    {(source, target) for source in POST_SUBMISSION for target in POST_SUBMISSION if source != target}
    | {
        (source, "skipped")
        for source in ("discovered", "filtered_out", "queued", "needs_input", "ready_for_review", "awaiting_submission")
    }
    | {(source, "queued") for source in ("filtered_out", "needs_input", "ready_for_review", "skipped", "failed")}
)

# The keys an event's `details` may carry: ids, levels and codes - never an
# answer, a JD, a mail subject or anything else a user wrote at length.
EVENT_DETAIL_KEYS = frozenset({
    "via", "target", "rewrite_level", "apply_mode", "fit_score", "document_id", "master_document_id",
    "package_sha256", "source", "claims_accepted", "verification_status", "outcome", "suggestion_id",
    "mail_message_id", "rule_id", "lifecycle_reason",
    # Phase 2 (R54).
    "executor", "adapter", "attempt", "worker_id", "scheduled_at", "confirmation_sha256",
    # Phase 3 (R106).
    "experiment_id",
    # A board move or skip records the block it cleared, so an undo restores it.
    "prior_block_reason",
    # ADR-032: an `autonomous` approval logs every unconfirmed claim it sends -
    # the one key that keeps its structure, bounded by `autopilot.claim_log`.
    "autonomous", "unconfirmed_claims",
    # The employer match (spec 2026-10-28, R11): the vendors and board an
    # application moved between, and whether the twin was direct or by title.
    "from_target", "to_target", "board", "match",
})
# Kept as the list of `{id, text, reason}` it is, not flattened to a string.
STRUCTURED_DETAIL_KEYS = frozenset({"unconfirmed_claims"})

# What the worker itself may write into an event's `details`. A subset of the
# above, so a worker-written event survives the API's own filter unchanged.
WORKER_EVENT_DETAIL_KEYS = frozenset({
    "executor", "adapter", "attempt", "worker_id", "scheduled_at", "confirmation_sha256",
})

# Every `application_events.event_type` the ledger carries; `transition` rows
# also name their statuses.
EVENT_TYPES = (
    "created", "prepared", "transition",
    "lease_claimed", "lease_expired", "submit_clicked", "auto_approved", "unscheduled",
    "auto_paused", "consent_expired",
    # A LinkedIn/Indeed application moved onto the employer's own posting (R11).
    "employer_matched",
    # One LinkedIn guest-page enrichment attempt; the hourly budget counts these (R16).
    "enrich_attempted",
)
# The ones the worker writes with its own grants (R50: INSERT on the ledger).
WORKER_EVENT_TYPES = frozenset({"lease_claimed", "submit_clicked", "transition"})


# Actors confined to their own Phase-2 row. The worker makes no Phase-1 move,
# and giving it `TRANSITIONS` as well would hand it `awaiting_submission ->
# submitted`, the one move it must never make.
PHASE2_ONLY_ACTORS = frozenset({"worker"})


def allowed_moves(actor: str) -> dict[str, frozenset[str]]:
    """Every move `actor` may make, per status: `TRANSITIONS` plus
    `PHASE2_TRANSITIONS[actor]`, or the Phase-2 row alone for the worker."""
    base = {} if actor in PHASE2_ONLY_ACTORS else TRANSITIONS
    extra = PHASE2_TRANSITIONS.get(actor, {})
    return {
        status: base.get(status, frozenset()) | extra.get(status, frozenset())
        for status in set(base) | set(extra)
    }


def is_allowed(from_status: str, to_status: str, actor: str) -> bool:
    """True when `actor` may move an application from one status to the other."""
    return to_status in allowed_moves(actor).get(from_status, frozenset())
