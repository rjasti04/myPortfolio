"""hunter worker guards, tightened: no question after a click, and no NULL gets past a refusal

Final security review of Hunter Phase 2 (.claude/specs/2026-10-03-hunter.md, R50). It replaces the bodies
of the three guard functions `r1a2b3c4d5e6` created, with `CREATE OR REPLACE`, so the triggers on the
tables are untouched. Two things differ, both in the direction of "refuse":

- `applications`: a `submitting` row whose click is journaled can no longer move to `needs_input`. The
  broker already refuses `report_needs_input` after the click (a question would send the user back
  through an approval and a second click); the database now refuses it for a worker that talks to it
  directly. `awaiting_submission`, `awaiting_verification` and `submit_uncertain` stay allowed.
- `application_events` and `status_suggestions`: the refusals compare with `IS DISTINCT FROM` and name
  the NULL case. `confidence` is nullable, and `NULL NOT IN (1.00, 0.60)` is NULL rather than true, so a
  pending portal suggestion with no confidence passed a check R50 words as "at confidence 1.00 or 0.60".

Everything else is the earlier body, character for character: the functions are `SECURITY INVOKER`, pin
`search_path = pg_catalog, pg_temp` and act only for `current_user = 'hunter_worker'`. PostgreSQL only.

The downgrade puts the earlier bodies back (they are read from `r1a2b3c4d5e6`, which stays as it was).

Revision ID: s2b3c4d5e6f7
Revises: r1a2b3c4d5e6
"""
import importlib.util
from pathlib import Path
from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = 's2b3c4d5e6f7'
down_revision: Union[str, Sequence[str], None] = 'r1a2b3c4d5e6'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

APPLICATION_GUARD = """
CREATE OR REPLACE FUNCTION hunter.guard_worker_application_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF current_user <> 'hunter_worker' THEN
    RETURN NEW;
  END IF;

  -- The click journal is append-only for the worker: a timestamp it wrote can be neither
  -- cleared nor changed, so "a click may have reached the employer" cannot be unsaid.
  IF OLD.first_click_at IS NOT NULL AND NEW.first_click_at IS DISTINCT FROM OLD.first_click_at THEN
    RAISE EXCEPTION 'hunter_worker may not change a journaled first click'
      USING ERRCODE = '42501';
  END IF;
  IF OLD.status = 'submitting' THEN
    -- Also on the move out of `submitting`: clearing the click in the statement that leaves it would
    -- hide it from the next transition's own check.
    IF OLD.submit_clicked_at IS NOT NULL AND NEW.submit_clicked_at IS DISTINCT FROM OLD.submit_clicked_at THEN
      RAISE EXCEPTION 'hunter_worker may not change a journaled click'
        USING ERRCODE = '42501';
    END IF;
    IF NEW.status IS NOT DISTINCT FROM OLD.status AND NEW.attempt_count < OLD.attempt_count THEN
      RAISE EXCEPTION 'hunter_worker may not lower the attempt count of a submitting application'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF (OLD.status, NEW.status) NOT IN (
      ('scheduled', 'submitting'),
      ('scheduled', 'ready_for_review'),
      ('submitting', 'scheduled'),
      ('submitting', 'needs_input'),
      ('submitting', 'awaiting_submission'),
      ('submitting', 'awaiting_verification'),
      ('submitting', 'submit_uncertain')
    ) THEN
      RAISE EXCEPTION 'hunter_worker may not move an application from % to %', OLD.status, NEW.status
        USING ERRCODE = '42501';
    END IF;
    IF OLD.status = 'scheduled' AND NEW.status = 'submitting'
       AND (OLD.approved_snapshot_sha256 IS NULL OR NEW.lease_token IS NULL OR NEW.lease_expires_at IS NULL) THEN
      RAISE EXCEPTION 'hunter_worker may only claim an approved application with a lease'
        USING ERRCODE = '42501';
    END IF;
    IF OLD.status = 'submitting' AND NEW.status = 'scheduled' AND OLD.submit_clicked_at IS NOT NULL THEN
      RAISE EXCEPTION 'hunter_worker may not reschedule an application whose click is journaled'
        USING ERRCODE = '42501';
    END IF;
    -- A question after the click would send the user back through an approval and a second click; the
    -- broker refuses it (`report_needs_input`), so the database does too.
    IF OLD.status = 'submitting' AND NEW.status = 'needs_input' AND OLD.submit_clicked_at IS NOT NULL THEN
      RAISE EXCEPTION 'hunter_worker may not ask a question about an application whose click is journaled'
        USING ERRCODE = '42501';
    END IF;
  ELSIF OLD.status NOT IN ('scheduled', 'submitting') THEN
    IF NEW.lease_token IS DISTINCT FROM OLD.lease_token
       OR NEW.lease_owner IS DISTINCT FROM OLD.lease_owner
       OR NEW.lease_expires_at IS DISTINCT FROM OLD.lease_expires_at
       OR NEW.scheduled_at IS DISTINCT FROM OLD.scheduled_at
       OR NEW.attempt_count IS DISTINCT FROM OLD.attempt_count
       OR NEW.submit_started_at IS DISTINCT FROM OLD.submit_started_at
       OR NEW.first_click_at IS DISTINCT FROM OLD.first_click_at
       OR NEW.submit_clicked_at IS DISTINCT FROM OLD.submit_clicked_at
       OR NEW.awaiting_code_until IS DISTINCT FROM OLD.awaiting_code_until
       OR NEW.executor IS DISTINCT FROM OLD.executor
       OR NEW.block_reason IS DISTINCT FROM OLD.block_reason THEN
      RAISE EXCEPTION 'hunter_worker may not touch the lease or schedule of a % application', OLD.status
        USING ERRCODE = '42501';
    END IF;
  ELSIF OLD.status = 'submitting' AND NEW.lease_token IS DISTINCT FROM OLD.lease_token THEN
    RAISE EXCEPTION 'hunter_worker may not replace the lease of a submitting application'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$
"""

