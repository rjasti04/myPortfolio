"""The Chromium spike's report and exit codes (R47)."""

import asyncio
import json

import pytest

from server.hunter_worker import browser, spike

KEYS = {"ok", "chromium_version", "sandbox", "launch_ms", "peak_rss_mb", "steps"}


def test_report_shape():
    assert set(spike.report(False)) == KEYS
    assert spike.report(True, steps=[{"step": "launch"}])["steps"] == [{"step": "launch"}]


def test_egress_probe_shape(monkeypatch):
    monkeypatch.setattr(spike, "EGRESS_TARGETS", ())
    result = spike.probe_egress(timeout=0.5)
    assert result["ok"] is True and result["targets"][0]["result"] == "refused"


@pytest.mark.parametrize("outcome,flags,expected", [
    ((spike.report(True), spike.EXIT_OK), [], 0),
    ((spike.report(False, error="launch_failed"), spike.EXIT_NO_SANDBOX), [], 2),
    ((spike.report(True), spike.EXIT_OK), ["--probe-egress"], 3),
])
def test_exit_codes(monkeypatch, capsys, outcome, flags, expected):
    async def fake_run(sandbox=True, executable=None):
        return dict(outcome[0]), outcome[1]

    monkeypatch.setattr(spike, "run", fake_run)
    monkeypatch.setattr(spike, "probe_egress", lambda: {"ok": False, "targets": [{"result": "connected"}]})
    assert spike.main(flags) == expected
    line = json.loads(capsys.readouterr().out.strip())
    assert KEYS <= set(line)


@pytest.mark.browser
def test_the_spike_runs_unsandboxed_here():
    executable = browser.find_executable()
    if executable is None:
        pytest.skip("no Chromium executable (HUNTER_BROWSER_EXECUTABLE or /opt/pw-browsers/chromium)")
    result, code = asyncio.run(spike.run(sandbox=False, executable=executable))
    if result.get("error") == "launch_failed":
        pytest.skip("Chromium cannot launch here")
    assert code == spike.EXIT_OK, result
    assert result["chromium_version"] and result["sandbox"] is False
    assert {step["step"] for step in result["steps"]} >= {"launch", "open_form", "fill", "submit", "guard"}
