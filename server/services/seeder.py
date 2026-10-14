import secrets
import uuid
import zlib
from datetime import datetime, timedelta, timezone
from typing import Optional
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.user import User
from server.models.session import UserSession
from server.models.event import UserActivityEvent
from server.models.token import RefreshToken
from server.models.one_time_token import OneTimeToken
from server.models.password_history import PasswordHistory
from server.models.ai_conversation import AIConversation
from server.models.audit_event import AuditEvent
from server.auth.security import get_password_hash

try:
    from faker import Faker
except ImportError:  # pragma: no cover
    Faker = None  # type: ignore


class SeederConfig(BaseModel):
    user_count: int = Field(default=5, ge=1, le=100, description="Number of users to seed")
    sessions_per_user: int = Field(default=2, ge=1, le=20, description="Sessions per user")
    anonymous_sessions: int = Field(default=2, ge=0, le=20, description="Anonymous sessions with no user")
    events_per_session: int = Field(default=4, ge=1, le=50, description="Activity events per session")
    conversations_per_user: int = Field(default=2, ge=0, le=20, description="AI chat conversations per user")
    default_password: str = Field(default="DevSeed123!", description="Default plain password for seeded users")
    email_domain: Optional[str] = Field(default=None, description="Optional custom email domain for seeded users")


