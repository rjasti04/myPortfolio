import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.user import User
from server.models.session import UserSession
from server.models.event import UserActivityEvent
from server.models.token import RefreshToken
from server.models.one_time_token import OneTimeToken
from server.models.password_history import PasswordHistory
from server.models.ai_conversation import AIConversation
from server.models.audit_event import AuditEvent
from server.services.seeder import SeederConfig, seed_entire_database
from server.auth.security import verify_password


@pytest.mark.asyncio
async def test_seed_entire_database(db_session: AsyncSession):
    domain = "seedtest.local"
    config = SeederConfig(
        user_count=3,
        sessions_per_user=2,
        anonymous_sessions=1,
        events_per_session=3,
        conversations_per_user=2,
        default_password="TestSeedPassword!",
        email_domain=domain,
    )

    counts = await seed_entire_database(db_session, config)

    assert counts["users"] == 3
    assert counts["password_history"] == 3
    assert counts["refresh_tokens"] == 3
    assert counts["one_time_tokens"] == 3
    assert counts["ai_conversations"] == 6
    assert counts["user_sessions"] == 3 * 2 + 1  # 6 authed + 1 anon = 7
    assert counts["user_activity_events"] == 7 * 3  # 21 events
    assert counts["audit_events"] == 3

    # Verify users exist in database and password hash works
    user_res = await db_session.execute(
        select(User).where(User.email.endswith(f"@{domain}"))
    )
    users = user_res.scalars().all()
    assert len(users) == 3
    user_ids = {u.id for u in users}
    for user in users:
        assert verify_password("TestSeedPassword!", user.hashed_password)

    # Verify password history rows exist for these users
    pw_res = await db_session.execute(
        select(PasswordHistory).where(PasswordHistory.user_id.in_(user_ids))
    )
    pw_histories = pw_res.scalars().all()
    assert len(pw_histories) == 3

    # Verify refresh tokens exist for these users
    rt_res = await db_session.execute(
        select(RefreshToken).where(RefreshToken.user_id.in_(user_ids))
    )
    refresh_tokens = rt_res.scalars().all()
    assert len(refresh_tokens) == 3

    # Verify one-time tokens exist for these users
    ott_res = await db_session.execute(
        select(OneTimeToken).where(OneTimeToken.user_id.in_(user_ids))
    )
    ot_tokens = ott_res.scalars().all()
    assert len(ot_tokens) == 3

    # Verify user_sessions and referential integrity for these users
    sess_res = await db_session.execute(
        select(UserSession).where(UserSession.user_id.in_(user_ids))
    )
    authed_sessions = sess_res.scalars().all()
    assert len(authed_sessions) == 6
    for s in authed_sessions:
        assert s.user_id in user_ids

    # Verify activity events point to real sessions
    sess_ids = {s.session_id for s in authed_sessions}
    evt_res = await db_session.execute(
        select(UserActivityEvent).where(UserActivityEvent.session_id.in_(sess_ids))
    )
    events = evt_res.scalars().all()
    assert len(events) == 6 * 3

    # Verify AI conversations exist for these users
    conv_res = await db_session.execute(
        select(AIConversation).where(AIConversation.user_id.in_(user_ids))
    )
    convs = conv_res.scalars().all()
    assert len(convs) == 6

    # Verify audit events exist for these users
    audit_res = await db_session.execute(
        select(AuditEvent).where(AuditEvent.actor_user_id.in_(user_ids))
    )
    audits = audit_res.scalars().all()
    assert len(audits) == 3
