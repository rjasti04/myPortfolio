"""When the next automated submission may happen (R56).

Standard library only, and pure: the worker (`server/hunter_worker/`) imports
this module and must never import `server.config.settings`, SQLAlchemy or
boto3 (R48), so every input is a plain value - datetimes, ints and an IANA
zone name - and the caller (`leases.pace_inputs`) reads them from the ledger.

The pace is ledger-based: the daily count and the minimum interval come from
`submit_clicked` events, in the user's **local** day. Local times are turned
into instants through `zoneinfo` with `fold=0`, which is what makes the DST
rules hold:

- a window start inside a spring-forward gap is read with the offset from
  before the transition, so it lands later by exactly the gap (02:30 on a New
  York spring-forward day is 03:30 EDT);
- a window start inside a fall-back overlap takes the first occurrence;
- a local day runs from one local midnight to the next, so a 23- or 25-hour
  day is counted as it is.
"""

from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from typing import Optional, Union
from zoneinfo import ZoneInfo

# `admin_max_per_day` unset: the operator ceiling above every user's own cap.
DEFAULT_ADMIN_MAX_PER_DAY = 25
MINUTES_PER_DAY = 1440
# How far ahead a slot is looked for. A week covers every active-day mask; the
# margin covers a daily cap that is already spent today.
SEARCH_DAYS = 15

WINDOW_EMPTY = "window_empty"
COMPANY_CAP = "company_cap"


@dataclass(frozen=True)
class PaceConfig:
    """The profile's pace fields, as plain values."""

    timezone: str = "UTC"
    start_min: int = 540
    end_min: int = 1080
    # Bitmask, Monday = 1 ... Sunday = 64.
    active_days: int = 31
    max_per_day: int = 10
    admin_max_per_day: Optional[int] = None
    min_interval_minutes: int = 60
    next_eligible_at: Optional[datetime] = None
    per_company_cap_30d: int = 2
    max_open_per_company: int = 3

    @property
    def daily_cap(self) -> int:
        return min(self.max_per_day, self.admin_max_per_day or DEFAULT_ADMIN_MAX_PER_DAY)


@dataclass(frozen=True)
class Slot:
    """The earliest instant (UTC) the next submission may start."""

    at: datetime


@dataclass(frozen=True)
class Refusal:
    reason: str


def zone(name: Optional[str]) -> ZoneInfo:
    """The named zone, or UTC for a missing or unknown name."""
    try:
        return ZoneInfo(name or "UTC")
    except Exception:  # noqa: BLE001 - a bad stored zone falls back to UTC
        return ZoneInfo("UTC")


def _utc(value: datetime) -> datetime:
    """An aware instant in UTC; a naive one (SQLite) is read as UTC."""
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def local_instant(day: date, minute: int, tz: ZoneInfo) -> datetime:
    """`minute` minutes into the local calendar day `day`, as a UTC instant.

    `minute` may be 1440 (the next local midnight). Wall time is resolved with
    `fold=0`: a time in a spring-forward gap moves forward by the gap, and one
    in a fall-back overlap is its first occurrence.
    """
    days, minute = divmod(minute, MINUTES_PER_DAY)
    wall = datetime.combine(day + timedelta(days=days), time(minute // 60, minute % 60), tzinfo=tz)
    return wall.astimezone(timezone.utc)


def local_day_bounds(tz_name: Optional[str], now: datetime) -> tuple[datetime, datetime]:
    """`[start, end)` of the local day containing `now`, as UTC instants."""
    tz = zone(tz_name)
    day = _utc(now).astimezone(tz).date()
    return local_instant(day, 0, tz), local_instant(day, MINUTES_PER_DAY, tz)


def next_slot(
    config: PaceConfig,
    now: datetime,
    clicks: int,
    last_click: Optional[datetime],
    company_recent: int,
    company_open: int,
) -> Union[Slot, Refusal]:
    """The earliest instant at or after `now` the pace allows, or a refusal.

    `clicks` is the number of `submit_clicked` events in the user's local day
    containing `now`; `last_click` the latest one ever. `company_recent` counts
    the company's submitted and in-flight applications in the last 30 days and
    `company_open` its open ones, the application being placed excluded.
    """
    if company_recent >= config.per_company_cap_30d or company_open >= config.max_open_per_company:
        return Refusal(COMPANY_CAP)
    start, end = config.start_min, min(config.end_min, MINUTES_PER_DAY)
    if not (config.active_days & 0x7F) or start < 0 or start >= end:
        return Refusal(WINDOW_EMPTY)

    tz = zone(config.timezone)
    now = _utc(now)
    earliest = now
    if last_click is not None:
        earliest = max(earliest, _utc(last_click) + timedelta(minutes=config.min_interval_minutes))
    if config.next_eligible_at is not None:
        earliest = max(earliest, _utc(config.next_eligible_at))

    today = now.astimezone(tz).date()
    day = earliest.astimezone(tz).date()
    for offset in range(SEARCH_DAYS):
        candidate_day = day + timedelta(days=offset)
        if not config.active_days & (1 << candidate_day.weekday()):
            continue
        if candidate_day == today and clicks >= config.daily_cap:
            continue
        window_start = local_instant(candidate_day, start, tz)
        window_end = local_instant(candidate_day, end, tz)
        candidate = max(earliest, window_start)
        if candidate < window_end:
            return Slot(candidate)
    return Refusal(WINDOW_EMPTY)
