"""Headless Chromium for the worker, with its sandbox and the request guard (R65).

`launch(sandbox=True)` passes Playwright's `chromium_sandbox=True`, because
Playwright's own default is off. Chromium cannot sandbox as root, so the
parameter exists for the tests and the spike's `--unsandboxed` flag, which
run as root in CI-like environments - and for nothing else: the runner and
`__main__` never pass it. Nothing in this package names the switch that
turns the sandbox off; that is Playwright's `chromium_sandbox` flag, set from `sandbox`.

Each job gets a fresh context - no stored state, no downloads, service
workers blocked, no permissions, certificate errors fatal, the default user
agent - and every request in it goes through `guard.allowed` with the
adapter's declared hosts. A refused request is aborted and counted, as is
any navigation past the 15th and every WebSocket. The page's request log
keeps the method, host and path of what was allowed (never a query string),
which is how an adapter tells "no submit request went out" from "it went out
and nothing confirmed it" (R67).
"""

import os
import re
from collections import deque
from typing import Any, Awaitable, Callable, Hashable, Iterable, Optional
from urllib.parse import urlsplit

from server.hunter_worker import guard

NAVIGATION_LIMIT = 15
ACTION_TIMEOUT_MS = 30_000
JOB_TIMEOUT_SECONDS = 240
WORKDAY_JOB_TIMEOUT_SECONDS = 600
# Beyond the shared-memory workaround: no WebRTC path that could reach past the egress policy (it would use
# UDP and name the host's addresses), and no background fetches (sync, field-trial and component updates,
# pings) that the route handler never sees.
# WebRTC's TCP/TURN path opens a connection the route handler never sees and the UDP policy below does not
# cover, so no page on a declared host gets a peer connection at all.
NO_WEBRTC = (
    "for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel']) {"
    " try { Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false }); }"
    " catch (error) { /* already locked */ } }"
)
CHROMIUM_ARGS = (
    "--disable-dev-shm-usage",
    "--force-webrtc-ip-handling-policy",
    "--webrtc-ip-handling-policy=disable_non_proxied_udp",
    "--disable-background-networking",
    "--disable-sync",
    "--no-pings",
)
REQUEST_LOG_LIMIT = 500
# Where an operator-installed Chromium is looked for when
# HUNTER_BROWSER_EXECUTABLE is unset (tests and the spike only; the worker
# passes its configured value, or None for Playwright's own browser).
CANDIDATE_EXECUTABLES = ("/opt/pw-browsers/chromium",)

# The only variables Chromium inherits. Playwright's default is the whole
# process environment, which here holds DATABASE_URL (with the worker role's
# password) and every HUNTER_* setting: a renderer exploit would read them.
CHROMIUM_ENV_KEYS = (
    "PATH", "HOME", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_RUNTIME_DIR", "LANG", "LC_ALL", "TZ", "TMPDIR",
    "PLAYWRIGHT_BROWSERS_PATH", "FONTCONFIG_PATH", "FONTCONFIG_FILE",
)


def chromium_env(environ: Optional[dict] = None) -> dict:
    """The scrubbed environment `launch` hands Chromium."""
    environ = os.environ if environ is None else environ
    return {key: environ[key] for key in CHROMIUM_ENV_KEYS if environ.get(key)}


# `responder(route, request) -> bool`: an allowed request it answers itself
# (fixtures served at the real hostnames, R66). False lets it through.
Responder = Callable[[Any, Any], Awaitable[bool]]
# (method, host, path) -> whether a request counts (see `BrowserJob.watch_requests`).
Matcher = Callable[[str, str, str], bool]


def find_executable(explicit: Optional[str] = None) -> Optional[str]:
    """`explicit`, else `HUNTER_BROWSER_EXECUTABLE`, else a known install, else
    None (Playwright's default browser)."""
    for candidate in (explicit, os.environ.get("HUNTER_BROWSER_EXECUTABLE"), *CANDIDATE_EXECUTABLES):
        if candidate and os.path.exists(candidate):
            return candidate
    return None


