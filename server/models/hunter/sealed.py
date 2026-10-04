"""Envelope encryption mixin for sensitive Hunter records.

Stores ciphertext sealed with KMS envelope encryption along with its nonce,
wrapped data key (DEK), KMS key ARN, algorithm and encryption context snapshot.
"""
from sqlalchemy import Column, LargeBinary, String, JSON
from sqlalchemy.dialects.postgresql import JSONB


class SealedMixin:
    """KMS envelope encryption fields (R19)."""

    ciphertext = Column(LargeBinary, nullable=True)
    nonce = Column(LargeBinary, nullable=True)
    wrapped_dek = Column(LargeBinary, nullable=True)
    kms_key_arn = Column(String(255), nullable=True)
    alg = Column(String(32), nullable=True)
    enc_context = Column(JSON().with_variant(JSONB, "postgresql"), nullable=True)
