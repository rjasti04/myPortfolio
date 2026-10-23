"""KMS envelope encryption for everything Hunter keeps secret (R19).

Each secret gets its own data key: KMS `GenerateDataKey` returns the key in the
clear and wrapped under a per-purpose customer-managed key (portal, mail,
answers, model); the value is sealed with AES-256-GCM under the clear key, which is then
dropped, and only the wrapped copy is stored. Opening asks KMS to unwrap it.

The encryption context binds a ciphertext to its row: the app, the purpose, the
user, the owning row (portal account, mail connection, answer...), the secret's
own id, its version and a hash of the tenant. KMS refuses to unwrap the key
under any other context, and the same context is the AES-GCM associated data,
so a sealed value copied onto another user's, account's, version's or tenant's
row fails to open twice over. On open the context is rebuilt from the row's
columns; the stored copy is only compared, never trusted.

Every unwrap is a CloudTrail `Decrypt` event carrying that context, which is
the audit trail a local key in an environment variable could not give.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
from dataclasses import dataclass
from typing import Any, Mapping, Optional, Protocol

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

APP = "rjwebapp-hunter"
PURPOSES = ("portal", "mail", "answers", "model")
ALG_KMS = "AES-256-GCM+KMS"
ALG_LOCAL = "AES-256-GCM+LOCAL-TEST"
_SEALED_FIELDS = ("ciphertext", "nonce", "wrapped_dek", "kms_key_arn", "alg", "enc_context")


class SealError(Exception):
    """A sealed value would not open: tampered, moved to another row, or sealed
    under a different key. Never retried and never shown to the caller."""


class SealerUnavailable(Exception):
    """No key is configured for this purpose. The route answers 503."""


def tenant_hash(tenant: Optional[str]) -> str:
    return hashlib.sha256((tenant or "").strip().lower().encode("utf-8")).hexdigest()[:32]


def build_context(
    *,
    purpose: str,
    user_id: Any,
    owner_id: Any,
    secret_id: Any,
    version: int,
    tenant: Optional[str] = None,
) -> dict[str, str]:
    """The encryption context. Every value is a string, as KMS requires."""
    if purpose not in PURPOSES:
        raise ValueError(f"unknown purpose {purpose!r}")
    return {
        "app": APP,
        "purpose": purpose,
        "user_id": str(user_id),
        "owner_id": str(owner_id),
        "secret_id": str(secret_id),
        "version": str(version),
        "tenant_hash": tenant_hash(tenant),
    }


def _aad(context: Mapping[str, str]) -> bytes:
    return json.dumps(dict(context), sort_keys=True, separators=(",", ":")).encode("utf-8")


@dataclass(frozen=True)
class SealedBlob:
    ciphertext: bytes
    nonce: bytes
    wrapped_dek: bytes
    kms_key_arn: str
    alg: str
    enc_context: dict

    def columns(self, prefix: str = "") -> dict[str, Any]:
        """The row columns this blob fills, optionally prefixed
        (`submitted_answers_` on applications)."""
        return {f"{prefix}{name}": getattr(self, name) for name in _SEALED_FIELDS}

    @classmethod
    def from_row(cls, row: Any, prefix: str = "") -> "SealedBlob":
        values = {name: getattr(row, f"{prefix}{name}") for name in _SEALED_FIELDS}
        if values["ciphertext"] is None:
            raise SealError("nothing is sealed on this row")
        return cls(**values)


def _check_context(blob: SealedBlob, context: Mapping[str, str]) -> None:
    if dict(blob.enc_context or {}) != dict(context):
        raise SealError("encryption context does not match the row")


class Sealer(Protocol):
    def has_purpose(self, purpose: str) -> bool: ...

    async def seal(self, plaintext: bytes, context: Mapping[str, str]) -> SealedBlob: ...

    async def open(self, blob: SealedBlob, context: Mapping[str, str]) -> bytes: ...


class KmsSealer:
    """Production sealer: one AWS KMS customer-managed key per purpose."""

    def __init__(self, key_ids: Mapping[str, str], client: Any = None):
        self._key_ids = {purpose: key for purpose, key in key_ids.items() if key}
        self._client = client
        self._clients: dict[str, Any] = {}

    def _kms(self, key_id: Optional[str] = None):
        if self._client is not None:
            return self._client
        import boto3
        from botocore.config import Config

        from server.config.settings import AWS_REGION, HUNTER_KMS_REGION

        region = HUNTER_KMS_REGION or AWS_REGION
        if key_id and key_id.startswith("arn:aws"):
            parts = key_id.split(":")
            if len(parts) >= 4 and parts[3]:
                region = parts[3]

        if region not in self._clients:
            self._clients[region] = boto3.client(
                "kms",
                region_name=region,
                config=Config(connect_timeout=5, read_timeout=10, retries={"max_attempts": 3, "mode": "standard"}),
            )
        return self._clients[region]

    def has_purpose(self, purpose: str) -> bool:
        return purpose in self._key_ids

    async def seal(self, plaintext: bytes, context: Mapping[str, str]) -> SealedBlob:
        key_id = self._key_ids.get(context.get("purpose", ""))
        if not key_id:
            raise SealerUnavailable(context.get("purpose"))
        client = self._kms(key_id)
        response = await asyncio.to_thread(
            client.generate_data_key,
            KeyId=key_id,
            KeySpec="AES_256",
            EncryptionContext=dict(context),
        )
        data_key = response["Plaintext"]
        nonce = os.urandom(12)
        ciphertext = AESGCM(data_key).encrypt(nonce, plaintext, _aad(context))
        return SealedBlob(
            ciphertext=ciphertext,
            nonce=nonce,
            wrapped_dek=response["CiphertextBlob"],
            kms_key_arn=response["KeyId"],
            alg=ALG_KMS,
            enc_context=dict(context),
        )

    async def open(self, blob: SealedBlob, context: Mapping[str, str]) -> bytes:
        _check_context(blob, context)
        if blob.alg != ALG_KMS:
            raise SealError("not sealed by KMS")
        client = self._kms(blob.kms_key_arn)
        try:
            response = await asyncio.to_thread(
                client.decrypt,
                CiphertextBlob=blob.wrapped_dek,
                EncryptionContext=dict(context),
                KeyId=blob.kms_key_arn,
            )
        except Exception as exc:  # noqa: BLE001 - InvalidCiphertext, AccessDenied, ...
            raise SealError(type(exc).__name__) from None
        try:
            return AESGCM(response["Plaintext"]).decrypt(blob.nonce, blob.ciphertext, _aad(context))
        except InvalidTag:
            raise SealError("ciphertext failed authentication") from None


class LocalTestSealer:
    """The test suite's stand-in for KMS: the same envelope, with the data key
    wrapped under a random process-local key instead of a KMS key.

    It refuses to exist outside `TESTING=true`, so a misconfigured deployment
    cannot quietly fall back to a key that lives in process memory and dies with
    it - every secret sealed under it would be unrecoverable after a restart.
    """

    def __init__(self, master_key: Optional[bytes] = None):
        if os.getenv("TESTING", "").lower() != "true":
            raise RuntimeError("LocalTestSealer is for the test suite only (TESTING=true).")
        self._master = master_key or AESGCM.generate_key(bit_length=256)

    def has_purpose(self, purpose: str) -> bool:
        return purpose in PURPOSES

    async def seal(self, plaintext: bytes, context: Mapping[str, str]) -> SealedBlob:
        aad = _aad(context)
        data_key = AESGCM.generate_key(bit_length=256)
        nonce = os.urandom(12)
        wrap_nonce = os.urandom(12)
        return SealedBlob(
            ciphertext=AESGCM(data_key).encrypt(nonce, plaintext, aad),
            nonce=nonce,
            wrapped_dek=wrap_nonce + AESGCM(self._master).encrypt(wrap_nonce, data_key, aad),
            kms_key_arn="local-test",
            alg=ALG_LOCAL,
            enc_context=dict(context),
        )

    async def open(self, blob: SealedBlob, context: Mapping[str, str]) -> bytes:
        _check_context(blob, context)
        if blob.alg != ALG_LOCAL:
            raise SealError("not sealed by the local test sealer")
        aad = _aad(context)
        try:
            data_key = AESGCM(self._master).decrypt(blob.wrapped_dek[:12], blob.wrapped_dek[12:], aad)
            return AESGCM(data_key).decrypt(blob.nonce, blob.ciphertext, aad)
        except InvalidTag:
            raise SealError("ciphertext failed authentication") from None


_sealer: Optional[Sealer] = None


def get_sealer() -> Sealer:
    """The configured sealer. KMS whenever any key is set; the local sealer only
    under TESTING; otherwise `SealerUnavailable`."""
    global _sealer
    if _sealer is not None:
        return _sealer
    from server.config import settings

    keys = {
        "portal": settings.HUNTER_PORTAL_KMS_KEY_ID,
        "mail": settings.HUNTER_MAIL_KMS_KEY_ID,
        "answers": settings.HUNTER_ANSWERS_KMS_KEY_ID,
        "model": settings.HUNTER_MODEL_KMS_KEY_ID,
    }
    if any(keys.values()):
        _sealer = KmsSealer(keys)
    elif os.getenv("TESTING", "").lower() == "true":
        _sealer = LocalTestSealer()
    else:
        raise SealerUnavailable("no KMS key is configured")
    return _sealer


def sealer_for(purpose: str) -> Sealer:
    """`get_sealer()`, refusing early when this purpose has no key."""
    sealer = get_sealer()
    if not sealer.has_purpose(purpose):
        raise SealerUnavailable(purpose)
    return sealer


def set_sealer_for_tests(sealer: Optional[Sealer]) -> None:
    global _sealer
    _sealer = sealer
