"""Cryptographic envelope encryption and sealing for Hunter (R19).

Uses AWS KMS envelope encryption in production (AES-256-GCM data encryption keys)
and a strictly gated LocalTestSealer under automated testing (TESTING=true).

The encryption context {app, purpose, user_id, owner_id, secret_id, version, tenant_hash}
is passed to KMS and used as AES-GCM Associated Authenticated Data (AAD).
Any tampering with context, owner, account, version, or tenant fails decryption.
"""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
import os
import secrets
from typing import Any, Protocol, runtime_checkable

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
import structlog

from server.config.settings import AWS_REGION, HUNTER_VAULT_KMS_KEY_ID

logger = structlog.get_logger(__name__)

# Canonical test key for LocalTestSealer when TESTING=true
_LOCAL_TEST_MASTER_KEY = hashlib.sha256(b"hunter-local-test-master-key-v1").digest()

REQUIRED_CONTEXT_KEYS = frozenset(
    {"app", "purpose", "user_id", "owner_id", "secret_id", "version", "tenant_hash"}
)


class CryptoError(Exception):
    """Base error for Hunter cryptographic operations."""


class DecryptionError(CryptoError):
    """Raised when ciphertext unsealing or AAD verification fails."""


class ContextMismatchError(CryptoError):
    """Raised when reconstituted context does not match stored snapshot."""


@dataclass(frozen=True)
class SealedData:
    """Envelope encryption output payload for SealedMixin columns."""

    ciphertext: bytes
    nonce: bytes
    wrapped_dek: bytes
    kms_key_arn: str
    alg: str
    enc_context: dict[str, str]


def build_encryption_context(
    *,
    app: str = "hunter",
    purpose: str,
    user_id: str,
    owner_id: str,
    secret_id: str,
    version: str | int,
    tenant_hash: str,
) -> dict[str, str]:
    """Constructs and validates the 7-element encryption context (R19)."""
    context = {
        "app": str(app),
        "purpose": str(purpose),
        "user_id": str(user_id),
        "owner_id": str(owner_id),
        "secret_id": str(secret_id),
        "version": str(version),
        "tenant_hash": str(tenant_hash),
    }
    missing = REQUIRED_CONTEXT_KEYS - set(context.keys())
    if missing:
        raise CryptoError(f"Missing required encryption context keys: {missing}")
    for k, v in context.items():
        if not v:
            raise CryptoError(f"Encryption context key {k} must not be empty")
    return context


def canonical_aad(context: dict[str, str]) -> bytes:
    """Deterministic JSON serialization of encryption context for AES-GCM AAD."""
    missing = REQUIRED_CONTEXT_KEYS - set(context.keys())
    if missing:
        raise CryptoError(f"Cannot serialize incomplete context: missing {missing}")
    return json.dumps({k: str(context[k]) for k in sorted(context.keys())}, separators=(",", ":")).encode("utf-8")


@runtime_checkable
class Sealer(Protocol):
    """Sealer protocol for envelope encryption."""

    def seal(
        self,
        plaintext: bytes,
        context: dict[str, str],
        *,
        kms_key_id: str | None = None,
    ) -> SealedData:
        ...

    def unseal(
        self,
        ciphertext: bytes,
        nonce: bytes,
        wrapped_dek: bytes,
        context: dict[str, str],
        *,
        kms_key_arn: str | None = None,
    ) -> bytes:
        ...


class LocalTestSealer:
    """In-memory sealer strictly gated for automated tests (TESTING=true).

    Refuses to load if TESTING is not 'true'.
    """

    def __init__(self) -> None:
        if os.getenv("TESTING") != "true":
            raise RuntimeError("LocalTestSealer refuses to load unless TESTING=true")
        self._master_key = _LOCAL_TEST_MASTER_KEY

    def seal(
        self,
        plaintext: bytes,
        context: dict[str, str],
        *,
        kms_key_id: str | None = None,
    ) -> SealedData:
        if os.getenv("TESTING") != "true":
            raise RuntimeError("LocalTestSealer refuses to load unless TESTING=true")

        aad = canonical_aad(context)
        dek = secrets.token_bytes(32)

        # Wrap DEK using local master key with context as AAD
        wrap_nonce = secrets.token_bytes(12)
        wrap_cipher = AESGCM(self._master_key)
        wrapped_dek = wrap_nonce + wrap_cipher.encrypt(wrap_nonce, dek, aad)

        # Encrypt payload using DEK with context as AAD
        payload_nonce = secrets.token_bytes(12)
        payload_cipher = AESGCM(dek)
        ciphertext = payload_cipher.encrypt(payload_nonce, plaintext, aad)

        return SealedData(
            ciphertext=ciphertext,
            nonce=payload_nonce,
            wrapped_dek=wrapped_dek,
            kms_key_arn="arn:aws:kms:local-test:000000000000:key/hunter-local-test",
            alg="AES-256-GCM",
            enc_context=context,
        )

    def unseal(
        self,
        ciphertext: bytes,
        nonce: bytes,
        wrapped_dek: bytes,
        context: dict[str, str],
        *,
        kms_key_arn: str | None = None,
    ) -> bytes:
        if os.getenv("TESTING") != "true":
            raise RuntimeError("LocalTestSealer refuses to load unless TESTING=true")

        aad = canonical_aad(context)
        if len(wrapped_dek) < 12:
            raise DecryptionError("Wrapped DEK is truncated")

        wrap_nonce = wrapped_dek[:12]
        wrap_body = wrapped_dek[12:]
        wrap_cipher = AESGCM(self._master_key)

        try:
            dek = wrap_cipher.decrypt(wrap_nonce, wrap_body, aad)
        except (InvalidTag, Exception) as exc:
            raise DecryptionError(f"Failed to unwrap DEK: context or key mismatch ({exc})") from exc

        payload_cipher = AESGCM(dek)
        try:
            plaintext = payload_cipher.decrypt(nonce, ciphertext, aad)
        except (InvalidTag, Exception) as exc:
            raise DecryptionError(f"Failed to decrypt payload: context or ciphertext mismatch ({exc})") from exc

        return plaintext


