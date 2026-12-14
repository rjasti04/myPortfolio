"""quant: the worker's controls guard also refuses the API's arming columns

Follow-up 2026-12-14 (.claude/specs/2026-11-28-quant.md, R110). Revision
`f9a0b1c2d3e4` added `api_paper_armed` and `api_armed_at` to `quant.controls`
and kept them out of the worker's column-limited UPDATE grant, so the grant was
their only guard. This revision replaces `quant.guard_worker_controls_update()`
with the same body plus one check: `quant_worker` changing either column
raises 42501, so a widened grant still could not let the worker arm itself.
The trigger and every other rule are unchanged; the function keeps its pinned
`search_path` and stays SECURITY INVOKER.

PostgreSQL only, as `op.execute` (SQLite, which runs the unit tests, has no
plpgsql). No table, column or grant changes, so nothing for `alembic check`.
The downgrade restores the previous body.

Revision ID: a0b1c2d3e4f5
Revises: f9a0b1c2d3e4
Create Date: 2026-12-14 15:00:00.000000

"""
from typing import Sequence, Union

from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'a0b1c2d3e4f5'
down_revision: Union[str, Sequence[str], None] = 'f9a0b1c2d3e4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


_HEAD = """
CREATE OR REPLACE FUNCTION quant.guard_worker_controls_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF current_user <> 'quant_worker' THEN
    RETURN NEW;
  END IF;
  IF NEW.released_at IS DISTINCT FROM OLD.released_at OR NEW.released_by IS DISTINCT FROM OLD.released_by THEN
    RAISE EXCEPTION 'quant_worker may not touch the kill switch release'
      USING ERRCODE = '42501';
  END IF;
"""

ARMING_CHECK = """  IF NEW.api_paper_armed IS DISTINCT FROM OLD.api_paper_armed
     OR NEW.api_armed_at IS DISTINCT FROM OLD.api_armed_at THEN
    RAISE EXCEPTION 'quant_worker may not write the API''s paper-trading arming'
      USING ERRCODE = '42501';
  END IF;
"""

_TAIL = """  IF OLD.kill_switch_engaged THEN
    IF NEW.kill_switch_engaged IS DISTINCT FROM TRUE
       OR NEW.engaged_at IS DISTINCT FROM OLD.engaged_at
       OR NEW.engaged_by IS DISTINCT FROM OLD.engaged_by
       OR NEW.engaged_reason IS DISTINCT FROM OLD.engaged_reason THEN
      RAISE EXCEPTION 'quant_worker may not release the kill switch or rewrite its engagement'
        USING ERRCODE = '42501';
    END IF;
  ELSIF NEW.kill_switch_engaged THEN
    IF NEW.engaged_by IS DISTINCT FROM 'worker' OR NEW.engaged_at IS NULL THEN
      RAISE EXCEPTION 'quant_worker must engage the kill switch as itself, with a time'
        USING ERRCODE = '42501';
    END IF;
  ELSIF NEW.engaged_at IS DISTINCT FROM OLD.engaged_at
     OR NEW.engaged_by IS DISTINCT FROM OLD.engaged_by
     OR NEW.engaged_reason IS DISTINCT FROM OLD.engaged_reason THEN
    RAISE EXCEPTION 'quant_worker may change the engage columns only in the statement that engages'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$
"""

# The body `c5d6e7f8a9b0` created, verbatim, and the same with the arming check.
PREVIOUS_GUARD = _HEAD + _TAIL
CONTROLS_GUARD = _HEAD + ARMING_CHECK + _TAIL


def _postgres() -> bool:
    return op.get_context().dialect.name == 'postgresql'


def upgrade() -> None:
    if _postgres():
        op.execute(CONTROLS_GUARD)


def downgrade() -> None:
    if _postgres():
        op.execute(PREVIOUS_GUARD)
