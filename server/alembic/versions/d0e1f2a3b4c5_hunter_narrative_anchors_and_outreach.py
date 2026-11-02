"""hunter narrative anchors and outreach drafts

Hunter Domain Bridge Strategy & Multi-Channel Outreach Engine:
- `hunter.profiles.narrative_anchors`: candidate's strategic narrative pillars
  (Scale/Real-Time, In-House/Vendor Replacement, Customer 360/MDM, AI/Bedrock).
  Seeds existing profiles with Rajeev's 4 core pillars.
- `hunter.applications.outreach_drafts`: generated multi-channel outreach assets
  (Application Note, LinkedIn DM, Cold Email).

Both columns are nullable JSONB/JSON, so previous releases run against this schema
unchanged (production rollback restores code, not schema).

Revision ID: d0e1f2a3b4c5
Revises: c9d0e1f2a3b4
"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'd0e1f2a3b4c5'
down_revision: Union[str, Sequence[str], None] = 'c9d0e1f2a3b4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

DEFAULT_NARRATIVE_ANCHORS = [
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


def upgrade() -> None:
    json_type = sa.JSON(none_as_null=True).with_variant(
        postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'
    )
    op.add_column('profiles', sa.Column('narrative_anchors', json_type, nullable=True), schema='hunter')
    op.add_column('applications', sa.Column('outreach_drafts', json_type, nullable=True), schema='hunter')

    profiles_table = sa.table(
        'profiles',
        sa.column('narrative_anchors', json_type),
        schema='hunter',
    )
    op.execute(
        profiles_table.update()
        .where(profiles_table.c.narrative_anchors.is_(None))
        .values(narrative_anchors=DEFAULT_NARRATIVE_ANCHORS)
    )


def downgrade() -> None:
    op.drop_column('applications', 'outreach_drafts', schema='hunter')
    op.drop_column('profiles', 'narrative_anchors', schema='hunter')

