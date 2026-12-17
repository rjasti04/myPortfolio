"""`/api/quant/*`: the guards (R42-R45, as amended by ADR-037) and the account-wide controls (step 12c).

R42 and R43 are generated from the app's own OpenAPI document, so a route added later is
covered without touching this file. R44 runs each risk-increasing action twice - refused
with 403 `step_up_required` without a grant, accepted with one - and each risk-reducing
action once, with no grant held.
"""

import inspect
import uuid
from datetime import date, datetime, timedelta, timezone

import pytest
import pytest_asyncio
from sqlalchemy import select

from server.auth.dependencies import require_admin, require_permission
from server.auth.permissions import Permission
from server.main import app
from server.models.quant import QuantAlert, QuantDeployment, QuantFill, QuantJob, QuantRiskBudget
from server.models.token import RefreshToken
from server.services.hunter.step_up import require_step_up
from server.services.quant import research
from tests.backend.hunter_helpers import db_session, make_account
from tests.backend.hunter_helpers import step_up as hunter_step_up
from tests.backend.quant.quant_api_helpers import (
    BASE,
    GLOBAL,
    LIMITS,
    PREREG,
    create,
    enable,
    put_limits,
    quant_step_up,
    ready,
    reset_quant,
    seed_funds,
    seed_job,
    seed_run,
    set_deployment,
    setup,
)

STEP_UP = "step_up_required"
NOT_PERMITTED = "Not permitted."


@pytest_asyncio.fixture(autouse=True)
async def _clean_quant(setup_db):
    """The suite shares one database: no Quant row outlives a test."""
    await reset_quant()
    yield
    await reset_quant()


def _templated_operations():
    """(method, OpenAPI path, concrete path) for every Quant route."""
    out = []
    for path, methods in app.openapi()["paths"].items():
        if not path.startswith(BASE):
            continue
        concrete = path.replace("{deployment_id}", str(uuid.uuid4())).replace("{run_id}", str(uuid.uuid4()))
        concrete = concrete.replace("{job_id}", str(uuid.uuid4())).replace("{alert_id}", str(uuid.uuid4()))
        for method in methods:
            out.append((method.upper(), path, concrete))
    return out


def _quant_operations():
    return [(method, concrete) for method, _path, concrete in _templated_operations()]


# Trading controls (superuser-permissions spec R9): admin-only even for a
# superuser holding Quant, who has research access to everything else.
ADMIN_ONLY = {
    ("POST", f"{BASE}/step-up"),
    ("POST", f"{BASE}/deployments/{{deployment_id}}/activate"),
    ("POST", f"{BASE}/deployments/{{deployment_id}}/pause"),
    ("POST", f"{BASE}/deployments/{{deployment_id}}/stop"),
    ("PUT", f"{BASE}/deployments/{{deployment_id}}/limits"),
    ("PUT", f"{BASE}/deployments/{{deployment_id}}/risk"),
    ("PUT", f"{BASE}/limits"),
    ("PUT", f"{BASE}/portfolio-limits"),
    ("PUT", f"{BASE}/budgets"),
    ("POST", f"{BASE}/kill-switch"),
    ("POST", f"{BASE}/alerts/{{alert_id}}/ack"),
}


async def _call(client, method, path, headers=None):
    kwargs = {"headers": headers or {}}
    if method in ("POST", "PUT", "PATCH"):
        kwargs["json"] = {}
    return await client.request(method, path, **kwargs)


def test_every_quant_route_is_listed():
    operations = _quant_operations()
    assert len(operations) >= 37
    assert ("POST", f"{BASE}/step-up") in operations


def test_the_admin_only_set_names_real_routes():
    templates = {(method, path) for method, path, _ in _templated_operations()}
    assert ADMIN_ONLY <= templates


@pytest.mark.asyncio
async def test_auth_matrix(async_client, monkeypatch):
    """R42 as amended (R9): anonymous 401; a user and a superuser holding every
    permission but Quant 403; a Quant-only superuser 403 on exactly the trading
    controls and past the guard everywhere else; the admin past it everywhere."""
    enable(monkeypatch)
    user = await make_account(async_client, "quant-user", role="user")
    others = await make_account(
        async_client, "quant-super-others", permissions=[p for p in Permission if p is not Permission.QUANT]
    )
    researcher = await make_account(async_client, "quant-super-research", permissions=[Permission.QUANT])
    admin = await make_account(async_client, "quant-admin", role="admin", monkeypatch=monkeypatch)
    failures = []
    for method, template, path in _templated_operations():
        anonymous = await _call(async_client, method, path)
        if anonymous.status_code != 401:
            failures.append((method, path, "anonymous", anonymous.status_code))
        for label, account in (("user", user), ("superuser without quant", others)):
            response = await _call(async_client, method, path, account.headers)
            if response.status_code != 403 or response.json().get("detail") != NOT_PERMITTED:
                failures.append((method, path, label, response.status_code))
        response = await _call(async_client, method, path, researcher.headers)
        refused = response.status_code == 403 and response.json().get("detail") == NOT_PERMITTED
        if refused != ((method, template) in ADMIN_ONLY) or response.status_code in (401,) or response.status_code >= 500:
            failures.append((method, path, "quant superuser", response.status_code))
        response = await _call(async_client, method, path, admin.headers)
        refused = response.status_code == 403 and response.json().get("detail") == NOT_PERMITTED
        if response.status_code == 401 or refused or response.status_code >= 500:
            failures.append((method, path, "admin", response.status_code))
        elif response.status_code == 403:
            assert response.json()["detail"] == STEP_UP, (method, path)
    assert failures == []


@pytest.mark.asyncio
async def test_disabled_is_404(async_client, monkeypatch):
    """R43: with QUANT_ENABLED off every route is 404 before auth - for anonymous and admin alike."""
    admin = await make_account(async_client, "quant-admin-off", role="admin", monkeypatch=monkeypatch)
    researcher = await make_account(async_client, "quant-super-off", permissions=[Permission.QUANT])
    others = await make_account(
        async_client, "quant-others-off", permissions=[p for p in Permission if p is not Permission.QUANT]
    )
    from server.config import settings

    monkeypatch.setattr(settings, "QUANT_ENABLED", False)
    for method, path in _quant_operations():
        for headers in ({}, admin.headers, researcher.headers, others.headers):
            response = await _call(async_client, method, path, headers)
            assert response.status_code == 404, (method, path, response.status_code)
            assert response.json() == {"detail": "not_found"}
    # Also under the root mount (the router is included twice).
    response = await async_client.get("/quant/catalog", headers=admin.headers)
    assert response.status_code == 404


# --- R44 ----------------------------------------------------------------------------------------


async def _deployment(ctx, **kw):
    return await create(ctx, **kw)


async def _activate(ctx):
    d = await ready(ctx)
    return lambda: ctx.client.post(f"{BASE}/deployments/{d['id']}/activate", headers=ctx.headers)


async def _raise_deployment_limit(ctx):
    d = await _deployment(ctx)
    await put_limits(ctx, d["id"])
    body = {**LIMITS, "allocated_capital": 20000}
    return lambda: ctx.client.put(f"{BASE}/deployments/{d['id']}/limits", json=body, headers=ctx.headers)


async def _raise_global_limit(ctx):
    assert (await ctx.client.put(f"{BASE}/limits", json=GLOBAL, headers=ctx.headers)).status_code == 200
    body = {**GLOBAL, "max_active_deployments": 6}
    return lambda: ctx.client.put(f"{BASE}/limits", json=body, headers=ctx.headers)


def _risk_case(first, second):
    async def prepare(ctx):
        d = await _deployment(ctx)
        if first is not None:
            response = await ctx.client.put(f"{BASE}/deployments/{d['id']}/risk", json=first, headers=ctx.headers)
            assert response.status_code == 200, response.text
        return lambda: ctx.client.put(f"{BASE}/deployments/{d['id']}/risk", json=second, headers=ctx.headers)

    return prepare


async def _portfolio_toward_c2(ctx):
    tight = {"limits": [{"limit_key": "gross_exposure", "soft": 0.9, "hard": 0.95}]}
    assert (await ctx.client.put(f"{BASE}/portfolio-limits", json=tight, headers=ctx.headers)).status_code == 200
    back = {"limits": [{"limit_key": "gross_exposure", "soft": 0.9, "hard": 1.0}]}
    return lambda: ctx.client.put(f"{BASE}/portfolio-limits", json=back, headers=ctx.headers)


async def _portfolio_tighten(ctx):
    tight = {"limits": [{"limit_key": "deployment_daily_loss", "hard": -0.03}]}
    return lambda: ctx.client.put(f"{BASE}/portfolio-limits", json=tight, headers=ctx.headers)


async def _seed_budget(deployment_id, budget_vol, cluster=None):
    async with db_session() as db:
        db.add(QuantRiskBudget(deployment_id=uuid.UUID(deployment_id), budget_vol=budget_vol,
                               cluster_override=cluster))
        await db.commit()


def _budget_case(existing, new):
    async def prepare(ctx):
        d = await _deployment(ctx)
        if existing is not None:
            await _seed_budget(d["id"], existing)
        body = {"budgets": [{"deployment_id": d["id"], "budget_vol": new}]}
        return lambda: ctx.client.put(f"{BASE}/budgets", json=body, headers=ctx.headers)

    return prepare


async def _release_kill_switch(ctx):
    engage = await ctx.client.post(f"{BASE}/kill-switch", json={"engaged": True, "reason": "drill"},
                                   headers=ctx.headers)
    assert engage.status_code == 200 and engage.json()["kill_switch_engaged"] is True
    return lambda: ctx.client.post(f"{BASE}/kill-switch", json={"engaged": False}, headers=ctx.headers)


async def _engage_kill_switch(ctx):
    return lambda: ctx.client.post(f"{BASE}/kill-switch", json={"engaged": True}, headers=ctx.headers)


def _stop_case(body):
    async def prepare(ctx):
        d = await _deployment(ctx)
        return lambda: ctx.client.post(f"{BASE}/deployments/{d['id']}/stop", json=body, headers=ctx.headers)

    return prepare


async def _pause(ctx):
    d = await ready(ctx)
    assert (await ctx.client.post(f"{BASE}/deployments/{d['id']}/shadow", headers=ctx.headers)).status_code == 200
    return lambda: ctx.client.post(f"{BASE}/deployments/{d['id']}/pause", json={"reason": "review"},
                                   headers=ctx.headers)


async def _shadow(ctx):
    d = await ready(ctx)
    return lambda: ctx.client.post(f"{BASE}/deployments/{d['id']}/shadow", headers=ctx.headers)


async def _lower_deployment_limit(ctx):
    d = await _deployment(ctx)
    await put_limits(ctx, d["id"])
    body = {**LIMITS, "allocated_capital": 8000}
    return lambda: ctx.client.put(f"{BASE}/deployments/{d['id']}/limits", json=body, headers=ctx.headers)


async def _first_limits(ctx):
    d = await _deployment(ctx)

    async def both():
        first = await ctx.client.put(f"{BASE}/limits", json=GLOBAL, headers=ctx.headers)
        assert first.status_code == 200, first.text
        return await ctx.client.put(f"{BASE}/deployments/{d['id']}/limits", json=LIMITS, headers=ctx.headers)

    return both


