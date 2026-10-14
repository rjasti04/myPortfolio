"""R90: a deploy made before the operator installs `hunter-worker.service` stays green.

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
