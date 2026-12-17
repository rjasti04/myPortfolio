"""Shared helpers for the Quant API suites (`test_quant_routes.py`, `test_quant_deployments.py`).

Not a conftest, for the reason `tests/backend/helpers.py` gives. The API suites run on the
shared session database, so `reset_quant` empties every `quant` table before and after each
test: a kill switch or a global limit left behind would change the next test's readiness.
"""

import uuid
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Optional

import pyotp
from sqlalchemy import delete, select, update

from server.config import settings
from server.models.quant import (
    QUANT_MODELS,
    QuantBacktestRun,
    QuantDataSnapshot,
    QuantDeployment,
    QuantDeploymentVersion,
    QuantInstrument,
    QuantJob,
)
from server.models.quant._base import JOB_PRIORITIES
from server.models.user import User
from tests.backend.hunter_helpers import Account, db_session, make_account

BASE = "/api/quant"
PREREG = {
    "hypothesis": "Ten-month SMA timing on two trending funds beats holding them after costs.",
    "metrics": ["return_risk.sharpe"],
    "max_drawdown_limit": 0.4,
}
LIMITS = {"allocated_capital": 10000, "max_order_notional": 1000, "max_daily_notional": 2000,
          "max_position_notional": 5000}
GLOBAL = {"total_capital_cap": 100000, "max_order_notional": 5000, "max_daily_notional": 10000,
          "max_active_deployments": 5, "account_vol_target": 0.10}


def enable(monkeypatch, *, paper: bool = True) -> None:
    monkeypatch.setattr(settings, "QUANT_ENABLED", True)
    monkeypatch.setattr(settings, "QUANT_PAPER_TRADING_ENABLED", paper)


async def reset_quant() -> None:
    async with db_session() as db:
        await db.execute(update(QuantDeployment).values(active_version=None, activation_backtest_run_id=None))
        tables = [m.__table__ for m in QUANT_MODELS]
        order = [t for t in reversed(QuantDeployment.metadata.sorted_tables) if t in tables]
        for table in order:
            await db.execute(delete(table))
        await db.commit()


@dataclass
class Ctx:
    client: object
    admin: Account
    snapshot_id: uuid.UUID
    monkeypatch: object

    @property
    def headers(self):
        return self.admin.headers


async def admin_account(client, monkeypatch, label: str = "quant-admin") -> Account:
    return await make_account(client, label, role="admin", monkeypatch=monkeypatch)


async def quant_step_up(client, account: Account, path: str = f"{BASE}/step-up"):
    """A fresh grant on the caller's session (the TOTP step is reset so a code can repeat)."""
    async with db_session() as db:
        user = await db.scalar(select(User).where(User.id == account.user_id))
        user.totp_last_step = None
        await db.commit()
    from server.services import auth_service

    body = {"password": "Str0ngPassw0rd!", "code": pyotp.TOTP(account.totp_secret).at(auth_service._totp_time())}
    return await client.post(path, json=body, headers=account.headers)


async def seed_snapshot(status: str = "passed", session_date: date = date(2026, 11, 27)) -> uuid.UUID:
    snapshot_id = uuid.uuid4()
    async with db_session() as db:
        db.add(QuantDataSnapshot(id=snapshot_id, kind="daily", session_date=session_date, status=status,
                                 checksum="0" * 64, created_at=datetime.now(timezone.utc)))
        await db.commit()
    return snapshot_id


_PERMA = iter(range(100_000, 10_000_000))


