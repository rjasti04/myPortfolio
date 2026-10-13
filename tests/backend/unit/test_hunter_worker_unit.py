"""The worker's systemd unit holds R49's controls."""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
UNIT = ROOT / "server" / "hunter_worker" / "deploy" / "hunter-worker.service"
PACKAGE = ROOT / "server" / "hunter_worker"
DENIED = (
    "169.254.0.0/16", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10", "127.0.0.0/8",
    "0.0.0.0/8", "fe80::/10", "fc00::/7", "::1/128",
)


def _directives() -> dict[str, list[str]]:
    found: dict[str, list[str]] = {}
    for line in UNIT.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith(("#", ";", "[")) or "=" not in line:
            continue
        key, value = line.split("=", 1)
        found.setdefault(key.strip(), []).append(value.strip())
    return found


def test_service_directives():
    unit = _directives()
    expected = {
        "User": "hunter-worker", "NoNewPrivileges": "yes", "PrivateTmp": "yes", "ProtectSystem": "strict",
        "ProtectHome": "tmpfs", "LimitCORE": "0", "MemoryMax": "1G", "TasksMax": "512",
        "Restart": "on-failure",
    }
    for key, value in expected.items():
        assert unit.get(key) == [value], key
    assert unit["EnvironmentFile"] and all(".env" not in path.rsplit("/", 1)[-1] or "worker" in path
                                           for path in unit["EnvironmentFile"])
    assert all(path.rstrip("/").split("/")[-1] != ".env" for path in unit["EnvironmentFile"])
    assert unit.get("SupplementaryGroups")
    # The API's .env must be out of the worker's reach (review finding): the home is
    # hidden and only the code and the virtualenv come back, read-only.
    binds = " ".join(unit.get("BindReadOnlyPaths", [])).split()
    assert any(path.endswith("/server") for path in binds) and any(path.endswith("/.venv") for path in binds)
    assert not any(path.rstrip("/").endswith("/fastapi") or path.rstrip("/") == "__APP_DIR__" for path in binds)
    assert any(path.endswith("/server/.env") for path in unit.get("InaccessiblePaths", [])[0].split())
    assert int(unit["TimeoutStopSec"][0]) <= 150


def test_egress_is_denied_and_never_allowed_in_the_unit():
    unit = _directives()
    denied = " ".join(unit.get("IPAddressDeny", [])).split()
    assert set(DENIED) <= set(denied)
    assert "IPAddressAllow" not in unit


def test_chromium_keeps_its_sandbox():
    unit = _directives()
    assert "RestrictNamespaces" not in unit
    for path in PACKAGE.rglob("*"):
        if path.suffix == ".py":
            assert "--no-sandbox" not in path.read_text(encoding="utf-8"), path
        elif path.is_file() and (path.suffix in (".service", ".conf") or path.name.endswith("Containerfile")):
            # Deploy files may explain the flag in a comment; no directive may pass it.
            directives = [line for line in path.read_text(encoding="utf-8").splitlines()
                          if not line.lstrip().startswith("#")]
            assert not any("--no-sandbox" in line for line in directives), path


def test_the_container_image_cannot_carry_the_api_env_file():
    """The podman fallback copies server/; the systemd unit hides server/.env, the image must not have it."""
    from pathlib import Path

    root = Path(__file__).resolve().parents[3]
    ignore = (root / ".containerignore").read_text(encoding="utf-8").splitlines()
    # `.env*` rather than `.env` and `.env.*`: an editor backup (`.env~`) or a suffix (`.env-prod`) is as secret.
    for pattern in ("**/.env*", "**/id_rsa*", "**/id_ed25519*", "**/.venv", "**/*.pem", "**/*.key", "**/*.p12"):
        assert pattern in ignore, pattern
    assert (root / ".dockerignore").read_text(encoding="utf-8") == (root / ".containerignore").read_text(encoding="utf-8")
    containerfile = (root / "server/hunter_worker/deploy/hunter-worker.Containerfile").read_text(encoding="utf-8")
    # The build fails if one got in anyway, with the same names the ignore file keeps out.
    assert "find /app" in containerfile
    for name in ("'.env*'", "'id_rsa*'", "'id_ed25519*'", "'*.p12'"):
        assert f"-name {name}" in containerfile, name
