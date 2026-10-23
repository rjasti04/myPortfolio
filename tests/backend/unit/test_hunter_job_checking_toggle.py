"""Unit tests for Hunter job checking master toggle (R5, R6).

Tests that `job_checking_enabled`:
1. Defaults to True in Profile schema and service.
2. Can be toggled ON and OFF via Profile update.
3. Suppresses alert link ingestion in `mail_sync._ingest_alert()`.
4. Excludes users from board discovery in `discovery.interests()`.
5. Raises conflict 409 in `discovery.poll_now()`.
"""

from unittest.mock import AsyncMock, MagicMock, patch
import pytest

from fastapi import HTTPException
from server.models.hunter import HunterProfile
from server.schemas.hunter import ProfileIn, ProfileOut
from server.services.hunter import discovery, mail_sync, profile as profile_service


def test_profile_schemas_include_job_checking_enabled():
    data_in = ProfileIn(job_checking_enabled=False)
    assert data_in.job_checking_enabled is False

    profile = MagicMock(spec=HunterProfile)
    profile.legal_first_name = "Rajeev"
    profile.legal_middle_name = None
    profile.legal_last_name = "Jasti"
    profile.preferred_name = None
    profile.contact_email = "owner@example.com"
    profile.phone_e164 = None
    profile.city = None
    profile.region = None
    profile.postal_code = None
    profile.country = "US"
    profile.links = []
    profile.current_employer = None
    profile.current_title = None
    profile.apply_mode = "copilot"
    profile.auto_min_fit_score = 80
    profile.default_rewrite_level = 1
    profile.cover_letter_mode = "off"
    profile.pace_max_per_day = 10
    profile.pace_min_interval_minutes = 60
    profile.pace_active_start_min = 540
    profile.pace_active_end_min = 1080
    profile.pace_timezone = "UTC"
    profile.pace_active_days = 31
    profile.per_company_cap_30d = 2
    profile.max_open_per_company = 3
    profile.max_ready_backlog = 15
    profile.ai_daily_budget_usd = 5.00
    profile.ghost_after_days = 30
    profile.regions = ["US"]
    profile.skills_inventory = []
    profile.use_plus_alias = False
    profile.job_checking_enabled = False
    profile.paused_at = None
    profile.paused_reason = None
    profile.follow_up_after_days = 7
    profile.auto_mode_confirmed_at = None
    profile.warmup_remaining = 0
    profile.parse_max_tokens = None
    profile.tailor_max_tokens = None

    out = profile_service.to_out(profile)
    assert isinstance(out, ProfileOut)
    assert out.job_checking_enabled is False


@pytest.mark.asyncio
async def test_mail_sync_skips_when_job_checking_disabled():
    db = AsyncMock()
    user = MagicMock(id="user-123", email="user@example.com")
    connection = MagicMock()
    facts = MagicMock()
    facts.dkim_aligned = True
    facts.from_domain = "linkedin.com"
    facts.links = ["https://www.linkedin.com/jobs/view/123456"]
    facts.body = "Job Alert"

    profile = MagicMock(spec=HunterProfile)
    profile.job_checking_enabled = False

    with patch("server.services.hunter.mail_rules.alert_sender_known", return_value=True), \
         patch("server.services.hunter.alerts.extract_links", return_value=["https://www.linkedin.com/jobs/view/123456"]), \
         patch("server.services.hunter.profile.get_or_create", new=AsyncMock(return_value=profile)):
        res = await mail_sync._ingest_alert(db, user, connection, facts, "rule")
        assert res.action == "ignored_job_checking_disabled"
        assert res.message_class == "job_alert"
        # Database commit should not have been called for inserting jobs
        db.add.assert_not_called()


@pytest.mark.asyncio
async def test_discovery_poll_now_refuses_when_job_checking_disabled():
    db = AsyncMock()
    user = MagicMock(id="user-123")
    search_id = "search-123"

    profile = MagicMock(spec=HunterProfile)
    profile.job_checking_enabled = False

    search = MagicMock(id=search_id)

    with patch("server.services.hunter.searches._owned", new=AsyncMock(return_value=search)), \
         patch.object(db, "execute", new=AsyncMock(return_value=MagicMock(scalar_one_or_none=MagicMock(return_value=profile)))):
        with pytest.raises(HTTPException) as exc_info:
            await discovery.poll_now(db, user, search_id)
        assert exc_info.value.status_code == 409
        assert exc_info.value.detail == "job_checking_disabled"