class BrowserJob:
    """One job's context and page, and what the guard saw."""

    def __init__(self, context: Any, hosts: Iterable[str], responder: Optional[Responder] = None):
        self.context = context
        self.page: Any = None
        self.hosts = frozenset(host.lower() for host in hosts)
        self.responder = responder
        self.blocked = 0
        self.blocked_urls: deque = deque(maxlen=50)
        self.navigations = 0
        # Set when a navigation was refused: the 15-navigation limit, or a redirect to an undeclared host.
        self.navigation_limit_hit = False
        # Bounded, for diagnostics and `submitted_to`. Evidence a decision rests on is
        # counted in `watch_requests`, which a flood of later requests cannot evict.
        self.requests: deque = deque(maxlen=REQUEST_LOG_LIMIT)
        self._watches: dict[Hashable, list] = {}
        self.frozen = False

    def freeze(self) -> None:
        """Let no further request out. Called before a run settles on "the page
        did not send it": a request the page was about to make must not leave
        while the user is being told to submit by hand."""
        self.frozen = True

    def watch_requests(self, key: Hashable, matcher: Matcher) -> int:
        """A count of the allowed requests `matcher(method, host, path)` accepts
        that went out since the first call for `key`. Monotonic: unlike the
        request log it is never evicted, so 'the submit request was sent' stays
        true however much the page does afterwards."""
        entry = self._watches.get(key)
        if entry is None:
            self._watches[key] = [matcher, 0]
            return 0
        return entry[1]

    def _block(self, url: str) -> None:
        self.blocked += 1
        self.blocked_urls.append(guard.loggable(url))

    async def _route(self, route: Any, request: Any) -> None:
        url = request.url
        if self.frozen or not guard.allowed(url, self.hosts, request.resource_type):
            self._block(url)
            await route.abort("blockedbyclient")
            return
        if request.is_navigation_request() and _is_main_frame(request):
            self.navigations += 1
            if self.navigations > NAVIGATION_LIMIT:
                self.navigation_limit_hit = True
                self._block(url)
                await route.abort("blockedbyclient")
                return
        parts = urlsplit(url)
        entry = (request.method, (parts.hostname or "").lower(), parts.path)
        self.requests.append(entry)
        for watch in self._watches.values():
            if watch[0](*entry):
                watch[1] += 1
        if self.responder is not None and await self.responder(route, request):
            return
        await route.continue_()

    async def on_request(self, request: Any) -> None:
        """The context's `request` event, which - unlike the route handler - also fires for each hop
        of a redirect. Playwright's route handler sees only the first URL of a redirect chain, so a
        3xx from a declared host to anywhere else reaches Chromium unchecked. A hop that fails the
        guard ends the job's browsing: egress is frozen, the page is closed and the run ends as a
        refused navigation. (The unit's `IPAddressDeny` still holds the private ranges, and the
        adapters type only while the main frame is on a declared host.)

        This DETECTS; it does not prevent. The event fires as Chromium sends the request, so the first
        off-host hop can leave (an open redirect on a declared host, reached by script on a declared
        host, can carry data out in its query). Stopping that needs the allowlist enforced below the
        browser - an egress proxy that only names the declared hosts (docs/SECURITY.md, known limits)."""
        if getattr(request, "redirected_from", None) is None:
            return
        if guard.allowed(request.url, self.hosts, request.resource_type):
            return
        self._block(request.url)
        self.navigation_limit_hit = True
        self.freeze()
        page = self.page
        if page is not None:
            try:
                await page.close()
            except Exception:  # noqa: BLE001 - already gone is as closed as it gets
                pass

    async def _websocket(self, ws: Any) -> None:
        # No vendor form needs one; refusing them all keeps the guard simple.
        self._block(getattr(ws, "url", ""))
        await ws.close()

    def submitted_to(self, host: str, path_prefix: str = "/", method: str = "POST") -> bool:
        """Whether an allowed request matching these went out."""
        return any(
            m == method and h == host and p.startswith(path_prefix) for m, h, p in list(self.requests)
        )

    async def close(self) -> None:
        try:
            await self.context.close()
        except Exception:  # noqa: BLE001 - a crashed browser has nothing left to close
            pass


def _is_main_frame(request: Any) -> bool:
    try:
        return request.frame.parent_frame is None
    except Exception:  # noqa: BLE001 - a service-worker request has no frame
        return False


class WorkerBrowser:
    def __init__(self, playwright: Any, browser: Any, sandbox: bool):
        self._playwright = playwright
        self._browser = browser
        self.sandbox = sandbox

    @property
    def version(self) -> str:
        return self._browser.version

    def is_connected(self) -> bool:
        return self._browser.is_connected()

    async def new_job(self, hosts: Iterable[str], responder: Optional[Responder] = None) -> BrowserJob:
        hosts = frozenset(hosts)
        if not hosts or any(not isinstance(host, str) or not host.strip("*.") for host in hosts):
            # No allowlist is not "allow nothing yet": a job never starts without its hosts (W6).
            raise ValueError("a browser job needs its allowed hosts")
        context = await self._browser.new_context(
            accept_downloads=False,
            service_workers="block",
            permissions=[],
            ignore_https_errors=False,
            java_script_enabled=True,
            bypass_csp=False,
        )
        job = BrowserJob(context, hosts, responder)
        try:
            context.set_default_timeout(ACTION_TIMEOUT_MS)
            context.set_default_navigation_timeout(ACTION_TIMEOUT_MS)
            context.on("request", job.on_request)
            await context.add_init_script(NO_WEBRTC)
            await context.route("**/*", job._route)
            route_web_socket = getattr(context, "route_web_socket", None)
            if route_web_socket is not None:
                await route_web_socket(re.compile(".*"), job._websocket)
            job.page = await context.new_page()
        except BaseException:
            # A half-built context must not outlive the job that never started.
            await job.close()
            raise
        return job

    async def close(self) -> None:
        try:
            await self._browser.close()
        finally:
            await self._playwright.stop()


async def launch(sandbox: bool = True, executable: Optional[str] = None) -> WorkerBrowser:
    """Headless Chromium, sandboxed unless a test or the spike says otherwise."""
    from playwright.async_api import async_playwright

    playwright = await async_playwright().start()
    try:
        browser = await playwright.chromium.launch(
            headless=True,
            chromium_sandbox=bool(sandbox),
            executable_path=executable,
            args=list(CHROMIUM_ARGS),
            env=chromium_env(),
        )
    except BaseException:
        await playwright.stop()
        raise
    return WorkerBrowser(playwright, browser, bool(sandbox))
