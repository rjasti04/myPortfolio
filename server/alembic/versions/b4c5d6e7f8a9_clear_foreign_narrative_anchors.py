"""clear foreign narrative anchors

`d0e1f2a3b4c5` seeded the owner's own four career pillars into *every*
`hunter.profiles` row whose `narrative_anchors` was NULL, with no user filter,
and `tailor.py` puts those anchors into tailoring and outreach prompts - so any
other staff user's resumes were built on someone else's achievements
(weekly audit 20261109-C1).

This revision sets `narrative_anchors = NULL` on every profile that does not
belong to the owner *and* still holds exactly the seeded value. Anchors a user
has since written through the profile API are theirs and stay. The owner is
identified as `server/config/settings.py` and `resolve_role` identify the admin:
the first of ADMIN_EMAIL / OWNER_EMAIL that is set (even empty), else the
default address, matched case-insensitively against a *verified* email. The
resolution is copied here rather than imported, because importing settings
validates the API's whole environment and a revision must stay frozen. An empty
value (the kill switch) means no owner, so every seeded copy is cleared; the
value is the constant below, so the owner can restore it.

Data only and backward-compatible: the column stays nullable, and the previous
release already treats NULL as "no anchors". The downgrade does nothing - the
copied pillars are not restored to profiles they never belonged to.

Revision ID: b4c5d6e7f8a9
Revises: a3b4c5d6e7f8
"""
import os
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


# revision identifiers, used by Alembic.
revision: str = 'b4c5d6e7f8a9'
down_revision: Union[str, Sequence[str], None] = 'a3b4c5d6e7f8'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

DEFAULT_ADMIN_EMAIL = "inboxtorj@gmail.com"

# Frozen copy of `d0e1f2a3b4c5.DEFAULT_NARRATIVE_ANCHORS`: only rows that still
# hold exactly this value were written by that seed.
SEEDED_NARRATIVE_ANCHORS = [
    {
        "domain_trigger": "scale_realtime",
        "pain_point": "Scale, high throughput, low latency, real-time streaming",
        "proof_points": "Real-time pricing API handling 100,000–200,000 executions/min at sub-100ms latency; 99.9% fault-tolerant AWS event pipelines (Lambda, SQS FIFO, Step Functions, Kafka, PySpark).",
    },
    {
        "domain_trigger": "inhouse_vendor_replacement",
        "pain_point": "Ditching 3rd-party vendors, building proprietary platforms in-house",
        "proof_points": "Led 2 direct reports to replace third-party dependencies by building proprietary, in-house Enterprise Pricing (PriceIQ) and Customer/Vendor Rebate platforms from scratch.",
    },
    {
        "domain_trigger": "customer360_crm_mdm",
        "pain_point": "Customer 360, CRM, Marketing, MDM",
        "proof_points": "Deterministic & fuzzy-matching MDM golden records (Zoho MDM, SCD Type 2) and Reverse-ETL pipelines pushing churn, RFM, and renewal triggers into Salesforce.",
    },
    {
        "domain_trigger": "ai_ml",
        "pain_point": "AI integration, LLMs, MCP, production ML",
        "proof_points": "Looker Model Context Protocol (MCP) server integration, Amazon Bedrock, and routing PriceIQ statistical predictions into operational tools.",
    },
]


def owner_email(env=os.environ) -> str:
    """The admin address, resolved as `settings._resolve_admin_email` does."""
    for name in ("ADMIN_EMAIL", "OWNER_EMAIL"):
        value = env.get(name)
        if value is not None:
            return value.strip().lower()
    return DEFAULT_ADMIN_EMAIL


def foreign_seeded_profile_ids(rows, owner: str) -> list:
    """Ids of profiles holding the seed that are not the verified owner's.

    `rows` are `(profile_id, email, email_verified_at, narrative_anchors)`.
    """
    ids = []
    for profile_id, email, verified_at, anchors in rows:
        is_owner = bool(owner) and (email or "").strip().lower() == owner and verified_at is not None
        if not is_owner and anchors == SEEDED_NARRATIVE_ANCHORS:
            ids.append(profile_id)
    return ids


def upgrade() -> None:
    json_type = sa.JSON(none_as_null=True).with_variant(
        postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'
    )
    profiles = sa.table(
        'profiles',
        sa.column('id', sa.UUID()),
        sa.column('user_id', sa.UUID()),
        sa.column('narrative_anchors', json_type),
        schema='hunter',
    )
    users = sa.table(
        'users',
        sa.column('id', sa.UUID()),
        sa.column('email', sa.String()),
        sa.column('email_verified_at', sa.DateTime(timezone=True)),
    )
    bind = op.get_bind()
    # Hunter is staff-only, so this is a handful of rows: compare in Python,
    # which is exact across dialects and ignores JSON key order.
    rows = bind.execute(
        sa.select(profiles.c.id, users.c.email, users.c.email_verified_at, profiles.c.narrative_anchors)
        .select_from(profiles.join(users, users.c.id == profiles.c.user_id))
        .where(profiles.c.narrative_anchors.is_not(None))
    ).all()
    ids = foreign_seeded_profile_ids(rows, owner_email())
    if ids:
        bind.execute(
            profiles.update().where(profiles.c.id.in_(ids)).values(narrative_anchors=None)
        )


def downgrade() -> None:
    # Deliberately empty: the seeded pillars belonged to one user and are not
    # copied back into anyone else's profile.
    pass
