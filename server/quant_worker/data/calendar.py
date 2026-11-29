"""Market sessions.

A0 defines `t` as an NYSE session from Alpaca's calendar. Alpaca arrives in
PR 4; until then the session calendar is the sorted distinct dates of the
stored price data (`calendar_from_dates`), and `expected_latest_session` - the
staleness check's yardstick (R15) - uses the weekday rule plus NYSE's regular
full-day holidays. `load_calendar` and `expected_latest_session` are the seam
PR 4 replaces; nothing else in the data layer builds a calendar.

Unscheduled closures (national days of mourning, 2001-09-11..14, 2012-10-29..30)
are not in the holiday rule: on such a day the staleness check expects a
session that never happened and the snapshot fails until the next one. That is
the safe direction, and the Alpaca calendar removes it.
"""

from __future__ import annotations

import bisect
import datetime as dt
from collections.abc import Iterable
from functools import lru_cache
from zoneinfo import ZoneInfo

MARKET_TZ = ZoneInfo("America/New_York")
# The vendor's daily files are taken as complete by this time (ET) on a
# session day; before it, the latest expected session is the previous one.
# To confirm (§20: the vendor's daily update time).
VENDOR_READY_TIME = dt.time(20, 0)


class SessionCalendar:
    """An ordered set of sessions with the offsets the PIT helpers need."""

    def __init__(self, sessions: Iterable[dt.date]):
        self.sessions: tuple[dt.date, ...] = tuple(sorted(set(sessions)))

    def __len__(self) -> int:
        return len(self.sessions)

    def __bool__(self) -> bool:
        return bool(self.sessions)

    def index_on_or_before(self, t: dt.date) -> int | None:
        i = bisect.bisect_right(self.sessions, t) - 1
        return i if i >= 0 else None

    def on_or_before(self, t: dt.date) -> dt.date | None:
        i = self.index_on_or_before(t)
        return None if i is None else self.sessions[i]

    def shift(self, t: dt.date, n: int) -> dt.date | None:
        """The session `n` sessions after (n > 0) or before (n < 0) the last
        session on or before `t`; None when that runs off the calendar."""
        i = self.index_on_or_before(t)
        if i is None:
            return None
        j = i + n
        if j < 0 or j >= len(self.sessions):
            return None
        return self.sessions[j]

    def window(self, t: dt.date, n: int) -> tuple[dt.date, ...]:
        """The last `n` sessions on or before `t` (fewer near the start)."""
        i = self.index_on_or_before(t)
        if i is None:
            return ()
        return self.sessions[max(0, i - n + 1) : i + 1]

    def sessions_since(self, start: dt.date, t: dt.date) -> int:
        """Sessions after `start` up to and including `t`: 0 when t == start."""
        a = self.index_on_or_before(start)
        b = self.index_on_or_before(t)
        if a is None or b is None:
            return 0
        if self.sessions[a] != start:
            a += 1  # `start` itself is not a session: count from the next one
            return max(0, b - a + 1)
        return max(0, b - a)

    def month_ends(self) -> tuple[dt.date, ...]:
        """ME(m): the last session of every calendar month the calendar covers."""
        ends: dict[tuple[int, int], dt.date] = {}
        for session in self.sessions:
            ends[(session.year, session.month)] = session
        return tuple(ends[k] for k in sorted(ends))


def calendar_from_dates(dates: Iterable[dt.date]) -> SessionCalendar:
    return SessionCalendar(d for d in dates if d is not None)


def load_calendar(lake) -> SessionCalendar:
    """PR 1's session calendar: every date that carries an equity or fund bar.

    PR 4 replaces this with Alpaca's NYSE calendar (A0); callers do not change.
    """
    return calendar_from_dates(lake.price_dates())


# --- expected latest session (staleness, R15 and C3) ---------------------------

def _nth_weekday(year: int, month: int, weekday: int, n: int) -> dt.date:
    first = dt.date(year, month, 1)
    offset = (weekday - first.weekday()) % 7
    return first + dt.timedelta(days=offset + 7 * (n - 1))


def _last_weekday(year: int, month: int, weekday: int) -> dt.date:
    nxt = dt.date(year + (month == 12), month % 12 + 1, 1)
    last = nxt - dt.timedelta(days=1)
    return last - dt.timedelta(days=(last.weekday() - weekday) % 7)


def _easter(year: int) -> dt.date:
    """Gregorian Easter Sunday (anonymous Gregorian algorithm)."""
    a = year % 19
    b, c = divmod(year, 100)
    d, e = divmod(b, 4)
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = divmod(c, 4)
    ell = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * ell) // 451
    month, day = divmod(h + ell - 7 * m + 114, 31)
    return dt.date(year, month, day + 1)


def _observed(day: dt.date) -> dt.date:
    if day.weekday() == 5:
        return day - dt.timedelta(days=1)
    if day.weekday() == 6:
        return day + dt.timedelta(days=1)
    return day


@lru_cache(maxsize=64)
def nyse_holidays(year: int) -> frozenset[dt.date]:
    """NYSE's regular full-day closures for `year` (no unscheduled closures)."""
    days = {
        _nth_weekday(year, 1, 0, 3),  # Martin Luther King Jr. Day
        _nth_weekday(year, 2, 0, 3),  # Washington's Birthday
        _easter(year) - dt.timedelta(days=2),  # Good Friday
        _last_weekday(year, 5, 0),  # Memorial Day
        _observed(dt.date(year, 7, 4)),
        _nth_weekday(year, 9, 0, 1),  # Labor Day
        _nth_weekday(year, 11, 3, 4),  # Thanksgiving
        _observed(dt.date(year, 12, 25)),
    }
    new_year = dt.date(year, 1, 1)
    if new_year.weekday() != 5:  # a Saturday New Year is not observed on Friday
        days.add(_observed(new_year))
    if year >= 2022:
        days.add(_observed(dt.date(year, 6, 19)))  # Juneteenth
    return frozenset(days)


def is_session_day(day: dt.date) -> bool:
    return day.weekday() < 5 and day not in nyse_holidays(day.year)


def previous_session_day(day: dt.date) -> dt.date:
    day -= dt.timedelta(days=1)
    while not is_session_day(day):
        day -= dt.timedelta(days=1)
    return day


def expected_latest_session(now: dt.datetime | None = None) -> dt.date:
    """The newest session whose vendor data should be in hand at `now`."""
    now = now or dt.datetime.now(dt.timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=dt.timezone.utc)
    local = now.astimezone(MARKET_TZ)
    today = local.date()
    if is_session_day(today) and local.time() >= VENDOR_READY_TIME:
        return today
    return previous_session_day(today)