RAISES = {
    "activate": _activate,
    "raise_deployment_limit": _raise_deployment_limit,
    "raise_global_limit": _raise_global_limit,
    "threshold_stop_off": _risk_case({"stop_loss_pct": 0.10}, {"stop_loss_pct": None}),
    "threshold_wider_stop": _risk_case({"stop_loss_pct": 0.10}, {"stop_loss_pct": 0.20}),
    "threshold_ladder_off": _risk_case(None, {"drawdown_ladder": False}),
    "threshold_daily_loss_larger": _risk_case(None, {"daily_loss_pct": 0.08}),
    "portfolio_limit_toward_c2": _portfolio_toward_c2,
    "budget_set": _budget_case(None, 0.05),
    "budget_raise": _budget_case(0.05, 0.08),
    "budget_remove": _budget_case(0.05, None),
    "kill_switch_release": _release_kill_switch,
    "stop_liquidate_immediate": _stop_case({"mode": "liquidate", "immediate": True}),
}
LOWERS = {
    "kill_switch_engage": _engage_kill_switch,
    "pause": _pause,
    "stop_hold": _stop_case({"mode": "hold"}),
    "stop_liquidate": _stop_case({"mode": "liquidate"}),
    "lower_deployment_limit": _lower_deployment_limit,
    "threshold_tighten": _risk_case(None, {"stop_loss_pct": 0.10, "daily_loss_pct": 0.03}),
    "portfolio_limit_tighten": _portfolio_tighten,
    "budget_lower": _budget_case(0.05, 0.03),
    "shadow": _shadow,
    "first_time_limits": _first_limits,
}


@pytest.mark.asyncio
@pytest.mark.parametrize("action", sorted(RAISES) + sorted(LOWERS))
async def test_step_up_matrix(async_client, monkeypatch, action):
    ctx = await setup(async_client, monkeypatch)
    act = await (RAISES.get(action) or LOWERS[action])(ctx)
    if action in RAISES:
        refused = await act()
        assert refused.status_code == 403, refused.text
        assert refused.json() == {"detail": STEP_UP}
        granted = await quant_step_up(async_client, ctx.admin)
        assert granted.status_code == 200, granted.text
        assert set(granted.json()) == {"step_up_expires_at", "max_age_seconds"}
    response = await act()
    assert response.status_code in (200, 201, 202), response.text
    if action in RAISES:
        # The grant was spent: the same request with no fresh grant needs one again.
        again = await act()
        assert again.status_code in (200, 403, 409, 422), again.text


@pytest.mark.asyncio
async def test_refusal_costs_no_grant(async_client, monkeypatch):
    """A conditional step-up is spent after validation: a refused request leaves the grant (A7)."""
    ctx = await setup(async_client, monkeypatch)
    d = await create(ctx)
    await put_limits(ctx, d["id"])
    assert (await quant_step_up(async_client, ctx.admin)).status_code == 200
    bad = await async_client.put(f"{BASE}/deployments/{d['id']}/limits",
                                 json={**LIMITS, "allocated_capital": 20000, "max_position_notional": 30000},
                                 headers=ctx.headers)
    assert bad.status_code == 422 and bad.json()["detail"] == "position_above_capital"
    good = await async_client.put(f"{BASE}/deployments/{d['id']}/limits",
                                  json={**LIMITS, "allocated_capital": 20000}, headers=ctx.headers)
    assert good.status_code == 200, good.text
    assert good.json()["limits"]["allocated_capital"] == 20000.0


@pytest.mark.asyncio
async def test_step_up_admin_gate(async_client, monkeypatch):
    """R45: `/activate`'s step-up is gated on `require_admin`. A superuser holding a valid grant
    and the Quant permission is still refused; Hunter's dependency defaults to the Hunter permission."""
    ctx = await setup(async_client, monkeypatch)
    d = await ready(ctx)
    superuser = await make_account(
        async_client, "quant-super-grant", permissions=[Permission.HUNTER, Permission.QUANT]
    )
    assert (await hunter_step_up(async_client, superuser)).status_code == 200
    refused = await async_client.post(f"{BASE}/deployments/{d['id']}/activate", headers=superuser.headers)
    assert refused.status_code == 403 and refused.json()["detail"] == NOT_PERMITTED
    async with db_session() as db:
        grants = (await db.execute(select(RefreshToken.step_up_at).where(RefreshToken.user_id == superuser.user_id))).scalars().all()
    assert any(g is not None for g in grants), "the refusal must not spend the superuser's grant"

    quant_dep = require_step_up("quant_activate", gate=require_admin)
    hunter_dep = require_step_up("reveal")
    assert inspect.signature(quant_dep).parameters["user"].default.dependency is require_admin
    assert inspect.signature(hunter_dep).parameters["user"].default.dependency is require_permission(Permission.HUNTER)


@pytest.mark.asyncio
async def test_a_grant_is_spendable_from_either_page(async_client, monkeypatch):
    """A grant lives on the session row: one made through Hunter's step-up activates here, once."""
    ctx = await setup(async_client, monkeypatch)
    d = await ready(ctx)
    assert (await hunter_step_up(async_client, ctx.admin)).status_code == 200
    response = await async_client.post(f"{BASE}/deployments/{d['id']}/activate", headers=ctx.headers)
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "paper"
    second = await async_client.post(f"{BASE}/deployments/{d['id']}/activate", headers=ctx.headers)
    assert second.status_code == 403 and second.json()["detail"] == STEP_UP


@pytest.mark.asyncio
async def test_activating_a_rejected_version_needs_a_reason(async_client, monkeypatch):
    """R141 (the owner's D4): a version whose run is Rejected activates only with a written reason
    of 20 to 500 characters, on top of the step-up it always spent; the reason is kept beside the
    label and in the audit event. Any other verdict activates as before, and a reason sent with
    it is not kept. Nothing about the verdict, the gates or readiness changes."""
    from server.models.audit_event import AuditEvent

    ctx = await setup(async_client, monkeypatch)
    d = await ready(ctx, verdict="rejected")
    url = f"{BASE}/deployments/{d['id']}/activate"
    out = (await async_client.get(f"{BASE}/deployments/{d['id']}", headers=ctx.headers)).json()
    assert out["activation_override_required"] is True and out["activation_reason"] is None
    assert out["readiness"]["activate"] == [], "a Rejected verdict still blocks nothing; it needs a reason"

    for body in (None, {}, {"override_reason": "  Nineteen chars...  "}, {"override_reason": " " * 40}):
        assert (await quant_step_up(async_client, ctx.admin)).status_code == 200
        refused = await async_client.post(url, json=body, headers=ctx.headers)
        assert refused.status_code == 422, (body, refused.text)
        assert refused.json()["detail"] == "override_reason_required", body
    for body in ({"override_reason": "x" * 501}, {"override_reason": "A" * 30, "verdict": "validated"}):
        assert (await quant_step_up(async_client, ctx.admin)).status_code == 200
        assert (await async_client.post(url, json=body, headers=ctx.headers)).status_code == 422, body
    unchanged = (await async_client.get(f"{BASE}/deployments/{d['id']}", headers=ctx.headers)).json()
    assert (unchanged["status"], unchanged["activation_label"], unchanged["activation_reason"]) == ("draft", None, None)

    reason = "Paper-only check of the execution path; the grid rejection is understood."
    no_grant = await async_client.post(url, json={"override_reason": reason}, headers=ctx.headers)
    assert no_grant.status_code == 403 and no_grant.json()["detail"] == STEP_UP, "the reason never replaces the step-up"

    assert (await quant_step_up(async_client, ctx.admin)).status_code == 200
    activated = await async_client.post(url, json={"override_reason": f"  {reason}  "}, headers=ctx.headers)
    assert activated.status_code == 200, activated.text
    body = activated.json()
    assert (body["status"], body["activation_label"], body["activation_reason"]) == ("paper", "rejected", reason)
    assert body["activation_backtest_run_id"] == str(d["run_id"])

    # A Validated version needs none, and a reason sent anyway is not stored.
    other = await ready(ctx, "Validated one", verdict="validated")
    detail = (await async_client.get(f"{BASE}/deployments/{other['id']}", headers=ctx.headers)).json()
    assert detail["activation_override_required"] is False
    assert (await quant_step_up(async_client, ctx.admin)).status_code == 200
    plain = await async_client.post(f"{BASE}/deployments/{other['id']}/activate", json={"override_reason": reason},
                                    headers=ctx.headers)
    assert plain.status_code == 200, plain.text
    assert (plain.json()["activation_label"], plain.json()["activation_reason"]) == ("validated", None)

    async with db_session() as db:
        events = (await db.execute(
            select(AuditEvent).where(AuditEvent.event_type == "quant.deployment.activated").order_by(AuditEvent.created_at)
        )).scalars().all()
    mine = [e.details for e in events if e.details["deployment_id"] in (d["id"], other["id"])]
    by_deployment = {e["deployment_id"]: e for e in mine}
    assert len(mine) == 2, "one event per activation; a refused one writes none"
    assert by_deployment[d["id"]]["override"] is True
    assert by_deployment[d["id"]]["override_reason"] == reason
    assert by_deployment[d["id"]]["verdict"] == "rejected"
    assert by_deployment[other["id"]]["override"] is False
    assert "override_reason" not in by_deployment[other["id"]]
    assert by_deployment[other["id"]]["verdict"] == "validated"


@pytest.mark.asyncio
async def test_quant_step_up_audits_under_its_own_name(async_client, monkeypatch):
    from server.models.audit_event import AuditEvent

    ctx = await setup(async_client, monkeypatch)
    assert (await quant_step_up(async_client, ctx.admin)).status_code == 200
    wrong = await async_client.post(f"{BASE}/step-up", json={"password": "Str0ngPassw0rd!"}, headers=ctx.headers)
    assert wrong.status_code == 400 and wrong.json()["detail"] == "code_required"
    async with db_session() as db:
        events = (await db.execute(select(AuditEvent.event_type).where(
            AuditEvent.actor_user_id == ctx.admin.user_id))).scalars().all()
    assert "quant.step_up.granted" in events and "hunter.step_up.granted" not in events
    from server.middlewares.rate_limit import AUTH_RATE_LIMITED_PATHS

    assert "/quant/step-up" in AUTH_RATE_LIMITED_PATHS


# --- kill switch, alerts, jobs, portfolio limits --------------------------------------------------


