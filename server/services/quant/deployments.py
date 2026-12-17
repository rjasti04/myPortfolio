"""Deployments: create, edit, version, pre-register, readiness and lifecycle
(intent §8; R46-R50, R81; spec "PR 3 contract" A3, A6, A8, A9, Universes,
Readiness).

**Versions (A8).** A deployment's params, tickers and universe live on an
immutable `deployment_versions` row. Editing params, universe or
`offline_trials` writes version n+1 - only when the canonical config hash or
`offline_trials` actually changed - with no pre-registration, so it needs its
own pre-registration and backtest. The *current* version is the highest;
`active_version` is the one running, NULL until the first `/shadow` or
`/activate`, and a running deployment keeps it until one of those is called
for the new version. Limits and thresholds change in place (`limits.py`).

**One `config_hash` (R81, A2).** Stored exactly as
`server/quant_worker/catalog/registry.py::config_hash` computes it - the same
function the simulator stamps on a run - over the template, the params with
every default applied, the tickers and the universe value.

**Duplicates (R128).** `preview` answers the hash Create would store and every
other deployment's version that already has it, writing nothing; Create returns
the same list. A warning only: an identical configuration is allowed.

**Stage (A6).** The stored status stays `draft` until `/shadow` or
`/activate`; `stage` reads `backtested` when the current version has a
succeeded run of its exact hash on a passed snapshot.

**State (A9).** The API owns two keys of `deployments.state`: `ramp`, written
with `policy.ramp_initial(today)` at a paper activation when absent (the
worker advances it), and `stop` (`{"immediate": bool}`) at `/stop`. Every
other key is the worker's, and both sides merge rather than replace.
"""

from dataclasses import dataclass
from datetime import date, datetime
from typing import Any, Iterable, Optional

from fastapi import HTTPException, Request
from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.dependencies import resolve_role
from server.models.quant import (
    QuantDeployment,
    QuantDeploymentLimits,
    QuantDeploymentRisk,
    QuantDeploymentVersion,
    QuantRiskBudget,
)
from server.quant_worker.alloc import policy
from server.quant_worker.catalog import preregistration as prereg
from server.quant_worker.catalog import registry
from server.quant_worker.data.calendar import MARKET_TZ
from server.schemas.quant import (
    ActivateIn,
    DeploymentCreate,
    DeploymentOut,
    DeploymentPatch,
    DeploymentPreviewOut,
    DeploymentsOut,
    DeploymentSummary,
    DerivableOut,
    DerivedUniverse,
    DroppedTicker,
    DuplicateOut,
    PauseIn,
    RampOut,
    Readiness,
    StopIn,
    TickerIssue,
    UniverseCheckIn,
    UniverseCheckOut,
    VersionOut,
)
from server.services.quant import common, limits, presets, research, tickers
from server.services.quant.common import (
    conflict,
    current_version,
    dec,
    invalid,
    paper_trading_enabled,
    pydantic_errors,
    unprocessable,
    utcnow,
)

SHADOW_CODES = ("invalid_status", "preregistration_missing", "backtest_missing")
MAX_DUPLICATES = 20  # named in a warning; more would not change what it says


# --- universes ----------------------------------------------------------------------------------


class Resolved:
    """A universe as stored: the version's tickers, universe value and hindsight flag, plus the
    deployment's universe kind and preset key, the warnings validation raised, and where a
    derived list came from (R137; None otherwise)."""

    def __init__(self, *, tickers: list[str], universe: dict, hindsight: bool, kind: str,
                 preset: Optional[str], warnings: list[TickerIssue], provenance: Optional[dict] = None):
        self.tickers, self.universe, self.hindsight = tickers, universe, hindsight
        self.kind, self.preset, self.warnings = kind, preset, warnings
        self.provenance = provenance


