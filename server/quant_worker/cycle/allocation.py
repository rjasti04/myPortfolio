"""Risk-drift re-allocation proposals (intent C1 step 4; R61, the worker's half).

`propose(cy)` runs at the end of `post_close`, after the day's NAV rows. For the
paper deployments (`status = paper`) it rebuilds each one's **realised** share
of account risk for each of the last `clusters.DRIFT_SESSIONS` sessions -
`clusters.risk_contributions` over the deployments' NAVs that session and the
covariance of their daily returns over the trailing `COV_WINDOW` sessions (at
least `MIN_OBSERVATIONS` complete rows) - and compares it with its budget share
(`clusters.cluster_budgets` over `clusters.assign_clusters`, normalised to
sum 1). When `clusters.drift_breach` holds (above 1.5 x budget for 21
sessions running) it writes a `risk_events` row - `scope = 'allocation'`,
`kind = 'risk_drift_reallocation'`, `action = 'propose_reallocation'`, the
contribution history summary and the suggested capital (current capital x
budget share / mean realised share) - and a P3 for the digest.

It never writes capital: the owner decides the proposal through the API
(`decision`, `decided_at` are the owner's columns). While one proposal for a
deployment is undecided no second one is written.
"""

from __future__ import annotations

import math
from decimal import Decimal
from typing import Any

import numpy as np
from sqlalchemy import select

from server.models.quant import QuantDeploymentNavDaily, QuantRiskEvent
from server.quant_worker.alloc import clusters
from server.quant_worker.catalog import registry
from server.quant_worker.cycle.events import write_risk_event

KIND = "risk_drift_reallocation"
ACTION = "propose_reallocation"
COV_WINDOW = 63
MIN_OBSERVATIONS = 20
HISTORY = COV_WINDOW + clusters.DRIFT_SESSIONS + 5
ACCOUNT_VOL_TARGET = 0.10


async def _navs(cy, ids) -> tuple[np.ndarray, np.ndarray]:
    """(navs, returns), each (T, K) by session up to and including this one; NaN where missing."""
    async with cy.factory() as session:
        found = (await session.execute(
            select(QuantDeploymentNavDaily.deployment_id, QuantDeploymentNavDaily.session_date,
                   QuantDeploymentNavDaily.nav, QuantDeploymentNavDaily.daily_return)
            .where(QuantDeploymentNavDaily.deployment_id.in_(ids), QuantDeploymentNavDaily.session_date <= cy.day)
        )).all()
    days = sorted({r[1] for r in found})[-HISTORY:]
    index, col = {d: i for i, d in enumerate(days)}, {d: k for k, d in enumerate(ids)}
    navs = np.full((len(days), len(ids)), np.nan)
    rets = np.full((len(days), len(ids)), np.nan)
    for dep_id, day, nav, ret in found:
        if day in index:
            navs[index[day], col[dep_id]] = float(nav)
            if ret is not None:
                rets[index[day], col[dep_id]] = float(ret)
    return navs, rets


def contribution_history(navs: np.ndarray, rets: np.ndarray, sessions: int = clusters.DRIFT_SESSIONS) -> np.ndarray:
    """(sessions, K) realised risk-contribution shares, oldest first; a NaN row where one cannot be computed."""
    t_total, k = navs.shape
    out = np.full((sessions, k), np.nan)
    for i, t in enumerate(range(t_total - sessions, t_total)):
        if t < 0:
            continue
        window = rets[max(0, t - COV_WINDOW + 1): t + 1]
        window = window[np.all(np.isfinite(window), axis=1)]
        weights = navs[t]
        if window.shape[0] < MIN_OBSERVATIONS or not np.all(np.isfinite(weights)) or not weights.sum() > 0:
            continue
        cov = np.atleast_2d(np.cov(window, rowvar=False))
        shares = clusters.risk_contributions(weights / weights.sum(), cov)
        if np.any(shares):
            out[i] = shares
    return out


def budget_shares(deps, rets: np.ndarray) -> list[float]:
    families = [registry.spec(d.template).family for d in deps]
    kinds = [registry.spec(d.template).universe_kind for d in deps]
    ids = clusters.assign_clusters(np.nan_to_num(rets[-clusters.CLUSTER_WINDOW:], nan=0.0) if rets.size else rets,
                                   families, kinds, [d.cluster_override for d in deps])
    budgets = clusters.cluster_budgets(ids, ACCOUNT_VOL_TARGET)
    total = sum(budgets)
    return [b / total for b in budgets]


async def _open_proposals(cy, ids) -> set:
    async with cy.factory() as session:
        return set((await session.execute(
            select(QuantRiskEvent.deployment_id).where(
                QuantRiskEvent.scope == "allocation", QuantRiskEvent.kind == KIND,
                QuantRiskEvent.decision.is_(None), QuantRiskEvent.deployment_id.in_(ids)))).scalars())


async def propose(cy) -> list[Any]:
    """Write a proposal for each paper deployment in a 21-session drift breach. Returns their ids."""
    deps = [d for d in cy.ctx.paper_book if d.status == "paper"]
    if len(deps) < 2:
        return []  # a lone deployment carries all the risk its budget allows
    ids = [d.id for d in deps]
    navs, rets = await _navs(cy, ids)
    if navs.shape[0] < clusters.DRIFT_SESSIONS:
        return []
    history = contribution_history(navs, rets)
    try:
        shares = budget_shares(deps, rets)
    except (ValueError, KeyError):
        return []
    breached = clusters.drift_breaches(history, shares)
    if not any(breached):
        return []
    open_ = await _open_proposals(cy, ids)
    proposed = []
    async with cy.factory() as session:
        for k, dep in enumerate(deps):
            if not breached[k] or dep.id in open_:
                continue
            series = history[:, k]
            mean = float(np.mean(series))
            capital = Decimal(dep.funding)
            suggested = (capital * Decimal(repr(shares[k] / mean))).quantize(Decimal("0.01")) \
                if mean > 0 and math.isfinite(mean) else None
            detail = {
                "budget_share": shares[k], "multiple": clusters.DRIFT_MULTIPLE, "sessions": clusters.DRIFT_SESSIONS,
                "contribution": {"mean": mean, "min": float(np.min(series)), "max": float(np.max(series)),
                                 "last": float(series[-1])},
                "current_capital": str(capital), "suggested_capital": None if suggested is None else str(suggested),
                "applied_by": "owner",
            }
            await write_risk_event(session, scope="allocation", kind=KIND, action=ACTION, cycle_id=cy.id,
                                   session_date=cy.day, now=cy.now(), deployment_id=dep.id, detail=detail)
            proposed.append(dep.id)
            cy.alert(f"worker:reallocation:{dep.id}", "P3", KIND,
                     f"{dep.name} has carried over 1.5x its risk budget for 21 sessions; a re-allocation is proposed",
                     {"cycle_id": cy.id, "suggested_capital": detail["suggested_capital"]})
        await session.commit()
    return proposed
