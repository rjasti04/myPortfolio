"""`/api/hunter/*` - Hunter Phase 2 automation: status, consent, pause and resume, portal
automation and the application moves that schedule or resolve a submission
(spec §2.1a; R55, R60, R61, R67, R69, R72, R74, R82).

Every route on `router` requires `require_hunter`, set once on the router
exactly as in `hunter_routes.py`, so a route added later cannot ship without
it; `main.py` mounts it under `/api` and at the root like every router.
"""

from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.dependencies import get_current_session_jti, require_permission
from server.auth.permissions import Permission
from server.config import settings
from server.db.database import get_db
from server.models.user import User
from server.schemas.hunter import ApplicationDetailOut, PortalAccountOut
from server.schemas.hunter_automation import (
    AutomationConfirmIn,
    AutomationStatusOut,
    BotAccessIn,
    MoveIn,
    PortalAutomationIn,
    PortalAutonomousIn,
    PortalVendorStatusOut,
    ResolveUncertainIn,
    StatusChecksIn,
    UndoIn,
    UnscheduleIn,
)
from server.services.hunter import applications as applications_service
from server.services.hunter import leases, portal_accounts, portal_gate, portal_vendors
from server.services.hunter import profile as profile_service
from server.services.hunter import step_up as step_up_service
from server.services.hunter.common import PHASE_UNAVAILABLE, conflict, unprocessable, utcnow, write_audit
from server.services.hunter.lifecycle import INACTIVE

# The Hunter permission (ADR-037). `require_permission` is cached, so this is
# the same dependency object in every Hunter router and in `require_step_up`.
require_hunter = require_permission(Permission.HUNTER)
router = APIRouter(prefix="/hunter", tags=["Hunter"], dependencies=[Depends(require_hunter)])


def _vendors(profile, now) -> list[PortalVendorStatusOut]:
    return [
        PortalVendorStatusOut(
            vendor=name,
            label=portal_vendors.VENDORS[name].label,
            applies=portal_vendors.VENDORS[name].applies,
            experimental=portal_vendors.VENDORS[name].experimental,
            enabled=portal_gate.enabled(profile, name),
            available=portal_gate.available(profile, name, now),
            consent_text=portal_vendors.VENDORS[name].consent_text,
            consent_version=portal_vendors.current_version(name),
            consent_expires_at=portal_gate.consent_expires_at(profile, name),
            **_autonomous(profile, name),
        )
        for name in portal_vendors.CONSENTABLE
    ]


def _autonomous(profile, name) -> dict:
    """R19's per-vendor fields; MyGreenhouse never applies, so it has none."""
    if name not in portal_vendors.APPLYING:
        return {}
    return {
        "autonomous_enabled": portal_gate.autonomous_enabled(profile, name),
        "autonomous_consent_text": portal_vendors.autonomous_consent_text(name),
        "autonomous_consent_version": portal_vendors.autonomous_version(name),
        "autonomous_expires_at": portal_gate.autonomous_expires_at(profile, name),
    }


async def _status(db: AsyncSession, profile) -> AutomationStatusOut:
    now = utcnow()
    return AutomationStatusOut(
        **await leases.automation_status(db, profile, now),
        portal_automation_enabled=portal_gate.enabled(profile),
        portal_consent_text=portal_gate.PORTAL_CONSENT_TEXT,
        portal_consent_version=portal_gate.CURRENT_PORTAL_CONSENT_VERSION,
        portal_consent_expires_at=portal_gate.consent_expires_at(profile),
        portal_vendors=_vendors(profile, now),
    )


@router.get("/automation/status", response_model=AutomationStatusOut)
async def automation_status(
    response: Response, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    response.headers["Cache-Control"] = "no-store"
    return await _status(db, await profile_service.get_or_create(db, user))


@router.post("/automation/confirm", response_model=AutomationStatusOut)
async def confirm_automation(
    data: AutomationConfirmIn,
    request: Request,
    user: User = Depends(require_hunter),
    sid: Optional[str] = Depends(get_current_session_jti),
    db: AsyncSession = Depends(get_db),
):
    """Refresh the 30-day consent (R61): terms acknowledged, then a step-up for
    `enable_auto_mode`, spent last so a refusal costs no grant."""
    if not settings.HUNTER_WORKER_ENABLED:
        raise conflict(PHASE_UNAVAILABLE)
    if not data.automation_terms_ack:
        raise unprocessable("terms_not_acknowledged")
    await step_up_service.spend_step_up(db, user, sid)
    profile = await profile_service.get_or_create(db, user)
    profile_service.confirm_auto_mode(profile)
    write_audit(db, user.id, "hunter.automation.confirmed", request, details={"apply_mode": profile.apply_mode})
    await db.commit()
    return await _status(db, profile)


@router.post("/automation/pause", response_model=AutomationStatusOut)
async def pause_automation(user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)):
    """Always allowed, no step-up: stopping is never the risky direction."""
    profile = await profile_service.get_or_create(db, user)
    await leases.pause(db, profile, leases.USER_PAUSE)
    await db.commit()
    return await _status(db, profile)


