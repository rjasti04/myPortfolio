"""R19: KMS envelope sealing, bound to the row it belongs to."""

import uuid

import pytest
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from server.services.hunter import vault_crypto
from server.services.hunter.vault_crypto import (
    ALG_KMS,
    KmsSealer,
    LocalTestSealer,
    SealError,
    SealerUnavailable,
    build_context,
)

USER, OTHER_USER = uuid.uuid4(), uuid.uuid4()
ACCOUNT, OTHER_ACCOUNT = uuid.uuid4(), uuid.uuid4()
SECRET = uuid.uuid4()


def _context(**overrides):
    values = {
        "purpose": "portal", "user_id": USER, "owner_id": ACCOUNT, "secret_id": SECRET, "version": 1,
        "tenant": "acme.wd5.myworkdayjobs.com",
    }
    values.update(overrides)
    return build_context(**values)


def test_context_carries_exactly_the_spec_keys():
    context = _context()
    assert set(context) == {"app", "purpose", "user_id", "owner_id", "secret_id", "version", "tenant_hash"}
    assert all(isinstance(value, str) for value in context.values())
    assert context["tenant_hash"] != "acme.wd5.myworkdayjobs.com"


def test_unknown_purpose_is_refused():
    with pytest.raises(ValueError):
        _context(purpose="everything")


@pytest.mark.asyncio
async def test_seal_and_open_round_trip():
    sealer = LocalTestSealer()
    blob = await sealer.seal(b"hunter2-portal", _context())
    assert b"hunter2-portal" not in blob.ciphertext
    assert blob.enc_context == _context()
    assert await sealer.open(blob, _context()) == b"hunter2-portal"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "moved",
    [
        {"user_id": OTHER_USER},
        {"owner_id": OTHER_ACCOUNT},
        {"version": 2},
        {"tenant": "other.wd1.myworkdayjobs.com"},
        {"secret_id": uuid.uuid4()},
    ],
    ids=["another-user", "another-account", "another-version", "another-tenant", "another-secret"],
)
async def test_a_row_moved_elsewhere_fails_to_open(moved):
    sealer = LocalTestSealer()
    blob = await sealer.seal(b"secret", _context())
    target = _context(**moved)
    # As copied: the stored context no longer matches the row's own.
    with pytest.raises(SealError):
        await sealer.open(blob, target)
    # And with the stored copy rewritten to match the new row: the context is
    # also the AES-GCM associated data, so authentication still fails.
    forged = vault_crypto.SealedBlob(**{**blob.__dict__, "enc_context": target})
    with pytest.raises(SealError):
        await sealer.open(forged, target)


@pytest.mark.asyncio
async def test_tampered_ciphertext_fails():
    sealer = LocalTestSealer()
    blob = await sealer.seal(b"secret", _context())
    flipped = bytes([blob.ciphertext[0] ^ 1]) + blob.ciphertext[1:]
    with pytest.raises(SealError):
        await sealer.open(vault_crypto.SealedBlob(**{**blob.__dict__, "ciphertext": flipped}), _context())


def test_local_sealer_refuses_to_load_outside_testing(monkeypatch):
    monkeypatch.setenv("TESTING", "false")
    with pytest.raises(RuntimeError):
        LocalTestSealer()


def test_no_key_and_no_testing_means_unavailable(monkeypatch):
    monkeypatch.setenv("TESTING", "false")
    monkeypatch.setattr(vault_crypto, "_sealer", None)
    from server.config import settings

    for name in ("HUNTER_PORTAL_KMS_KEY_ID", "HUNTER_MAIL_KMS_KEY_ID", "HUNTER_ANSWERS_KMS_KEY_ID", "HUNTER_MODEL_KMS_KEY_ID"):
        monkeypatch.setattr(settings, name, "")
    with pytest.raises(SealerUnavailable):
        vault_crypto.get_sealer()


