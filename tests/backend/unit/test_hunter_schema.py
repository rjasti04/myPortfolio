"""Tests for Hunter schema isolation, naming collisions, Alembic filter, and composite FKs (R1-R5)."""
from server.db.database import Base
from server.db.schemas import HUNTER_SCHEMA, include_name

EXPECTED_HUNTER_TABLES = {
    "profiles",
    "answers",
    "documents",
    "searches",
    "boards",
    "postings",
    "applications",
    "application_events",
    "ai_usage",
    "portal_accounts",
    "portal_secrets",
    "mail_connections",
    "mail_secrets",
    "mail_codes",
    "mail_messages",
    "mail_sender_rules",
    "status_suggestions",
}

EXPECTED_COMPOSITE_FK_PAIRS = [
    # (child_table, child_cols, parent_table, parent_cols)
    ("documents", ("parent_id", "user_id"), "documents", ("id", "user_id")),
    ("searches", ("master_document_id", "user_id"), "documents", ("id", "user_id")),
    ("postings", ("duplicate_of_id", "user_id"), "postings", ("id", "user_id")),
    ("postings", ("search_id", "user_id"), "searches", ("id", "user_id")),
    ("postings", ("source_message_id", "user_id"), "mail_messages", ("id", "user_id")),
    ("applications", ("posting_id", "user_id"), "postings", ("id", "user_id")),
    ("applications", ("search_id", "user_id"), "searches", ("id", "user_id")),
    ("applications", ("document_id", "user_id"), "documents", ("id", "user_id")),
    ("applications", ("cover_letter_document_id", "user_id"), "documents", ("id", "user_id")),
    ("applications", ("portal_account_id", "user_id"), "portal_accounts", ("id", "user_id")),
    ("application_events", ("application_id", "user_id"), "applications", ("id", "user_id")),
    ("portal_secrets", ("account_id", "user_id"), "portal_accounts", ("id", "user_id")),
    ("mail_secrets", ("connection_id", "user_id"), "mail_connections", ("id", "user_id")),
    ("mail_codes", ("portal_account_id", "user_id"), "portal_accounts", ("id", "user_id")),
    ("mail_codes", ("application_id", "user_id"), "applications", ("id", "user_id")),
    ("mail_messages", ("connection_id", "user_id"), "mail_connections", ("id", "user_id")),
    ("mail_messages", ("application_id", "user_id"), "applications", ("id", "user_id")),
    ("mail_messages", ("portal_account_id", "user_id"), "portal_accounts", ("id", "user_id")),
    ("status_suggestions", ("application_id", "user_id"), "applications", ("id", "user_id")),
]


def test_every_hunter_table_is_in_hunter_schema():
    """R1: All 17 Hunter tables declare schema='hunter'."""
    hunter_tables = {
        name: table
        for name, table in Base.metadata.tables.items()
        if table.schema == HUNTER_SCHEMA
    }
    # Metadata keys for schema-qualified tables are formatted as "schema.table"
    table_names = {table.name for table in hunter_tables.values()}
    assert table_names == EXPECTED_HUNTER_TABLES
    assert len(table_names) == 17


def test_no_name_collision_with_public():
    """R1: No Hunter table name equals a public table name."""
    public_tables = {
        table.name
        for table in Base.metadata.tables.values()
        if table.schema is None or table.schema == "public"
    }
    collisions = EXPECTED_HUNTER_TABLES.intersection(public_tables)
    assert not collisions, f"Hunter tables collide with public tables: {collisions}"


def test_include_name_filter():
    """R3: Alembic include_name predicate filters schemas correctly."""
    assert include_name("hunter", "schema") is True
    assert include_name(None, "schema") is True
    assert include_name("other", "schema") is False
    assert include_name("public", "schema") is False
    assert include_name("profiles", "table") is True
    assert include_name("users", "table") is True


def test_child_fks_are_user_composite():
    """R5: Every child table references its user-owned parent through a composite FK (parent_id, user_id)."""
    # Build lookup of constraints per table
    tables = {table.name: table for table in Base.metadata.tables.values() if table.schema == HUNTER_SCHEMA}

    for child_name, child_cols, parent_name, parent_cols in EXPECTED_COMPOSITE_FK_PAIRS:
        child_table = tables[child_name]
        parent_table = tables[parent_name]

        # Verify parent table has UNIQUE(id, user_id)
        has_unique_parent = any(
            tuple(col.name for col in uq.columns) == parent_cols
            for uq in parent_table.constraints
            if getattr(uq, "columns", None) is not None
        )
        assert has_unique_parent, f"Parent table {parent_name} missing UNIQUE constraint on {parent_cols}"

        # Verify composite foreign key exists on child table
        matched_fk = False
        for fk_c in child_table.foreign_key_constraints:
            constrained_cols = tuple(col.name for col in fk_c.columns)
            target_cols = tuple(elem.column.name for elem in fk_c.elements)
            target_table_name = fk_c.referred_table.name
            if (
                constrained_cols == child_cols
                and target_cols == parent_cols
                and target_table_name == parent_name
            ):
                matched_fk = True
                break

        assert matched_fk, (
            f"Child table {child_name} missing composite FK {child_cols} -> {parent_name}{parent_cols}"
        )
