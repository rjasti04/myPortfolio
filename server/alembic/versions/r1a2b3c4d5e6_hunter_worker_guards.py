"""hunter worker guards: the database refuses the moves the worker must never make

Column-level grants (q0f1a2b3c4d5) say which columns `hunter_worker` may write,
not which values. Left there, a worker with its own database credentials could
set any user's application to `submitted`, reschedule a submitted one for a
second click, or forge a lease on an unapproved row - the very things the
spec's "a compromised worker can neither mark an application submitted nor ..."
promises it cannot do.

These two BEFORE UPDATE triggers make that promise true. They act only when the
statement runs as `hunter_worker` (everyone else, the API above all, passes
through untouched) and they allow exactly the moves
`states.PHASE2_TRANSITIONS['worker']` allows:

- `applications`: `scheduled` -> `submitting` (needs the approval hash and a
  lease token), `scheduled` -> `ready_for_review`, `submitting` ->
  `scheduled` (only while no click is journaled), `needs_input`,
  `awaiting_submission`, `awaiting_verification` or `submit_uncertain`. Never
  `submitted`, never out of a terminal or user-owned state, and a lease token
  cannot be swapped on a row that already has one. The click journal is
  append-only: once `first_click_at` or (on a `submitting` row)
  `submit_clicked_at` is set the worker cannot clear or change it, nor lower
  `attempt_count`, so a click cannot be unsaid and the row rescheduled. The lease and scheduling
  columns are frozen on a row that is neither `scheduled` nor `submitting`,
  which leaves the worker the portal status columns the status check writes.
- `portal_accounts`: the state only ever moves to `needs_attention` (a consent
  text it does not recognise); `awaiting_verification`, `active` and the rest
  are the broker's, on the API's side.

The functions are SECURITY INVOKER and owned by the migration role; the worker
holds no TRIGGER privilege and does not own the tables, so it cannot drop or
disable them. They are inert for every other role and for an empty database.
PostgreSQL only: SQLite, which runs the unit tests, has neither roles nor this
attack, and the Python layer (`store.py`, `states.py`) enforces the same rules.

Revision ID: r1a2b3c4d5e6
Revises: q0f1a2b3c4d5
"""
from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'r1a2b3c4d5e6'
down_revision: Union[str, Sequence[str], None] = 'q0f1a2b3c4d5'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

ROLE = 'hunter_worker'

APPLICATION_GUARD = """
CREATE OR REPLACE FUNCTION hunter.guard_worker_application_update() RETURNS trigger
LANGUAGE plpgsql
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
  IF OLD.status = 'submitting' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    IF OLD.submit_clicked_at IS NOT NULL AND NEW.submit_clicked_at IS DISTINCT FROM OLD.submit_clicked_at THEN
      RAISE EXCEPTION 'hunter_worker may not change a journaled click'
        USING ERRCODE = '42501';
    END IF;
    IF NEW.attempt_count < OLD.attempt_count THEN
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

PORTAL_ACCOUNT_GUARD = """
CREATE OR REPLACE FUNCTION hunter.guard_worker_portal_account_update() RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF current_user <> 'hunter_worker' THEN
    RETURN NEW;
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state THEN
    IF NEW.state <> 'needs_attention'
       OR OLD.state NOT IN ('pending_creation', 'awaiting_verification', 'active') THEN
      RAISE EXCEPTION 'hunter_worker may not move a portal account from % to %', OLD.state, NEW.state
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$
"""


def _is_postgresql() -> bool:
    return op.get_context().dialect.name == 'postgresql'


def upgrade() -> None:
    if not _is_postgresql():
        return
    op.execute(APPLICATION_GUARD)
    op.execute(
        "CREATE TRIGGER trg_hunter_worker_application_guard BEFORE UPDATE ON hunter.applications "
        "FOR EACH ROW EXECUTE FUNCTION hunter.guard_worker_application_update()"
    )
    op.execute(PORTAL_ACCOUNT_GUARD)
    op.execute(
        "CREATE TRIGGER trg_hunter_worker_portal_account_guard BEFORE UPDATE ON hunter.portal_accounts "
        "FOR EACH ROW EXECUTE FUNCTION hunter.guard_worker_portal_account_update()"
    )


def downgrade() -> None:
    if not _is_postgresql():
        return
    op.execute("DROP TRIGGER IF EXISTS trg_hunter_worker_portal_account_guard ON hunter.portal_accounts")
    op.execute("DROP FUNCTION IF EXISTS hunter.guard_worker_portal_account_update()")
    op.execute("DROP TRIGGER IF EXISTS trg_hunter_worker_application_guard ON hunter.applications")
    op.execute("DROP FUNCTION IF EXISTS hunter.guard_worker_application_update()")
