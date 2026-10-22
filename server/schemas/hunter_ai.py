"""Request and response bodies for a Hunter user's own Bedrock API keys
(ADR-030; `server/routes/hunter_ai_routes.py`).

The key is write-only: `AIKeyIn.api_key` is a `SecretStr`, and no response
model has a field that could carry it - `key_hint` is its last four
characters. The model id a user names applies only to calls billed to their
own key; prompts and token ceilings stay the server's (ADR-023, narrowed by
ADR-030). Label, region, model-id and key syntax are checked by
`services/hunter/ai_keys.py` after the key is registered with the log
redactor, so a refusal never echoes it.
"""

from datetime import datetime
from typing import Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, SecretStr


class AIKeyIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # Bounded loosely here: the 1-60 rule applies after the service strips it.
    label: str = Field(min_length=1, max_length=80)  # stripped; blank after strip -> 422
    region: str = Field(max_length=32)  # must be in ai_keys.REGIONS
    model_id: str = Field(min_length=3, max_length=128)  # ai_keys.MODEL_ID_PATTERN
    api_key: SecretStr = Field(min_length=20, max_length=4096)  # printable ASCII, no whitespace
    activate: bool = False


class AIKeyActiveIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    key_id: Optional[UUID] = None  # None -> the System key


class AIKeyOut(BaseModel):
    id: UUID
    label: str
    region: str
    model_id: str
    key_hint: str  # last 4 characters
    reads_documents: bool
    active: bool
    created_at: datetime
    last_used_at: Optional[datetime] = None
    last_checked_at: Optional[datetime] = None
    last_error: Optional[str] = None  # one of the ai_key_* codes
    calls: int
    input_tokens: int
    output_tokens: int


class AIKeysOut(BaseModel):
    configured: bool
    active_key_id: Optional[UUID] = None  # None -> the System key
    system_model_id: str  # settings.HUNTER_MODEL_ID
    max_keys: int
    regions: list[str]
    model_suggestions: list[str]
    keys: list[AIKeyOut]  # oldest first
