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

    def on(self, event, handler):
        pass

    async def add_init_script(self, script):
        self.init_scripts = [*getattr(self, "init_scripts", []), script]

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


def test_chromium_is_launched_without_a_path_around_the_egress_policy():
    args = set(browser.CHROMIUM_ARGS)
    # WebRTC would open UDP the route handler never sees and name the host's addresses.
    assert {"--force-webrtc-ip-handling-policy", "--webrtc-ip-handling-policy=disable_non_proxied_udp"} <= args
    assert {"--disable-background-networking", "--disable-sync", "--no-pings"} <= args
    assert not any("sandbox" in arg for arg in args)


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


# --- the evidence a decision rests on (review round 2) -------------------------------------------


class StubRoute:
    def __init__(self):
        self.verdict = None

    async def abort(self, reason):
        self.verdict = ("abort", reason)

    async def continue_(self):
        self.verdict = ("continue", None)


class StubRequest:
    def __init__(self, url, method="GET", *, navigation=False):
        self.url, self.method, self.resource_type = url, method, "document" if navigation else "fetch"
        self.navigation = navigation
        self.frame = type("Frame", (), {"parent_frame": None})()

    def is_navigation_request(self):
        return self.navigation


def _job(hosts=("form.example",)):
    return browser.BrowserJob(StubContext(), hosts)


@pytest.mark.asyncio
async def test_watched_requests_are_counted_for_good_while_the_log_is_bounded():
    job = _job()
    is_submit = lambda method, host, path: method == "POST" and path == "/apply"  # noqa: E731
    assert job.watch_requests("submit", is_submit) == 0
    await job._route(StubRoute(), StubRequest("https://form.example/apply", "POST"))
    for n in range(browser.REQUEST_LOG_LIMIT + 100):
        await job._route(StubRoute(), StubRequest(f"https://form.example/poll?n={n}"))
    assert len(job.requests) == browser.REQUEST_LOG_LIMIT
    assert not job.submitted_to("form.example", "/apply")  # evicted from the log...
    assert job.watch_requests("submit", is_submit) == 1  # ...but still counted


@pytest.mark.asyncio
async def test_a_frozen_job_lets_nothing_further_out_and_counts_nothing():
    job = _job()
    is_post = lambda method, host, path: method == "POST"  # noqa: E731
    job.watch_requests("post", is_post)
    job.freeze()
    route = StubRoute()
    await job._route(route, StubRequest("https://form.example/apply", "POST"))
    assert route.verdict == ("abort", "blockedbyclient")
    assert job.blocked == 1 and job.watch_requests("post", is_post) == 0 and len(job.requests) == 0


def test_not_submitted_becomes_uncertain_when_a_request_slipped_out_before_the_freeze():
    from types import SimpleNamespace

    from server.hunter_worker.adapters.base import Manual, Uncertain
    from server.hunter_worker.adapters.form import FormAdapter

    frozen = []
    ctx = SimpleNamespace(browser_job=SimpleNamespace(freeze=lambda: frozen.append(True)))
    assert FormAdapter._refused(ctx, lambda: False, "form_validation") == Manual("form_validation")
    assert frozen == [True]
    # Read again after the freeze, the log shows the submit went out.
    assert FormAdapter._refused(ctx, lambda: True, "form_validation") == Uncertain()
    # No log to read: never tell the user it was not sent.
    assert FormAdapter._refused(ctx, lambda: None, "captcha_present") == Uncertain()


@pytest.mark.asyncio
async def test_the_sixteenth_main_frame_navigation_is_aborted_and_flagged():
    job = _job()
    for n in range(browser.NAVIGATION_LIMIT):
        route = StubRoute()
        await job._route(route, StubRequest(f"https://form.example/step{n}", navigation=True))
        assert route.verdict == ("continue", None)
    assert not job.navigation_limit_hit
    route = StubRoute()
    await job._route(route, StubRequest("https://form.example/one-too-many", navigation=True))
    assert route.verdict == ("abort", "blockedbyclient")
    assert job.navigation_limit_hit and job.blocked == 1
    # Sub-resource requests are not navigations and are not counted against the cap.
    route = StubRoute()
    await job._route(route, StubRequest("https://form.example/api"))
    assert route.verdict == ("continue", None)


def test_a_label_over_the_cap_can_never_equal_a_reviewed_consent_text():
    from server.hunter_worker.adapters import form

    text = "I agree " + "to the terms " * 200
    cut = form.clean_label(text)
    assert len(cut) <= form.LABEL_LIMIT and cut.endswith("…")
    assert cut != text[: form.LABEL_LIMIT]
    short = "I agree to the terms *"
    assert form.clean_label(short) == "I agree to the terms"
    assert form.clean_label("x" * form.LABEL_LIMIT) == "x" * form.LABEL_LIMIT


def test_every_job_context_loses_webrtc_before_any_page_script_runs():
    context = StubContext()
    worker = browser.WorkerBrowser(StubPlaywright(), StubBrowser(context), sandbox=True)
    asyncio.run(worker.new_job({"boards.greenhouse.io"}))
    assert context.init_scripts == [browser.NO_WEBRTC]
    assert "RTCPeerConnection" in browser.NO_WEBRTC and "webkitRTCPeerConnection" in browser.NO_WEBRTC
