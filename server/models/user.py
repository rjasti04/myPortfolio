from sqlalchemy import BigInteger, CheckConstraint, Column, String, Boolean, DateTime, Integer, UUID, false, func
from server.db.database import Base
import uuid

# A superuser holds at least one permission and anyone else holds none
# (ADR-037). Enforced here rather than only in the admin route so that no
# write path - a future script, a hand edit - can leave a superuser with
# nothing or a user quietly holding a permission. Mirrors migration
# `e8f9a0b1c2d3`; `alembic check` fails if the two drift.
SUPERUSER_PERMISSIONS_CHECK = (
    "(superuser_granted_at IS NULL AND NOT (perm_owner_analytics OR perm_client_errors"
    " OR perm_visitor_ips OR perm_hunter OR perm_quant))"
    " OR (superuser_granted_at IS NOT NULL AND (perm_owner_analytics OR perm_client_errors"
    " OR perm_visitor_ips OR perm_hunter OR perm_quant))"
)


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        CheckConstraint(SUPERUSER_PERMISSIONS_CHECK, name="ck_users_superuser_permissions"),
    )

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    email = Column(String(255), unique=True, index=True, nullable=False)
    username = Column(String(30), unique=True, index=True, nullable=True)
    hashed_password = Column(String(255), nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), onupdate=func.now(), nullable=True)
    is_active = Column(Boolean, default=True, nullable=False)
    last_login = Column(DateTime(timezone=True), nullable=True)
    # The password tally: wrong passwords at login and on every route that
    # re-checks one. The code tally below is kept apart so that a lock on one
    # does not close the other - see docs/SECURITY.md, "Account lockout".
    failed_login_attempts = Column(Integer, default=0, nullable=False, server_default="0")
    locked_until = Column(DateTime(timezone=True), nullable=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True)
    # NULL until the address is confirmed. A timestamp rather than a boolean
    # for the same reason one_time_tokens.used_at is one: it keeps *when*.
    email_verified_at = Column(DateTime(timezone=True), nullable=True)
    totp_secret = Column(String(255), nullable=True)
    is_totp_enabled = Column(Boolean, default=False, nullable=False, server_default="false")
    # The code tally: wrong or replayed TOTP codes.
    totp_failed_attempts = Column(Integer, default=0, nullable=False, server_default="0")
    totp_locked_until = Column(DateTime(timezone=True), nullable=True)
    # The last 30-second step a code was accepted for. A code is valid for its
    # whole step, so without this one observed over a shoulder or through a
    # phishing proxy could be replayed until the step ran out (RFC 6238 §5.2).
    totp_last_step = Column(BigInteger, nullable=True)
    # NULL means no superuser grant. A timestamp rather than a boolean for the
    # same reason email_verified_at is one: it records *when* the grant was made.
    # The admin role comes from configuration (ADMIN_EMAIL), never this column.
    superuser_granted_at = Column(DateTime(timezone=True), nullable=True)
    # The superuser's permissions (ADR-037), one column per
    # `server.auth.permissions.Permission`. Read only through `has_permission`,
    # which also applies the admin and the ADMIN_EMAIL kill switch: the columns
    # themselves are kept, not cleared, while the kill switch is on.
    perm_owner_analytics = Column(Boolean, nullable=False, default=False, server_default=false())
    perm_client_errors = Column(Boolean, nullable=False, default=False, server_default=false())
    perm_visitor_ips = Column(Boolean, nullable=False, default=False, server_default=false())
    perm_hunter = Column(Boolean, nullable=False, default=False, server_default=false())
    perm_quant = Column(Boolean, nullable=False, default=False, server_default=false())
