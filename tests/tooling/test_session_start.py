""".claude/hooks/session-start.sh gives a cloud session every dependency set.

From .claude/specs/2026-11-12-agent-config-modernization.md (R33). The real script
runs against a throwaway project with a stand-in `npm` that records how it was
called, so nothing is downloaded. It must never fail the session: a working tree the
agent can read is worth more than a refused launch.

The last test starts the real language server, where Quant's packages are installed.
"""

from __future__ import annotations

import json
import os
import shutil
import signal
import subprocess
import threading
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
HOOK = ROOT / ".claude/hooks/session-start.sh"
BASH = shutil.which("bash") or "/bin/bash"
SERVER = "apps/quant/node_modules/.bin/typescript-language-server"
QUANT_INSTALL = "--prefix apps/quant ci --no-audit --no-fund"


def executable(path: Path, text: str = "#!/bin/sh\n") -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    path.chmod(0o755)


@pytest.fixture
def project(tmp_path: Path) -> Path:
    """A project whose root packages and venv are installed and whose Quant is not."""
    root = tmp_path / "project"
    (root / "node_modules").mkdir(parents=True)
    executable(root / "server/.venv/bin/python")
    (root / "apps" / "quant").mkdir(parents=True)
    (root / "apps/quant/package-lock.json").write_text("{}\n", encoding="utf-8")
    executable(tmp_path / "bin/npm", f'#!/bin/sh\necho "$*" >> "{tmp_path}/npm.log"\n'
                                     f'[ -f "{tmp_path}/npm-fails" ] && exit 1\n'
                                     f'mkdir -p "$(dirname {SERVER})" && printf "#!/bin/sh\\n" > {SERVER}'
                                     f" && chmod +x {SERVER}\n")
    (tmp_path / "home").mkdir()
    return root


def start(project: Path, remote: bool = True) -> tuple[list[str], Path, str]:
    """(npm's command lines, the server's link, stderr) after one session start."""
    tmp = project.parent
    env = {"PATH": f"{tmp}/bin:/usr/bin:/bin", "HOME": str(tmp / "home"), "CLAUDE_PROJECT_DIR": str(project)}
    if remote:
        env["CLAUDE_CODE_REMOTE"] = "true"
    result = subprocess.run([BASH, str(HOOK)], env=env, capture_output=True, text=True)
    assert result.returncode == 0, "it must never fail the session"
    log = tmp / "npm.log"
    calls = log.read_text(encoding="utf-8").splitlines() if log.exists() else []
    return calls, tmp / "home/.local/bin/typescript-language-server", result.stderr


def test_missing_quant_packages_are_installed_and_the_server_linked(project):
    calls, link, _ = start(project)
    assert calls == [QUANT_INSTALL]
    assert link.is_symlink() and link.resolve() == (project / SERVER).resolve()
    assert os.access(link, os.X_OK)


def test_present_packages_are_not_installed_again(project):
    executable(project / SERVER)
    calls, link, _ = start(project)
    assert calls == [] and link.resolve() == (project / SERVER).resolve()


def test_packages_from_before_the_server_was_added_are_replaced(project):
    (project / "apps/quant/node_modules/react").mkdir(parents=True)
    assert start(project)[0] == [QUANT_INSTALL]


def test_a_failed_install_is_reported_and_links_nothing(project):
    (project.parent / "npm-fails").touch()
    calls, link, stderr = start(project)
    assert calls == [QUANT_INSTALL] and not link.is_symlink()
    assert "Quant's npm ci failed" in stderr


def test_each_app_is_installed_once(project):
    executable(project / SERVER)
    apps = [project / "apps" / name for name in ("portfolio", "hunter", "admin", "shelf")]
    for app in apps:
        app.mkdir(parents=True)
        (app / "package-lock.json").write_text("{}\n", encoding="utf-8")
    installs = [f"--prefix apps/{app.name} ci --no-audit --no-fund" for app in apps]
    assert start(project)[0] == installs
    for app in apps:
        (app / "node_modules").mkdir()
    assert start(project)[0] == installs, "the second start installs nothing"


