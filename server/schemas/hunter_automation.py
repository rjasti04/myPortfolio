"""Request and response models for Hunter Phase 2's automation routes (spec
§2.1a; R55, R60, R61, R67, R69, R72, R74, R82).

None of them carries a model id, a prompt or an inference setting (ADR-023),
and none lets the client name an executor or a slot: the server decides both.
"""

from datetime import datetime
from typing import Annotated, Literal, Optional

from pydantic import BaseModel, Field


class AutomationStatusOut(BaseModel):
    worker_enabled: bool
    worker_online: bool
    last_ping_at: Optional[datetime]
    # ok | expiring (5 days or fewer) | expired
    consent_state: Literal["ok", "expiring", "expired"]
    consent_expires_at: Optional[datetime]
    paused_at: Optional[datetime]
    paused_reason: Optional[str]
    warmup_remaining: int
    effective_mode: str
    # The next instant the pace allows a submission, or None when it refuses.
    next_slot: Optional[datetime]
    clicks_today: int
    portal_automation_available: bool
    # The operator's switch (`HUNTER_PORTAL_AUTOMATION_ENABLED`): whether
    # Workday automation is offered at all on this deployment.
    portal_automation_offered: bool = False
    # R69: the profile's own Workday opt-in, the consent copy the user must
    # accept, the version `PUT /portal-automation` expects back, and when the
    # current consent lapses (None without a consent to this wording).
    portal_automation_enabled: bool = False
    portal_consent_text: str = ""
    portal_consent_version: str = ""
    portal_consent_expires_at: Optional[datetime] = None


class AutomationConfirmIn(BaseModel):
    automation_terms_ack: bool = False


class UnscheduleIn(BaseModel):
    version: Optional[int] = None


class ResolveUncertainIn(BaseModel):
    outcome: Literal["submitted", "not_submitted"]
    version: Optional[int] = None
    note: Optional[Annotated[str, Field(max_length=500)]] = None


class PortalAutomationIn(BaseModel):
    vendor: Literal["workday"]
    enabled: bool
    # Echoes `portal_consent_version` from `GET /automation/status`; required
    # when enabling, and only the current version is accepted.
    consent_version: Optional[Annotated[str, Field(max_length=32)]] = None


class BotAccessIn(BaseModel):
    enabled: bool


class StatusChecksIn(BaseModel):
    enabled: bool


class MoveIn(BaseModel):
    # Any status string is accepted here and checked against the server's own
    # `allowed_moves`, so an unknown target is a 409, not a 422.
    to: Annotated[str, Field(min_length=1, max_length=24)]
    version: Optional[int] = None