@router.post("/automation/resume", response_model=AutomationStatusOut)
async def resume_automation(
    request: Request,
    user: User = Depends(require_hunter),
    sid: Optional[str] = Depends(get_current_session_jti),
    db: AsyncSession = Depends(get_db),
):
    """Clear the user's own or an anomaly pause, with a step-up. The
    `account_inactive` pause is the account lifecycle's, never the user's."""
    profile = await profile_service.get_or_create(db, user)
    if profile.paused_at is None:
        return await _status(db, profile)
    if profile.paused_reason == INACTIVE:
        raise conflict("paused")
    await step_up_service.spend_step_up(db, user, sid)
    leases.resume(db, profile, request)
    await db.commit()
    return await _status(db, profile)


@router.put("/portal-automation", response_model=AutomationStatusOut)
async def set_portal_automation(
    data: PortalAutomationIn,
    request: Request,
    user: User = Depends(require_hunter),
    sid: Optional[str] = Depends(get_current_session_jti),
    db: AsyncSession = Depends(get_db),
):
    """R69, R94. `vendor` is any portal vendor Hunter applies through, or
    `mygreenhouse`. Enabling needs the operator's switch, the vendor's current
    consent version and a step-up, spent last so a refusal costs no grant.
    Disabling is free."""
    if data.vendor not in portal_vendors.CONSENTABLE:
        raise unprocessable("unknown_vendor")
    version = portal_vendors.current_version(data.vendor)
    if data.enabled:
        if not settings.HUNTER_PORTAL_AUTOMATION_ENABLED:
            raise conflict("portal_automation_disabled")
        if data.consent_version != version:
            raise unprocessable("portal_consent_required")
        await step_up_service.spend_step_up(db, user, sid)
    profile = await profile_service.get_or_create(db, user)
    portal_gate.record(profile, data.vendor, data.enabled, utcnow())
    write_audit(
        db, user.id, "hunter.portal.automation_changed", request,
        details={"vendor": data.vendor, "enabled": data.enabled,
                 "consent_version": version if data.enabled else None},
    )
    await db.commit()
    return await _status(db, profile)


@router.put("/portal-automation/autonomous", response_model=AutomationStatusOut)
async def set_portal_autonomous(
    data: PortalAutonomousIn,
    request: Request,
    user: User = Depends(require_hunter),
    sid: Optional[str] = Depends(get_current_session_jti),
    db: AsyncSession = Depends(get_db),
):
    """R19: let Autonomous mode approve `vendor` applications and create their
    accounts by itself. Enabling needs the operator's switch, the vendor's own
    automation available, the current autonomous consent version and a
    step-up, spent last so a refusal costs no grant. Disabling is free."""
    if data.vendor not in portal_vendors.APPLYING:
        raise unprocessable("unknown_vendor")
    version = portal_vendors.autonomous_version(data.vendor)
    profile = await profile_service.get_or_create(db, user)
    if data.enabled:
        if not settings.HUNTER_PORTAL_AUTOMATION_ENABLED:
            raise conflict("portal_automation_disabled")
        if not portal_gate.available(profile, data.vendor, utcnow()):
            raise conflict("portal_automation_off")
        if data.consent_version != version:
            raise unprocessable("portal_consent_required")
        await step_up_service.spend_step_up(db, user, sid)
        # The spend committed: write onto the profile as it is now.
        await db.refresh(profile)
    portal_gate.record_autonomous(profile, data.vendor, data.enabled, utcnow())
    write_audit(
        db, user.id, "hunter.portal.autonomous_changed", request,
        details={"vendor": data.vendor, "enabled": data.enabled,
                 "consent_version": version if data.enabled else None},
    )
    await db.commit()
    return await _status(db, profile)


@router.post("/vault/accounts/{account_id}/bot-access", response_model=PortalAccountOut)
async def set_bot_access(
    account_id: UUID,
    data: BotAccessIn,
    request: Request,
    user: User = Depends(require_hunter),
    sid: Optional[str] = Depends(get_current_session_jti),
    db: AsyncSession = Depends(get_db),
):
    """R72: enabling spends a step-up and clears the one-attempt counter."""
    return await portal_accounts.set_bot_access(db, user, account_id, data.enabled, request, sid)


@router.patch("/vault/accounts/{account_id}/status-checks", response_model=PortalAccountOut)
async def set_status_checks(
    account_id: UUID,
    data: StatusChecksIn,
    request: Request,
    user: User = Depends(require_hunter),
    db: AsyncSession = Depends(get_db),
):
    """R74's per-account switch."""
    return await portal_accounts.set_status_checks(db, user, account_id, data.enabled, request)


@router.post("/applications/{application_id}/unschedule", response_model=ApplicationDetailOut)
async def unschedule_application(
    application_id: UUID, data: UnscheduleIn, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    return await applications_service.unschedule(db, user, application_id, data)


@router.post("/applications/{application_id}/resolve-uncertain", response_model=ApplicationDetailOut)
async def resolve_uncertain_application(
    application_id: UUID,
    data: ResolveUncertainIn,
    user: User = Depends(require_hunter),
    db: AsyncSession = Depends(get_db),
):
    return await applications_service.resolve_uncertain(db, user, application_id, data)


@router.post("/applications/{application_id}/move", response_model=ApplicationDetailOut)
async def move_application(
    application_id: UUID, data: MoveIn, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    return await applications_service.move(db, user, application_id, data)


@router.post("/applications/{application_id}/undo", response_model=ApplicationDetailOut)
async def undo_application(
    application_id: UUID, data: UndoIn, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    """Reverse the latest board move or skip within ten minutes, or 409 `undo_not_available`."""
    return await applications_service.undo(db, user, application_id, data)
