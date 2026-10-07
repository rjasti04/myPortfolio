"""The job browser without a browser: Chromium's environment and the leaks
a crash or a failed job could leave (review #14, #21)."""

import asyncio

import pytest

from server.hunter_worker import browser
from server.hunter_worker.config import WorkerConfig
from server.hunter_worker.runner import Runner


class StubChromium:
    def __init__(self):
        self.launched: dict = {}

    async def launch(self, **kwargs):
        self.launched = kwargs
        return StubBrowser()


class StubPlaywright:
    def __init__(self):
        self.chromium = StubChromium()
        self.stopped = 0

    async def stop(self):
        self.stopped += 1


class StubContext:
    def __init__(self, fail_on_route=False):
        self.fail_on_route = fail_on_route
        self.closed = 0

    def set_default_timeout(self, value):
        pass

    def set_default_navigation_timeout(self, value):
        pass

    async def route(self, pattern, handler):
        if self.fail_on_route:
            raise RuntimeError("route failed")

    async def new_page(self):
        return object()

    async def close(self):
        self.closed += 1


class StubBrowser:
    def __init__(self, context=None, close_error=None):
        self.context = context or StubContext()
        self.close_error = close_error
        self.closed = 0
        self.connected = True
        self.version = "141"

    async def new_context(self, **kwargs):
        return self.context

    def is_connected(self):
        return self.connected

    async def close(self):
        self.closed += 1
        if self.close_error:
            raise self.close_error


def test_chromium_gets_a_scrubbed_environment(monkeypatch):
    import playwright.async_api as async_api

    stub = StubPlaywright()

    class Starter:
        async def start(self):
            return stub

    monkeypatch.setattr(async_api, "async_playwright", lambda: Starter())
    for name, value in {
        "DATABASE_URL": "postgresql+asyncpg://hunter_worker:secret@db/app", "HUNTER_BROKER_SOCKET": "/run/x",
        "HUNTER_WORKER_ID": "w", "PATH": "/usr/bin", "HOME": "/var/lib/hunter-worker", "TZ": "UTC",
    }.items():
        monkeypatch.setenv(name, value)
    asyncio.run(browser.launch(executable="/opt/chrome"))
    env = stub.chromium.launched["env"]
    assert set(env) <= set(browser.CHROMIUM_ENV_KEYS)
    assert env["PATH"] == "/usr/bin" and env["HOME"] == "/var/lib/hunter-worker"
    assert "DATABASE_URL" not in env and not any(key.startswith("HUNTER_") for key in env)
    assert stub.chromium.launched["chromium_sandbox"] is True


def test_a_failed_new_job_closes_its_context():
    context = StubContext(fail_on_route=True)
    worker = browser.WorkerBrowser(StubPlaywright(), StubBrowser(context), sandbox=True)
    with pytest.raises(RuntimeError):
        asyncio.run(worker.new_job({"boards.greenhouse.io"}))
    assert context.closed == 1


def test_closing_a_crashed_browser_still_stops_the_driver():
    playwright = StubPlaywright()
    worker = browser.WorkerBrowser(playwright, StubBrowser(close_error=RuntimeError("gone")), sandbox=True)
    with pytest.raises(RuntimeError):
        asyncio.run(worker.close())
    assert playwright.stopped == 1


def test_a_crashed_browser_is_closed_before_it_is_replaced():
    crashed = StubBrowser(close_error=RuntimeError("target closed"))
    crashed.connected = False
    fresh = StubBrowser()
    launched = []

    async def factory():
        launched.append(1)
        return fresh

    async def scenario():
        runner = Runner(WorkerConfig(database_url="sqlite+aiosqlite://"), None, None, browser_factory=factory)
        runner._browser = crashed
        assert await runner.browser() is fresh
        assert await runner.browser() is fresh

    asyncio.run(scenario())
    assert crashed.closed == 1 and launched == [1]
