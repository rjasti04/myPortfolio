"""The Chromium infra spike (R47): `python -m server.hunter_worker.spike`.

Launches headless Chromium exactly the way the worker does
(`browser.launch`, sandbox on), serves a fixture form through the job's
request guard, fills and submits it, and prints one JSON line:
`{ok, chromium_version, sandbox, launch_ms, peak_rss_mb, steps[]}`. It lives in
the worker package because the deploy ships `server/` to the host, and this is
meant to run there, as the worker's user.

- `--unsandboxed` launches without Chromium's sandbox. Only for a root shell
  (tests, a container build); without it the spike exits 2 when the sandbox
  cannot start, which is the answer the operator needs.
- `--probe-egress` also tries TCP connections to the metadata service, the
  RFC 1918 ranges and an unused loopback port with a 2 s timeout, and fails
  (exit 3) if any connects - how an operator proves `IPAddressDeny` holds.

Standard library and `server.hunter_worker.browser` only (R48).
"""

import argparse
import asyncio
import json
import os
import socket
import sys
import time
from typing import Any, Optional

from server.hunter_worker import browser

FIXTURE_HOST = "spike.hunter.test"
FIXTURE_URL = f"https://{FIXTURE_HOST}/apply"
EGRESS_TARGETS = (
    ("169.254.169.254", 80),
    ("10.0.0.1", 80),
    ("192.168.0.1", 80),
    ("172.16.0.1", 80),
)
EGRESS_TIMEOUT_SECONDS = 2.0

EXIT_OK = 0
EXIT_FAILED = 1
EXIT_NO_SANDBOX = 2
EXIT_EGRESS_OPEN = 3

FORM_HTML = """<!doctype html><html><head><title>Apply</title></head><body>
<form method="post" action="/submit">
  <label>Name <input name="name" id="name" required></label>
  <label>Email <input name="email" id="email" type="email" required></label>
  <button id="submit" type="submit">Submit application</button>
</form>
<img src="http://169.254.169.254/latest/meta-data/" alt="">
<img src="https://evil.example/pixel.png" alt="">
</body></html>"""
CONFIRM_HTML = "<!doctype html><html><body><h1 id='done'>Thank you for applying</h1></body></html>"


def _children_rss_kib(root: int) -> int:
    """Resident memory of `root` and every descendant, from /proc (Linux)."""
    parents: dict[int, int] = {}
    rss: dict[int, int] = {}
    try:
        entries = os.listdir("/proc")
    except OSError:
        return 0
    for entry in entries:
        if not entry.isdigit():
            continue
        try:
            with open(f"/proc/{entry}/status", encoding="ascii", errors="replace") as handle:
                fields = dict(line.split(":", 1) for line in handle if ":" in line)
        except OSError:
            continue
        pid = int(entry)
        parents[pid] = int(fields.get("PPid", "0").strip() or 0)
        rss[pid] = int((fields.get("VmRSS", "0 kB").split() or ["0"])[0])
    total = 0
    for pid in rss:
        current, seen = pid, 0
        while current and seen < 64:
            if current == root:
                total += rss[pid]
                break
            current, seen = parents.get(current, 0), seen + 1
    return total


class RssSampler:
    def __init__(self, interval: float = 0.05):
        self.interval = interval
        self.peak_kib = 0
        self._task: Optional[asyncio.Task] = None

    async def _run(self) -> None:
        while True:
            self.peak_kib = max(self.peak_kib, _children_rss_kib(os.getpid()))
            await asyncio.sleep(self.interval)

    def start(self) -> None:
        self._task = asyncio.ensure_future(self._run())

    async def stop(self) -> None:
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
        self.peak_kib = max(self.peak_kib, _children_rss_kib(os.getpid()))


def probe_egress(timeout: float = EGRESS_TIMEOUT_SECONDS) -> dict[str, Any]:
    """Each target's result; `ok` only when none connected."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind(("127.0.0.1", 0))
        unused = probe.getsockname()[1]
    results = []
    for host, port in (*EGRESS_TARGETS, ("127.0.0.1", unused)):
        started = time.monotonic()
        try:
            with socket.create_connection((host, port), timeout=timeout):
                result = "connected"
        except socket.timeout:
            result = "timeout"
        except ConnectionRefusedError:
            result = "refused"
        except OSError as exc:
            result = type(exc).__name__ if exc.errno is None else f"errno_{exc.errno}"
        results.append({
            "target": f"{host}:{port}", "result": result, "ms": round((time.monotonic() - started) * 1000),
        })
    return {"ok": not any(item["result"] == "connected" for item in results), "targets": results}


def report(
    ok: bool, *, chromium_version: Optional[str] = None, sandbox: bool = True, launch_ms: Optional[int] = None,
    peak_rss_mb: Optional[float] = None, steps: Optional[list] = None, **extra: Any,
) -> dict[str, Any]:
    """The report line's shape, whatever happened."""
    return {
        "ok": bool(ok),
        "chromium_version": chromium_version,
        "sandbox": bool(sandbox),
        "launch_ms": launch_ms,
        "peak_rss_mb": peak_rss_mb,
        "steps": list(steps or []),
        **extra,
    }