@pytest.mark.asyncio
async def test_kill_switch(async_client, monkeypatch):
    ctx = await setup(async_client, monkeypatch)
    initial = await async_client.get(f"{BASE}/kill-switch", headers=ctx.headers)
    assert initial.status_code == 200 and initial.json()["kill_switch_engaged"] is False
    # Releasing a switch that is not engaged is a no-op and needs nothing.
    noop = await async_client.post(f"{BASE}/kill-switch", json={"engaged": False}, headers=ctx.headers)
    assert noop.status_code == 200 and noop.json()["kill_switch_engaged"] is False
    engaged = await async_client.post(f"{BASE}/kill-switch", json={"engaged": True, "reason": "drill"},
                                      headers=ctx.headers)
    body = engaged.json()
    assert body["kill_switch_engaged"] is True and body["engaged_by"] == "owner" and body["engaged_reason"] == "drill"
    d = await ready(ctx)
    detail = (await async_client.get(f"{BASE}/deployments/{d['id']}", headers=ctx.headers)).json()
    assert "kill_switch_engaged" in detail["readiness"]["activate"]
    overview = (await async_client.get(f"{BASE}/overview", headers=ctx.headers)).json()
    assert overview["controls"]["kill_switch_engaged"] is True
    assert (await quant_step_up(async_client, ctx.admin)).status_code == 200
    released = await async_client.post(f"{BASE}/kill-switch", json={"engaged": False}, headers=ctx.headers)
    assert released.status_code == 200
    assert released.json()["kill_switch_engaged"] is False and released.json()["released_at"] is not None


@pytest.mark.asyncio
async def test_alerts_ack(async_client, monkeypatch):
    ctx = await setup(async_client, monkeypatch)
    now = datetime.now(timezone.utc)
    async with db_session() as db:
        alert = QuantAlert(incident_key="heartbeat_missed", severity="P1", kind="heartbeat_missed", source="worker",
                           title="Worker heartbeat missed", first_seen_at=now, last_seen_at=now)
        db.add(alert)
        await db.commit()
        alert_id = alert.id
    listed = (await async_client.get(f"{BASE}/alerts", headers=ctx.headers)).json()
    assert listed["open_count"] == 1 and [a["id"] for a in listed["alerts"]] == [str(alert_id)]
    overview = (await async_client.get(f"{BASE}/overview", headers=ctx.headers)).json()
    assert overview["open_alerts"] == 1 and overview["open_p1_alerts"] == 1
    ack = await async_client.post(f"{BASE}/alerts/{alert_id}/ack", json={"note": "restarted"}, headers=ctx.headers)
    assert ack.status_code == 200 and ack.json()["acknowledged_at"] and ack.json()["note"] == "restarted"
    again = await async_client.post(f"{BASE}/alerts/{alert_id}/ack", headers=ctx.headers)
    assert again.status_code == 409 and again.json()["detail"] == "already_acknowledged"
    assert (await async_client.get(f"{BASE}/alerts", headers=ctx.headers)).json()["alerts"] == []
    everything = (await async_client.get(f"{BASE}/alerts?state=all", headers=ctx.headers)).json()
    assert len(everything["alerts"]) == 1 and everything["open_count"] == 0
    missing = await async_client.post(f"{BASE}/alerts/{uuid.uuid4()}/ack", headers=ctx.headers)
    assert missing.status_code == 404


@pytest.mark.asyncio
async def test_jobs(async_client, monkeypatch):
    """Backtests queue `backtest` jobs the worker's `parse_backtest` accepts; a duplicate returns
    the active job; the holdout's refusals carry their codes."""
    ctx = await setup(async_client, monkeypatch)
    a = await create(ctx, "alpha")
    b = await create(ctx, "beta")
    missing = await async_client.post(f"{BASE}/backtests", json={"deployment_ids": [a["id"]]}, headers=ctx.headers)
    assert missing.status_code == 409 and missing.json()["detail"] == "preregistration_missing"
    for d in (a, b):
        assert (await async_client.put(f"{BASE}/deployments/{d['id']}/preregistration", json=PREREG,
                                       headers=ctx.headers)).status_code == 200
    first = await async_client.post(f"{BASE}/backtests", json={"deployment_ids": [a["id"]]}, headers=ctx.headers)
    assert first.status_code == 202, first.text
    [job] = first.json()["jobs"]
    assert job["kind"] == "backtest" and job["status"] == "queued" and job["priority"] == 40
    duplicate = await async_client.post(f"{BASE}/backtests", json={"deployment_ids": [a["id"]]}, headers=ctx.headers)
    assert [j["id"] for j in duplicate.json()["jobs"]] == [job["id"]]
    one = await async_client.post(f"{BASE}/backtests", json={"deployment_ids": [a["id"]], "mode": "combined"},
                                  headers=ctx.headers)
    assert one.status_code == 422 and one.json()["detail"] == "combined_needs_two"
    combined = await async_client.post(f"{BASE}/backtests", json={"deployment_ids": [a["id"], b["id"]],
                                                                  "mode": "combined"}, headers=ctx.headers)
    assert combined.status_code == 202 and len(combined.json()["jobs"]) == 1

    from server.quant_worker.engine.research import parse_backtest

    async with db_session() as db:
        jobs = (await db.execute(select(QuantJob).order_by(QuantJob.created_at))).scalars().all()
    by_mode = {j.payload["mode"]: j for j in jobs}
    single = parse_backtest(by_mode["single"].payload)
    assert single.mode == "single" and str(single.version_ids[0]) == a["current_version"]["id"]
    assert by_mode["single"].dedupe_key == f"backtest:single:{a['current_version']['id']}"
    assert by_mode["single"].requested_by == ctx.admin.user_id
    both = parse_backtest(by_mode["combined"].payload)
    assert {str(v) for v in both.version_ids} == {a["current_version"]["id"], b["current_version"]["id"]}
    assert by_mode["combined"].dedupe_key.startswith("backtest:combined:") and len(by_mode["combined"].dedupe_key) == 50

    read = await async_client.get(f"{BASE}/jobs/{job['id']}", headers=ctx.headers)
    assert read.status_code == 200 and read.json()["id"] == job["id"]
    async with db_session() as db:
        row = await db.get(QuantJob, uuid.UUID(job["id"]))
        row.status, row.error = "failed", "x" * 2000
        await db.commit()
    failed = (await async_client.get(f"{BASE}/jobs/{job['id']}", headers=ctx.headers)).json()
    assert failed["status"] == "failed" and len(failed["error"]) == 500
    assert (await async_client.get(f"{BASE}/jobs/{uuid.uuid4()}", headers=ctx.headers)).status_code == 404

    # Holdout: refused until a succeeded run of the current version exists, then queued once.
    version = a["current_version"]
    running = await seed_run(version["id"], ctx.snapshot_id, version["config_hash"], status="running", verdict=None)
    response = await async_client.post(f"{BASE}/backtests/{running}/holdout", headers=ctx.headers)
    assert response.status_code == 409 and response.json()["detail"] == "backtest_not_succeeded"
    run = await seed_run(version["id"], ctx.snapshot_id, version["config_hash"])
    queued = await async_client.post(f"{BASE}/backtests/{run}/holdout", headers=ctx.headers)
    assert queued.status_code == 202, queued.text
    assert parse_backtest((await _job_payload(queued.json()["id"]))).snapshot_id == ctx.snapshot_id
    again = await async_client.post(f"{BASE}/backtests/{run}/holdout", headers=ctx.headers)
    assert again.status_code == 409 and again.json()["detail"] == "holdout_queued"
    patched = await async_client.patch(f"{BASE}/deployments/{a['id']}", json={"params": {"sma_months": 12}},
                                       headers=ctx.headers)
    assert patched.json()["current_version"]["version"] == 2
    stale = await async_client.post(f"{BASE}/backtests/{run}/holdout", headers=ctx.headers)
    assert stale.status_code == 409 and stale.json()["detail"] == "not_current_version"

    runs = (await async_client.get(f"{BASE}/backtests?deployment_id={a['id']}", headers=ctx.headers)).json()["runs"]
    assert {r["id"] for r in runs} == {str(run), str(running)}
    detail = (await async_client.get(f"{BASE}/backtests/{run}", headers=ctx.headers)).json()
    assert detail["template"] == "sma_timing" and detail["preregistration"]["max_drawdown_limit"] == 0.4
    assert detail["sensitivity_status"] == "done"


async def _job_payload(job_id):
    async with db_session() as db:
        return (await db.get(QuantJob, uuid.UUID(job_id))).payload


@pytest.mark.asyncio
async def test_holdout_done(async_client, monkeypatch):
    from server.models.quant import QuantHoldoutRun

    ctx = await setup(async_client, monkeypatch)
    d = await ready(ctx)
    version = d["current_version"]
    async with db_session() as db:
        db.add(QuantHoldoutRun(deployment_version_id=uuid.UUID(version["id"]), backtest_run_id=d["run_id"],
                               snapshot_id=ctx.snapshot_id, holdout_start=datetime(2023, 12, 1).date(),
                               holdout_end=datetime(2026, 11, 27).date(), metrics={"sharpe": 0.4}, passed=True,
                               created_at=datetime.now(timezone.utc)))
        await db.commit()
    response = await async_client.post(f"{BASE}/backtests/{d['run_id']}/holdout", headers=ctx.headers)
    assert response.status_code == 409 and response.json()["detail"] == "holdout_done"
    detail = (await async_client.get(f"{BASE}/deployments/{d['id']}", headers=ctx.headers)).json()
    assert detail["holdout"]["passed"] is True


@pytest.mark.asyncio
@pytest.mark.parametrize("case", ["looser_than_default", "loss_looser_than_default", "soft_looser_than_hard",
                                  "wrong_sign", "unknown_limit", "duplicate_limit"])
async def test_portfolio_limit_refusals(async_client, monkeypatch, case):
    """A10: the C2 values are ceilings; a C2 limit cannot be switched off or loosened past them."""
    ctx = await setup(async_client, monkeypatch)
    bodies = {
        "looser_than_default": [{"limit_key": "gross_exposure", "hard": 1.2}],
        "loss_looser_than_default": [{"limit_key": "account_drawdown_kill", "hard": -0.30}],
        "soft_looser_than_hard": [{"limit_key": "top10", "soft": 0.40, "hard": 0.35}],
        "wrong_sign": [{"limit_key": "account_intraday_kill", "hard": 0.05}],
        "unknown_limit": [{"limit_key": "leverage", "hard": 0.5}],
        "duplicate_limit": [{"limit_key": "top10", "hard": 0.4}, {"limit_key": "top10", "hard": 0.3}],
    }
    response = await async_client.put(f"{BASE}/portfolio-limits", json={"limits": bodies[case]}, headers=ctx.headers)
    assert response.status_code == 422, response.text
    if case in ("looser_than_default", "soft_looser_than_hard", "duplicate_limit"):
        assert response.json()["detail"] == case
    elif case == "loss_looser_than_default":
        assert response.json()["detail"] == "looser_than_default"
    current = (await async_client.get(f"{BASE}/portfolio-limits", headers=ctx.headers)).json()["limits"]
    assert all(limit["is_default"] for limit in current)


