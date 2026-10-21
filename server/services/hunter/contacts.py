"""The user's own network: contacts, their CSV import, the interaction log and
fixed-template drafts (R109-R112, spec Revision 4).

Contacts are third-party personal data the user typed or imported. They stay
in the database: nothing is fetched (a LinkedIn URL is stored, never visited),
nothing is sent, and no contact reaches Bedrock. Every query is scoped by
`user_id`, and another user's id is a 404 like a missing one.

Deduplication (lower-cased email, else name plus `company_key`) is this
module's: the expression index it would need has no portable SQLite twin
(spec §3.5).
"""

import csv
import io
import uuid
from datetime import datetime, timezone
from typing import Optional

from fastapi import UploadFile
from pydantic import ValidationError
from sqlalchemy import and_, case, delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.hunter import HunterApplication, HunterContact, HunterContactInteraction, HunterPosting
from server.models.user import User
from server.schemas.hunter_network import (
    ContactIn,
    ContactOut,
    ContactPatch,
    ContactsOut,
    DraftIn,
    DraftOut,
    ImportOut,
    ImportRowError,
    InteractionIn,
    InteractionLogged,
    InteractionOut,
    InteractionsOut,
)
from server.services.hunter import outreach
from server.services.hunter import profile as profile_service
from server.services.hunter.common import as_utc, coded, not_found, unprocessable, utcnow
from server.services.hunter.links import company_key

MAX_CONTACTS = 2000
LIST_LIMIT = 500
INTERACTIONS_LIMIT = 500
# An interaction of these kinds is a touchpoint: it moves `last_contacted_at`.
CONTACTED_KINDS = frozenset({"email_sent", "call", "meeting", "message"})

# Import caps (R110). 1 MB is decimal so the multipart overhead still fits
# under the body-size middleware's 1 MiB ceiling, and an oversize file reaches
# the coded refusal below instead of the middleware's generic one.
MAX_IMPORT_BYTES = 1_000_000
MAX_IMPORT_ROWS = 2000
MAX_IMPORT_ERRORS = 20
# LinkedIn's Connections.csv puts a few "Notes:" lines above its header.
HEADER_SCAN_ROWS = 10

HUNTER_COLUMNS = {
    "name": "full_name", "email": "email", "company": "company_name", "title": "title",
    "relationship": "relationship", "linkedin_url": "linkedin_url", "notes": "notes",
}
LINKEDIN_COLUMNS = {
    "first name": "first_name", "last name": "last_name", "url": "linkedin_url", "email address": "email",
    "company": "company_name", "position": "title", "connected on": None,
}
# The import fills these on a matched contact when they are empty; it never
# overwrites what the user already has.
FILLABLE = ("email", "company_name", "title", "linkedin_url", "notes")
# The first failing field of a row names its code.
ROW_CODES = {
    "full_name": "name_required", "email": "invalid_email", "linkedin_url": "invalid_linkedin_url",
    "relationship": "invalid_relationship",
}


def _utc(value: Optional[datetime]) -> Optional[datetime]:
    """Stored in UTC, so SQLite's offset-less text compares like PostgreSQL."""
    value = as_utc(value)
    return value.astimezone(timezone.utc) if value else None


def to_out(contact: HunterContact) -> ContactOut:
    return ContactOut(
        id=contact.id,
        full_name=contact.full_name,
        email=contact.email,
        company_name=contact.company_name,
        company_key=contact.company_key,
        title=contact.title,
        relationship=contact.relationship,
        linkedin_url=contact.linkedin_url,
        notes=contact.notes,
        tags=list(contact.tags or []),
        source=contact.source,
        last_contacted_at=contact.last_contacted_at,
        next_follow_up_at=contact.next_follow_up_at,
        archived_at=contact.archived_at,
        created_at=contact.created_at,
        updated_at=contact.updated_at,
    )


def _interaction_out(row: HunterContactInteraction) -> InteractionOut:
    return InteractionOut(
        id=row.id,
        contact_id=row.contact_id,
        application_id=row.application_id,
        kind=row.kind,
        occurred_at=row.occurred_at,
        note=row.note,
        created_at=row.created_at,
    )


