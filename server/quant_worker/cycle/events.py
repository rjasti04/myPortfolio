"""The cycle's audit rows: `events` and `risk_events`, and the JSON they carry.

Every `events` row a cycle writes carries its `cycle_id` and `code_version`
(Q9). `risk_events` is written by a Core INSERT naming only
`RISK_EVENT_INSERT_COLUMNS` - the owner's decision columns are not in the
worker's grant (R2), and the ORM would name them.
"""

from __future__ import annotations

import datetime as dt
import math
import uuid
from decimal import Decimal
from typing import Any, Mapping, Optional

from sqlalchemy import insert
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.quant import QuantEvent, QuantRiskEvent


def jsonable(value: Any) -> Any:
    """Decimals as strings, dates as ISO text, UUIDs as strings, non-finite floats as None."""
    if isinstance(value, Mapping):
        return {str(k): jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, set, frozenset)):
        return [jsonable(v) for v in value]
    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, (dt.datetime, dt.date)):
        return value.isoformat()
    if isinstance(value, uuid.UUID):
        return str(value)
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if hasattr(value, "item") and callable(value.item):  # a NumPy scalar
        return jsonable(value.item())
    return value


async def write_event(
    session: AsyncSession, *, kind: str, cycle_id: str, code_version: str, now: dt.datetime,
    payload: Optional[Mapping[str, Any]] = None, deployment_id=None, job_id=None,
) -> None:
    """Add one `events` row to `session` (the caller commits)."""
    await session.execute(insert(QuantEvent).values(
        id=uuid.uuid4(), occurred_at=now, kind=kind[:64], deployment_id=deployment_id, job_id=job_id,
        cycle_id=cycle_id[:64], code_version=code_version[:64], payload=None if payload is None else jsonable(payload),
    ))


async def write_risk_event(
    session: AsyncSession, *, scope: str, kind: str, cycle_id: str, session_date: dt.date, now: dt.datetime,
    action: Optional[str] = None, detail: Optional[Mapping[str, Any]] = None, deployment_id=None,
) -> None:
    """Add one `risk_events` row, naming only the worker's INSERT columns (the caller commits)."""
    await session.execute(insert(QuantRiskEvent.__table__).values(
        id=uuid.uuid4(), deployment_id=deployment_id, scope=scope, kind=kind[:64],
        action=None if action is None else action[:64], detail=None if detail is None else jsonable(detail),
        cycle_id=cycle_id[:64], session_date=session_date, occurred_at=now,
    ))
