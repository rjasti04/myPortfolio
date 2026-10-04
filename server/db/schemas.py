"""Database schema constants and Alembic filter predicates.

ADR-027 / Hunter copilot: Hunter tables reside in a dedicated PostgreSQL
schema (`hunter`) rather than `public`, keeping a clean security and operational
boundary.
"""
from typing import Any

HUNTER_SCHEMA = "hunter"


def include_name(name: str | None, type_: str, parent_names: dict[str, Any] | None = None) -> bool:
    """Alembic include_name predicate.

    - When type_ == "schema": compare only the default schema (None) and "hunter".
      Any foreign or extension schema (e.g. pg_catalog, information_schema, etc.)
      is ignored during autogenerate and schema comparison.
    - For all other database object types (table, column, index): include them.
    """
    if type_ == "schema":
        return name in (None, HUNTER_SCHEMA)
    return True