async def _owned(db: AsyncSession, user: User, contact_id: uuid.UUID) -> HunterContact:
    contact = (
        await db.execute(
            select(HunterContact).where(HunterContact.id == contact_id, HunterContact.user_id == user.id)
        )
    ).scalar_one_or_none()
    if contact is None:
        raise not_found()
    return contact


async def _owned_posting(db: AsyncSession, user: User, application_id: uuid.UUID) -> HunterPosting:
    """The posting behind one of the user's own applications, or 404."""
    posting = (
        await db.execute(
            select(HunterPosting)
            .join(
                HunterApplication,
                and_(HunterApplication.posting_id == HunterPosting.id, HunterApplication.user_id == HunterPosting.user_id),
            )
            .where(HunterApplication.id == application_id, HunterApplication.user_id == user.id)
        )
    ).scalar_one_or_none()
    if posting is None:
        raise not_found()
    return posting


async def _count(db: AsyncSession, user: User) -> int:
    return await db.scalar(select(func.count(HunterContact.id)).where(HunterContact.user_id == user.id)) or 0


async def list_contacts(
    db: AsyncSession,
    user: User,
    *,
    q: Optional[str] = None,
    key: Optional[str] = None,
    due: bool = False,
    archived: bool = False,
    now: Optional[datetime] = None,
) -> ContactsOut:
    """At most LIST_LIMIT contacts, follow-ups due first, then by name.

    `key` is an exact `company_key` (the review card's count, R112); `due`
    keeps unarchived contacts whose follow-up date has come; `archived` lists
    the archived contacts instead of the active ones.
    """
    now = now or utcnow()
    is_due = and_(HunterContact.next_follow_up_at.is_not(None), HunterContact.next_follow_up_at <= now)
    query = select(HunterContact).where(HunterContact.user_id == user.id)
    if due:
        query = query.where(is_due, HunterContact.archived_at.is_(None))
    elif archived:
        query = query.where(HunterContact.archived_at.is_not(None))
    else:
        query = query.where(HunterContact.archived_at.is_(None))
    if key:
        query = query.where(HunterContact.company_key == key)
    needle = (q or "").strip().lower()
    if needle:
        query = query.where(
            or_(
                func.lower(HunterContact.full_name).contains(needle, autoescape=True),
                func.lower(func.coalesce(HunterContact.company_name, "")).contains(needle, autoescape=True),
                func.lower(func.coalesce(HunterContact.title, "")).contains(needle, autoescape=True),
            )
        )
    query = query.order_by(
        case((is_due, 0), else_=1), func.lower(HunterContact.full_name), HunterContact.id
    ).limit(LIST_LIMIT)
    rows = (await db.execute(query)).scalars().all()
    return ContactsOut(items=[to_out(row) for row in rows])


async def get_contact(db: AsyncSession, user: User, contact_id: uuid.UUID) -> ContactOut:
    return to_out(await _owned(db, user, contact_id))


def _new_contact(user: User, data: ContactIn, source: str) -> HunterContact:
    return HunterContact(
        user_id=user.id,
        full_name=data.full_name,
        email=data.email,
        company_name=data.company_name,
        company_key=company_key(data.company_name),
        title=data.title,
        relationship=data.relationship,
        linkedin_url=data.linkedin_url,
        notes=data.notes,
        tags=data.tags or [],
        source=source,
        next_follow_up_at=_utc(data.next_follow_up_at),
    )


async def create(db: AsyncSession, user: User, data: ContactIn) -> ContactOut:
    if await _count(db, user) >= MAX_CONTACTS:
        raise unprocessable("contacts_limit")
    contact = _new_contact(user, data, "manual")
    db.add(contact)
    await db.commit()
    await db.refresh(contact)
    return to_out(contact)


async def update(db: AsyncSession, user: User, contact_id: uuid.UUID, data: ContactPatch) -> ContactOut:
    contact = await _owned(db, user, contact_id)
    values = data.model_dump(exclude_unset=True)
    archived = values.pop("archived", None)
    for field, value in values.items():
        setattr(contact, field, value)
    if "next_follow_up_at" in values:
        contact.next_follow_up_at = _utc(contact.next_follow_up_at)
    if "company_name" in values:
        contact.company_key = company_key(contact.company_name)
    if "tags" in values and values["tags"] is None:
        contact.tags = []
    if archived is True and contact.archived_at is None:
        contact.archived_at = utcnow()
    elif archived is False:
        contact.archived_at = None
    await db.commit()
    await db.refresh(contact)
    return to_out(contact)


