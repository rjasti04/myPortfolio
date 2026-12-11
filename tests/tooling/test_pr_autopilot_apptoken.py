"""The write credential (scripts/pr_autopilot/apptoken.py).

The App JWT is signed with openssl and checked here with openssl's own verify,
the installation token is requested for this repository only with an
allowlisted permission set, and the fallback order is App, then PAT, then
nothing. Spec R14.
"""

from __future__ import annotations

import base64
import json
import subprocess

import pytest
from autopilot_support import REPO
from pr_autopilot import apptoken
from pr_autopilot.apptoken import app_jwt, installation_token, write_token


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


@pytest.fixture(scope="module")
def keypair(tmp_path_factory):
    folder = tmp_path_factory.mktemp("app")
    private = folder / "app-private.txt"
    public = folder / "app-public.txt"
    subprocess.run(["openssl", "genrsa", "-out", str(private), "2048"], check=True, capture_output=True)
    subprocess.run(["openssl", "rsa", "-in", str(private), "-pubout", "-out", str(public)], check=True, capture_output=True)
    return private.read_text(), public


def test_app_jwt_is_rs256_and_verifies(keypair, tmp_path):
    private, public = keypair
    token = app_jwt("12345", private, now=1_800_000_000)
    header, payload, signature = token.split(".")
    assert json.loads(_unb64(header)) == {"alg": "RS256", "typ": "JWT"}
    claims = json.loads(_unb64(payload))
    assert claims == {"iat": 1_799_999_940, "exp": 1_800_000_540, "iss": "12345"}
    sig = tmp_path / "sig.bin"
    sig.write_bytes(_unb64(signature))
    verify = subprocess.run(["openssl", "dgst", "-sha256", "-verify", str(public), "-signature", str(sig)],
                            input=f"{header}.{payload}".encode(), capture_output=True)
    assert verify.returncode == 0, verify.stderr


def test_the_key_file_does_not_outlive_signing(keypair, tmp_path, monkeypatch):
    monkeypatch.setattr(apptoken.tempfile, "tempdir", str(tmp_path))
    app_jwt("1", keypair[0])
    assert list(tmp_path.iterdir()) == []


def test_installation_token_is_scoped_to_this_repository(keypair):
    calls = []

    def transport(method, url, headers, body, timeout=60):
        calls.append((method, url, headers.get("Authorization", ""), json.loads(body) if body else None))
        if url.endswith(f"/repos/{REPO}/installation"):
            return 200, {}, b'{"id": 77}'
        if url.endswith("/app/installations/77/access_tokens"):
            return 201, {}, b'{"token": "ghs_installation"}'
        return 404, {}, b'{"message": "no"}'

    token = installation_token("12345", keypair[0], REPO, {"contents": "write"}, transport=transport)
    assert token == "ghs_installation"
    method, _url, auth, body = calls[-1]
    assert method == "POST" and auth.count(".") == 2  # authenticated as the App, by its JWT
    assert body == {"repositories": ["site"], "permissions": {"contents": "write"}}


@pytest.mark.parametrize("permissions", [{"workflows": "write"}, {"actions": "write"}, {"administration": "write"},
                                         {"contents": "write", "secrets": "read"}])
def test_dangerous_permissions_are_never_requested(keypair, permissions):
    def transport(*_args, **_kw):
        raise AssertionError("no request may be made")

    with pytest.raises(ValueError):
        installation_token("12345", keypair[0], REPO, permissions, transport=transport)


def test_write_token_prefers_the_app_then_the_pat(monkeypatch):
    monkeypatch.setattr(apptoken, "installation_token", lambda *a, **k: "from-app")
    both = {"AUTOPILOT_APP_ID": "1", "AUTOPILOT_APP_PRIVATE_KEY": "key", "AUTOPILOT_TOKEN": "pat"}
    assert write_token(REPO, {"contents": "write"}, env=both) == "from-app"
    assert write_token(REPO, {"contents": "write"}, env={"AUTOPILOT_TOKEN": "pat"}) == "pat"
    assert write_token(REPO, {"contents": "write"}, env={"AUTOPILOT_APP_ID": "1", "AUTOPILOT_TOKEN": "pat"}) == "pat"
    assert write_token(REPO, {"contents": "write"}, env={}) is None


def test_tokens_are_masked_only_in_actions(monkeypatch, capsys):
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    apptoken.mask("s3cret")
    assert capsys.readouterr().out == "::add-mask::s3cret\n"
    monkeypatch.delenv("GITHUB_ACTIONS")
    apptoken.mask("s3cret")
    assert capsys.readouterr().out == ""
