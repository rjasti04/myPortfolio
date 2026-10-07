"""The job browser aborts and counts what the guard refuses (R65).

Runs unsandboxed: this environment is root, and Chromium cannot sandbox as
root. The sandboxed run is the operator's, on the host (the spike).
"""

import pytest

from server.hunter_worker import browser

pytestmark = pytest.mark.browser

FIXTURE = "https://fixture.hunter.test/form"
PAGE = """<!doctype html><html><body><p id="ok">fixture</p>
<img src="http://169.254.169.254/latest/meta-data/">
<img src="https://203.0.113.5/pixel.png">
<img src="https://evil.example/pixel.png">
</body></html>"""


async def _respond(route, request):
    await route.fulfill(status=200, content_type="text/html", body=PAGE)
    return True


@pytest.mark.asyncio
async def test_blocked_requests_are_aborted_and_counted():
    executable = browser.find_executable()
    if executable is None:
        pytest.skip("no Chromium executable (HUNTER_BROWSER_EXECUTABLE or /opt/pw-browsers/chromium)")
    try:
        worker_browser = await browser.launch(sandbox=False, executable=executable)
    except Exception as exc:  # noqa: BLE001 - the skip says why
        pytest.skip(f"Chromium cannot launch here: {type(exc).__name__}")
    try:
        job = await worker_browser.new_job({"fixture.hunter.test"}, responder=_respond)
        try:
            await job.page.goto(FIXTURE, wait_until="load")
            assert await job.page.text_content("#ok") == "fixture"
            assert job.blocked == 3
            assert set(job.blocked_urls) == {
                "http://169.254.169.254/latest/meta-data/", "https://203.0.113.5/pixel.png",
                "https://evil.example/pixel.png",
            }
            assert job.requests[0] == ("GET", "fixture.hunter.test", "/form")
        finally:
            await job.close()
    finally:
        await worker_browser.close()