@pytest.mark.asyncio
async def test_portfolio_limits_round_trip(async_client, monkeypatch):
    from server.models.quant._base import PORTFOLIO_LIMIT_KEYS

    ctx = await setup(async_client, monkeypatch)
    listed = (await async_client.get(f"{BASE}/portfolio-limits", headers=ctx.headers)).json()["limits"]
    assert [x["limit_key"] for x in listed] == list(PORTFOLIO_LIMIT_KEYS)
    gross = listed[0]
    assert (gross["soft"], gross["hard"], gross["direction"], gross["is_default"]) == (0.95, 1.0, "max", True)
    assert "enabled" not in gross
    tight = await async_client.put(f"{BASE}/portfolio-limits", json={"limits": [
        {"limit_key": "ticker_stock", "soft": 0.02, "hard": 0.025},
        {"limit_key": "account_intraday_kill", "hard": -0.05},
    ]}, headers=ctx.headers)
    assert tight.status_code == 200, tight.text
    by_key = {x["limit_key"]: x for x in tight.json()["limits"]}
    assert by_key["ticker_stock"]["hard"] == 0.025 and by_key["ticker_stock"]["is_default"] is False
    assert by_key["account_intraday_kill"]["hard"] == -0.05 and by_key["account_intraday_kill"]["default_hard"] == -0.07
    # Back to C2 is a loosening: it needs a grant, and the row then goes.
    back = {"limits": [{"limit_key": "ticker_stock"}]}
    assert (await async_client.put(f"{BASE}/portfolio-limits", json=back, headers=ctx.headers)).status_code == 403
    assert (await quant_step_up(async_client, ctx.admin)).status_code == 200
    reset = await async_client.put(f"{BASE}/portfolio-limits", json=back, headers=ctx.headers)
    assert {x["limit_key"]: x for x in reset.json()["limits"]}["ticker_stock"]["is_default"] is True


@pytest.mark.asyncio
async def test_global_limits_and_budgets_read(async_client, monkeypatch):
    ctx = await setup(async_client, monkeypatch)
    empty = (await async_client.get(f"{BASE}/limits", headers=ctx.headers)).json()
    assert empty == {"limits": None, "allocated_total": 0.0, "active_deployments": 0}
    d = await ready(ctx)
    await set_deployment(d["id"], status="paper", mode="paper")
    other = await create(ctx)
    await set_deployment(other["id"], status="paused", mode="shadow")
    glob = (await async_client.get(f"{BASE}/limits", headers=ctx.headers)).json()
    assert glob["limits"]["total_capital_cap"] == 100000.0 and glob["allocated_total"] == 10000.0
    assert glob["active_deployments"] == 1
    budgets = (await async_client.get(f"{BASE}/budgets", headers=ctx.headers)).json()
    assert budgets["account_vol_target"] == 0.1
    assert {b["deployment_id"] for b in budgets["budgets"]} == {d["id"], other["id"]}
    assert all(b["is_default"] for b in budgets["budgets"])
    unknown = await async_client.put(f"{BASE}/budgets", json={"budgets": [{"deployment_id": str(uuid.uuid4()),
                                                                           "budget_vol": 0.05}]}, headers=ctx.headers)
    assert unknown.status_code == 404
    await set_deployment(d["id"], status="stopped")
    budgets = (await async_client.get(f"{BASE}/budgets", headers=ctx.headers)).json()
    assert [b["deployment_id"] for b in budgets["budgets"]] == [other["id"]]


@pytest.mark.asyncio
async def test_monitoring_reads_are_empty_until_pr4(async_client, monkeypatch):
    ctx = await setup(async_client, monkeypatch)
    for path, key in (("exposure", "positions"), ("orders", "orders"), ("fills", "fills"), ("nav", "account"),
                      ("risk-events", "events")):
        response = await async_client.get(f"{BASE}/{path}", headers=ctx.headers)
        assert response.status_code == 200 and response.json()[key] == [], path
    health = (await async_client.get(f"{BASE}/data/health", headers=ctx.headers)).json()
    assert health["latest"]["status"] == "passed" and health["instruments"]["count"] == 6
    assert health["instruments"]["as_of"] == "2026-11-27"
    overview = (await async_client.get(f"{BASE}/overview", headers=ctx.headers)).json()
    assert overview["paper_trading_enabled"] is True and overview["equity"] is None
    assert overview["traded_today"] == 0.0 and overview["deployments"] == []


@pytest.mark.asyncio
async def test_no_response_carries_a_secret(async_client, monkeypatch):
    ctx = await setup(async_client, monkeypatch)
    d = await ready(ctx)
    for path in (f"deployments/{d['id']}", "deployments", "overview", "limits", "budgets", "kill-switch",
                 "catalog", "presets"):
        text = (await async_client.get(f"{BASE}/{path}", headers=ctx.headers)).text
        for needle in ("password", "totp", "secret", "token", "hashed"):
            assert needle not in text.lower(), (path, needle)


@pytest.mark.asyncio
async def test_deployment_rows_are_owner_attributed(async_client, monkeypatch):
    ctx = await setup(async_client, monkeypatch)
    d = await create(ctx)
    async with db_session() as db:
        row = await db.get(QuantDeployment, uuid.UUID(d["id"]))
    assert row.created_by == ctx.admin.user_id


# --- security review: committed capital, re-checks after a spend, activation lock ------------


@pytest.mark.asyncio
async def test_capital_raise_on_a_committed_deployment(async_client, monkeypatch):
    """A deployment holding paper capital cannot raise its allocation past what the total cap
    leaves after the other committed deployments; the refusal comes before the spend."""
    ctx = await setup(async_client, monkeypatch)
    d = await ready(ctx)
    await set_deployment(d["id"], status="paper", mode="paper", active_version=1)
    other = await create(ctx, "committed")
    await put_limits(ctx, other["id"], glob=False, allocated_capital=85000, max_position_notional=85000)
    await set_deployment(other["id"], status="paused", mode="paper", active_version=1)
    assert (await quant_step_up(async_client, ctx.admin)).status_code == 200

    over = await async_client.put(f"{BASE}/deployments/{d['id']}/limits", json={**LIMITS, "allocated_capital": 20000},
                                  headers=ctx.headers)
    assert over.status_code == 422 and over.json() == {"detail": "capital_unavailable"}
    stored = (await async_client.get(f"{BASE}/deployments/{d['id']}", headers=ctx.headers)).json()["limits"]
    assert stored["allocated_capital"] == 10000.0
    # 85,000 + 15,000 is exactly the cap: allowed, on the grant the refusal did not spend.
    within = await async_client.put(f"{BASE}/deployments/{d['id']}/limits",
                                    json={**LIMITS, "allocated_capital": 15000}, headers=ctx.headers)
    assert within.status_code == 200, within.text
    assert within.json()["limits"]["allocated_capital"] == 15000.0
    # A draft deployment holds no capital, so the committed sum does not bind it.
    draft = await create(ctx, "draft")
    free = await async_client.put(f"{BASE}/deployments/{draft['id']}/limits",
                                  json={**LIMITS, "allocated_capital": 50000}, headers=ctx.headers)
    assert free.status_code == 200, free.text


def _concurrent(monkeypatch, change):
    """Wrap the real spend so `change(db)` lands between its commit and the re-read: what a
    concurrent request could do once the spend's commit released the row locks."""
    from server.services.quant import limits as limits_service

    real = limits_service.spend_step_up
    calls = []

    async def spend(db, user, sid):
        await real(db, user, sid)
        calls.append(sid)
        await change(db)
        await db.commit()

    monkeypatch.setattr(limits_service, "spend_step_up", spend)
    return calls


@pytest.mark.asyncio
@pytest.mark.parametrize("case", ["stop_already_stopped", "kill_switch_already_released", "capital_taken_meanwhile"])
async def test_recheck_after_spend(async_client, monkeypatch, case):
    """After `spend_step_up` commits, the write re-reads its rows under lock and decides again:
    a state that no longer allows the action is refused with the same code; one that no longer
    needs the action is left alone."""
    from sqlalchemy import update

    from server.models.quant import QuantControls, QuantDeploymentLimits

    ctx = await setup(async_client, monkeypatch)
    d = await ready(ctx)
    deployment_id = uuid.UUID(d["id"])

    if case == "stop_already_stopped":
        async def change(db):
            await db.execute(update(QuantDeployment).where(QuantDeployment.id == deployment_id)
                             .values(status="stopped", stop_mode="hold"))

        calls = _concurrent(monkeypatch, change)
        assert (await quant_step_up(async_client, ctx.admin)).status_code == 200
        response = await async_client.post(f"{BASE}/deployments/{d['id']}/stop",
                                           json={"mode": "liquidate", "immediate": True}, headers=ctx.headers)
        assert response.status_code == 409 and response.json() == {"detail": "invalid_status"}
        async with db_session() as db:
            row = await db.get(QuantDeployment, deployment_id)
        assert (row.status, row.stop_mode) == ("stopped", "hold")
    elif case == "kill_switch_already_released":
        engaged = await async_client.post(f"{BASE}/kill-switch", json={"engaged": True}, headers=ctx.headers)
        assert engaged.json()["kill_switch_engaged"] is True
        released_at = datetime(2026, 11, 30, 12, 0, tzinfo=timezone.utc)

        async def change(db):
            await db.execute(update(QuantControls).where(QuantControls.id == 1)
                             .values(kill_switch_engaged=False, released_at=released_at))

        calls = _concurrent(monkeypatch, change)
        assert (await quant_step_up(async_client, ctx.admin)).status_code == 200
        response = await async_client.post(f"{BASE}/kill-switch", json={"engaged": False}, headers=ctx.headers)
        assert response.status_code == 200 and response.json()["kill_switch_engaged"] is False
        assert response.json()["released_at"].startswith("2026-11-30T12:00:00"), "the concurrent release stands"
    else:
        await set_deployment(d["id"], status="paper", mode="paper", active_version=1)
        other = await create(ctx, "racer")
        await put_limits(ctx, other["id"], glob=False, allocated_capital=5000, max_position_notional=5000)

        async def change(db):
            await db.execute(update(QuantDeployment).where(QuantDeployment.id == uuid.UUID(other["id"]))
                             .values(status="paper", mode="paper", active_version=1))
            await db.execute(update(QuantDeploymentLimits)
                             .where(QuantDeploymentLimits.deployment_id == uuid.UUID(other["id"]))
                             .values(allocated_capital=80000, max_position_notional=80000))

        calls = _concurrent(monkeypatch, change)
        assert (await quant_step_up(async_client, ctx.admin)).status_code == 200
        # Before the spend nothing else is committed, so 25,000 fits; after it, 80,000 is.
        response = await async_client.put(f"{BASE}/deployments/{d['id']}/limits",
                                          json={**LIMITS, "allocated_capital": 25000}, headers=ctx.headers)
        assert response.status_code == 422 and response.json() == {"detail": "capital_unavailable"}
        stored = (await async_client.get(f"{BASE}/deployments/{d['id']}", headers=ctx.headers)).json()["limits"]
        assert stored["allocated_capital"] == 10000.0
    assert len(calls) == 1, "one spend per request"


@pytest.mark.asyncio
async def test_activation_locks_global_limits_first(async_client, monkeypatch):
    """`/activate` takes the global-limits row lock before it reads the deployment or computes
    readiness, the order a capital raise takes it in too."""
    from server.services.quant import limits as limits_service

    ctx = await setup(async_client, monkeypatch)
    d = await ready(ctx)
    order = []
    real_global, real_deployment = limits_service.global_row, limits_service.locked_deployment

    async def global_row(db, *, lock=False):
        order.append(("global_limits", lock))
        return await real_global(db, lock=lock)

    async def locked_deployment(db, deployment_id):
        order.append(("deployment", True))
        return await real_deployment(db, deployment_id)

    monkeypatch.setattr(limits_service, "global_row", global_row)
    monkeypatch.setattr(limits_service, "locked_deployment", locked_deployment)
    assert (await quant_step_up(async_client, ctx.admin)).status_code == 200
    response = await async_client.post(f"{BASE}/deployments/{d['id']}/activate", headers=ctx.headers)
    assert response.status_code == 200, response.text
    assert order[:2] == [("global_limits", True), ("deployment", True)]

    order.clear()
    await async_client.put(f"{BASE}/deployments/{d['id']}/limits", json={**LIMITS, "allocated_capital": 9000},
                           headers=ctx.headers)
    assert order[:2] == [("global_limits", True), ("deployment", True)]


