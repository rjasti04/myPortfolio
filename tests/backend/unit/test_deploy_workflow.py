"""R90: a deploy made before the operator installs `hunter-worker.service` stays green.

`deploy.yml` restarts the worker only where its unit is installed (`systemctl list-unit-files`), after
the API whose broker it talks to, and then waits for it to stay active without ever failing the deploy.
CI's `workflow-lint` proves the YAML parses; nothing else would notice a restart that lost its guard.
"""

import re
from pathlib import Path

import yaml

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


def _deploy_job() -> dict:
    workflow = yaml.safe_load(DEPLOY.read_text(encoding="utf-8"))
    return workflow["jobs"]["deploy"]


def _step_by_name(name: str) -> dict:
    steps = _deploy_job()["steps"]
    return next(step for step in steps if step.get("name") == name)


def test_pip_step_and_job_timeouts():
    job = _deploy_job()
    install_step = _step_by_name("Install Dependencies and Run Migrations")
    rollback_step = _step_by_name("Roll Back Failed Deployment")

    assert install_step["timeout-minutes"] == 15
    assert rollback_step["timeout-minutes"] == 15

    total_step_minutes = sum(step.get("timeout-minutes", 0) for step in job["steps"])
    assert total_step_minutes == 62
    assert job["timeout-minutes"] == 65
    assert job["timeout-minutes"] >= total_step_minutes


def test_pip_install_enforces_hashes_and_binary_wheels():
    for step_name in ("Install Dependencies and Run Migrations", "Roll Back Failed Deployment"):
        script = _step_by_name(step_name)["run"]
        assert '"$APP_DIR/.venv/bin/pip" install' in script
        assert "--require-hashes" in script
        assert "--only-binary=:all:" in script
        assert '-r "$APP_DIR/server/requirements.txt"' in script


def test_install_step_uses_requirements_sha256_stamp():
    script = _step_by_name("Install Dependencies and Run Migrations")["run"]
    assert 'STAMP_FILE="$APP_DIR/.venv/.requirements.sha256"' in script
    assert 'REQ_HASH="$(sha256sum "$APP_DIR/server/requirements.txt"' in script
    assert '[ -f "$STAMP_FILE" ] && [ "$(cat "$STAMP_FILE")" = "$REQ_HASH" ]' in script

    clear_pos = script.index('rm -f "$STAMP_FILE"')
    pip_pos = script.index('"$APP_DIR/.venv/bin/pip" install')
    write_pos = script.index('printf \'%s\\n\' "$REQ_HASH" > "$STAMP_FILE"')
    alembic_pos = script.index('"$APP_DIR/.venv/bin/alembic" upgrade head')
    assert clear_pos < pip_pos < write_pos < alembic_pos


def test_remote_pip_install_has_bounded_timeout():
    for step_name in ("Install Dependencies and Run Migrations", "Roll Back Failed Deployment"):
        script = _step_by_name(step_name)["run"]
        assert 'timeout --kill-after=30 14m "$APP_DIR/.venv/bin/pip" install' in script


def test_rollback_cleans_orphan_pip_and_uses_stamp():
    script = _step_by_name("Roll Back Failed Deployment")["run"]
    kill_pos = script.index('pkill -f "$APP_DIR/.venv/bin/pip"')
    rsync_pos = script.index('rsync -a --delete "$SNAP/server/" "$APP_DIR/server/"')
    clear_pos = script.index('rm -f "$STAMP_FILE"')
    pip_pos = script.index('"$APP_DIR/.venv/bin/pip" install')
    write_pos = script.index('printf \'%s\\n\' "$REQ_HASH" > "$STAMP_FILE"')
    restart_pos = script.index("sudo systemctl restart fastapi.service")

    assert kill_pos < rsync_pos < clear_pos < pip_pos < write_pos < restart_pos
    assert 'pgrep -f "$APP_DIR/.venv/bin/pip"' in script
    assert 'pkill -9 -f "$APP_DIR/.venv/bin/pip"' in script
    assert '[ -f "$STAMP_FILE" ] && [ "$(cat "$STAMP_FILE")" = "$REQ_HASH" ]' in script