def _ticker_refusal(issues: Iterable[TickerIssue]) -> HTTPException:
    """422 `ticker_validation_failed`: `issues` blocking refusals first (R136), and the same
    issues split into `refusals` and `warnings`."""
    ordered = tickers.blocking_first(issues)
    return HTTPException(status_code=422, detail={
        "code": common.TICKER_VALIDATION_FAILED,
        "issues": [i.model_dump() for i in ordered],
        "refusals": [i.model_dump() for i in ordered if i.level == "refuse"],
        "warnings": [i.model_dump() for i in ordered if i.level != "refuse"],
    })


def _preset_for(template: str, key: str) -> presets.Preset:
    preset = presets.get(key)
    if preset is None or not preset.fits(template):
        raise unprocessable(common.PRESET_NOT_FOR_TEMPLATE)
    return preset


DERIVED_SOURCE = common.DERIVED_SOURCE


@dataclass
class Derivation:
    """A list preset without the tickers it is refused over (R137). `remaining` is the rest
    validated as Create validates a custom list; `ok` when it passes."""

    preset: presets.Preset
    drop: list[str]  # in the preset's order
    dropped: list[DroppedTicker]  # one per refusal, so a ticker refused twice shows both rules
    remaining: tickers.Validation

    @property
    def ok(self) -> bool:
        return self.remaining.valid

    def out(self) -> DerivableOut:
        return DerivableOut(preset=self.preset.key, preset_created=self.preset.created, drop=self.drop,
                            tickers=self.remaining.tickers, asset_classes=self.remaining.asset_classes,
                            dropped=self.dropped, warnings=self.remaining.warnings)

    def provenance(self, reference_as_of: Optional[date]) -> dict:
        """What the version records: the audit trail's "the liquidity rule removed RWX"."""
        return {
            "source": DERIVED_SOURCE, "preset": self.preset.key, "preset_created": self.preset.created.isoformat(),
            "dropped": [d.model_dump(mode="json") for d in self.dropped],
            "reference_as_of": None if reference_as_of is None else reference_as_of.isoformat(),
        }


async def derive(db: AsyncSession, template: str, preset: presets.Preset,
                 full: tickers.Validation) -> Optional[Derivation]:
    """The preset without every ticker it is refused over, the rest re-validated with the
    preset's own asset classes. None when there is nothing to drop or a refusal is about the
    list rather than a ticker; dropping tickers cannot cure that."""
    refusals = full.refusals
    if not refusals or any(i.ticker is None for i in refusals):
        return None
    refused = {i.ticker for i in refusals}
    rest = [t for t in preset.tickers if t not in refused]
    remaining = await tickers.validate(db, template, rest, {t: preset.asset_classes[t] for t in rest})
    dropped = []
    for i in refusals:
        instrument = full.instruments.get(i.ticker)
        volume = None if instrument is None else instrument.median_dollar_volume
        dropped.append(DroppedTicker(
            ticker=i.ticker, code=i.code, rule=i.rule, message=i.message,
            median_dollar_volume=None if volume is None else float(volume),
            sessions=None if instrument is None else int(instrument.sessions or 0)))
    return Derivation(preset=preset, drop=[t for t in preset.tickers if t in refused], dropped=dropped,
                      remaining=remaining)


async def _resolve_derived(db: AsyncSession, template: str, universe: DerivedUniverse) -> Resolved:
    """R137: re-derived here, never taken from the client. 422 `preset_not_refused` for a preset
    that passes as it is (or the rule preset), `universe_drop_stale` when `drop` is not exactly
    the set refused now, and `ticker_validation_failed` when dropping is not enough."""
    preset = _preset_for(template, universe.preset)
    if preset.kind == "rule":
        raise unprocessable(common.PRESET_NOT_REFUSED)
    full = await tickers.validate(db, template, list(preset.tickers), dict(preset.asset_classes))
    if full.valid:
        raise unprocessable(common.PRESET_NOT_REFUSED)
    derivation = await derive(db, template, preset, full)
    if derivation is None:
        raise _ticker_refusal(full.issues)
    if {tickers.normalise(t) for t in universe.drop} != set(derivation.drop):
        raise unprocessable(common.UNIVERSE_DROP_STALE)
    if not derivation.ok:
        raise _ticker_refusal(derivation.remaining.issues)
    remaining = derivation.remaining
    return Resolved(tickers=remaining.tickers, universe={"preset": None, "asset_classes": remaining.asset_classes},
                    hindsight=True, kind="custom", preset=None, warnings=remaining.warnings,
                    provenance=derivation.provenance(await tickers.reference_as_of(db)))


