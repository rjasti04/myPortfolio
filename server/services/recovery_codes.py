"""Single-use 2FA recovery codes (spec 2026-11-19-review-followups, R18-R24).

Ten per set, each ten characters from Crockford's base32 alphabet (50 bits),
shown as `xxxxx-xxxxx`. Only an HMAC of the normalised code is stored, keyed on
a value derived from `JWT_SECRET`: a 50-bit code under plain SHA-256 can be
walked offline from a database dump, and with a server-side key a dump alone
gives nothing. The cost is that rotating `JWT_SECRET` voids every set - the
TOTP still works, and the owner regenerates.

The plaintext exists only in the enable/regenerate response body. It is never
stored and never logged; nothing in this module logs a code or a hash.

Every helper that writes leaves the commit to its caller, so a set is replaced
in the same transaction that turns 2FA on, and deleted in the one that turns
it off.
"""

import hashlib
import hmac
import secrets
import uuid
from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from server.config.settings import JWT_SECRET
from server.models.recovery_code import UserRecoveryCode
from server.models.user import User

ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz"
CODES_PER_SET = 10
CODE_LENGTH = 10
# The longest raw input worth normalising: ten characters, a hyphen, and some
# slack for spaces a copy-paste brings along.
MAX_RAW_LENGTH = 16

# The letters Crockford's alphabet leaves out because they read as digits.
_LOOKALIKES = str.maketrans({"o": "0", "i": "1", "l": "1"})
_ALPHABET_SET = frozenset(ALPHABET)

_KEY = hmac.new(JWT_SECRET.encode(), b"2fa-recovery-codes-v1", hashlib.sha256).digest()


def normalise(raw: str) -> Optional[str]:
    """The canonical form of a typed code, or None if it cannot be one.

    Whitespace and hyphens go, case folds, and o/i/l become 0/1, so a code
    read off paper in any of the ways people copy it still matches.
    """
    if not isinstance(raw, str) or len(raw) > MAX_RAW_LENGTH:
        return None
    collapsed = "".join(raw.split()).replace("-", "").lower().translate(_LOOKALIKES)
    if len(collapsed) != CODE_LENGTH or not set(collapsed) <= _ALPHABET_SET:
        return None
    return collapsed


def hash_code(normalised: str) -> str:
    return hmac.new(_KEY, normalised.encode(), hashlib.sha256).hexdigest()


def _generate() -> str:
    raw = "".join(secrets.choice(ALPHABET) for _ in range(CODE_LENGTH))
    return f"{raw[:5]}-{raw[5:]}"


async def replace_set(db: AsyncSession, user_id: uuid.UUID) -> list[str]:
    """Delete the user's codes and add a fresh set. Returns the plaintext,
    formatted for display. The caller commits."""
    await db.execute(delete(UserRecoveryCode).where(UserRecoveryCode.user_id == user_id))
    codes = [_generate() for _ in range(CODES_PER_SET)]
    db.add_all(
        UserRecoveryCode(user_id=user_id, code_hash=hash_code(normalise(code)))
        for code in codes
    )
    return codes


async def delete_all(db: AsyncSession, user_id: uuid.UUID) -> None:
    """The caller commits."""
    await db.execute(delete(UserRecoveryCode).where(UserRecoveryCode.user_id == user_id))


async def consume_recovery_code(
    db: AsyncSession, user: User, code: str, now: Optional[datetime] = None
) -> bool:
    """True if `code` is one of the user's unused codes, which is now spent.

    One conditional UPDATE, not a read and then a write: two requests carrying
    the same code cannot both see it unused. The caller commits.
    """
    normalised = normalise(code)
    if normalised is None:
        return False
    spent = await db.execute(
        update(UserRecoveryCode)
        .where(UserRecoveryCode.user_id == user.id)
        .where(UserRecoveryCode.code_hash == hash_code(normalised))
        .where(UserRecoveryCode.used_at.is_(None))
        .values(used_at=now or datetime.now(timezone.utc))
        .execution_options(synchronize_session=False)
    )
    return spent.rowcount == 1


async def count_remaining(db: AsyncSession, user_id: uuid.UUID) -> int:
    return (
        await db.execute(
            select(func.count())
            .select_from(UserRecoveryCode)
            .where(UserRecoveryCode.user_id == user_id)
            .where(UserRecoveryCode.used_at.is_(None))
        )
    ).scalar_one()