async def delete_contact(db: AsyncSession, user: User, contact_id: uuid.UUID) -> None:
    contact = await _owned(db, user, contact_id)
    # The FK cascades on PostgreSQL; deleting the log first holds on SQLite too.
    await db.execute(
        delete(HunterContactInteraction).where(
            HunterContactInteraction.contact_id == contact.id, HunterContactInteraction.user_id == user.id
        )
    )
    await db.delete(contact)
    await db.commit()


# --- interactions -----------------------------------------------------------------------


async def add_interaction(db: AsyncSession, user: User, contact_id: uuid.UUID, data: InteractionIn) -> InteractionLogged:
    contact = await _owned(db, user, contact_id)
    if data.application_id is not None:
        await _owned_posting(db, user, data.application_id)
    occurred_at = _utc(data.occurred_at) or utcnow()
    row = HunterContactInteraction(
        user_id=user.id,
        contact_id=contact.id,
        application_id=data.application_id,
        kind=data.kind,
        occurred_at=occurred_at,
        note=data.note,
    )
    db.add(row)
    last = as_utc(contact.last_contacted_at)
    if data.kind in CONTACTED_KINDS and (last is None or occurred_at > last):
        contact.last_contacted_at = occurred_at
    await db.commit()
    await db.refresh(row)
    await db.refresh(contact)
    return InteractionLogged(interaction=_interaction_out(row), contact=to_out(contact))


async def list_interactions(db: AsyncSession, user: User, contact_id: uuid.UUID) -> InteractionsOut:
    contact = await _owned(db, user, contact_id)
    rows = (
        await db.execute(
            select(HunterContactInteraction)
            .where(HunterContactInteraction.contact_id == contact.id, HunterContactInteraction.user_id == user.id)
            .order_by(HunterContactInteraction.occurred_at.desc(), HunterContactInteraction.id)
            .limit(INTERACTIONS_LIMIT)
        )
    ).scalars().all()
    return InteractionsOut(items=[_interaction_out(row) for row in rows])


# --- drafts (R111) ----------------------------------------------------------------------


async def draft(db: AsyncSession, user: User, contact_id: uuid.UUID, data: DraftIn) -> DraftOut:
    """A fixed-template draft. Nothing is sent, nothing is written, and the
    contact never reaches Bedrock."""
    contact = await _owned(db, user, contact_id)
    role_title = None
    if data.application_id is not None:
        role_title = (await _owned_posting(db, user, data.application_id)).title
    profile = await profile_service.find(db, user.id)
    sender = (profile.preferred_name or profile.legal_first_name) if profile else None
    return DraftOut(
        **outreach.draft(
            data.template,
            contact_name=contact.full_name,
            contact_email=contact.email,
            sender_name=sender,
            company=contact.company_name,
            role_title=role_title,
        )
    )


# --- CSV import (R110) ------------------------------------------------------------------


def _layout(cells: list[str]) -> Optional[dict[int, str]]:
    """Column index -> field for a recognised header row, else None."""
    names = [cell.strip().lower() for cell in cells]
    present = {name for name in names if name}
    if "name" in present and present <= HUNTER_COLUMNS.keys():
        return {i: HUNTER_COLUMNS[name] for i, name in enumerate(names) if name}
    if {"first name", "last name"} <= present:
        return {i: LINKEDIN_COLUMNS[name] for i, name in enumerate(names) if LINKEDIN_COLUMNS.get(name)}
    return None


def _parse(text: str) -> tuple[dict[int, str], list[tuple[int, list[str]]]]:
    """The header layout and the non-blank data rows with their line numbers.
    422 `invalid_csv` without a recognised header in the first rows; 413
    `import_too_large` past MAX_IMPORT_ROWS."""
    reader = csv.reader(io.StringIO(text, newline=""))
    layout = None
    rows: list[tuple[int, list[str]]] = []
    try:
        for index, cells in enumerate(reader):
            if layout is None:
                if index >= HEADER_SCAN_ROWS:
                    break
                layout = _layout(cells)
                continue
            if not any(cell.strip() for cell in cells):
                continue
            if len(rows) >= MAX_IMPORT_ROWS:
                raise coded(413, "import_too_large")
            rows.append((reader.line_num, cells))
    except csv.Error:
        raise unprocessable("invalid_csv") from None
    if layout is None:
        raise unprocessable("invalid_csv")
    return layout, rows