async def seed_entire_database(
    session: AsyncSession,
    config: Optional[SeederConfig] = None,
) -> dict[str, int]:
    """Populates all 8 relational tables in topological dependency order.

    Topological sequence:
    1. users
    2. Dependent user tables: password_history, refresh_tokens, one_time_tokens, ai_conversations
    3. user_sessions (both authenticated and anonymous)
    4. user_activity_events (referencing user_sessions.session_id)
    5. audit_events (referencing users.id)
    """
    if Faker is None:  # pragma: no cover
        raise RuntimeError(
            "The 'faker' package is required for database seeding. "
            "Install it with 'pip install faker'."
        )

    cfg = config or SeederConfig()
    fake = Faker()

    now = datetime.now(timezone.utc)
    hashed_pw = get_password_hash(cfg.default_password)

    counts: dict[str, int] = {
        "users": 0,
        "password_history": 0,
        "refresh_tokens": 0,
        "one_time_tokens": 0,
        "ai_conversations": 0,
        "user_sessions": 0,
        "user_activity_events": 0,
        "audit_events": 0,
    }

    created_users: list[User] = []
    created_sessions: list[UserSession] = []

    # ─── 1. SEED USERS ──────────────────────────────────────────────────────────
    for _ in range(cfg.user_count):
        user_created_at = fake.date_time_between(start_date="-180d", end_date="now", tzinfo=timezone.utc)
        if cfg.email_domain:
            email_addr = f"{fake.unique.user_name()}@{cfg.email_domain}".lower()[:255]
        else:
            email_addr = fake.unique.email()[:255].lower()

        user = User(
            id=uuid.uuid4(),
            email=email_addr,
            username=fake.user_name()[:50],
            hashed_password=hashed_pw,
            is_active=True,
            created_at=user_created_at,
            updated_at=user_created_at,
            last_login=user_created_at + timedelta(days=1),
            email_verified_at=user_created_at,
            failed_login_attempts=0,
            is_totp_enabled=False,
        )
        session.add(user)
        created_users.append(user)
        counts["users"] += 1

    # Flush users so foreign keys on dependent tables are immediately satisfied
    await session.flush()

    # ─── 2. USER DEPENDENT TABLES & SESSIONS ────────────────────────────────────
    for user in created_users:
        user_created_at = user.created_at

        # 2a. Password History
        pw_history = PasswordHistory(
            id=uuid.uuid4(),
            user_id=user.id,
            password_hash=user.hashed_password,
            created_at=user_created_at,
        )
        session.add(pw_history)
        counts["password_history"] += 1

        # 2b. Refresh Token (Active device login)
        refresh_token = RefreshToken(
            id=uuid.uuid4(),
            user_id=user.id,
            token_jti=secrets.token_hex(16),
            expires_at=now + timedelta(days=7),
            created_at=user_created_at,
            is_revoked=False,
            ip_address=fake.ipv4(),
            user_agent=fake.user_agent()[:512],
            device_type=fake.random_element(["desktop", "mobile", "tablet"]),
            last_used_at=now,
        )
        session.add(refresh_token)
        counts["refresh_tokens"] += 1

        # 2c. One-Time Token (Password reset or magic link)
        one_time_token = OneTimeToken(
            id=uuid.uuid4(),
            user_id=user.id,
            jti=uuid.uuid4().hex,
            purpose=fake.random_element(["password_reset", "magic_link", "2fa_pre_auth"]),
            expires_at=now + timedelta(hours=2),
            created_at=user_created_at,
            used_at=None,
        )
        session.add(one_time_token)
        counts["one_time_tokens"] += 1

        # 2d. AI Conversations
        for _ in range(cfg.conversations_per_user):
            chat_text = fake.paragraph(nb_sentences=4)
            conv_created_at = fake.date_time_between(start_date=user_created_at, end_date="now", tzinfo=timezone.utc)
            conversation = AIConversation(
                id=uuid.uuid4(),
                user_id=user.id,
                title=fake.sentence(nb_words=4).rstrip(".")[:255],
                model_id=fake.random_element([
                    "anthropic.claude-3-5-sonnet",
                    "amazon.titan-text-express-v1",
                    "meta.llama3-70b-instruct",
                ]),
                compressed_payload=zlib.compress(chat_text.encode("utf-8")),
                message_count=fake.random_int(min=2, max=16),
                created_at=conv_created_at,
                updated_at=conv_created_at,
            )
            session.add(conversation)
            counts["ai_conversations"] += 1

        # 2e. User Authenticated Sessions
        for _ in range(cfg.sessions_per_user):
            sess_start = fake.date_time_between(start_date=user_created_at, end_date="now", tzinfo=timezone.utc)
            user_sess = UserSession(
                session_id=uuid.uuid4(),
                user_id=user.id,
                ip_address=fake.ipv4(),
                user_agent=fake.user_agent()[:512],
                device_type=fake.random_element(["desktop", "mobile", "tablet"]),
                started_at=sess_start,
                last_active_at=sess_start + timedelta(minutes=15),
                is_active=fake.boolean(chance_of_getting_true=80),
                end_reason=fake.random_element(["timeout", "logout", None]),
            )
            session.add(user_sess)
            created_sessions.append(user_sess)
            counts["user_sessions"] += 1

    # ─── 3. ANONYMOUS VISITOR SESSIONS (user_id=None) ──────────────────────────
    for _ in range(cfg.anonymous_sessions):
        anon_start = fake.date_time_between(start_date="-30d", end_date="now", tzinfo=timezone.utc)
        anon_sess = UserSession(
            session_id=uuid.uuid4(),
            user_id=None,
            ip_address=fake.ipv4(),
            user_agent=fake.user_agent()[:512],
            device_type=fake.random_element(["desktop", "mobile", "tablet"]),
            started_at=anon_start,
            last_active_at=anon_start + timedelta(minutes=5),
            is_active=False,
            end_reason="timeout",
        )
        session.add(anon_sess)
        created_sessions.append(anon_sess)
        counts["user_sessions"] += 1

    # Flush dependent tables and sessions so user_activity_events FKs are satisfied
    await session.flush()

    # ─── 4. USER ACTIVITY EVENTS ────────────────────────────────────────────────
    for user_sess in created_sessions:
        for _ in range(cfg.events_per_session):
            evt_created = fake.date_time_between(start_date=user_sess.started_at, end_date="now", tzinfo=timezone.utc)
            evt = UserActivityEvent(
                session_id=user_sess.session_id,
                event_type=fake.random_element(["page_view", "click", "scroll", "chat_message", "theme_toggle"]),
                page_path=fake.random_element(["/", "/projects", "/about", "/contact", "/admin"]),
                event_data={"referrer": fake.uri(), "button_id": fake.word()},
                client_event_id=uuid.uuid4(),
                created_at=evt_created,
            )
            session.add(evt)
            counts["user_activity_events"] += 1

    # ─── 5. AUDIT EVENTS ────────────────────────────────────────────────────────
    for user in created_users:
        audit_created = fake.date_time_between(start_date=user.created_at, end_date="now", tzinfo=timezone.utc)
        audit = AuditEvent(
            event_type=fake.random_element(["user.login", "user.password_change", "session.revoke", "token.refresh"]),
            actor_user_id=user.id,
            subject_user_id=user.id,
            ip_address=fake.ipv4(),
            user_agent=fake.user_agent()[:512],
            details={"action": "seed_audit_event", "context": "local_dev_mock"},
            created_at=audit_created,
        )
        session.add(audit)
        counts["audit_events"] += 1

    await session.commit()
    return counts