def test_a_server_installed_by_hand_is_left_alone(project):
    link = project.parent / "home/.local/bin/typescript-language-server"
    executable(link, "#!/bin/sh\n# mine\n")
    start(project)
    assert not link.is_symlink() and "# mine" in link.read_text(encoding="utf-8")


def test_a_link_to_another_server_is_left_alone(project):
    """`npm install -g --prefix ~/.local` puts a link there too."""
    link = project.parent / "home/.local/bin/typescript-language-server"
    executable(project.parent / "home/.local/lib/server.js")
    link.parent.mkdir(parents=True)
    link.symlink_to("../lib/server.js")
    start(project)
    assert os.readlink(link) == "../lib/server.js"


def test_a_stale_link_is_renewed(project):
    link = project.parent / "home/.local/bin/typescript-language-server"
    link.parent.mkdir(parents=True)
    link.symlink_to(project / "gone")
    start(project)
    assert link.resolve() == (project / SERVER).resolve()


def test_a_local_shell_is_left_alone(project):
    calls, link, _ = start(project, remote=False)
    assert calls == [] and not link.is_symlink()


def published_errors(server: Path, rel: str, text: str) -> list[int]:
    """The error codes `server` first reports for one file of this repository, opened as
    `text` and never saved. Started at the repository root, as Claude Code starts it."""
    process = subprocess.Popen([str(server), "--stdio"], cwd=ROOT, stdin=subprocess.PIPE,
                               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, start_new_session=True)
    # The group: the server runs TypeScript in processes of its own.
    limit = threading.Timer(60, os.killpg, (process.pid, signal.SIGKILL))
    limit.start()

    def send(**message) -> None:
        body = json.dumps({"jsonrpc": "2.0", **message}).encode()
        process.stdin.write(b"Content-Length: %d\r\n\r\n" % len(body) + body)
        process.stdin.flush()

    def receive() -> dict:
        length = 0
        while line := process.stdout.readline().strip():
            name, _, value = line.partition(b":")
            if name.lower() == b"content-length":
                length = int(value)
        assert length, "the server stopped, or said nothing for a minute"
        return json.loads(process.stdout.read(length))

    try:
        # Without the option it may download type packages for plain JavaScript.
        send(id=1, method="initialize", params={
            "processId": os.getpid(), "rootUri": ROOT.as_uri(),
            "capabilities": {"textDocument": {"publishDiagnostics": {}}},
            "initializationOptions": {"disableAutomaticTypingAcquisition": True}})
        while True:
            message = receive()
            if message.get("id") == 1 and "method" not in message:
                assert "result" in message, message
                send(method="initialized", params={})
                send(method="textDocument/didOpen", params={"textDocument": {
                    "uri": (ROOT / rel).as_uri(), "languageId": "typescriptreact", "version": 1, "text": text}})
            elif "id" in message:
                send(id=message["id"], result=None)
            elif message["method"] == "textDocument/publishDiagnostics":
                if errors := [d["code"] for d in message["params"]["diagnostics"] if d["severity"] == 1]:
                    return errors
    finally:
        limit.cancel()
        # Before the server is reaped, so its number still names this group.
        os.killpg(process.pid, signal.SIGKILL)
        process.communicate()


@pytest.mark.skipif(not (ROOT / SERVER).exists(), reason="Quant's packages are not installed")
def test_the_linked_server_reports_a_type_error(tmp_path):
    """One error and no other: it found TypeScript, and Quant's own compiler options."""
    link = tmp_path / "typescript-language-server"
    link.symlink_to(ROOT / SERVER)
    text = (ROOT / "apps/quant/src/App.tsx").read_text(encoding="utf-8")
    assert published_errors(link, "apps/quant/src/App.tsx", f'{text}\nexport const wrong: number = "a";\n') == [2322]