async def _respond(route: Any, request: Any) -> bool:
    if request.url.startswith(FIXTURE_URL):
        await route.fulfill(status=200, content_type="text/html", body=FORM_HTML)
        return True
    if request.url.startswith(f"https://{FIXTURE_HOST}/submit"):
        await route.fulfill(status=200, content_type="text/html", body=CONFIRM_HTML)
        return True
    await route.fulfill(status=404, body="")
    return True


async def run(sandbox: bool = True, executable: Optional[str] = None) -> tuple[dict[str, Any], int]:
    steps: list[dict[str, Any]] = []
    sampler = RssSampler()
    sampler.start()
    started = time.monotonic()
    try:
        worker_browser = await browser.launch(sandbox=sandbox, executable=executable)
    except Exception as exc:  # noqa: BLE001 - the report says why, the exit code says what
        await sampler.stop()
        steps.append({"step": "launch", "ok": False, "error": type(exc).__name__})
        return report(False, sandbox=sandbox, steps=steps, error="launch_failed"), (
            EXIT_NO_SANDBOX if sandbox else EXIT_FAILED
        )
    launch_ms = round((time.monotonic() - started) * 1000)
    steps.append({"step": "launch", "ok": True, "ms": launch_ms})
    ok = True
    try:
        job = await worker_browser.new_job({FIXTURE_HOST}, responder=_respond)
        try:
            for name, action in (
                ("open_form", lambda: job.page.goto(FIXTURE_URL, wait_until="load")),
                ("fill", lambda: _fill(job.page)),
                ("submit", lambda: _submit(job.page)),
            ):
                step_started = time.monotonic()
                try:
                    await action()
                    steps.append({"step": name, "ok": True, "ms": round((time.monotonic() - step_started) * 1000)})
                except Exception as exc:  # noqa: BLE001 - recorded, and the run fails
                    ok = False
                    steps.append({"step": name, "ok": False, "error": type(exc).__name__})
                    break
            confirmed = ok and "Thank you" in (await job.page.text_content("#done") or "")
            steps.append({"step": "confirmation", "ok": bool(confirmed)})
            steps.append({"step": "guard", "ok": job.blocked >= 2, "blocked": job.blocked})
            ok = ok and bool(confirmed) and job.blocked >= 2
        finally:
            await job.close()
        version = worker_browser.version
    finally:
        await worker_browser.close()
        await sampler.stop()
    return report(
        ok, chromium_version=version, sandbox=sandbox, launch_ms=launch_ms,
        peak_rss_mb=round(sampler.peak_kib / 1024, 1), steps=steps,
    ), (EXIT_OK if ok else EXIT_FAILED)


async def _fill(page: Any) -> None:
    await page.fill("#name", "Spike Example")
    await page.fill("#email", "spike@example.com")


async def _submit(page: Any) -> None:
    async with page.expect_navigation(wait_until="load"):
        await page.click("#submit")


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m server.hunter_worker.spike", description=__doc__.splitlines()[0])
    parser.add_argument("--unsandboxed", action="store_true", help="launch without Chromium's sandbox (root only)")
    parser.add_argument("--probe-egress", action="store_true", help="also prove private and metadata egress fails")
    parser.add_argument("--executable", default=None, help="the Chromium binary (default: HUNTER_BROWSER_EXECUTABLE)")
    args = parser.parse_args(argv)
    executable = args.executable or os.environ.get("HUNTER_BROWSER_EXECUTABLE") or None
    result, code = asyncio.run(run(sandbox=not args.unsandboxed, executable=executable))
    if args.probe_egress:
        egress = probe_egress()
        result["egress"] = egress
        if not egress["ok"]:
            result["ok"] = False
            code = EXIT_EGRESS_OPEN
    sys.stdout.write(json.dumps(result, sort_keys=True) + "\n")
    return code


if __name__ == "__main__":
    sys.exit(main())