# --- follow-up 2026-12-05 (R85-R87) ------------------------------------------------------------

# What the worker stores per mode (`engine/research.py::compute_backtest`): a single run's
# diagnostics carry the full protocol's `robustness`, a combined run's `combined`, a
# walk-forward run's neither.
SINGLE_DIAG = {"walkforward": {}, "robustness": {}}
WALK_DIAG = {"walkforward": {}}
COMBINED_DIAG = {"walkforward": {}, "combined": {"members": []}}


@pytest.mark.asyncio
async def test_run_mode_and_sensitivity_none(async_client, monkeypatch):
    """R85: a run no grid follows reads `none`, never a `pending` grid it will not get."""
    ctx = await setup(async_client, monkeypatch)
    d = await create(ctx)
    version = d["current_version"]
    vid, snap, cfg = version["id"], ctx.snapshot_id, version["config_hash"]
    base = datetime.now(timezone.utc)
    ids = {
        "single_pending": await seed_run(vid, snap, cfg, verdict=None, diagnostics=SINGLE_DIAG, created_at=base),
        "single_done": await seed_run(vid, snap, cfg, sensitivity={"plateau": True}, diagnostics=SINGLE_DIAG,
                                      created_at=base + timedelta(seconds=1)),
        "walk": await seed_run(vid, snap, cfg, verdict=None, diagnostics=WALK_DIAG,
                               created_at=base + timedelta(seconds=2)),
        "combined": await seed_run(vid, snap, "c" * 64, verdict=None, diagnostics=COMBINED_DIAG,
                                   created_at=base + timedelta(seconds=3)),
        "failed": await seed_run(vid, snap, cfg, status="failed", verdict=None, created_at=base + timedelta(seconds=4)),
        "running": await seed_run(vid, snap, cfg, status="running", verdict=None, created_at=base + timedelta(seconds=5),
                                  job_id=await seed_job()),
        # The worker queues the grid as it marks the run succeeded; one with no grid job never gets one (R139).
        "single_no_grid": await seed_run(vid, snap, cfg, verdict=None, diagnostics=SINGLE_DIAG,
                                         created_at=base + timedelta(seconds=6)),
    }
    await seed_job("sensitivity_grid", status="queued", dedupe_key=f"sensitivity_grid:{ids['single_pending']}")
    runs = (await async_client.get(f"{BASE}/backtests", headers=ctx.headers)).json()["runs"]
    by_id = {r["id"]: r for r in runs}
    expect = {
        "single_pending": ("single", "pending"),
        "single_no_grid": ("single", "none"),
        "single_done": ("single", "done"),
        "walk": ("walk_forward", "none"),
        "combined": ("combined", "none"),
        "failed": (None, "none"),
        "running": (None, "pending"),
    }
    for name, (mode, status) in expect.items():
        row = by_id[str(ids[name])]
        assert (row["mode"], row["sensitivity_status"]) == (mode, status), name
    detail = (await async_client.get(f"{BASE}/backtests/{ids['walk']}", headers=ctx.headers)).json()
    assert detail["mode"] == "walk_forward" and detail["sensitivity_status"] == "none"


@pytest.mark.asyncio
async def test_run_status_follows_its_job(async_client, monkeypatch):
    """R122: a run still stored `running` reads as its job stands - running while the job is, else
    `failed` with the job's own error (a memory cap) or the fixed sentence for a job that ended
    without one or is gone - in the list, the report and a deployment's latest run. A single run
    whose newest grid job failed reads `sensitivity_status: "failed"` with that job's error, as does
    one the worker has already marked; its verdict stays empty."""
    from server.quant_worker import runs as worker_runs

    cap = "MemoryCapExceeded: the job's process passed its 1536 MB memory cap (peak 1602 MB); the worker kept running"
    ctx = await setup(async_client, monkeypatch)
    d = await create(ctx)
    version = d["current_version"]
    vid, snap, cfg = version["id"], ctx.snapshot_id, version["config_hash"]
    base = datetime.now(timezone.utc) - timedelta(minutes=10)

    def at(n):
        return base + timedelta(seconds=n)

    ids = {
        "computing": await seed_run(vid, snap, cfg, status="running", verdict=None, created_at=at(0),
                                    job_id=await seed_job()),
        "capped": await seed_run(vid, snap, cfg, status="running", verdict=None, created_at=at(1),
                                 job_id=await seed_job(status="failed", error=cap)),
        "cancelled": await seed_run(vid, snap, cfg, status="running", verdict=None, created_at=at(2),
                                    job_id=await seed_job(status="cancelled")),
        "gone": await seed_run(vid, snap, cfg, status="running", verdict=None, created_at=at(3)),
        "grid_failed": await seed_run(vid, snap, cfg, verdict=None, diagnostics=SINGLE_DIAG, created_at=at(4)),
        "grid_marked": await seed_run(vid, snap, cfg, verdict=None, diagnostics=SINGLE_DIAG, created_at=at(5),
                                      sensitivity={"status": "failed", "job_id": str(uuid.uuid4()),
                                                   "error": worker_runs.JOB_ENDED}),
    }
    await seed_job("sensitivity_grid", status="failed", error="an older failure", created_at=at(6),
                   dedupe_key=f"sensitivity_grid:{ids['grid_failed']}")
    grid_job = await seed_job("sensitivity_grid", status="failed", error=cap, created_at=at(7),
                              dedupe_key=f"sensitivity_grid:{ids['grid_failed']}")
    ids["grid_long"] = await seed_run(vid, snap, cfg, verdict=None, diagnostics=SINGLE_DIAG, created_at=at(-2))
    await seed_job("sensitivity_grid", status="failed", error="JobFailed: " + "x" * 1500, created_at=at(9),
                   dedupe_key=f"sensitivity_grid:{ids['grid_long']}")
    # A job of another kind under a grid's key never speaks for the grid: the run has no grid job, so
    # none will come (R139) - `none`, not the other job's failure.
    ids["not_a_grid"] = await seed_run(vid, snap, cfg, verdict=None, diagnostics=SINGLE_DIAG, created_at=at(-1))
    await seed_job("backtest", status="failed", error=cap, created_at=at(11),
                   dedupe_key=f"sensitivity_grid:{ids['not_a_grid']}")
    expect = {  # name: (status, error, sensitivity_status)
        "computing": ("running", None, "pending"),
        "capped": ("failed", cap, "none"),
        "cancelled": ("failed", worker_runs.JOB_ENDED, "none"),
        "gone": ("failed", worker_runs.JOB_GONE, "none"),
        "grid_failed": ("succeeded", None, "failed"),
        "grid_marked": ("succeeded", None, "failed"),
        "grid_long": ("succeeded", None, "failed"),
        "not_a_grid": ("succeeded", None, "none"),
    }
    listed = {r["id"]: r for r in (await async_client.get(f"{BASE}/backtests", headers=ctx.headers)).json()["runs"]}
    for name, (status, error, grid) in expect.items():
        row = listed[str(ids[name])]
        assert (row["status"], row["sensitivity_status"], row["verdict"]) == (status, grid, None), name
        detail = (await async_client.get(f"{BASE}/backtests/{ids[name]}", headers=ctx.headers)).json()
        assert (detail["status"], detail["error"], detail["sensitivity_status"]) == (status, error, grid), name
    detail = (await async_client.get(f"{BASE}/backtests/{ids['grid_failed']}", headers=ctx.headers)).json()
    assert detail["sensitivity"] == {"status": "failed", "job_id": str(grid_job), "error": cap}
    detail = (await async_client.get(f"{BASE}/backtests/{ids['grid_marked']}", headers=ctx.headers)).json()
    assert detail["sensitivity"]["status"] == "failed" and detail["sensitivity"]["error"] == worker_runs.JOB_ENDED

    detail = (await async_client.get(f"{BASE}/backtests/{ids['grid_long']}", headers=ctx.headers)).json()
    assert len(detail["sensitivity"]["error"]) == 500 and detail["sensitivity"]["error"].startswith("JobFailed: x")

    # The deployment's latest run is the newest: the marked grid.
    deployment = (await async_client.get(f"{BASE}/deployments/{d['id']}", headers=ctx.headers)).json()
    latest = deployment["latest_backtest"]
    assert latest["id"] == str(ids["grid_marked"]) and latest["sensitivity_status"] == "failed"


@pytest.mark.asyncio
async def test_summary_verdict_state(async_client, monkeypatch):
    """R139: a deployment's latest verdict says `pending` only while one can still come; a run that
    failed, whose grid failed or was never queued, or a walk-forward or combined run is
    `not_judged` with the reason - the same answer in the list, the Overview, the deployment's
    latest run and the Backtests table. The stage and the running version are reported as stored."""
    ctx = await setup(async_client, monkeypatch)
    base = datetime.now(timezone.utc) - timedelta(minutes=5)
    notes = research.NOT_JUDGED_NOTES

    async def deployment(name, **run):
        d = await create(ctx, name)
        if run:
            version = d["current_version"]
            run_id = await seed_run(version["id"], ctx.snapshot_id, version["config_hash"], created_at=base, **run)
            d["run_id"] = run_id
        return d

    cases = {
        "none": (await deployment("vs none"), ("none", None, None)),
        "judged": (await deployment("vs judged", verdict="rejected", diagnostics=SINGLE_DIAG), ("judged", None, "rejected")),
        "pending": (await deployment("vs pending", verdict=None, diagnostics=SINGLE_DIAG), ("pending", None, None)),
        "grid_failed": (await deployment("vs grid failed", verdict=None, diagnostics=SINGLE_DIAG),
                        ("not_judged", notes["grid_failed"], None)),
        "walk": (await deployment("vs walk", verdict=None, diagnostics=WALK_DIAG),
                 ("not_judged", notes["walk_forward"], None)),
        "failed": (await deployment("vs failed", status="failed", verdict=None), ("not_judged", notes["failed"], None)),
        "stopped": (await deployment("vs stopped", verdict=None, diagnostics=SINGLE_DIAG),
                    ("not_judged", notes["no_grid"], None)),
    }
    await seed_job("sensitivity_grid", status="queued", dedupe_key=f"sensitivity_grid:{cases['pending'][0]['run_id']}")
    await seed_job("sensitivity_grid", status="cancelled",
                   dedupe_key=f"sensitivity_grid:{cases['grid_failed'][0]['run_id']}")
    await set_deployment(cases["stopped"][0]["id"], status="stopped", active_version=1, stopped_at=base)

    listed = {d["id"]: d for d in (await async_client.get(f"{BASE}/deployments", headers=ctx.headers)).json()["deployments"]}
    overview = {d["id"]: d for d in (await async_client.get(f"{BASE}/overview", headers=ctx.headers)).json()["deployments"]}
    runs = {r["id"]: r for r in (await async_client.get(f"{BASE}/backtests", headers=ctx.headers)).json()["runs"]}
    for name, (d, (state, note, verdict)) in cases.items():
        for source in (listed, overview):
            row = source[d["id"]]
            assert (row["verdict_state"], row["verdict_note"], row["latest_verdict"]) == (state, note, verdict), name
        detail = (await async_client.get(f"{BASE}/deployments/{d['id']}", headers=ctx.headers)).json()
        latest = detail["latest_backtest"]
        if state == "none":
            assert latest is None
            continue
        assert (latest["verdict_state"], latest["verdict_note"]) == (state, note), name
        assert (runs[str(d["run_id"])]["verdict_state"], runs[str(d["run_id"])]["verdict_note"]) == (state, note), name
    stopped = listed[cases["stopped"][0]["id"]]
    assert (stopped["stage"], stopped["active_version"]) == ("stopped", 1)
    assert listed[cases["judged"][0]["id"]]["stage"] == "backtested"


