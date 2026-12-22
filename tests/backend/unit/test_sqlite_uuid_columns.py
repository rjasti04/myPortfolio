"""A UUID that reads as a number survives the in-memory SQLite the suite runs on.

`sqlalchemy.UUID` renders as `UUID` in SQLite's DDL. SQLite does not know the type,
so the column takes NUMERIC affinity, and a value stored without its dashes that
reads as a number - all digits, or digits around one `e` - is kept as a float:
`12345678…` came back as `1.2345678123441238e+31`, and one with a large exponent as
`inf`. About three random ids in two million look like that, so a run failed now and
then with `'float' object has no attribute 'replace'`, in whichever test drew the id.

`tests/backend/conftest.py` declares the columns `CHAR(32)` on SQLite instead, which
is what SQLAlchemy itself does for its portable `Uuid`. PostgreSQL has a real `uuid`
type and is not touched.
"""

from __future__ import annotations

import uuid

import pytest
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql, sqlite

from server.db.database import Base
from server.models.session import UserSession

NUMERIC_LOOKING = {
    "all-digits": "12345678-1234-4123-8123-456781234123",
    "exponent-overflows": "12345678-1234-4e23-8123-456781234123",
    "small-exponent": "12345678-1234-4123-8123-456781234e12",
    "leading-zeros": "00000000-0000-4000-8000-000000000012",
}


@pytest.mark.asyncio
@pytest.mark.parametrize("value", NUMERIC_LOOKING.values(), ids=NUMERIC_LOOKING.keys())
async def test_numeric_looking_id_round_trips(db_session, value: str) -> None:
    session_id = uuid.UUID(value)
    db_session.add(UserSession(session_id=session_id, ip_address="203.0.113.7"))
    await db_session.flush()
    db_session.expunge_all()
    try:
        found = (
            await db_session.execute(
                sa.select(UserSession.session_id).where(UserSession.session_id == session_id)
            )
        ).scalar_one()
        assert found == session_id
        if db_session.get_bind().dialect.name == "sqlite":
            stored = (
                await db_session.execute(
                    sa.text("SELECT typeof(session_id) FROM user_sessions WHERE session_id = :id"),
                    {"id": session_id.hex},
                )
            ).scalar_one()
            assert stored == "text"
    finally:
        await db_session.rollback()


def test_every_uuid_column_is_text_on_sqlite_and_uuid_on_postgresql() -> None:
    columns = [
        column
        for table in Base.metadata.tables.values()
        for column in table.columns
        if isinstance(column.type, sa.Uuid)
    ]
    assert columns, "no UUID column found: the check would pass on nothing"
    for column in columns:
        assert column.type.compile(sqlite.dialect()) == "CHAR(32)", column
        assert column.type.compile(postgresql.dialect()) == "UUID", column