async def resolve_universe(db: AsyncSession, template: str, universe) -> Resolved:
    """The contract's Universes paragraph: a preset list, the rule preset, a custom list
    (labelled `hindsight_selected`), or a list preset without its refused tickers (stored as a
    custom list, labelled the same, R137). Lists are validated against every §8 rule."""
    if universe.kind == "derived":
        return await _resolve_derived(db, template, universe)
    if universe.kind == "preset":
        preset = _preset_for(template, universe.preset)
        if preset.kind == "rule":
            return Resolved(tickers=[], universe=preset.universe(), hindsight=False, kind="preset",
                            preset=preset.key, warnings=[])
        result = await tickers.validate(db, template, list(preset.tickers), dict(preset.asset_classes))
        if not result.valid:
            raise _ticker_refusal(result.issues)
        return Resolved(tickers=list(preset.tickers), universe=preset.universe(), hindsight=False, kind="preset",
                        preset=preset.key, warnings=result.warnings)
    result = await tickers.validate(db, template, universe.tickers, universe.asset_classes)
    if not result.valid:
        raise _ticker_refusal(result.issues)
    return Resolved(tickers=result.tickers, universe={"preset": None, "asset_classes": result.asset_classes},
                    hindsight=True, kind="custom", preset=None, warnings=result.warnings)


async def check_universe(db: AsyncSession, data: UniverseCheckIn) -> UniverseCheckOut:
    """`POST /quant/universe/check` (R136): the universe judged as Create would judge it,
    blocking refusals first and warnings apart, and - for a list preset refused over named
    tickers only, whose rest passes - what "use it without them" would create. Writes nothing.
    A derived universe answers as Create would: valid, or the same 422."""
    as_of = await tickers.reference_as_of(db)
    universe = data.universe
    if universe.kind == "derived":
        resolved = await _resolve_derived(db, data.template, universe)
        return UniverseCheckOut(valid=True, kind="derived", preset=universe.preset, hindsight_selected=True,
                                tickers=resolved.tickers, asset_classes=resolved.universe["asset_classes"],
                                refusals=[], warnings=resolved.warnings, reference_as_of=as_of)
    if universe.kind == "preset":
        preset = _preset_for(data.template, universe.preset)
        if preset.kind == "rule":
            return UniverseCheckOut(valid=True, kind="preset", preset=preset.key, hindsight_selected=False,
                                    tickers=[], asset_classes={}, refusals=[], warnings=[], reference_as_of=as_of)
        full = await tickers.validate(db, data.template, list(preset.tickers), dict(preset.asset_classes))
        derivation = None if full.valid else await derive(db, data.template, preset, full)
        return UniverseCheckOut(
            valid=full.valid, kind="preset", preset=preset.key, hindsight_selected=False, tickers=full.tickers,
            asset_classes=full.asset_classes, refusals=full.refusals, warnings=full.warnings,
            derivable=derivation.out() if derivation is not None and derivation.ok else None,
            reference_as_of=as_of)
    full = await tickers.validate(db, data.template, universe.tickers, universe.asset_classes)
    return UniverseCheckOut(valid=full.valid, kind="custom", preset=None, hindsight_selected=True,
                            tickers=full.tickers, asset_classes=full.asset_classes, refusals=full.refusals,
                            warnings=full.warnings, reference_as_of=as_of)


