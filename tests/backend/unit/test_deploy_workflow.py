"""R90: deploy.yml restarts the worker safely, and its pip installs cannot outlast their steps.

`deploy.yml` restarts the worker only where its unit is installed (`systemctl list-unit-files`), after
the API whose broker it talks to, and then waits for it to stay active without ever failing the deploy.
CI's `workflow-lint` proves the YAML parses; nothing else would notice a restart that lost its guard.
"""

import re
from pathlib import Path

DEPLOY = Path(__file__).resolve().parents[3] / ".github" / "workflows" / "deploy.yml"
GUARD = re.compile(r"""if \[ -n "\$\(systemctl list-unit-files hunter-worker\.service --no-legend 2>/dev/null\)" \]; then""")
RESTART = "systemctl restart hunter-worker.service"


def _lines() -> list[str]:
    return DEPLOY.read_text(encoding="utf-8").splitlines()


def _guarded(lines: list[str], index: int) -> bool:
    """Whether the line sits inside an `if ... list-unit-files hunter-worker.service ... fi` block."""
    depth = 0
    for line in reversed(lines[:index]):
        text = line.strip()
        if text == "fi":
            depth += 1
        elif text.startswith("if ") or text.startswith("elif "):
            if depth == 0:
                return bool(GUARD.search(line))
            depth -= 1
    return False


def test_every_worker_restart_is_inside_the_installed_unit_guard():
    lines = _lines()
    restarts = [i for i, line in enumerate(lines) if RESTART in line and not line.strip().startswith("#")]
    assert len(restarts) >= 2, "the deploy and the rollback both restart the worker"
    for index in restarts:
        assert _guarded(lines, index), f"deploy.yml:{index + 1} restarts the worker without the unit-installed guard"


def test_the_worker_is_restarted_after_the_api_it_talks_to():
    text = DEPLOY.read_text(encoding="utf-8")
    for match in re.finditer(re.escape(RESTART), text):
        assert "systemctl restart fastapi.service" in text[: match.start()]


def test_the_health_loop_waits_for_the_worker_but_never_fails_the_deploy():
    lines = _lines()
    start = next(i for i, line in enumerate(lines) if "systemctl is-active --quiet hunter-worker.service" in line)
    block = "\n".join(lines[start - 4: start + 24])
    assert "seq 1 15" in block, "a bounded wait"
    assert GUARD.search("\n".join(lines[max(0, start - 8): start])), "only where the unit is installed"
    assert "::warning::hunter-worker.service is not staying active" in block
    assert "journalctl -u hunter-worker.service -n 40" in block
    # The worker is optional: a warning, never an `exit` inside its block.
    assert "exit 1" not in block
    # Never installs the unit, the drop-in or the worker's env file for the operator.
    text = "\n".join(lines)
    for forbidden in ("/etc/systemd/system/hunter-worker", "worker.env", "hunter-worker.service.d"):
        assert forbidden not in text, forbidden


def _pip_installs(lines: list[str]) -> list[tuple[int, str]]:
    """Each `pip install` in deploy.yml, with its continuation lines joined into one command."""
    found = []
    for i, line in enumerate(lines):
        if "/bin/pip\" install" in line and not line.strip().startswith("#"):
            command, j = line, i
            while command.rstrip().endswith("\\"):
                j += 1
                command = command.rstrip()[:-1] + " " + lines[j].strip()
            found.append((i, command))
    return found


def _step_timeout_seconds(lines: list[str], index: int) -> int:
    """The `timeout-minutes` of the step that contains line `index`, in seconds."""
    for line in reversed(lines[:index]):
        match = re.match(r"\s+timeout-minutes: (\d+)\s*$", line)
        if match:
            return int(match.group(1)) * 60
    raise AssertionError(f"deploy.yml:{index + 1} is not inside a step with timeout-minutes")


def test_every_pip_install_is_hash_checked_wheel_only_and_killed_before_its_step():
    lines = _lines()
    installs = _pip_installs(lines)
    assert len(installs) >= 2, "the deploy and the rollback both install the lock"
    for index, command in installs:
        where = f"deploy.yml:{index + 1}"
        assert "--require-hashes" in command, where
        # A source build (NumPy, DuckDB) outlasted the 8-minute step; every pin has a wheel.
        assert "--only-binary=:all:" in command, where
        # The step timeout kills only the SSH client, so the host must kill pip first.
        match = re.search(r"timeout --kill-after=(\d+)s (\d+)s ", command)
        assert match, f"{where} runs pip without a host-side timeout"
        assert int(match.group(1)) + int(match.group(2)) < _step_timeout_seconds(lines, index), where


def test_the_rollback_restarts_the_api_even_when_its_reinstall_fails():
    lines = _lines()
    start = next(i for i, line in enumerate(lines) if "name: Roll Back Failed Deployment" in line)
    end = next(i for i, line in enumerate(lines) if "name: Confirm Rollback Restored Service" in line)
    block = "\n".join(lines[start:end])
    assert re.search(r'pkill -f "\$APP_DIR/\.venv/bin/pip install"', block), "an orphaned deploy pip is stopped"
    assert re.search(r"if ! timeout [^\n]*/bin/pip\" install", block), "a failed reinstall must not abort under set -e"
    assert "::warning::pip install of the restored lock failed" in block
    assert block.index("::warning::pip install") < block.index("systemctl restart fastapi.service")
