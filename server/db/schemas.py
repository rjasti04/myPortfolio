"""The Postgres schemas the models live in, and which of them alembic compares.

Hunter's tables live in a schema of their own (ADR-027) rather than as
`job_*` tables in `public`: the boundary is visible in every query plan, a
Phase-2 worker role can be granted USAGE on `hunter` and nothing else, and
Hunter can be backed up or purged without touching the site's own tables.
Everything else stays in the connection's default schema.
"""

HUNTER_SCHEMA = "hunter"

# None is the connection's default schema - `public` in every deployment so far.
# Any other schema in the database (a DBA's scratch space, an extension's) is
# not this project's to diff, and autogenerate would otherwise propose dropping
# every table in it.
MANAGED_SCHEMAS = frozenset({None, HUNTER_SCHEMA})


def include_name(name, type_, parent_names=None) -> bool:
    """alembic's `include_name` hook: compare our two schemas, ignore the rest.

    Only schema names are filtered. Tables, indexes and constraints inside a
    managed schema are always compared, which is what lets `alembic check`
    catch a Hunter model changed without a migration.
    """
    if type_ == "schema":
        return name in MANAGED_SCHEMAS
    return True
