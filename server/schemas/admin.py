from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from server.auth.permissions import Permission

Role = Literal["admin", "superuser", "user"]
# One status per account, in precedence order: a deleted account is reported as
# deleted however its other flags read, then inactive, unverified and locked.
AccountStatus = Literal["deleted", "inactive", "unverified", "locked", "active"]


class AdminUserItem(BaseModel):
    """One row of the admin's user list. An allowlist, never an ORM dump: no
    password hash, no TOTP secret or counter, no tally counts, no tokens."""

    id: UUID
    email: str
    username: str | None
    created_at: datetime
    last_login: datetime | None
    email_verified_at: datetime | None
    is_active: bool
    deleted_at: datetime | None
    role: Role
    status: AccountStatus
    is_totp_enabled: bool
    # When the later of the two lockout tallies releases - only while one is
    # still in force. The tallies themselves stay private.
    locked_until: datetime | None
    # Unrevoked, unexpired refresh tokens: the devices signed in right now.
    live_sessions: int
    superuser_granted_at: datetime | None
    # What the account holds right now, in canonical order (ADR-037): the
    # admin all five, a user none, and nobody anything under the kill switch.
    permissions: list[Permission]


class AdminUserListResponse(BaseModel):
    items: list[AdminUserItem]
    total: int
    offset: int
    limit: int


class PermissionsUpdate(BaseModel):
    """The whole set an account should hold; an empty list revokes superuser."""

    model_config = ConfigDict(extra="forbid")

    permissions: list[Permission] = Field(max_length=len(Permission))

    @field_validator("permissions")
    @classmethod
    def _no_duplicates(cls, value: list[Permission]) -> list[Permission]:
        # A repeated value is almost certainly a client bug; refuse it rather
        # than guess what was meant.
        if len(set(value)) != len(value):
            raise ValueError("permissions must not repeat a value")
        return value


class PermissionsUpdateResponse(BaseModel):
    user_id: UUID
    role: Role
    superuser_granted_at: datetime | None
    # Canonical order.
    permissions: list[Permission]
    changed: bool


class DeviceCount(BaseModel):
    device: str
    count: int


class IpLocation(BaseModel):
    """Approximate, from GeoJS, and untrusted until geoip_service has
    validated it: each field is text, at most 128 characters, or null."""

    city: str | None
    region: str | None
    country: str | None
    country_code: str | None


class IpActivityItem(BaseModel):
    ip_address: str
    # The earliest session ever recorded from this address, not just in the
    # window, so a returning address never looks new.
    first_seen_at: datetime
    last_seen_at: datetime
    is_new: bool
    sessions: int
    live: bool
    devices: list[DeviceCount]
    events: int
    share: float
    sign_ins: int
    last_sign_in_at: datetime | None
    # 127.0.0.0/8 or ::1: sessions recorded before the trusted-proxy fix carry
    # the proxy's loopback address rather than the visitor's.
    is_loopback: bool
    # Null for a private, loopback or reserved address, and for one not yet
    # looked up (GeoJS off, unreachable or silent about it).
    location: IpLocation | None = None


class IpActivityResponse(BaseModel):
    window_days: int
    total_events: int
    total_ips: int
    offset: int
    limit: int
    sort: Literal["last_seen", "first_seen", "sessions", "events"]
    items: list[IpActivityItem]


class LocationCount(BaseModel):
    """One place and how many visitors it accounts for. Served without
    authentication, so it is an allowlist: a place and two counts, never an
    address."""

    city: str | None
    region: str | None
    country: str
    country_code: str | None
    # Distinct addresses, which is a floor on people, not a count of them.
    visitors: int
    sessions: int


class VisitorLocationsResponse(BaseModel):
    window_days: int
    start_date: str | None
    end_date: str | None
    # Distinct addresses of anonymous sessions in the window, and how many of
    # them have a stored location. The difference is addresses nobody has
    # looked up yet, or that GeoJS had no answer for.
    total_visitors: int
    located_visitors: int
    locations: list[LocationCount]


class ClientErrorGroup(BaseModel):
    """One distinct client error: the reports sharing a (name, message, path).
    Each field is the visitor's own text, cut to its cap server-side
    (CLIENT_ERROR_CAPS in analytics_routes) and "" when the report lacked it."""

    name: str
    message: str
    path: str
    count: int
    # Distinct sessions that reported it: how many visitors it reached, as
    # opposed to how many times it fired.
    sessions: int
    last_seen: datetime
    # From the newest report of the group.
    stack_head: str


class ClientErrorReport(BaseModel):
    # Every client_error row in the window, including those in groups past the cap.
    total: int
    groups: list[ClientErrorGroup]