def validated_params(template: str, values, universe_tickers: list[str], loc: tuple = ("body", "params")) -> dict:
    """The template's parameters with every default applied, or 422 with Pydantic's error list.
    `momentum_rotation`'s `top_k` must also fit the list: at most half its length (A3, R46)."""
    try:
        model = registry.validate_params(template, values)
    except ValidationError as exc:
        raise invalid(pydantic_errors(exc, loc)) from None
    if template == "momentum_rotation" and universe_tickers and model.top_k > len(universe_tickers) // 2:
        raise invalid([{"type": "value_error", "loc": [*loc, "top_k"],
                        "msg": f"top_k must be at most half the list ({len(universe_tickers) // 2})"}])
    return model.model_dump(mode="json")


# --- readers ------------------------------------------------------------------------------------


async def fresh_deployment(db: AsyncSession, deployment_id) -> QuantDeployment:
    row = (await db.execute(
        select(QuantDeployment).where(QuantDeployment.id == deployment_id).execution_options(populate_existing=True)
    )).scalar_one_or_none()
    if row is None:
        raise common.not_found()
    return row


async def fresh_current(db: AsyncSession, deployment_id) -> QuantDeploymentVersion:
    return (await db.execute(
        select(QuantDeploymentVersion).where(QuantDeploymentVersion.deployment_id == deployment_id)
        .order_by(QuantDeploymentVersion.version.desc()).limit(1).execution_options(populate_existing=True)
    )).scalar_one()


def version_out(template: str, version: QuantDeploymentVersion) -> VersionOut:
    params = dict(version.params or {})
    return VersionOut(
        id=version.id, version=version.version, params=registry.validate_params(template, params).model_dump(mode="json"),
        changed_from_default=list(registry.changed_from_default(template, params)),
        enabled_optional_rules=list(registry.enabled_optional_rules(template, params)),
        tickers=[str(t) for t in (version.tickers or [])],
        universe=version.universe if isinstance(version.universe, dict) else {"value": version.universe},
        config_hash=version.config_hash, offline_trials=int(version.offline_trials or 0),
        hindsight_selected=bool(version.hindsight_selected), preregistration=version.preregistration,
        preregistered_at=version.preregistered_at, created_at=version.created_at,
        universe_provenance=version.universe_provenance if isinstance(version.universe_provenance, dict) else None,
    )


async def stage_of(db: AsyncSession, deployment: QuantDeployment, version=None) -> str:
    if deployment.status != "draft":
        return deployment.status
    version = version or await current_version(db, deployment.id)
    return "backtested" if await research.ready_run(db, version) is not None else "draft"


def _shadow_allowed(d: QuantDeployment, current: int) -> bool:
    if d.status == "draft":
        return True
    if d.status == "paused" and d.mode == "shadow":
        return True
    return d.status == "shadow" and (d.active_version or 0) < current


def _activate_allowed(d: QuantDeployment, current: int) -> bool:
    if d.status in ("draft", "shadow", "paused"):
        return True
    return d.status == "paper" and (d.active_version or 0) < current


async def readiness(db: AsyncSession, d: QuantDeployment, version: QuantDeploymentVersion):
    """(Readiness, the run `/activate` would rest on). Codes in the contract's order."""
    run = await research.ready_run(db, version)
    shadow: list[str] = []
    if not _shadow_allowed(d, version.version):
        shadow.append("invalid_status")
    activate: list[str] = [] if _activate_allowed(d, version.version) else ["invalid_status"]
    for codes in (shadow, activate):
        if version.preregistration is None:
            codes.append("preregistration_missing")
        if run is None:
            codes.append("backtest_missing")
    if not paper_trading_enabled():
        activate.append("paper_trading_disabled")
    controls = await limits.controls_row(db)
    if controls is not None and controls.kill_switch_engaged:
        activate.append("kill_switch_engaged")
    if run is not None and run.verdict is None:
        activate.append("validation_pending")
    own = await db.get(QuantDeploymentLimits, d.id)
    if own is None or not dec(own.allocated_capital):
        activate.append("limits_missing")
    glob = await limits.global_row(db)
    if glob is None:
        activate.append("global_limits_missing")
    others_capital, others_active = await limits.committed(db, exclude=d.id)
    if own is not None and glob is not None and others_capital + dec(own.allocated_capital) > dec(glob.total_capital_cap):
        activate.append("capital_unavailable")
    if glob is not None and others_active + 1 > int(glob.max_active_deployments):
        activate.append("max_active_deployments")
    return Readiness(shadow=shadow, activate=activate), run


