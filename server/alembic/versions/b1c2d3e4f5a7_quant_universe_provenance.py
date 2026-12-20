"""quant: where a derived universe came from, on the immutable version

Follow-up 2026-12-16 (.claude/specs/2026-11-28-quant.md, R137). "Use this
preset without the refused tickers" stores a custom list, labelled
hindsight-selected like any other, and records on the version the preset it
came from, the preset's frozen date and each ticker dropped with the rule that
dropped it, so the audit trail shows a liquidity rule removed a fund, not its
performance.

Additive: one nullable JSONB column, `quant.deployment_versions.universe_provenance`,
NULL for every existing version (none was derived). Outside the config hash.
On PostgreSQL the version guard `quant.guard_deployment_version_update()` is
replaced with the same body plus one check, so the provenance is as immutable
as the tickers it explains; the function keeps its pinned `search_path` and
stays SECURITY INVOKER. The worker's table-level SELECT on `deployment_versions`
already covers the new column, so no grant changes.

The downgrade restores the previous body, then drops the column.

Revision ID: b1c2d3e4f5a7
Revises: a0b1c2d3e4f5
Create Date: 2026-12-16 10:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


# revision identifiers, used by Alembic.
revision: str = 'b1c2d3e4f5a7'
down_revision: Union[str, Sequence[str], None] = 'a0b1c2d3e4f5'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# The body `c5d6e7f8a9b0` created, verbatim.
PREVIOUS_GUARD = """
CREATE OR REPLACE FUNCTION quant.guard_deployment_version_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.deployment_id IS DISTINCT FROM OLD.deployment_id
     OR NEW.version IS DISTINCT FROM OLD.version
     OR NEW.params IS DISTINCT FROM OLD.params
     OR NEW.tickers IS DISTINCT FROM OLD.tickers
     OR NEW.universe IS DISTINCT FROM OLD.universe
     OR NEW.config_hash IS DISTINCT FROM OLD.config_hash THEN
    RAISE EXCEPTION 'a deployment version is immutable: an edit is a new version'
      USING ERRCODE = '42501';
  END IF;
  IF OLD.preregistration IS NOT NULL
     AND (NEW.preregistration IS DISTINCT FROM OLD.preregistration
          OR NEW.preregistered_at IS DISTINCT FROM OLD.preregistered_at) THEN
    RAISE EXCEPTION 'a pre-registration is written once'
      USING ERRCODE = '42501';
  END IF;
  IF NEW.offline_trials < OLD.offline_trials THEN
    RAISE EXCEPTION 'a version''s offline trial count never falls'
      USING ERRCODE = '42501';
  END IF;
  IF OLD.hindsight_selected AND NOT NEW.hindsight_selected THEN
    RAISE EXCEPTION 'a version''s hindsight flag is never cleared'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$
"""

_LAST_COLUMN = "     OR NEW.config_hash IS DISTINCT FROM OLD.config_hash THEN"
PROVENANCE_CHECK = "     OR NEW.universe_provenance IS DISTINCT FROM OLD.universe_provenance"
VERSION_GUARD = PREVIOUS_GUARD.replace(
    _LAST_COLUMN,
    "     OR NEW.config_hash IS DISTINCT FROM OLD.config_hash\n" + PROVENANCE_CHECK + " THEN",
    1,
)


def _postgres() -> bool:
    return op.get_context().dialect.name == 'postgresql'


def upgrade() -> None:
    op.add_column(
        'deployment_versions',
        sa.Column(
            'universe_provenance',
            sa.JSON(none_as_null=True).with_variant(
                postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'
            ),
            nullable=True,
        ),
        schema='quant',
    )
    if _postgres():
        op.execute(VERSION_GUARD)


def downgrade() -> None:
    if _postgres():
        op.execute(PREVIOUS_GUARD)
    op.drop_column('deployment_versions', 'universe_provenance', schema='quant')