class KmsSealer:
    """Production sealer using AWS KMS envelope encryption."""

    def __init__(self, region_name: str | None = None) -> None:
        self.region_name = region_name or AWS_REGION
        import boto3

        self._kms_client = boto3.client("kms", region_name=self.region_name)

    def seal(
        self,
        plaintext: bytes,
        context: dict[str, str],
        *,
        kms_key_id: str | None = None,
    ) -> SealedData:
        key_id = kms_key_id or HUNTER_VAULT_KMS_KEY_ID
        if not key_id:
            raise CryptoError("No KMS Key ID provided or configured in HUNTER_VAULT_KMS_KEY_ID")

        aad = canonical_aad(context)
        response = self._kms_client.generate_data_key(
            KeyId=key_id,
            KeySpec="AES_256",
            EncryptionContext=context,
        )
        dek = response["Plaintext"]
        wrapped_dek = response["CiphertextBlob"]
        key_arn = response.get("KeyId", key_id)

        try:
            nonce = secrets.token_bytes(12)
            cipher = AESGCM(dek)
            ciphertext = cipher.encrypt(nonce, plaintext, aad)
        finally:
            del dek

        return SealedData(
            ciphertext=ciphertext,
            nonce=nonce,
            wrapped_dek=wrapped_dek,
            kms_key_arn=key_arn,
            alg="AES-256-GCM",
            enc_context=context,
        )

    def unseal(
        self,
        ciphertext: bytes,
        nonce: bytes,
        wrapped_dek: bytes,
        context: dict[str, str],
        *,
        kms_key_arn: str | None = None,
    ) -> bytes:
        aad = canonical_aad(context)
        decrypt_kwargs: dict[str, Any] = {
            "CiphertextBlob": wrapped_dek,
            "EncryptionContext": context,
        }
        if kms_key_arn:
            decrypt_kwargs["KeyId"] = kms_key_arn

        try:
            response = self._kms_client.decrypt(**decrypt_kwargs)
            dek = response["Plaintext"]
        except Exception as exc:
            raise DecryptionError(f"KMS decrypt failed: {exc}") from exc

        try:
            cipher = AESGCM(dek)
            plaintext = cipher.decrypt(nonce, ciphertext, aad)
        except (InvalidTag, Exception) as exc:
            raise DecryptionError(f"AES-GCM decrypt failed: {exc}") from exc
        finally:
            del dek

        return plaintext


def get_sealer() -> Sealer:
    """Factory selecting LocalTestSealer under test and KmsSealer elsewhere."""
    if os.getenv("TESTING") == "true":
        return LocalTestSealer()
    return KmsSealer()


def seal_secret(
    plaintext: str | bytes,
    context: dict[str, str],
    *,
    sealer: Sealer | None = None,
    kms_key_id: str | None = None,
) -> dict[str, Any]:
    """Seals plaintext string/bytes and returns dictionary of SealedMixin column values."""
    s = sealer or get_sealer()
    raw = plaintext.encode("utf-8") if isinstance(plaintext, str) else plaintext
    data = s.seal(raw, context, kms_key_id=kms_key_id)
    return {
        "ciphertext": data.ciphertext,
        "nonce": data.nonce,
        "wrapped_dek": data.wrapped_dek,
        "kms_key_arn": data.kms_key_arn,
        "alg": data.alg,
        "enc_context": data.enc_context,
    }


def unseal_secret(
    model_or_dict: Any,
    expected_context: dict[str, str],
    *,
    sealer: Sealer | None = None,
) -> str:
    """Unseals a secret, asserting reconstituted context matches stored snapshot."""
    s = sealer or get_sealer()

    if isinstance(model_or_dict, dict):
        ciphertext = model_or_dict.get("ciphertext")
        nonce = model_or_dict.get("nonce")
        wrapped_dek = model_or_dict.get("wrapped_dek")
        kms_key_arn = model_or_dict.get("kms_key_arn")
        stored_context = model_or_dict.get("enc_context")
    else:
        ciphertext = getattr(model_or_dict, "ciphertext", None)
        nonce = getattr(model_or_dict, "nonce", None)
        wrapped_dek = getattr(model_or_dict, "wrapped_dek", None)
        kms_key_arn = getattr(model_or_dict, "kms_key_arn", None)
        stored_context = getattr(model_or_dict, "enc_context", None)

    if not ciphertext or not nonce or not wrapped_dek:
        raise DecryptionError("Record has missing or empty sealed columns")

    # Reconstituted context must match stored snapshot
    if stored_context and stored_context != expected_context:
        raise ContextMismatchError(
            f"Stored encryption context {stored_context} does not match expected {expected_context}"
        )

    raw = s.unseal(
        ciphertext=ciphertext,
        nonce=nonce,
        wrapped_dek=wrapped_dek,
        context=expected_context,
        kms_key_arn=kms_key_arn,
    )
    return raw.decode("utf-8")