def _ramp(state) -> Optional[RampOut]:
    ramp = state.get("ramp") if isinstance(state, dict) else None
    if not isinstance(ramp, dict):
        return None
    try:
        return RampOut(**{k: ramp.get(k) for k in ("fraction", "started_on", "last_step_on")})
    except ValidationError:
        return None


async def deployment_out(db: AsyncSession, deployment_id, warnings: Optional[list[TickerIssue]] = None,
                         duplicates: Optional[list[DuplicateOut]] = None) -> DeploymentOut:
    d = await fresh_deployment(db, deployment_id)
    version = await fresh_current(db, deployment_id)
    spec = registry.spec(d.template)
    ready, run = await readiness(db, d, version)
    return DeploymentOut(
        id=d.id, name=d.name, template=d.template, template_label=spec.label, family=spec.family,
        status=d.status, stage=await stage_of(db, d, version), mode=d.mode, universe_kind=d.universe_kind,
        universe_preset=d.universe_preset, schedule=d.schedule, current_version=version_out(d.template, version),
        active_version=d.active_version,
        limits=limits.dollar_limits_out(await limits._get(db, QuantDeploymentLimits, d.id)),
        risk=limits.risk_out(await limits._get(db, QuantDeploymentRisk, d.id)),
        budget=limits.budget_out(await limits._get(db, QuantRiskBudget, d.id)),
        paused_at=d.paused_at, paused_by=d.paused_by, pause_reason=d.pause_reason, activated_at=d.activated_at,
        activation_label=d.activation_label, activation_backtest_run_id=d.activation_backtest_run_id,
        activation_reason=d.activation_reason, activation_override_required=_override_required(run),
        stopped_at=d.stopped_at, stop_mode=d.stop_mode, latest_backtest=await research.latest_run(db, version),
        holdout=research.holdout_out(await research.holdout_for(db, version.id)),
        family_holdout=await research.family_holdout(db, d, version),
        source_holdout=await research.source_holdout(db, d, version), readiness=ready,
        ramp=_ramp(d.state), warnings=list(warnings or []), duplicates=list(duplicates or []),
        created_at=d.created_at, updated_at=d.updated_at,
    )


async def summary(db: AsyncSession, d: QuantDeployment) -> DeploymentSummary:
    version = await current_version(db, d.id)
    spec = registry.spec(d.template)
    latest = await research.latest_run(db, version)
    own = await db.get(QuantDeploymentLimits, d.id)
    return DeploymentSummary(
        id=d.id, name=d.name, template=d.template, template_label=spec.label, family=spec.family,
        stage=await stage_of(db, d, version), mode=d.mode, current_version=version.version,
        active_version=d.active_version, activation_label=d.activation_label,
        latest_verdict=None if latest is None else latest.verdict,
        verdict_state="none" if latest is None else latest.verdict_state,
        verdict_note=None if latest is None else latest.verdict_note,
        allocated_capital=None if own is None else dec(own.allocated_capital),
        hindsight_selected=bool(version.hindsight_selected), updated_at=d.updated_at,
    )


async def list_deployments(db: AsyncSession) -> DeploymentsOut:
    rows = (await db.execute(
        select(QuantDeployment).order_by(QuantDeployment.created_at, QuantDeployment.name)
        .execution_options(populate_existing=True)
    )).scalars().all()
    return DeploymentsOut(deployments=[await summary(db, d) for d in rows])


# --- create and edit ----------------------------------------------------------------------------


async def _name_free(db: AsyncSession, name: str, exclude=None) -> None:
    statement = select(QuantDeployment.id).where(func.lower(QuantDeployment.name) == name.lower())
    if exclude is not None:
        statement = statement.where(QuantDeployment.id != exclude)
    if await db.scalar(statement.limit(1)) is not None:
        raise conflict(common.NAME_TAKEN)


