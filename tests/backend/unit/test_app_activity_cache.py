"""The public App activity reports answer from a short cache (20261001-PF1).

`/analytics/app/*` is anonymous and every request was a fresh aggregate over up
to a year of events, on the general per-IP budget against the one instance and
its database. The answer is the same for every caller, so the public twin is
served through `_cached_for_app`. These drive the wrapper with a stand-in report;
`test_owner_analytics.py` proves the routes use it and the /admin ones do not.
"""
import asyncio

import pytest

from server.routes import analytics_routes
from server.routes.analytics_routes import (
    APP_CACHE_MAX_ENTRIES,
    APP_CACHE_TTL_SECONDS,
    _app_cache,
    _app_pending,
    _cached_for_app,
    clear_app_cache,
)


@pytest.fixture(autouse=True)
def _empty_cache():
    clear_app_cache()
    yield
    clear_app_cache()


def _counting_report(delay=0.0, fail=False):
    calls = []

    async def report(days: int, db=None):
        calls.append(days)
        if delay:
            await asyncio.sleep(delay)
        if fail:
            raise RuntimeError("database went away")
        return {"window_days": days, "computed": len(calls)}

    return report, calls


@pytest.mark.asyncio
async def test_a_second_request_in_the_window_is_answered_from_the_cache():
    report, calls = _counting_report()
    cached = _cached_for_app(report)

    first = await cached(days=30, db=object())
    second = await cached(days=30, db=object())

    # A fresh session per request, as get_db gives, must not split the key.
    assert calls == [30]
    assert second == first


@pytest.mark.asyncio
async def test_each_window_is_its_own_entry():
    report, calls = _counting_report()
    cached = _cached_for_app(report)

    await cached(days=7, db=None)
    await cached(days=30, db=None)
    await cached(days=7, db=None)

    assert calls == [7, 30]


@pytest.mark.asyncio
async def test_an_expired_answer_is_computed_again(monkeypatch):
    report, calls = _counting_report()
    cached = _cached_for_app(report)
    clock = [1000.0]
    monkeypatch.setattr(analytics_routes.time, "monotonic", lambda: clock[0])

    await cached(days=30, db=None)
    clock[0] += APP_CACHE_TTL_SECONDS - 1
    await cached(days=30, db=None)
    clock[0] += 2
    await cached(days=30, db=None)

    assert calls == [30, 30]


@pytest.mark.asyncio
async def test_an_error_is_not_cached():
    report, calls = _counting_report(fail=True)
    cached = _cached_for_app(report)

    for _ in range(2):
        with pytest.raises(RuntimeError):
            await cached(days=30, db=None)

    assert calls == [30, 30]
    assert not _app_cache


@pytest.mark.asyncio
async def test_concurrent_misses_compute_once():
    report, calls = _counting_report(delay=0.02)
    cached = _cached_for_app(report)

    answers = await asyncio.gather(*(cached(days=30, db=None) for _ in range(5)))

    assert calls == [30]
    assert all(answer == answers[0] for answer in answers)
    assert not _app_pending, "no lock outlives the requests that used it"


@pytest.mark.asyncio
async def test_the_cache_is_bounded_and_drops_its_oldest_answer():
    report, calls = _counting_report()
    cached = _cached_for_app(report)

    for days in range(1, APP_CACHE_MAX_ENTRIES + 2):
        await cached(days=days, db=None)

    assert len(_app_cache) == APP_CACHE_MAX_ENTRIES
    await cached(days=1, db=None)
    assert calls.count(1) == 2, "the first window was evicted, so it is computed again"
    await cached(days=APP_CACHE_MAX_ENTRIES + 1, db=None)
    assert calls.count(APP_CACHE_MAX_ENTRIES + 1) == 1, "the newest window is still cached"


@pytest.mark.asyncio
async def test_custom_date_ranges_are_cached_distinctly():
    calls = []

    async def report(days=30, start_date=None, end_date=None, db=None):
        calls.append((days, start_date, end_date))
        return {"days": days, "start": start_date, "end": end_date}

    cached = _cached_for_app(report)

    # First call computes
    ans1 = await cached(days=30, start_date="2026-10-01", end_date="2026-10-15", db=None)
    # Second call hits cache
    ans2 = await cached(days=30, start_date="2026-10-01", end_date="2026-10-15", db=None)
    # Different range computes
    ans3 = await cached(days=30, start_date="2026-10-02", end_date="2026-10-15", db=None)

    assert len(calls) == 2
    assert ans1 == ans2
    assert ans3 != ans1