def _row_values(layout: dict[int, str], cells: list[str]) -> dict[str, str]:
    values = {field: cells[i].strip() for i, field in layout.items() if i < len(cells) and cells[i].strip()}
    if "first_name" in values or "last_name" in values:
        first, last = values.pop("first_name", ""), values.pop("last_name", "")
        values["full_name"] = f"{first} {last}".strip()
    values.setdefault("full_name", "")
    if not values.get("relationship"):
        values.pop("relationship", None)
    else:
        values["relationship"] = values["relationship"].lower()
    return values


def _row_code(error: ValidationError) -> str:
    first = error.errors()[0]
    field = first["loc"][0] if first.get("loc") else None
    if field == "full_name" and first.get("type") != "string_too_short":
        return "value_too_long"
    return ROW_CODES.get(field, "value_too_long")


def _dedupe_keys(full_name: str, key: Optional[str]) -> tuple[str, str]:
    return (" ".join(full_name.lower().split()), key or "")


async def import_csv(db: AsyncSession, user: User, file: UploadFile) -> ImportOut:
    """Create or fill contacts from Hunter's own CSV layout or LinkedIn's
    `Connections.csv`, in one transaction.

    A row matches an existing contact on its lower-cased email; a row without
    one (or whose email is new) matches on name plus `company_key` a contact
    that has no email. A match only fills the contact's empty fields (counted
    `updated`, or `skipped` when there is nothing to fill). Each cell is stored
    as text, as typed: a value starting `= + - @` is not neutralised because no
    contact export exists in this revision - one must neutralise before any is
    added (R110).
    """
    content = await file.read(MAX_IMPORT_BYTES + 1)
    if len(content) > MAX_IMPORT_BYTES:
        raise coded(413, "import_too_large")
    try:
        text = content.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise unprocessable("invalid_csv") from None
    layout, rows = _parse(text)

    existing = (await db.execute(select(HunterContact).where(HunterContact.user_id == user.id))).scalars().all()
    by_email = {contact.email.lower(): contact for contact in existing if contact.email}
    by_name = {
        _dedupe_keys(contact.full_name, contact.company_key): contact for contact in existing if not contact.email
    }
    total = len(existing)
    created = updated = skipped = 0
    errors: list[ImportRowError] = []

    def fail(line: int, code: str) -> None:
        if len(errors) < MAX_IMPORT_ERRORS:
            errors.append(ImportRowError(row=line, code=code))

    for line, cells in rows:
        try:
            data = ContactIn.model_validate(_row_values(layout, cells))
        except ValidationError as error:
            fail(line, _row_code(error))
            continue
        key = company_key(data.company_name)
        email = data.email.lower() if data.email else None
        match = by_email.get(email) if email else None
        if match is None:
            match = by_name.get(_dedupe_keys(data.full_name, key))
        if match is not None:
            by_name.pop(_dedupe_keys(match.full_name, match.company_key), None)
            filled = False
            for field in FILLABLE:
                value = getattr(data, field)
                if value and not getattr(match, field):
                    setattr(match, field, value)
                    filled = True
            match.company_key = company_key(match.company_name)
            # Re-filed under whichever key now finds it.
            if match.email:
                by_email[match.email.lower()] = match
            else:
                by_name[_dedupe_keys(match.full_name, match.company_key)] = match
            updated, skipped = (updated + 1, skipped) if filled else (updated, skipped + 1)
            continue
        if total >= MAX_CONTACTS:
            fail(line, "contacts_limit")
            continue
        contact = _new_contact(user, data, "csv_import")
        db.add(contact)
        total += 1
        created += 1
        if email:
            by_email[email] = contact
        else:
            by_name[_dedupe_keys(contact.full_name, contact.company_key)] = contact
    await db.commit()
    return ImportOut(created=created, updated=updated, skipped=skipped, errors=errors)