class FakeKms:
    """Wraps data keys under one master key, enforcing the encryption context
    the way KMS does: a different context will not unwrap."""

    def __init__(self):
        self.master = AESGCM.generate_key(bit_length=256)
        self.calls = []

    def generate_data_key(self, KeyId, KeySpec, EncryptionContext):
        self.calls.append(("generate_data_key", KeyId, dict(EncryptionContext)))
        key = AESGCM.generate_key(bit_length=256)
        aad = vault_crypto._aad(EncryptionContext)
        nonce = b"\x00" * 12
        return {
            "Plaintext": key,
            "CiphertextBlob": nonce + AESGCM(self.master).encrypt(nonce, key, aad),
            "KeyId": f"arn:aws:kms:us-east-1:111122223333:key/{KeyId}",
        }

    def decrypt(self, CiphertextBlob, EncryptionContext, KeyId):
        self.calls.append(("decrypt", KeyId, dict(EncryptionContext)))
        aad = vault_crypto._aad(EncryptionContext)
        try:
            key = AESGCM(self.master).decrypt(CiphertextBlob[:12], CiphertextBlob[12:], aad)
        except Exception as exc:
            raise RuntimeError("InvalidCiphertextException") from exc
        return {"Plaintext": key}


@pytest.mark.asyncio
async def test_kms_sealer_passes_the_context_to_kms_both_ways():
    kms = FakeKms()
    sealer = KmsSealer({"portal": "portal-key"}, client=kms)
    blob = await sealer.seal(b"secret", _context())
    assert blob.alg == ALG_KMS
    assert blob.kms_key_arn.endswith("/portal-key")
    assert await sealer.open(blob, _context()) == b"secret"
    assert [call[0] for call in kms.calls] == ["generate_data_key", "decrypt"]
    assert all(call[2] == _context() for call in kms.calls)


@pytest.mark.asyncio
async def test_kms_refuses_a_moved_row():
    kms = FakeKms()
    sealer = KmsSealer({"portal": "portal-key"}, client=kms)
    blob = await sealer.seal(b"secret", _context())
    target = _context(user_id=OTHER_USER)
    forged = vault_crypto.SealedBlob(**{**blob.__dict__, "enc_context": target})
    with pytest.raises(SealError):
        await sealer.open(forged, target)


@pytest.mark.asyncio
async def test_kms_sealer_without_a_key_for_the_purpose_is_unavailable():
    sealer = KmsSealer({"portal": "portal-key"}, client=FakeKms())
    with pytest.raises(SealerUnavailable):
        await sealer.seal(b"x", _context(purpose="mail"))


def test_kms_sealer_resolves_region_from_arn(monkeypatch):
    import boto3

    recorded = []

    def fake_client(service, region_name=None, config=None):
        recorded.append((service, region_name))
        return FakeKms()

    monkeypatch.setattr(boto3, "client", fake_client)
    sealer = KmsSealer({"portal": "arn:aws:kms:us-west-2:130389328717:key/feb5ccd9-c696-4213-a73b-1533d9c45c18"})
    client = sealer._kms("arn:aws:kms:us-west-2:130389328717:key/feb5ccd9-c696-4213-a73b-1533d9c45c18")
    assert recorded == [("kms", "us-west-2")]
    client2 = sealer._kms("arn:aws:kms:us-west-2:130389328717:key/other-key")
    assert client2 is client
    assert len(recorded) == 1


def test_kms_sealer_uses_hunter_kms_region_fallback(monkeypatch):
    import boto3

    from server.config import settings

    recorded = []

    def fake_client(service, region_name=None, config=None):
        recorded.append((service, region_name))
        return FakeKms()

    monkeypatch.setattr(boto3, "client", fake_client)
    monkeypatch.setattr(settings, "HUNTER_KMS_REGION", "eu-central-1")

    sealer = KmsSealer({"answers": "alias/test-key"})
    sealer._kms("alias/test-key")
    assert recorded == [("kms", "eu-central-1")]