@pytest.mark.asyncio
async def test_ready_run_prefers_single(async_client, monkeypatch):
    """R85: a newer walk-forward run never displaces a single run's verdict at readiness."""
    ctx = await setup(async_client, monkeypatch)
    d = await ready(ctx)
    version = d["current_version"]
    async with db_session() as db:
        from server.models.quant import QuantBacktestRun
        row = await db.get(QuantBacktestRun, d["run_id"])
        row.diagnostics = SINGLE_DIAG
        await db.commit()
    later = datetime.now(timezone.utc) + timedelta(minutes=5)
    await seed_run(version["id"], ctx.snapshot_id, version["config_hash"], verdict=None, diagnostics=WALK_DIAG,
                   created_at=later)
    out = (await async_client.get(f"{BASE}/deployments/{d['id']}", headers=ctx.headers)).json()
    assert out["latest_backtest"]["mode"] == "walk_forward", "the newest run is still reported as latest"
    assert "validation_pending" not in out["readiness"]["activate"]
    assert "backtest_missing" not in out["readiness"]["activate"]
    granted = await quant_step_up(async_client, ctx.admin)
    assert granted.status_code == 200, granted.text
    activated = await async_client.post(f"{BASE}/deployments/{d['id']}/activate", headers=ctx.headers)
    assert activated.status_code == 200, activated.text
    assert activated.json()["activation_backtest_run_id"] == str(d["run_id"])
    assert activated.json()["activation_label"] == "validated"

    # A version with nothing but a walk-forward run is backtested, and its verdict pending.
    other = await create(ctx)
    await async_client.put(f"{BASE}/deployments/{other['id']}/preregistration", json=PREREG, headers=ctx.headers)
    v2 = other["current_version"]
    await seed_run(v2["id"], ctx.snapshot_id, v2["config_hash"], verdict=None, diagnostics=WALK_DIAG)
    out = (await async_client.get(f"{BASE}/deployments/{other['id']}", headers=ctx.headers)).json()
    assert "backtest_missing" not in out["readiness"]["shadow"]
    assert "validation_pending" in out["readiness"]["activate"]


@pytest.mark.asyncio
async def test_overview_today_is_new_york(async_client, monkeypatch):
    """R86: at 21:00 in New York the UTC date is tomorrow; "traded today" still counts today's fills."""
    from server.services.quant import monitoring

    ctx = await setup(async_client, monkeypatch)
    evening = datetime(2026, 12, 2, 2, 0, tzinfo=timezone.utc)  # 2026-12-01 21:00 ET

    class Frozen(datetime):
        @classmethod
        def now(cls, tz=None):
            return evening.astimezone(tz) if tz else evening.replace(tzinfo=None)

    monkeypatch.setattr(monitoring, "datetime", Frozen)
    async with db_session() as db:
        db.add(QuantFill(source="internal_cross", permaticker=1, symbol="SPY", side="buy", quantity=2, price=500,
                         filled_at=evening, session_date=date(2026, 12, 1)))
        await db.commit()
    overview = (await async_client.get(f"{BASE}/overview", headers=ctx.headers)).json()
    assert overview["traded_today"] == 1000.0


@pytest.mark.asyncio
async def test_preregister_stopped_refused(async_client, monkeypatch):
    """R87: a stopped deployment takes no pre-registration."""
    ctx = await setup(async_client, monkeypatch)
    d = await create(ctx)
    await set_deployment(d["id"], status="stopped")
    response = await async_client.put(f"{BASE}/deployments/{d['id']}/preregistration", json=PREREG,
                                      headers=ctx.headers)
    assert response.status_code == 409 and response.json()["detail"] == "deployment_stopped"


@pytest.mark.asyncio
async def test_global_order_above_daily_refused(async_client, monkeypatch):
    """R87: the account-wide order cap may not exceed the daily cap, as per deployment."""
    ctx = await setup(async_client, monkeypatch)
    bad = {**GLOBAL, "max_order_notional": GLOBAL["max_daily_notional"] + 1}
    response = await async_client.put(f"{BASE}/limits", json=bad, headers=ctx.headers)
    assert response.status_code == 422 and response.json()["detail"] == "order_above_daily"
    assert (await async_client.get(f"{BASE}/limits", headers=ctx.headers)).json()["limits"] is None


# --- Security review (ADR-037): resuming a pause is a trading control ----------------------------


@pytest.mark.asyncio
async def test_a_research_superuser_cannot_resume_a_paused_deployment(async_client, monkeypatch):
    """`/shadow` from `paused` lifts the pause and clears who set it and why. For a superuser
    holding Quant that would undo the admin's /pause (or the worker's kill rule), so it is
    refused like every admin-only route, and the pause record survives; the admin may resume."""
    ctx = await setup(async_client, monkeypatch)
    d = await ready(ctx)
    path = f"{BASE}/deployments/{d['id']}"
    assert (await async_client.post(f"{path}/shadow", headers=ctx.headers)).status_code == 200
    paused = await async_client.post(f"{path}/pause", json={"reason": "review"}, headers=ctx.headers)
    assert paused.status_code == 200
    researcher = await make_account(async_client, "quant-resume-research", permissions=[Permission.QUANT])

    refused = await async_client.post(f"{path}/shadow", headers=researcher.headers)

    assert refused.status_code == 403 and refused.json()["detail"] == NOT_PERMITTED
    async with db_session() as db:
        row = await db.get(QuantDeployment, uuid.UUID(d["id"]))
        assert row.status == "paused" and row.paused_at is not None and row.pause_reason == "review"
    resumed = await async_client.post(f"{path}/shadow", headers=ctx.headers)
    assert resumed.status_code == 200 and resumed.json()["status"] == "shadow"


@pytest.mark.asyncio
async def test_a_research_superuser_may_start_shadow_from_research(async_client, monkeypatch):
    """The refusal above is about resuming only: shadow from a backtested deployment is research."""
    ctx = await setup(async_client, monkeypatch)
    d = await ready(ctx)
    researcher = await make_account(async_client, "quant-shadow-research", permissions=[Permission.QUANT])

    started = await async_client.post(f"{BASE}/deployments/{d['id']}/shadow", headers=researcher.headers)

    assert started.status_code == 200 and started.json()["status"] == "shadow"


# --- review follow-up 2026-12-14 (R95): the API's half of the paper gate ------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("case", ["armed", "paper_off", "dark", "no_row"])
async def test_publish_arming(monkeypatch, case):
    """`api_paper_armed` = QUANT_ENABLED and QUANT_PAPER_TRADING_ENABLED, written dark or not; no row, no write."""
    from server.config import settings
    from server.models.quant import QuantControls
    from server.services.quant import limits as quant_limits

    monkeypatch.setattr(settings, "QUANT_ENABLED", case != "dark")
    monkeypatch.setattr(settings, "QUANT_PAPER_TRADING_ENABLED", case != "paper_off")
    if case != "no_row":
        async with db_session() as db:
            db.add(QuantControls(id=1, api_paper_armed=case != "armed"))  # the opposite: the write must flip it
            await db.commit()
    async with db_session() as db:
        written = await quant_limits.publish_arming(db)
    async with db_session() as db:
        row = await db.get(QuantControls, 1)
    if case == "no_row":
        assert written is None and row is None
        return
    assert written is (case == "armed") and row.api_paper_armed is (case == "armed")
    assert row.api_armed_at is not None


@pytest.mark.asyncio
async def test_arming_publisher_refreshes_and_never_gives_up(monkeypatch):
    """R111: the lease is rewritten every refresh; a failed write is retried (5, 15, 30, then every
    refresh) forever, and the lapse is logged once, when failures outlast the lease."""
    import asyncio
    from contextlib import asynccontextmanager

    from structlog.testing import capture_logs

    from server.models.quant import QuantControls
    from server.services.quant import limits as quant_limits

    async with db_session() as db:
        db.add(QuantControls(id=1))
        await db.commit()
    down = {1, 2, *range(5, 14)}  # attempts 1-2 fail, 3-4 land, 5-13 fail, 14 lands
    attempts, slept, now = [], [], [0.0]

    @asynccontextmanager
    async def factory():
        attempts.append(1)
        if len(attempts) in down:
            raise ConnectionError("database down")
        async with db_session() as db:
            yield db

    async def sleep(seconds):
        slept.append(seconds)
        now[0] += seconds
        if len(slept) == 14:
            raise asyncio.CancelledError  # the lifespan's shutdown: the only way it ends

    with capture_logs() as logs, pytest.raises(asyncio.CancelledError):
        await quant_limits.run_arming_publisher(session_factory=factory, sleep=sleep, clock=lambda: now[0])
    assert len(attempts) == 14
    assert slept == [5, 15, 60, 60, 5, 15, 30, 60, 60, 60, 60, 60, 60, 60]
    events = [entry["event"] for entry in logs]
    # Attempt 4 landed at t=80; the failures after it outlast the 300 s lease at attempt 12 (t=430).
    assert events.count("quant_arming_lease_lapsed") == 1
    lapsed = next(entry for entry in logs if entry["event"] == "quant_arming_lease_lapsed")
    assert lapsed["log_level"] == "error" and lapsed["failures"] == 8
    assert events.count("quant_arming_published") == 2  # the first write, and the recovery - not every refresh
    assert "quant_arming_publish_gave_up" not in events
    assert all("down" not in str(entry) for entry in logs)  # the type name only
    async with db_session() as db:
        row = await db.get(QuantControls, 1)
    assert row.api_armed_at is not None


def test_the_api_refresh_fits_the_worker_lease():
    """R111: the API's refresh and lease and the worker's lease are the same five minutes."""
    from server.quant_worker.cycle import context as cyctx
    from server.services.quant import limits as quant_limits

    assert cyctx.API_ARMING_LEASE.total_seconds() == quant_limits.ARMING_LEASE_SECONDS
    assert quant_limits.ARMING_REFRESH_SECONDS * 3 <= quant_limits.ARMING_LEASE_SECONDS
    assert sum(quant_limits.ARMING_RETRY_SECONDS) < quant_limits.ARMING_LEASE_SECONDS


