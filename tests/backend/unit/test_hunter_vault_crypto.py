import uuid
import pytest

from server.services.hunter.vault_crypto import (
    ContextMismatchError,
    CryptoError,
    DecryptionError,
    LocalTestSealer,
    build_encryption_context,
    canonical_aad,
    seal_secret,
    unseal_secret,
)


@pytest.fixture
def sample_context() -> dict[str, str]:
    return build_encryption_context(
        app="hunter",
        purpose="portal_secret",
        user_id=str(uuid.uuid4()),
        owner_id=str(uuid.uuid4()),
        secret_id=str(uuid.uuid4()),
        version=1,
        tenant_hash="abc123456789def0",
    )


def test_local_test_sealer_refuses_when_testing_not_true(monkeypatch):
    """LocalTestSealer must refuse to instantiate if TESTING is not 'true'."""
    monkeypatch.setenv("TESTING", "false")
    with pytest.raises(RuntimeError, match="LocalTestSealer refuses to load unless TESTING=true"):
        LocalTestSealer()

    monkeypatch.delenv("TESTING", raising=False)
    with pytest.raises(RuntimeError, match="LocalTestSealer refuses to load unless TESTING=true"):
        LocalTestSealer()


def test_build_encryption_context_validation():
    """Context requires all 7 non-empty keys."""
    # Empty value
    with pytest.raises(CryptoError, match="must not be empty"):
        build_encryption_context(
            purpose="portal_secret",
            user_id="u1",
            owner_id="o1",
            secret_id="s1",
            version=1,
            tenant_hash="",
        )

    # Empty purpose
    with pytest.raises(CryptoError, match="must not be empty"):
        build_encryption_context(
            purpose="",
            user_id="u1",
            owner_id="o1",
            secret_id="s1",
            version=1,
            tenant_hash="t1",
        )


def test_canonical_aad_deterministic():
    """AAD serialization must be key-sorted deterministic JSON."""
    c1 = {"b": "2", "a": "1", "c": "3", "app": "h", "purpose": "p", "user_id": "u", "owner_id": "o", "secret_id": "s", "version": "1", "tenant_hash": "t"}
    c2 = {"tenant_hash": "t", "app": "h", "version": "1", "user_id": "u", "secret_id": "s", "purpose": "p", "owner_id": "o", "a": "1", "b": "2", "c": "3"}
    assert canonical_aad(c1) == canonical_aad(c2)


def test_round_trip_seal_and_unseal(sample_context):
    """Plaintext round-trips cleanly through sealing and unsealing."""
    plaintext = "super-secret-password-123!@#"
    sealed = seal_secret(plaintext, sample_context)

    assert sealed["ciphertext"] != plaintext.encode("utf-8")
    assert len(sealed["nonce"]) == 12
    assert len(sealed["wrapped_dek"]) > 32
    assert sealed["alg"] == "AES-256-GCM"
    assert sealed["enc_context"] == sample_context

    decrypted = unseal_secret(sealed, sample_context)
    assert decrypted == plaintext


@pytest.mark.parametrize(
    "tampered_key,tampered_val",
    [
        ("user_id", "00000000-0000-0000-0000-000000000001"),
        ("owner_id", "00000000-0000-0000-0000-000000000002"),
        ("secret_id", "00000000-0000-0000-0000-000000000003"),
        ("version", "2"),
        ("tenant_hash", "different-tenant-hash-value"),
        ("purpose", "mail_secret"),
        ("app", "different_app"),
    ],
)
def test_moving_sealed_row_fails_decryption(sample_context, tampered_key, tampered_val):
    """Moving a sealed row to another user, account, version or tenant fails to open (R19)."""
    plaintext = "critical-vault-credential"
    sealed = seal_secret(plaintext, sample_context)

    # Construct the tampered context matching the new row location
    tampered_ctx = dict(sample_context)
    tampered_ctx[tampered_key] = tampered_val

    # Also update sealed["enc_context"] snapshot so we test cryptographic rejection,
    # not just the snapshot comparison check
    sealed_tampered = dict(sealed)
    sealed_tampered["enc_context"] = tampered_ctx

    with pytest.raises(DecryptionError):
        unseal_secret(sealed_tampered, tampered_ctx)


def test_context_snapshot_mismatch_raises_context_error(sample_context):
    """If expected context doesn't match record's stored snapshot, ContextMismatchError is raised."""
    sealed = seal_secret("test", sample_context)
    other_ctx = dict(sample_context)
    other_ctx["user_id"] = str(uuid.uuid4())

    with pytest.raises(ContextMismatchError):
        unseal_secret(sealed, other_ctx)


def test_tampered_ciphertext_fails(sample_context):
    """Modifying ciphertext fails AES-GCM authentication tag check."""
    sealed = seal_secret("my-password", sample_context)
    corrupted_ct = bytearray(sealed["ciphertext"])
    corrupted_ct[0] ^= 0xFF
    sealed["ciphertext"] = bytes(corrupted_ct)

    with pytest.raises(DecryptionError):
        unseal_secret(sealed, sample_context)


def test_tampered_wrapped_dek_fails(sample_context):
    """Modifying wrapped DEK fails unwrap check."""
    sealed = seal_secret("my-password", sample_context)
    corrupted_dek = bytearray(sealed["wrapped_dek"])
    corrupted_dek[-1] ^= 0xFF
    sealed["wrapped_dek"] = bytes(corrupted_dek)

    with pytest.raises(DecryptionError):
        unseal_secret(sealed, sample_context)