def _new_version(deployment_id, number: int, template: str, params: dict, resolved: Resolved, offline: int,
                 user) -> QuantDeploymentVersion:
    return QuantDeploymentVersion(
        deployment_id=deployment_id, version=number, params=params, tickers=list(resolved.tickers),
        universe=resolved.universe,
        config_hash=registry.config_hash(template, params, resolved.tickers, resolved.universe),
        offline_trials=offline, hindsight_selected=resolved.hindsight, universe_provenance=resolved.provenance,
        created_by=user.id, created_at=utcnow(),
    )


async def duplicates_of(db: AsyncSession, config_hash: str, exclude=None) -> list[DuplicateOut]:
    """Every deployment version with this config hash, oldest deployment first - but
    `exclude`'s, the one just created (R128). At most `MAX_DUPLICATES`."""
    statement = (
        select(QuantDeploymentVersion.version, QuantDeployment)
        .join(QuantDeployment, QuantDeployment.id == QuantDeploymentVersion.deployment_id)
        .where(QuantDeploymentVersion.config_hash == config_hash)
        .order_by(QuantDeployment.created_at, QuantDeployment.name, QuantDeploymentVersion.version)
        .limit(MAX_DUPLICATES)
    )
    if exclude is not None:
        statement = statement.where(QuantDeployment.id != exclude)
    rows = (await db.execute(statement)).all()
    return [DuplicateOut(deployment_id=d.id, name=d.name, version=number, stage=await stage_of(db, d))
            for number, d in rows]


async def preview(db: AsyncSession, data: DeploymentCreate) -> DeploymentPreviewOut:
    """R128: the hash `create` would store for this body, and the versions that already have it.
    Validates the universe and params as Create does (the same refusals); writes nothing, and
    leaves the name to Create."""
    resolved = await resolve_universe(db, data.template, data.universe)
    params = validated_params(data.template, data.params, resolved.tickers)
    digest = registry.config_hash(data.template, params, resolved.tickers, resolved.universe)
    return DeploymentPreviewOut(config_hash=digest, duplicates=await duplicates_of(db, digest))


async def create(db: AsyncSession, user, data: DeploymentCreate, request: Optional[Request]) -> DeploymentOut:
    spec = registry.spec(data.template)
    await _name_free(db, data.name)
    resolved = await resolve_universe(db, data.template, data.universe)
    params = validated_params(data.template, data.params, resolved.tickers)
    now = utcnow()
    deployment = QuantDeployment(
        template=data.template, name=data.name, status="draft", mode="shadow", universe_kind=resolved.kind,
        universe_preset=resolved.preset, schedule=spec.schedule, created_by=user.id, created_at=now, updated_at=now,
    )
    db.add(deployment)
    try:
        await db.flush()
    except IntegrityError:
        await db.rollback()
        raise conflict(common.NAME_TAKEN) from None
    version = _new_version(deployment.id, 1, data.template, params, resolved, data.offline_trials, user)
    db.add(version)
    await db.flush()
    common.audit(db, user, "deployment.created", request, deployment_id=deployment.id, version_id=version.id)
    await db.commit()
    duplicates = await duplicates_of(db, version.config_hash, exclude=deployment.id)
    return await deployment_out(db, deployment.id, resolved.warnings, duplicates)