async def seed_instrument(snapshot_id, ticker: str, *, table: str = "SFP", sessions: int = 2000,
                          mdv: Optional[float] = 1e8, delisted: bool = False, tradable: Optional[bool] = None,
                          fractionable: Optional[bool] = None, last: date = date(2026, 11, 27),
                          permaticker: Optional[int] = None) -> int:
    perma = permaticker or next(_PERMA)
    checked = None if tradable is None else datetime.now(timezone.utc)
    async with db_session() as db:
        db.add(QuantInstrument(
            permaticker=perma, ticker=ticker, table_name=table, category="ETF" if table == "SFP" else "Domestic",
            exchange="NYSEARCA", is_delisted=delisted, first_price_date=last - timedelta(days=sessions * 7 // 5),
            last_price_date=last, sessions=sessions, median_dollar_volume=mdv, snapshot_id=snapshot_id,
            alpaca_tradable=tradable, alpaca_fractionable=fractionable, alpaca_checked_at=checked,
        ))
        await db.commit()
    return perma


async def seed_funds(snapshot_id, tickers) -> None:
    for ticker in tickers:
        await seed_instrument(snapshot_id, ticker, tradable=True, fractionable=True)


async def setup(client, monkeypatch, *, funds=("SPY", "TLT", "GLD", "IEF", "EFA", "DBC"), paper: bool = True) -> Ctx:
    enable(monkeypatch, paper=paper)
    admin = await admin_account(client, monkeypatch)
    snapshot_id = await seed_snapshot()
    await seed_funds(snapshot_id, funds)
    return Ctx(client=client, admin=admin, snapshot_id=snapshot_id, monkeypatch=monkeypatch)


async def create(ctx: Ctx, name: Optional[str] = None, *, template: str = "sma_timing",
                 tickers=("SPY", "TLT"), params=None, universe=None, expect: int = 201) -> dict:
    body = {"name": name or f"d-{uuid.uuid4().hex[:8]}", "template": template, "params": params or {},
            "universe": universe or {"kind": "custom", "tickers": list(tickers)}}
    response = await ctx.client.post(f"{BASE}/deployments", json=body, headers=ctx.headers)
    assert response.status_code == expect, response.text
    return response.json()


async def preregister(ctx: Ctx, deployment_id) -> dict:
    response = await ctx.client.put(f"{BASE}/deployments/{deployment_id}/preregistration", json=PREREG,
                                    headers=ctx.headers)
    assert response.status_code == 200, response.text
    return response.json()


async def seed_run(version_id, snapshot_id, config_hash: str, *, status: str = "succeeded",
                   verdict: Optional[str] = "validated", sensitivity=None, diagnostics=None,
                   created_at: Optional[datetime] = None, job_id=None) -> uuid.UUID:
    run_id = uuid.uuid4()
    now = created_at or datetime.now(timezone.utc)
    async with db_session() as db:
        db.add(QuantBacktestRun(
            id=run_id, deployment_version_id=uuid.UUID(str(version_id)), snapshot_id=uuid.UUID(str(snapshot_id)),
            config_hash=config_hash, job_id=job_id,
            status=status, verdict=verdict, sensitivity=sensitivity, diagnostics=diagnostics,
            start_date=date(2012, 1, 3),
            end_date=date(2023, 11, 30), metrics={"sharpe": 0.61, "cagr": 0.07}, created_at=now, updated_at=now,
            finished_at=now if status != "running" else None,
        ))
        await db.commit()
    return run_id


async def seed_job(kind: str = "backtest", *, status: str = "running", error: Optional[str] = None,
                   dedupe_key: Optional[str] = None, created_at: Optional[datetime] = None) -> uuid.UUID:
    """A job row as the worker leaves it; a run points at it by `seed_run(..., job_id=)`."""
    job_id = uuid.uuid4()
    now = created_at or datetime.now(timezone.utc)
    async with db_session() as db:
        db.add(QuantJob(id=job_id, kind=kind, priority=JOB_PRIORITIES[kind], status=status, payload={}, error=error,
                        dedupe_key=dedupe_key, created_at=now, updated_at=now,
                        finished_at=None if status in ("queued", "running") else now))
        await db.commit()
    return job_id


async def put_limits(ctx: Ctx, deployment_id, *, glob: bool = True, **override):
    if glob:
        response = await ctx.client.put(f"{BASE}/limits", json=GLOBAL, headers=ctx.headers)
        assert response.status_code == 200, response.text
    response = await ctx.client.put(f"{BASE}/deployments/{deployment_id}/limits", json={**LIMITS, **override},
                                    headers=ctx.headers)
    assert response.status_code == 200, response.text
    return response.json()


async def ready(ctx: Ctx, name: Optional[str] = None, *, verdict: Optional[str] = "validated", **create_kw) -> dict:
    """A deployment `/activate` would accept: pre-registered, backtested, limits set."""
    out = await create(ctx, name, **create_kw)
    await preregister(ctx, out["id"])
    version = out["current_version"]
    run_id = await seed_run(version["id"], ctx.snapshot_id, version["config_hash"], verdict=verdict)
    await put_limits(ctx, out["id"])
    out["run_id"] = run_id
    return out


async def set_deployment(deployment_id, **values) -> None:
    async with db_session() as db:
        await db.execute(update(QuantDeployment).where(QuantDeployment.id == uuid.UUID(str(deployment_id)))
                         .values(**values))
        await db.commit()


async def version_row(version_id) -> QuantDeploymentVersion:
    async with db_session() as db:
        return await db.get(QuantDeploymentVersion, uuid.UUID(str(version_id)))
