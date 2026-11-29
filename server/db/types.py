"""Column types shared by more than one schema's models.

`JSONType` started in `server/models/hunter/_base.py`; Quant's tables use it
too, so it lives here and Hunter's base re-exports it under the same name.
Moving it changes no DDL: the type object is the same, so `alembic check`
sees no drift in either schema.
"""

from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.types import JSON

# JSONB on PostgreSQL, plain JSON on SQLite (the test suite).
# `none_as_null`: Python None is written as SQL NULL, not the JSON text `null`.
# Hunter's answers CHECK constraint (normal => value_json NOT NULL) and Quant's
# write-once `deployment_versions.preregistration` both depend on that
# distinction being real.
JSONType = JSON(none_as_null=True).with_variant(JSONB(none_as_null=True), "postgresql")