async def patch(db: AsyncSession, user, deployment_id, data: DeploymentPatch, request: Optional[Request]) -> DeploymentOut:
    d = await common.get_deployment(db, deployment_id, lock=True)
    if d.status == "stopped":
        raise conflict(common.DEPLOYMENT_STOPPED)
    if data.name is not None and data.name != d.name:
        await _name_free(db, data.name, exclude=d.id)
    current = await current_version(db, d.id)
    warnings: list[TickerIssue] = []
    new_version = None
    if data.params is not None or data.universe is not None or data.offline_trials is not None:
        if data.universe is not None:
            resolved = await resolve_universe(db, d.template, data.universe)
            warnings = resolved.warnings
        else:
            resolved = Resolved(tickers=[str(t) for t in (current.tickers or [])], universe=current.universe,
                                hindsight=bool(current.hindsight_selected), kind=d.universe_kind,
                                preset=d.universe_preset, warnings=[], provenance=current.universe_provenance)
        values = data.params if data.params is not None else current.params
        params = validated_params(d.template, values, resolved.tickers)
        offline = data.offline_trials if data.offline_trials is not None else int(current.offline_trials or 0)
        digest = registry.config_hash(d.template, params, resolved.tickers, resolved.universe)
        if digest != current.config_hash or offline != int(current.offline_trials or 0):
            new_version = _new_version(d.id, current.version + 1, d.template, params, resolved, offline, user)
            db.add(new_version)
            d.universe_kind, d.universe_preset = resolved.kind, resolved.preset
    if data.name is not None:
        d.name = data.name
    d.updated_at = utcnow()
    try:
        await db.flush()
    except IntegrityError:
        await db.rollback()
        raise conflict(common.NAME_TAKEN) from None
    common.audit(db, user, "deployment.updated", request, deployment_id=d.id,
                 version_id=None if new_version is None else new_version.id)
    await db.commit()
    return await deployment_out(db, d.id, warnings)


async def preregister(db: AsyncSession, user, deployment_id, data: prereg.Preregistration,
                      request: Optional[Request]) -> DeploymentOut:
    """Write-once, on the current version (R37): 409 `preregistration_locked` when one is set.
    The deployment row is locked, as `patch` locks it, so two writes at once cannot both see
    no pre-registration; a stopped deployment takes none (R87)."""
    d = await common.get_deployment(db, deployment_id, lock=True)
    if d.status == "stopped":
        raise conflict(common.DEPLOYMENT_STOPPED)
    version = await current_version(db, deployment_id)
    try:
        value = prereg.write_once(version.preregistration, data)
    except prereg.PreregistrationLocked:
        raise conflict(common.PREREGISTRATION_LOCKED) from None
    except ValidationError as exc:
        raise invalid(pydantic_errors(exc, ("body",))) from None
    version.preregistration, version.preregistered_at = value, utcnow()
    common.audit(db, user, "deployment.preregistered", request, deployment_id=deployment_id, version_id=version.id)
    await db.commit()
    return await deployment_out(db, deployment_id)


# --- lifecycle ----------------------------------------------------------------------------------


def _merge_state(d: QuantDeployment, key: str, value: Any, *, only_if_absent: bool = False) -> None:
    """Merge one API-owned key into `state` (A9); a new dict so the JSON column sees the change."""
    state = dict(d.state) if isinstance(d.state, dict) else {}
    if only_if_absent and key in state:
        return
    state[key] = value
    d.state = state


def _clear_pause(d: QuantDeployment) -> None:
    d.paused_at = d.paused_by = d.pause_reason = None


async def shadow(db: AsyncSession, user, deployment_id, request: Optional[Request]) -> DeploymentOut:
    d = await common.get_deployment(db, deployment_id, lock=True)
    if d.status == "paused" and resolve_role(user) != "admin":
        # Shadow from `paused` lifts the pause and clears who set it and why -
        # undoing the admin's /pause or the worker's kill rule. That is a
        # trading control (ADR-037), so a superuser holding Quant may start
        # shadow only from research, never resume. Refused as the router
        # refuses every admin-only route, so the answer names nothing.
        raise HTTPException(status_code=403, detail="Not permitted.")
    version = await current_version(db, d.id)
    ready, _ = await readiness(db, d, version)
    if ready.shadow:
        raise conflict(ready.shadow[0])
    d.status, d.mode, d.active_version = "shadow", "shadow", version.version
    _clear_pause(d)
    d.updated_at = utcnow()
    common.audit(db, user, "deployment.shadow", request, deployment_id=d.id, version_id=version.id)
    await db.commit()
    return await deployment_out(db, d.id)


