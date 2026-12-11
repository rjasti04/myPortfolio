"""The write credential: a short-lived, down-scoped GitHub App installation token.

Pushes, branch updates and merges cannot use `GITHUB_TOKEN`: GitHub starts no
workflow for an event that token raises. A fix pushed with it would never rerun
CI, and a merge made with it would never reach `deploy.yml`. An App token does
trigger them, and is minted per job, for this repository only, with only the
permissions that job needs. `workflows` is never among them, so GitHub itself
refuses any push that touches `.github/workflows/`.

The JWT is signed with `openssl`, which every hosted runner ships: the standard
library has no RSA, and the privileged jobs install nothing.

`AUTOPILOT_TOKEN`, a fine-grained PAT, is the documented fallback.
"""

from __future__ import annotations

import base64
import json
import os
import subprocess
import tempfile
import time
from collections.abc import Callable

from .github import GitHub, Transport

ALLOWED_PERMISSIONS = {"contents", "pull_requests", "issues"}
NEVER = {"workflows", "administration", "secrets", "actions", "environments", "organization_administration"}


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def app_jwt(app_id: str, private_key: str, now: int | None = None, *, openssl: str = "openssl") -> str:
    issued = int(now if now is not None else time.time()) - 60  # GitHub allows 60s of clock drift
    header = b64url(json.dumps({"alg": "RS256", "typ": "JWT"}, separators=(",", ":")).encode())
    payload = b64url(json.dumps({"iat": issued, "exp": issued + 600, "iss": str(app_id)}, separators=(",", ":")).encode())
    signing_input = f"{header}.{payload}".encode()
    fd, key_path = tempfile.mkstemp(prefix="autopilot-key-", suffix=".pem")
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(private_key if private_key.endswith("\n") else private_key + "\n")
        signature = subprocess.run([openssl, "dgst", "-sha256", "-sign", key_path], input=signing_input,
                                   capture_output=True, check=True).stdout
    finally:
        os.unlink(key_path)
    return f"{header}.{payload}.{b64url(signature)}"


def mask(value: str) -> None:
    if value and os.environ.get("GITHUB_ACTIONS") == "true":
        print(f"::add-mask::{value}", flush=True)


def installation_token(app_id: str, private_key: str, repo: str, permissions: dict[str, str], *,
                       api_url: str = "https://api.github.com", transport: Transport | None = None,
                       now: int | None = None) -> str:
    requested = set(permissions)
    if requested & NEVER or not requested <= ALLOWED_PERMISSIONS:
        raise ValueError(f"refusing to request permissions {sorted(requested - ALLOWED_PERMISSIONS)}")
    jwt = app_jwt(app_id, private_key, now)
    mask(jwt)
    app = GitHub(jwt, repo, api_url=api_url, transport=transport)
    installation = app.get(f"/repos/{repo}/installation")["id"]
    token = app.post(f"/app/installations/{installation}/access_tokens",
                     {"repositories": [repo.split("/", 1)[1]], "permissions": permissions})["token"]
    mask(token)
    return token


def write_token(repo: str, permissions: dict[str, str], *, env: dict | None = None,
                api_url: str = "https://api.github.com", transport: Transport | None = None) -> str | None:
    env = os.environ if env is None else env
    app_id = (env.get("AUTOPILOT_APP_ID") or "").strip()
    key = env.get("AUTOPILOT_APP_PRIVATE_KEY") or ""
    if app_id and key.strip():
        return installation_token(app_id, key, repo, permissions, api_url=api_url, transport=transport)
    pat = (env.get("AUTOPILOT_TOKEN") or "").strip()
    if pat:
        mask(pat)
        return pat
    return None


def writer_factory(repo: str, *, api_url: str = "https://api.github.com", env: dict | None = None,
                   transport: Transport | None = None) -> Callable[[dict[str, str]], GitHub | None]:
    """A function that returns a write-capable client for a permission set, or None."""

    def make(permissions: dict[str, str]) -> GitHub | None:
        token = write_token(repo, permissions, env=env, api_url=api_url, transport=transport)
        return GitHub(token, repo, api_url=api_url, transport=transport) if token else None

    return make
