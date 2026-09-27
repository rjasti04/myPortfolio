from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel


class AdminUserItem(BaseModel):
    id: UUID
    email: str
    username: str | None
    created_at: datetime
    last_login: datetime | None
    email_verified_at: datetime | None
    is_active: bool
    deleted_at: datetime | None
    role: Literal["admin", "superuser", "user"]


class AdminUserListResponse(BaseModel):
    items: list[AdminUserItem]
    total: int
    offset: int
    limit: int


class SuperuserGrantRequest(BaseModel):
    enabled: bool


class SuperuserGrantResponse(BaseModel):
    user_id: UUID
    role: Literal["admin", "superuser", "user"]
    superuser_granted_at: datetime | None
    changed: bool


class IpActivityItem(BaseModel):
    ip_address: str
    last_activity_at: datetime
    activity_count: int
    share: float


class IpActivityResponse(BaseModel):
    window_days: int
    total_events: int
    total_ips: int
    offset: int
    limit: int
    items: list[IpActivityItem]
