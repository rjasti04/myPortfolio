"""`hunter.sponsor_imports` and `hunter.sponsor_employers`: public USCIS H-1B
Employer Data Hub and DOL OFLC LCA figures (spec Revision 4, R116-R118).

Global, like `boards`: one copy serves every user, loaded by an operator CLI
(`python -m server.services.hunter.sponsors import`), so neither table has a
`user_id`.
"""

import sqlalchemy as sa
from sqlalchemy import CheckConstraint, Column, DateTime, ForeignKey, Index, Integer, Numeric, SmallInteger, String

from server.db.database import Base
from server.db.schemas import HUNTER_SCHEMA
from server.models.hunter._base import JSONType, TimestampMixin, hunter_table, in_list, uuid_pk

SPONSOR_SOURCES = ("uscis_hub", "dol_lca")
# The per-employer counters, each INTEGER NOT NULL DEFAULT 0 and never negative.
SPONSOR_COUNT_COLUMNS = (
    "initial_approvals", "initial_denials", "continuing_approvals", "continuing_denials",
    "lca_certified", "lca_denied", "lca_withdrawn",
)


class HunterSponsorImport(TimestampMixin, Base):
    """One loaded file. A run replaces its source and fiscal year whole."""

    __tablename__ = "sponsor_imports"

    id = uuid_pk()
    source = Column(String(12), nullable=False)
    fiscal_year = Column(SmallInteger, nullable=False)
    filename = Column(String(255), nullable=False)
    sha256 = Column(sa.CHAR(64), nullable=False)
    rows_read = Column(Integer, nullable=False, default=0, server_default=sa.text("0"))
    rows_loaded = Column(Integer, nullable=False, default=0, server_default=sa.text("0"))
    employers = Column(Integer, nullable=False, default=0, server_default=sa.text("0"))
    imported_at = Column(DateTime(timezone=True), nullable=False, server_default=sa.func.now())

    __table_args__ = (
        sa.UniqueConstraint("source", "fiscal_year", name="uq_hunter_sponsor_imports_source_year"),
        CheckConstraint(in_list("source", SPONSOR_SOURCES), name="ck_hunter_sponsor_imports_source"),
        CheckConstraint("fiscal_year BETWEEN 2000 AND 2100", name="ck_hunter_sponsor_imports_fiscal_year"),
        {"schema": HUNTER_SCHEMA},
    )


def _count() -> Column:
    return Column(Integer, nullable=False, default=0, server_default=sa.text("0"))


class HunterSponsorEmployer(TimestampMixin, Base):
    """One employer's figures for one source and fiscal year, keyed by
    `links.company_key(name)` so a posting's `company_key` matches it."""

    __tablename__ = "sponsor_employers"

    id = uuid_pk()
    import_id = Column(
        sa.UUID(as_uuid=True),
        ForeignKey(
            f"{hunter_table('sponsor_imports')}.id",
            ondelete="CASCADE",
            name="fk_hunter_sponsor_employers_import_id",
        ),
        nullable=False,
    )
    source = Column(String(12), nullable=False)
    fiscal_year = Column(SmallInteger, nullable=False)
    name_key = Column(String(200), nullable=False)
    display_name = Column(String(300), nullable=False)
    state = Column(String(2), nullable=True)
    initial_approvals = _count()
    initial_denials = _count()
    continuing_approvals = _count()
    continuing_denials = _count()
    lca_certified = _count()
    lca_denied = _count()
    lca_withdrawn = _count()
    # Annualised offered wage (LCA files only).
    wage_median = Column(Numeric(12, 2), nullable=True)
    top_titles = Column(JSONType, nullable=True)

    __table_args__ = (
        sa.UniqueConstraint("name_key", "fiscal_year", "source", name="uq_hunter_sponsor_employers_key_year_source"),
        Index("ix_hunter_sponsor_employers_name_key", "name_key"),
        CheckConstraint(in_list("source", SPONSOR_SOURCES), name="ck_hunter_sponsor_employers_source"),
        CheckConstraint(
            " AND ".join(f"{column} >= 0" for column in SPONSOR_COUNT_COLUMNS),
            name="ck_hunter_sponsor_employers_counts",
        ),
        {"schema": HUNTER_SCHEMA},
    )