def _override_required(run) -> bool:
    """R141 (the owner's D4): activating on a Rejected run needs a written reason."""
    return run is not None and run.verdict == "rejected"


def _override_reason(run, data: ActivateIn) -> Optional[str]:
    """The reason to store: None when the run is not Rejected (a reason sent anyway is not
    kept); else the trimmed text, or 422 `override_reason_required` under 20 characters."""
    if not _override_required(run):
        return None
    reason = (data.override_reason or "").strip()
    if len(reason) < common.OVERRIDE_REASON_MIN:
        raise unprocessable(common.OVERRIDE_REASON_REQUIRED)
    return reason


async def activate(db: AsyncSession, user, deployment_id, data: ActivateIn,
                   request: Optional[Request]) -> DeploymentOut:
    """Paper activation (R49). The route has already spent the step-up (A7: the one route whose
    step-up is the dependency form). The verdict is stored as the label, not gated (§8) - except
    that a `rejected` one needs a written reason, kept with the label and in the audit (R141, D4).

    The global-limits row is locked first: two activations at once would otherwise both pass
    the capital and active-count checks, each blind to the other. Capital raises and global
    limit changes take the same lock in the same order (`limits.py`)."""
    await limits.global_row(db, lock=True)
    d = await limits.locked_deployment(db, deployment_id)
    version = await current_version(db, d.id)
    ready, run = await readiness(db, d, version)
    if ready.activate:
        raise conflict(ready.activate[0])
    reason = _override_reason(run, data)
    now = utcnow()
    d.status, d.mode, d.active_version, d.activated_at = "paper", "paper", version.version, now
    d.activation_label, d.activation_backtest_run_id = run.verdict, run.id
    d.activation_reason = reason
    _clear_pause(d)
    # The New York session date, as the worker's ramp check reads it (R86).
    _merge_state(d, "ramp", policy.ramp_initial(datetime.now(MARKET_TZ).date()), only_if_absent=True)
    d.updated_at = now
    extra = {"override_reason": reason} if reason is not None else {}
    common.audit(db, user, "deployment.activated", request, deployment_id=d.id, version_id=version.id,
                 backtest_run_id=run.id, verdict=run.verdict, override=reason is not None, **extra)
    await db.commit()
    return await deployment_out(db, d.id)


async def pause(db: AsyncSession, user, deployment_id, data: PauseIn, request: Optional[Request]) -> DeploymentOut:
    d = await common.get_deployment(db, deployment_id, lock=True)
    if d.status not in ("shadow", "paper"):
        raise conflict(common.INVALID_STATUS)
    now = utcnow()
    d.status, d.paused_at, d.paused_by, d.pause_reason, d.updated_at = "paused", now, "owner", data.reason, now
    common.audit(db, user, "deployment.paused", request, deployment_id=d.id)
    await db.commit()
    return await deployment_out(db, d.id)


async def stop(db: AsyncSession, user, sid: Optional[str], deployment_id, data: StopIn,
               request: Optional[Request]) -> DeploymentOut:
    """`hold` keeps positions; `liquidate` sells within the dollar caps, or now and outside them
    with `immediate` - the one stop that raises risk (market impact), so it spends a step-up."""
    if data.immediate and data.mode != "liquidate":
        raise unprocessable(common.IMMEDIATE_NEEDS_LIQUIDATE)

    async def plan():
        d = await limits.locked_deployment(db, deployment_id)
        if d.status == "stopped":
            raise conflict(common.INVALID_STATUS)
        return d, bool(data.immediate)

    d = await limits.with_step_up(db, user, sid, plan)
    now = utcnow()
    d.status, d.stopped_at, d.stop_mode, d.updated_at = "stopped", now, data.mode, now
    _merge_state(d, "stop", {"immediate": bool(data.immediate)})
    common.audit(db, user, "deployment.stopped", request, deployment_id=d.id, mode=data.mode,
                 immediate=bool(data.immediate))
    await db.commit()
    return await deployment_out(db, d.id)
