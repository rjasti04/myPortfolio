"""R56: `pace.next_slot` is pure and holds across DST, the day cap, the
interval, the company caps and the window's edges."""

from datetime import datetime, timedelta, timezone

import pytest

from server.services.hunter import pace
from server.services.hunter.pace import PaceConfig, Refusal, Slot, local_day_bounds, next_slot

ALL_DAYS = 127


def utc(*args) -> datetime:
    return datetime(*args, tzinfo=timezone.utc)


def slot(config, now, clicks=0, last_click=None, company_recent=0, company_open=0):
    return next_slot(config, now, clicks, last_click, company_recent, company_open)


def test_the_module_is_standard_library_only():
    source = open(pace.__file__, encoding="utf-8").read()
    for forbidden in ("server.", "sqlalchemy", "boto3", "settings"):
        assert f"import {forbidden}" not in source and f"from {forbidden}" not in source


@pytest.mark.parametrize("tz, now, start, expected", [
    # New York spring-forward (Sunday 2026-03-08, 02:00 -> 03:00): a 02:30
    # start is in the gap and moves forward by the gap, to 03:30 EDT.
    ("America/New_York", utc(2026, 3, 8, 5, 0), 150, utc(2026, 3, 8, 7, 30)),
    # New York fall-back (Sunday 2026-11-01, 02:00 -> 01:00): 01:30 happens
    # twice; the first occurrence (EDT, UTC-4) wins.
    ("America/New_York", utc(2026, 11, 1, 4, 0), 90, utc(2026, 11, 1, 5, 30)),
    # Lord Howe's half-hour shift (Sunday 2026-10-04, 02:00 -> 02:30): 02:15
    # moves forward 30 minutes, to 02:45 at UTC+11.
    ("Australia/Lord_Howe", utc(2026, 10, 3, 13, 30), 135, utc(2026, 10, 3, 15, 45)),
    # Lord Howe fall-back (Sunday 2026-04-05, 02:00 -> 01:30): 01:45 at UTC+11.
    ("Australia/Lord_Howe", utc(2026, 4, 4, 13, 0), 105, utc(2026, 4, 4, 14, 45)),
    ("UTC", utc(2026, 10, 5, 8, 0), 540, utc(2026, 10, 5, 9, 0)),
])
def test_window_start_across_dst(tz, now, start, expected):
    config = PaceConfig(timezone=tz, start_min=start, end_min=1440, active_days=ALL_DAYS)
    assert slot(config, now) == Slot(expected)


@pytest.mark.parametrize("tz, day, hours", [
    ("America/New_York", utc(2026, 3, 8, 12), 23),
    ("America/New_York", utc(2026, 11, 1, 12), 25),
    ("Australia/Lord_Howe", utc(2026, 10, 4, 1), 23.5),
    ("Australia/Lord_Howe", utc(2026, 4, 5, 1), 24.5),
    ("UTC", utc(2026, 10, 5, 12), 24),
])
def test_the_local_day_has_its_real_length(tz, day, hours):
    start, end = local_day_bounds(tz, day)
    assert start <= day < end
    assert end - start == timedelta(hours=hours)


def test_the_daily_cap_counts_the_local_day():
    # 23:30 on Saturday 2026-03-07 in New York is already Sunday in UTC; the
    # cap applies to the local Saturday, so the slot moves to local Sunday.
    config = PaceConfig(timezone="America/New_York", start_min=0, end_min=1440, active_days=ALL_DAYS, max_per_day=3)
    now = utc(2026, 3, 8, 4, 30)
    assert slot(config, now, clicks=2) == Slot(now)
    assert slot(config, now, clicks=3) == Slot(utc(2026, 3, 8, 5, 0))


def test_the_admin_ceiling_caps_the_user():
    config = PaceConfig(max_per_day=10, admin_max_per_day=2, active_days=ALL_DAYS)
    assert config.daily_cap == 2
    assert PaceConfig(max_per_day=25).daily_cap == 25
    assert slot(config, utc(2026, 10, 5, 10), clicks=2) == Slot(utc(2026, 10, 6, 9))


def test_end_1440_runs_to_midnight():
    config = PaceConfig(start_min=1380, end_min=1440, active_days=ALL_DAYS)
    late = utc(2026, 10, 5, 23, 59, 30)
    assert slot(config, late) == Slot(late)
    # Before the window: today's 23:00.
    assert slot(config, utc(2026, 10, 5, 12)) == Slot(utc(2026, 10, 5, 23))


def test_midnight_rollover_and_inactive_days():
    weekdays = PaceConfig(start_min=540, end_min=1080, active_days=31)
    # Monday after the window: Tuesday 09:00.
    assert slot(weekdays, utc(2026, 10, 5, 18, 30)) == Slot(utc(2026, 10, 6, 9))
    # Friday after the window: Monday 09:00.
    assert slot(weekdays, utc(2026, 10, 9, 18, 30)) == Slot(utc(2026, 10, 12, 9))
    # The interval pushes past midnight into the next window.
    assert slot(weekdays, utc(2026, 10, 5, 17, 30), last_click=utc(2026, 10, 5, 17, 0)) == Slot(utc(2026, 10, 6, 9))


def test_the_interval_and_next_eligible_at():
    config = PaceConfig(active_days=ALL_DAYS, min_interval_minutes=60)
    now = utc(2026, 10, 5, 10)
    assert slot(config, now, last_click=now - timedelta(minutes=10)) == Slot(now + timedelta(minutes=50))
    assert slot(config, now, last_click=now - timedelta(hours=2)) == Slot(now)
    later = PaceConfig(active_days=ALL_DAYS, next_eligible_at=utc(2026, 10, 5, 12))
    assert slot(later, now) == Slot(utc(2026, 10, 5, 12))


def test_naive_inputs_are_read_as_utc():
    config = PaceConfig(active_days=ALL_DAYS, min_interval_minutes=60)
    now = utc(2026, 10, 5, 10)
    assert slot(config, now, last_click=datetime(2026, 10, 5, 9, 30)) == Slot(utc(2026, 10, 5, 10, 30))


def test_an_unknown_zone_falls_back_to_utc():
    config = PaceConfig(timezone="Not/AZone", active_days=ALL_DAYS)
    assert slot(config, utc(2026, 10, 5, 8)) == Slot(utc(2026, 10, 5, 9))


@pytest.mark.parametrize("config, kwargs, reason", [
    (PaceConfig(per_company_cap_30d=2), {"company_recent": 2}, "company_cap"),
    (PaceConfig(max_open_per_company=3), {"company_open": 3}, "company_cap"),
    (PaceConfig(active_days=0), {}, "window_empty"),
    (PaceConfig(start_min=600, end_min=600), {}, "window_empty"),
    (PaceConfig(start_min=700, end_min=600), {}, "window_empty"),
])
def test_refusals(config, kwargs, reason):
    assert slot(config, utc(2026, 10, 5, 10), **kwargs) == Refusal(reason)


def test_caps_below_the_limit_still_schedule():
    config = PaceConfig(per_company_cap_30d=2, max_open_per_company=3, active_days=ALL_DAYS)
    now = utc(2026, 10, 5, 10)
    assert slot(config, now, company_recent=1, company_open=2) == Slot(now)
