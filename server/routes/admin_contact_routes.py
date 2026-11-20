"""The owner's contact inbox: `POST /contact` submissions, stored (R14).

Admin-only (`require_admin`), not staff: the rows are third parties' names,
addresses and messages, so a superuser grant does not open them. A malformed
id is FastAPI's 422, as on every other `/admin` route that takes a UUID; an
unknown one is a 404.

Archiving, unarchiving and deleting each write an `AuditEvent` in the same
commit as the change, naming the admin and the row id only - never the
sender's name, address or message. An unknown id writes nothing.
"""

from datetime import datetime, timezone
from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.dependencies import require_admin
from server.config.settings import TRUSTED_PROXY_NETWORKS
from server.db.database import get_db
from server.models.audit_event import AuditEvent
from server.models.contact_message import ContactMessage
from server.models.user import User
from server.schemas.contact import ContactArchiveRequest, ContactMessageList, ContactMessageOut
from server.services import contact_service
from server.utils.ip_utils import client_ip_from_request

router = APIRouter(prefix="/admin/contact", tags=["Admin contact inbox"])

NOT_FOUND = "Message not found."


def _aware(value: Optional[datetime]) -> Optional[datetime]:
    # SQLite hands back naive datetimes; Postgres already carries the zone.
    if value is not None and value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


def _audit(event_type: str, message_id: UUID, admin: User, request: Request) -> AuditEvent:
    """The row id is the whole of `details`: the audit log outlives the
    message's retention, so it must not carry a copy of what was in it."""
    user_agent = request.headers.get("user-agent")
    return AuditEvent(
        event_type=event_type,
        actor_user_id=admin.id,
        # The same reader the superuser-grant audit uses, so a named proxy
        # records the admin rather than the proxy.
        ip_address=client_ip_from_request(request, TRUSTED_PROXY_NETWORKS)[:64],
        user_agent=user_agent[:512] if user_agent else None,
        details={"contact_id": str(message_id)},
    )


def _out(row: ContactMessage) -> ContactMessageOut:
    return ContactMessageOut(
        id=row.id, name=row.name, email=row.email, message=row.message, status=row.status,
        created_at=_aware(row.created_at), delivered_at=_aware(row.delivered_at),
        archived_at=_aware(row.archived_at),
    )


@router.get("", response_model=ContactMessageList)
async def list_contact_messages(
    include_archived: bool = Query(False),
    limit: int = Query(50, ge=1, le=100),
    offset: int = Query(0, ge=0),
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(require_admin),
):
    rows, total = await contact_service.list_messages(
        db, include_archived=include_archived, limit=limit, offset=offset
    )
    return ContactMessageList(total=total, items=[_out(row) for row in rows])


@router.patch("/{message_id}", response_model=ContactMessageOut)
async def archive_contact_message(
    message_id: UUID,
    payload: ContactArchiveRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(require_admin),
):
    event_type = "admin_contact_archived" if payload.archived else "admin_contact_unarchived"
    row = await contact_service.set_archived(
        db,
        message_id,
        archived=payload.archived,
        now=datetime.now(timezone.utc),
        audit=_audit(event_type, message_id, admin, request),
    )
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=NOT_FOUND)
    return _out(row)


@router.delete("/{message_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_contact_message(
    message_id: UUID,
    request: Request,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(require_admin),
) -> Response:
    audit = _audit("admin_contact_deleted", message_id, admin, request)
    if not await contact_service.delete_message(db, message_id, audit=audit):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=NOT_FOUND)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