EVENT_GUARD = """
CREATE OR REPLACE FUNCTION hunter.guard_worker_event_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF current_user <> 'hunter_worker' THEN
    RETURN NEW;
  END IF;
  IF NEW.actor IS DISTINCT FROM 'worker'
     OR NEW.event_type IS NULL OR NEW.event_type NOT IN ('lease_claimed', 'submit_clicked', 'transition') THEN
    RAISE EXCEPTION 'hunter_worker may only append its own lease, click and transition events'
      USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM hunter.applications a WHERE a.id = NEW.application_id AND a.user_id = NEW.user_id
  ) THEN
    RAISE EXCEPTION 'hunter_worker may not append an event to an application that is not that user''s'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$
"""

SUGGESTION_GUARD = """
CREATE OR REPLACE FUNCTION hunter.guard_worker_suggestion_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF current_user <> 'hunter_worker' THEN
    RETURN NEW;
  END IF;
  -- Only what the Candidate Home scraper writes: a pending portal suggestion at one of its two
  -- confidences, to one of the four states a portal status can mean, for an application of that user
  -- that uses a portal account and is in the state the suggestion says it is. The API applies the
  -- exact ones by itself, so anything wider would let the worker drive any application.
  -- A NULL is no bypass: `confidence` may be NULL, and `NULL NOT IN (...)` is NULL, not true.
  IF NEW.source IS DISTINCT FROM 'portal' OR NEW.status IS DISTINCT FROM 'pending'
     OR NEW.confidence IS NULL OR NEW.confidence NOT IN (1.00, 0.60)
     OR NEW.to_state IS NULL OR NEW.to_state NOT IN ('interviewing', 'offer', 'rejected', 'withdrawn') THEN
    RAISE EXCEPTION 'hunter_worker may only suggest a portal status change'
      USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM hunter.applications a
     WHERE a.id = NEW.application_id AND a.user_id = NEW.user_id
       AND a.portal_account_id IS NOT NULL AND a.status = NEW.from_state
  ) THEN
    RAISE EXCEPTION 'hunter_worker may only suggest for a portal application in the state it names'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$
"""


def _is_postgresql() -> bool:
    return op.get_context().dialect.name == 'postgresql'


def _previous():
    """The `r1a2b3c4d5e6` module, loaded by path: revision files are not importable by name."""
    path = Path(__file__).with_name('r1a2b3c4d5e6_hunter_worker_guards.py')
    spec = importlib.util.spec_from_file_location('hunter_worker_guards_r1', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def upgrade() -> None:
    if not _is_postgresql():
        return
    for body in (APPLICATION_GUARD, EVENT_GUARD, SUGGESTION_GUARD):
        op.execute(body)


def downgrade() -> None:
    if not _is_postgresql():
        return
    earlier = _previous()
    for body in (earlier.APPLICATION_GUARD, earlier.EVENT_GUARD, earlier.SUGGESTION_GUARD):
        op.execute(body)