# --- R128: the same configuration, named before Create ------------------------------------------------------------


def _body(name="fresh", tickers=("SPY", "TLT"), **extra):
    return {"name": name, "template": "sma_timing", "params": {},
            "universe": {"kind": "custom", "tickers": list(tickers)}, **extra}


async def _deployment_count() -> int:
    async with db_session() as db:
        return len((await db.execute(select(QuantDeployment.id))).all())


@pytest.mark.asyncio
async def test_preview_names_duplicates(async_client, monkeypatch):
    """R128: the preview answers the hash Create would store and every deployment version that
    already has it - a later version included - writes nothing, and refuses what Create refuses."""
    ctx = await setup(async_client, monkeypatch)

    async def preview(body):
        return await async_client.post(f"{BASE}/deployments/preview", json=body, headers=ctx.headers)

    empty = await preview(_body())
    assert empty.status_code == 200 and empty.json()["duplicates"] == []
    original = await create(ctx, "Original")
    assert original["current_version"]["config_hash"] == empty.json()["config_hash"]
    count = await _deployment_count()

    answer = (await preview(_body(offline_trials=7))).json()  # offline trials are not configuration
    assert answer == {"config_hash": original["current_version"]["config_hash"], "duplicates": [
        {"deployment_id": original["id"], "name": "Original", "version": 1, "stage": "draft"}]}
    assert (await preview(_body(tickers=("SPY", "GLD")))).json()["duplicates"] == []

    # A version written by an edit counts as well, named by its own number.
    patched = await async_client.patch(f"{BASE}/deployments/{original['id']}",
                                       json={"params": {"sma_months": 12}}, headers=ctx.headers)
    assert patched.status_code == 200 and patched.json()["current_version"]["version"] == 2
    edited = (await preview(_body(params={"sma_months": 12}))).json()
    assert edited["duplicates"] == [{"deployment_id": original["id"], "name": "Original", "version": 2, "stage": "draft"}]
    assert edited["config_hash"] == patched.json()["current_version"]["config_hash"]

    refused = await preview(_body(tickers=("NOPE",)))
    assert refused.status_code == 422
    assert await _deployment_count() == count  # the preview wrote nothing


@pytest.mark.asyncio
async def test_create_returns_duplicates(async_client, monkeypatch):
    """R128: Create carries the same list, the new deployment left out; a read of it does not."""
    ctx = await setup(async_client, monkeypatch)
    first = await create(ctx, "First")
    assert first["duplicates"] == []
    second = await create(ctx, "Second")
    assert second["duplicates"] == [{"deployment_id": first["id"], "name": "First", "version": 1, "stage": "draft"}]
    third = await create(ctx, "Third")
    assert [d["name"] for d in third["duplicates"]] == ["First", "Second"]
    assert (await create(ctx, "Other", tickers=("SPY", "GLD")))["duplicates"] == []
    read = await async_client.get(f"{BASE}/deployments/{second['id']}", headers=ctx.headers)
    assert read.status_code == 200 and read.json()["duplicates"] == []


@pytest.mark.asyncio
async def test_run_carries_its_snapshot(async_client, monkeypatch):
    """R140 (the part D3 does not decide): a report names the snapshot it read - id, kind, status,
    session - and that snapshot's non-blocking issues as `{code, dataset, count}`. A malformed
    stored entry is skipped, never echoed."""
    from server.models.quant import QuantDataSnapshot

    ctx = await setup(async_client, monkeypatch)
    async with db_session() as db:
        snapshot = await db.get(QuantDataSnapshot, ctx.snapshot_id)
        snapshot.issues = [
            {"code": "held_missing", "severity": "warning", "dataset": "SFP", "count": 4, "examples": ["X"]},
            {"code": "outlier_return", "severity": "warning", "count": True},
            {"code": "never_shown", "severity": "blocking", "count": 1},
            "not an issue", {"severity": "warning"}, {"code": "x" * 300, "severity": "warning", "dataset": "y" * 300},
        ]
        await db.commit()
    d = await create(ctx)
    version = d["current_version"]
    run_id = await seed_run(version["id"], ctx.snapshot_id, version["config_hash"])
    body = (await async_client.get(f"{BASE}/backtests/{run_id}", headers=ctx.headers)).json()
    assert body["snapshot"] == {
        "id": str(ctx.snapshot_id), "kind": "daily", "status": "passed", "session_date": "2026-11-27",
        "warnings": [
            {"code": "held_missing", "dataset": "SFP", "count": 4},
            {"code": "outlier_return", "dataset": None, "count": 1},
            {"code": "x" * 64, "dataset": "y" * 64, "count": 1},
        ],
    }
    listed = (await async_client.get(f"{BASE}/backtests", headers=ctx.headers)).json()["runs"][0]
    assert "snapshot" not in listed, "the list stays light: the report carries the snapshot"


@pytest.mark.asyncio
async def test_stock_verdict_data_quality_flag(async_client, monkeypatch):
    """R140 (the owner's D3): a stock (`factor`-family) report is flagged when its snapshot's
    unexplained moves in `sep` pass 0.5% of that dataset's rows, or its unresolved ticker rows in a
    stock dataset pass 1%; at the threshold is not over it, fund datasets do not count, and a
    malformed count is skipped. Display only: the verdict and readiness stand. A trend report,
    or a snapshot without row counts, carries none."""
    from server.models.quant import QuantDataSnapshot

    ctx = await setup(async_client, monkeypatch)

    async def snapshot_with(row_counts, issues):
        async with db_session() as db:
            snapshot = await db.get(QuantDataSnapshot, ctx.snapshot_id)
            snapshot.row_counts, snapshot.issues = row_counts, issues
            await db.commit()

    rows = {"sep": 100000, "daily": 50000, "sf1": 2000, "actions": 1000, "sfp": 10000}
    await snapshot_with(rows, [
        {"code": "unexplained_moves", "severity": "warning", "dataset": "sep", "count": 501},
        {"code": "unexplained_moves", "severity": "warning", "dataset": "sfp", "count": 9000},
        {"code": "unresolved_ticker_rows", "severity": "warning", "dataset": "daily", "count": 500},
        {"code": "unresolved_ticker_rows", "severity": "warning", "dataset": "sf1", "count": 21},
        {"code": "unresolved_ticker_rows", "severity": "warning", "dataset": "actions", "count": True},
        {"code": "unresolved_ticker_rows", "severity": "warning", "count": 900},
        "not an issue",
    ])
    stock = await create(ctx, template="multi_factor", universe={"kind": "preset", "preset": "us_stocks_rule"})
    trend = await create(ctx)
    runs = {}
    for name, d in (("stock", stock), ("trend", trend)):
        version = d["current_version"]
        runs[name] = await seed_run(version["id"], ctx.snapshot_id, version["config_hash"], verdict="validated")

    body = (await async_client.get(f"{BASE}/backtests/{runs['stock']}", headers=ctx.headers)).json()
    quality = body["data_quality"]
    assert quality["flagged"] is True
    assert [(r["code"], r["dataset"], r["count"], r["rows"], r["threshold"]) for r in quality["reasons"]] == [
        ("unexplained_moves", "sep", 501, 100000, 0.005),
        ("unresolved_ticker_rows", "sf1", 21, 2000, 0.01),
    ]
    assert [r["share"] for r in quality["reasons"]] == pytest.approx([0.00501, 0.0105])
    assert body["verdict"] == "validated", "display only: the verdict stands"
    trend_body = (await async_client.get(f"{BASE}/backtests/{runs['trend']}", headers=ctx.headers)).json()
    assert trend_body["data_quality"] is None, "a fund verdict is not judged by stock datasets"
    listed = (await async_client.get(f"{BASE}/backtests", headers=ctx.headers)).json()["runs"][0]
    assert "data_quality" not in listed, "the list stays light"

    await snapshot_with(rows, [{"code": "unexplained_moves", "severity": "warning", "dataset": "sep", "count": 500}])
    body = (await async_client.get(f"{BASE}/backtests/{runs['stock']}", headers=ctx.headers)).json()
    assert body["data_quality"] == {"flagged": False, "reasons": []}, "at the threshold is not over it"
    await snapshot_with(None, [{"code": "unexplained_moves", "severity": "warning", "dataset": "sep", "count": 9}])
    body = (await async_client.get(f"{BASE}/backtests/{runs['stock']}", headers=ctx.headers)).json()
    assert body["data_quality"] is None, "no row counts, no share to judge"


@pytest.mark.asyncio
async def test_family_holdout_notice(async_client, monkeypatch):
    """R141 (the part D4 does not decide): every view of a version whose trial family has used
    its holdout names when and by whom - its own deployment, a sibling on the same tickers - and
    a deployment in another family says nothing. The API reads the worker's own family key."""
    from server.models.quant import QuantHoldoutRun
    from server.quant_worker.catalog import family
    from server.quant_worker.engine import research as worker_research

    assert worker_research.family_key is family.family_key
    ctx = await setup(async_client, monkeypatch)
    first = await create(ctx, "Trend A", tickers=("SPY", "TLT"))
    sibling = await create(ctx, "Trend B", tickers=("TLT", "SPY"))  # same set, another order
    other = await create(ctx, "Trend C", tickers=("SPY", "GLD"))
    version = first["current_version"]
    run_id = await seed_run(version["id"], ctx.snapshot_id, version["config_hash"])
    used = datetime(2026, 12, 1, 15, 30, tzinfo=timezone.utc)
    async with db_session() as db:
        db.add(QuantHoldoutRun(deployment_version_id=uuid.UUID(version["id"]), backtest_run_id=run_id,
                               snapshot_id=ctx.snapshot_id, holdout_start=datetime(2023, 12, 1).date(),
                               holdout_end=datetime(2026, 11, 27).date(), metrics={"sharpe": 0.4}, passed=True,
                               created_at=used))
        await db.commit()

    async def notice(deployment_id):
        return (await async_client.get(f"{BASE}/deployments/{deployment_id}", headers=ctx.headers)).json()[
            "family_holdout"]

    own = await notice(first["id"])
    assert own == {"used_at": own["used_at"], "deployment_id": first["id"], "deployment_name": "Trend A", "version": 1,
                   "count": 1, "own": True}
    assert own["used_at"].startswith("2026-12-01T15:30")
    assert {**(await notice(sibling["id"])), "used_at": None} == {**own, "used_at": None, "own": False}
    assert await notice(other["id"]) is None
    report = (await async_client.get(f"{BASE}/backtests/{run_id}", headers=ctx.headers)).json()
    assert report["family_holdout"]["deployment_name"] == "Trend A" and report["family_holdout"]["own"] is True


@pytest.mark.asyncio
async def test_derived_version_names_its_source_holdout(async_client, monkeypatch):
    """R137 (the owner's D10 b): a list derived from a preset keeps its own trial family - its
    `family_holdout` stays its own - and shows, display only, the first holdout of the source
    preset's family, on the deployment and on its reports. Any other universe shows none."""
    from server.models.quant import QuantDeploymentVersion, QuantHoldoutRun
    from server.services.quant import presets

    ctx = await setup(async_client, monkeypatch)
    sectors = list(presets.PRESETS["sector_spdrs_11"].tickers)
    await seed_funds(ctx.snapshot_id, sectors)
    source = await create(ctx, "Sectors", universe={"kind": "preset", "preset": "sector_spdrs_11"})
    derived = await create(ctx, "Sectors less one", tickers=sectors[1:])
    plain = await create(ctx, "Two funds", tickers=("SPY", "TLT"))
    async with db_session() as db:
        row = await db.get(QuantDeploymentVersion, uuid.UUID(derived["current_version"]["id"]))
        row.universe_provenance = {"source": "preset_without_refused_tickers", "preset": "sector_spdrs_11",
                                   "preset_created": "2026-11-30", "dropped": [], "reference_as_of": "2026-11-27"}
        await db.commit()

    assert (await async_client.get(f"{BASE}/deployments/{derived['id']}", headers=ctx.headers)).json()[
        "source_holdout"] is None, "nothing before the preset's family used its holdout"
    version = source["current_version"]
    run_id = await seed_run(version["id"], ctx.snapshot_id, version["config_hash"])
    used = datetime(2026, 12, 2, 9, 0, tzinfo=timezone.utc)
    async with db_session() as db:
        db.add(QuantHoldoutRun(deployment_version_id=uuid.UUID(version["id"]), backtest_run_id=run_id,
                               snapshot_id=ctx.snapshot_id, holdout_start=datetime(2023, 12, 1).date(),
                               holdout_end=datetime(2026, 11, 27).date(), metrics={"sharpe": 0.4}, passed=True,
                               created_at=used))
        await db.commit()

    detail = (await async_client.get(f"{BASE}/deployments/{derived['id']}", headers=ctx.headers)).json()
    assert detail["family_holdout"] is None, "the derived list keeps its own trial family"
    named = detail["source_holdout"]
    assert {**named, "used_at": None} == {"used_at": None, "deployment_id": source["id"], "deployment_name": "Sectors",
                                          "version": 1, "count": 1, "own": False, "preset": "sector_spdrs_11"}
    assert named["used_at"].startswith("2026-12-02T09:00")
    v = derived["current_version"]
    derived_run = await seed_run(v["id"], ctx.snapshot_id, v["config_hash"])
    report = (await async_client.get(f"{BASE}/backtests/{derived_run}", headers=ctx.headers)).json()
    assert report["source_holdout"] == named and report["family_holdout"] is None
    for other in (source, plain):
        body = (await async_client.get(f"{BASE}/deployments/{other['id']}", headers=ctx.headers)).json()
        assert body["source_holdout"] is None, other["name"]


@pytest.mark.asyncio
async def test_broker_check_queues_once(async_client, monkeypatch):
    """R138 (D8): one broker check at a time - the funds `instruments` lists, normalised, in
    order - and a second request answers the active job (200) instead of queueing another; a list
    of funds nobody knows is refused before anything is queued."""
    from server.models.audit_event import AuditEvent

    ctx = await setup(async_client, monkeypatch)
    url = f"{BASE}/tickers/broker-check"
    first = await async_client.post(url, json={"tickers": ["spy", " TLT", "NOPE", "SPY"]}, headers=ctx.headers)
    assert first.status_code == 202, first.text
    job = first.json()
    assert job["kind"] == "broker_check" and job["status"] == "queued" and job["priority"] == 50
    assert await _job_payload(job["id"]) == {"symbols": ["SPY", "TLT"]}
    again = await async_client.post(url, json={"tickers": ["GLD"]}, headers=ctx.headers)
    assert again.status_code == 200 and again.json()["id"] == job["id"]
    async with db_session() as db:
        kinds = (await db.execute(select(QuantJob.kind))).scalars().all()
        audits = (await db.execute(select(AuditEvent.event_type).where(
            AuditEvent.event_type == "quant.broker_check.requested"))).scalars().all()
    assert kinds == ["broker_check"] and len(audits) == 1

    nobody = await async_client.post(url, json={"tickers": ["NOPE"]}, headers=ctx.headers)
    assert nobody.status_code == 422 and nobody.json()["detail"] == "broker_check_nothing_to_check"
    for body in ({"tickers": []}, {"tickers": ["SPY"] * 101}, {"tickers": ["S P Y"]}, {}):
        assert (await async_client.post(url, json=body, headers=ctx.headers)).status_code == 422, body


@pytest.mark.asyncio
async def test_broker_check_hourly_cap(async_client, monkeypatch):
    """R138 (D8): every broker check spends the paper account's rate budget, so the API queues at
    most `BROKER_CHECK_PER_HOUR` an hour, by anyone (429 `broker_check_rate_limited` past it); a
    request while one is active still answers that job, and checks older than an hour no longer
    count."""
    from server.services.quant import common

    ctx = await setup(async_client, monkeypatch)
    url = f"{BASE}/tickers/broker-check"
    cap = common.BROKER_CHECK_PER_HOUR
    ids = []
    for _ in range(cap):
        response = await async_client.post(url, json={"tickers": ["SPY"]}, headers=ctx.headers)
        assert response.status_code == 202, response.text
        ids.append(uuid.UUID(response.json()["id"]))
        if len(ids) == cap:
            break
        async with db_session() as db:
            (await db.get(QuantJob, ids[-1])).status = "succeeded"
            await db.commit()
    # The last one is still queued: a request answers it rather than counting against the cap.
    active = await async_client.post(url, json={"tickers": ["TLT"]}, headers=ctx.headers)
    assert active.status_code == 200 and uuid.UUID(active.json()["id"]) == ids[-1]
    async with db_session() as db:
        (await db.get(QuantJob, ids[-1])).status = "succeeded"
        await db.commit()
    refused = await async_client.post(url, json={"tickers": ["TLT"]}, headers=ctx.headers)
    assert refused.status_code == 429 and refused.json()["detail"] == "broker_check_rate_limited"
    async with db_session() as db:
        assert len((await db.execute(select(QuantJob.id))).scalars().all()) == cap
        (await db.get(QuantJob, ids[0])).created_at = datetime.now(timezone.utc) - timedelta(hours=1, minutes=1)
        await db.commit()
    again = await async_client.post(url, json={"tickers": ["TLT"]}, headers=ctx.headers)
    assert again.status_code == 202, again.text


# --- P2: what the worker card and the data tab print (R148, R149) ---------------------------------


@pytest.mark.asyncio
async def test_worker_card_and_issue_examples_name_things(async_client, monkeypatch):
    """R149: the heartbeat lists the jobs the worker reported running - kind, deployment, start -
    skipping an entry it cannot read. R148: the latest snapshot maps each issue example's
    permaticker to the ticker `instruments` lists (a permaticker it does not list, a date-keyed
    example and a malformed one get no entry); the history list carries no map."""
    from server.models.quant import QuantDataSnapshot, QuantInstrument, QuantWorkerHeartbeat

    ctx = await setup(async_client, monkeypatch)
    async with db_session() as db:
        perma = {t: p for p, t in (await db.execute(
            select(QuantInstrument.permaticker, QuantInstrument.ticker))).all()}
        issues = [
            {"code": "unexplained_moves", "severity": "warning", "dataset": "sfp", "count": 1,
             "examples": [[perma["SPY"], "2026-03-18", 1.099]]},
            {"code": "held_symbols_missing", "severity": "blocking", "count": 2, "examples": [perma["TLT"], 999_999_999]},
            {"code": "duplicate_keys", "severity": "blocking", "dataset": "tbill", "count": 1, "examples": [["2026-01-02"]]},
            {"code": "gaps", "severity": "warning", "dataset": "sfp", "count": 3,
             "examples": [[perma["GLD"], 3], [True, 1], "x", []]},
        ]
        db.add(QuantDataSnapshot(id=uuid.uuid4(), kind="daily", session_date=date(2026, 11, 30), status="passed",
                                 checksum="1" * 64, issues=issues, created_at=datetime.now(timezone.utc)))
        now = datetime.now(timezone.utc)
        job_id, dep_id = uuid.uuid4(), uuid.uuid4()
        db.add(QuantWorkerHeartbeat(worker_id="w-1", beat_at=now, started_at=now - timedelta(hours=1), state={
            "phase": "running", "job_kind": "backtest", "jobs": [
                {"id": str(job_id), "kind": "backtest", "weight": "heavy", "deployment_id": str(dep_id),
                 "deployment_name": "Trend A", "started_at": (now - timedelta(minutes=7)).isoformat(), "pid": 42},
                {"id": str(uuid.uuid4()), "kind": "unheard_of", "deployment_id": None},
                "not a job",
                {"id": "not-a-uuid", "kind": "monitoring"},
                {"id": str(uuid.uuid4()), "kind": "monitoring", "weight": "light", "deployment_id": None,
                 "deployment_name": None, "started_at": None},
            ]}))
        await db.commit()

    want = {str(perma["SPY"]): "SPY", str(perma["TLT"]): "TLT", str(perma["GLD"]): "GLD"}
    health = (await async_client.get(f"{BASE}/data/health", headers=ctx.headers)).json()
    assert health["latest"]["session_date"] == "2026-11-30" and health["latest"]["tickers"] == want
    assert all(row["tickers"] == {} for row in health["snapshots"])
    overview = (await async_client.get(f"{BASE}/overview", headers=ctx.headers)).json()
    assert overview["latest_snapshot"]["tickers"] == {}  # the status card prints no examples
    for running in (health["heartbeat"]["running"], overview["heartbeat"]["running"]):
        assert [(j["kind"], j["deployment_name"]) for j in running] == [("backtest", "Trend A"), ("monitoring", None)]
        assert running[0]["id"] == str(job_id) and running[0]["deployment_id"] == str(dep_id)
        assert running[0]["started_at"] is not None and running[1]["started_at"] is None


def test_issue_example_lookup_is_bounded(monkeypatch):
    """R148: however many examples a snapshot row holds, one read looks up at most
    `TICKERS_LOOKED_UP` permatickers."""
    from server.services.quant import monitoring

    monkeypatch.setattr(monitoring, "TICKERS_LOOKED_UP", 3)
    issues = [{"code": "gaps", "examples": [[n, 4] for n in range(1, 50)]},
              {"code": "held_symbols_missing", "examples": list(range(100, 150))}]
    assert len(monitoring._example_permatickers(issues)) == 3
    assert monitoring._example_permatickers([{"examples": [[7, 1], 8, [True], ["x"], [], [2**63]]}]) == {7, 8}


def test_running_jobs_read_is_bounded():
    """R149: only the first `RUNNING_SHOWN` entries of the heartbeat's job list are read, and a
    deployment name wider than the `deployments.name` column skips its entry."""
    from server.services.quant import monitoring

    def job(name="Trend A"):
        return {"id": str(uuid.uuid4()), "kind": "backtest", "deployment_name": name}

    assert len(monitoring._running({"jobs": [job() for _ in range(500)]})) == monitoring.RUNNING_SHOWN
    assert monitoring._running({"jobs": ["junk"] * monitoring.RUNNING_SHOWN + [job()]}) == []
    assert [j.deployment_name for j in monitoring._running({"jobs": [job("x" * 121), job("y" * 120)]})] == ["y" * 120]
