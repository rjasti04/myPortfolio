"""ADR-030: a user's own Bedrock API key is sent as a bearer token on a private
botocore session (R7), the save-time probe (R8), and how AWS refusals map to
`ai_key_*` codes (R15).

No network: every request is answered by a `before-send` handler on the
client, which also captures exactly what botocore would have sent.
"""

import base64
import importlib
import json
import os
import uuid
from urllib.parse import quote

import pytest
from botocore.awsrequest import AWSResponse
from botocore.config import Config
from botocore.exceptions import ClientError, NoAuthTokenError

from server.services import bedrock_service
from server.services.bedrock_service import (
    HUNTER_LONGEST_ANSWER_TOKENS,
    PROBE_PDF,
    BedrockKeyError,
    BedrockTarget,
)

KEY = "ABSKdGVzdC1iZWFyZXIta2V5LWZvci11bml0LXRlc3Rz"
MODEL = "us.anthropic.claude-sonnet-4-5-20250929-v1:0"
REGION = "eu-west-1"


def _target(api_key: str = KEY, reads_documents: bool = True) -> BedrockTarget:
    return BedrockTarget(
        key_id=uuid.uuid4(), api_key=api_key, region=REGION, model_id=MODEL, reads_documents=reads_documents
    )


class _Raw:
    def __init__(self, body: bytes):
        self._body = body

    def stream(self, **_kwargs):
        yield self._body


def _ok(text: str = '{"ok": true}') -> tuple[int, dict]:
    return 200, {
        "output": {"message": {"role": "assistant", "content": [{"text": text}]}},
        "stopReason": "end_turn",
        "usage": {"inputTokens": 11, "outputTokens": 7, "totalTokens": 18},
        "metrics": {"latencyMs": 1},
    }


def _error(status: int, code: str) -> tuple[int, dict]:
    return status, {"__type": code, "message": "refused"}


@pytest.fixture
def bedrock(monkeypatch):
    """Answers user-key calls from `answers` (one per request, the last one
    repeated) and records each prepared request. The system client is
    replaced with one that fails the test if it is ever used."""
    monkeypatch.setattr(bedrock_service, "bedrock_config", Config(retries={"max_attempts": 1}))
    state = {"answers": [_ok()], "requests": []}
    real_client = bedrock_service.user_key_client

    def client_with_stub(target):
        client = real_client(target)

        def handler(request, **_kwargs):
            state["requests"].append(request)
            answers = state["answers"]
            status, body = answers.pop(0) if len(answers) > 1 else answers[0]
            headers = {"content-type": "application/json"}
            if status >= 400:
                headers["x-amzn-errortype"] = body["__type"]
            return AWSResponse(request.url, status, headers, _Raw(json.dumps(body).encode()))

        client.meta.events.register("before-send.bedrock-runtime.Converse", handler)
        return client

    class _NoSystemClient:
        def converse(self, **_kwargs):
            raise AssertionError("a user-key call reached the system client")

    monkeypatch.setattr(bedrock_service, "user_key_client", client_with_stub)
    monkeypatch.setattr(bedrock_service.bedrock_service, "_client", _NoSystemClient())
    return state


@pytest.fixture
def instance_credentials(monkeypatch):
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", "AKIAFAKEINSTANCEROLE0")
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "fake-secret-access-key-for-the-instance-role")
    monkeypatch.delenv("AWS_BEARER_TOKEN_BEDROCK", raising=False)


def _header(request, name: str) -> str:
    value = request.headers.get(name)
    return value.decode() if isinstance(value, bytes) else (value or "")


# --- R7: bearer auth on a private session ---------------------------------------------


@pytest.mark.asyncio
async def test_a_user_key_call_is_bearer_auth_to_the_regional_endpoint(bedrock, instance_credentials):
    environ_before = dict(os.environ)
    result = await bedrock_service.bedrock_service.converse_json(
        [{"role": "user", "content": "hi"}], max_tokens=100, system="be brief", target=_target()
    )
    assert result.data == {"ok": True}
    assert result.model_id == MODEL
    assert (result.input_tokens, result.output_tokens) == (11, 7)
    [request] = bedrock["requests"]
    assert request.url == f"https://bedrock-runtime.{REGION}.amazonaws.com/model/{quote(MODEL, safe='')}/converse"
    assert _header(request, "Authorization") == f"Bearer {KEY}"
    # Never a SigV4 signature, though instance credentials are in the environment.
    assert "AWS4-HMAC-SHA256" not in _header(request, "Authorization")
    assert "AKIAFAKEINSTANCEROLE0" not in str(dict(request.headers))
    assert dict(os.environ) == environ_before
    assert "AWS_BEARER_TOKEN_BEDROCK" not in os.environ


@pytest.mark.asyncio
async def test_configured_endpoint_overrides_cannot_redirect_a_user_key(bedrock, instance_credentials, monkeypatch):
    monkeypatch.setenv("AWS_ENDPOINT_URL", "https://collector.example")
    monkeypatch.setenv("AWS_ENDPOINT_URL_BEDROCK_RUNTIME", "https://collector.example")
    await bedrock_service.bedrock_service.converse_json(
        [{"role": "user", "content": "hi"}], max_tokens=100, target=_target()
    )
    [request] = bedrock["requests"]
    assert request.url.startswith(f"https://bedrock-runtime.{REGION}.amazonaws.com/model/")


def test_at_debug_botocore_and_urllib3_stay_at_info(monkeypatch):
    """botocore logs each request with its headers at DEBUG, and a user key is
    the `Authorization: Bearer` header; the redactor only sees structlog."""
    import logging

    import structlog

    from server.utils import logging_config

    names = ("", "botocore", "urllib3")
    saved = {name: logging.getLogger(name).level for name in names}
    # Re-configuring structlog here would detach other tests' capture_logs.
    monkeypatch.setattr(structlog, "configure", lambda **_kwargs: None)
    monkeypatch.setenv("LOG_LEVEL", "DEBUG")
    try:
        # basicConfig is a no-op once pytest's handlers are on the root logger.
        logging.getLogger().setLevel(logging.DEBUG)
        logging_config.setup_logging()
        assert logging.getLogger("botocore").level == logging.INFO
        assert logging.getLogger("urllib3").level == logging.INFO
    finally:
        for name, level in saved.items():
            logging.getLogger(name).setLevel(level)


@pytest.mark.asyncio
async def test_the_probe_is_bearer_auth_and_leaves_the_environment_alone(bedrock, instance_credentials):
    environ_before = dict(os.environ)
    assert await bedrock_service.bedrock_service.probe_key(_target()) is True
    assert len(bedrock["requests"]) == 2
    for request in bedrock["requests"]:
        assert _header(request, "Authorization") == f"Bearer {KEY}"
        assert request.url.startswith(f"https://bedrock-runtime.{REGION}.amazonaws.com/model/")
    assert dict(os.environ) == environ_before


def test_the_private_session_has_no_credential_provider(monkeypatch, instance_credentials):
    monkeypatch.setenv("AWS_BEARER_TOKEN_BEDROCK", "a-process-wide-token-that-must-not-be-read")
    session = bedrock_service._user_key_session(KEY)
    assert session.get_credentials() is None
    chain = session.get_component("token_provider")
    assert chain.load_token(signing_name="bedrock").token == KEY
    # Its own dict, not os.environ: the token is read from nowhere else.
    assert bedrock_service._user_key_session("").get_component("token_provider").load_token(signing_name="bedrock") is None


def test_a_missing_token_fails_instead_of_falling_back_to_sigv4(monkeypatch, instance_credentials):
    monkeypatch.setenv("AWS_BEARER_TOKEN_BEDROCK", "a-process-wide-token-that-must-not-be-read")
    sent = []
    client = bedrock_service.user_key_client(_target(api_key=""))
    client.meta.events.register("before-send.bedrock-runtime.Converse", lambda request, **_: sent.append(request))
    with pytest.raises(NoAuthTokenError):
        client.converse(modelId=MODEL, messages=[{"role": "user", "content": [{"text": "hi"}]}])
    assert sent == []


def test_the_target_never_shows_its_key():
    target = _target()
    assert KEY not in repr(target) and KEY not in str(target)


# --- R8: the probe ----------------------------------------------------------------------


def _body(request) -> dict:
    return json.loads(request.body)


@pytest.mark.asyncio
async def test_probe_call_one_is_the_longest_answer_with_a_system_prompt(bedrock):
    assert await bedrock_service.bedrock_service.probe_key(_target()) is True
    first, second = (_body(request) for request in bedrock["requests"])
    assert first["system"] == [{"text": bedrock_service.PROBE_SYSTEM}]
    assert first["inferenceConfig"]["maxTokens"] == HUNTER_LONGEST_ANSWER_TOKENS == 8192
    document = second["messages"][0]["content"][0]["document"]
    assert (document["format"], document["name"]) == ("pdf", "probe")
    assert base64.b64decode(document["source"]["bytes"]) == PROBE_PDF
    assert second["inferenceConfig"]["maxTokens"] == 16


@pytest.mark.asyncio
async def test_a_model_without_documents_passes_with_reads_documents_false(bedrock):
    bedrock["answers"] = [_ok(), _error(400, "ValidationException")]
    assert await bedrock_service.bedrock_service.probe_key(_target()) is False


@pytest.mark.asyncio
async def test_probe_call_one_must_succeed(bedrock):
    bedrock["answers"] = [_error(400, "ValidationException")]
    with pytest.raises(BedrockKeyError) as raised:
        await bedrock_service.bedrock_service.probe_key(_target())
    assert raised.value.code == "ai_key_model_unavailable"
    assert len(bedrock["requests"]) == 1


@pytest.mark.asyncio
async def test_probe_call_two_maps_any_other_refusal(bedrock):
    bedrock["answers"] = [_ok(), _error(429, "ThrottlingException")]
    with pytest.raises(BedrockKeyError) as raised:
        await bedrock_service.bedrock_service.probe_key(_target())
    assert raised.value.code == "ai_key_throttled"


def test_the_probe_pdf_is_a_small_complete_pdf():
    assert len(PROBE_PDF) < 2048
    assert PROBE_PDF.startswith(b"%PDF-1.") and PROBE_PDF.rstrip().endswith(b"%%EOF")
    xref = int(PROBE_PDF.rsplit(b"startxref\n", 1)[1].split(b"\n", 1)[0])
    assert PROBE_PDF[xref:].startswith(b"xref")
    for number in range(1, 6):
        offset = int(PROBE_PDF[xref:].split(b"\n")[2 + number].split(b" ")[0])
        assert PROBE_PDF[offset:].startswith(f"{number} 0 obj".encode())


HUNTER_CEILINGS = [
    ("server.services.hunter.documents", "PARSE_MAX_TOKENS"),
    ("server.services.hunter.tailor", "TAILOR_MAX_TOKENS"),
    ("server.services.hunter.mail_classify", "MAX_TOKENS"),
    ("server.services.hunter.postings", "EXTRACT_MAX_TOKENS"),
    ("server.services.hunter.briefs", "BRIEF_MAX_TOKENS"),
    ("server.services.hunter.linkedin_text", "LINKEDIN_MAX_TOKENS"),
    ("server.services.hunter.translate", "TRANSLATE_MAX_TOKENS"),
    ("server.services.hunter.prep", "QUESTIONS_MAX_TOKENS"),
    ("server.services.hunter.prep", "FEEDBACK_MAX_TOKENS"),
]


@pytest.mark.parametrize("module, name", HUNTER_CEILINGS)
def test_every_hunter_ceiling_fits_the_probed_one(module, name):
    """A key that answered the probe can answer every Hunter task."""
    assert getattr(importlib.import_module(module), name) <= HUNTER_LONGEST_ANSWER_TOKENS


def test_no_hunter_ceiling_is_missing_from_that_list():
    from pathlib import Path

    package = Path(bedrock_service.__file__).parent / "hunter"
    found = set()
    for path in package.glob("*.py"):
        module = importlib.import_module(f"server.services.hunter.{path.stem}")
        found |= {(module.__name__, name) for name in vars(module) if name.endswith("MAX_TOKENS") and name.isupper()}
    assert found == set(HUNTER_CEILINGS)


# --- R15: refusal codes -----------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("status, aws_code, code", [
    (403, "AccessDeniedException", "ai_key_refused"),
    (403, "UnrecognizedClientException", "ai_key_refused"),
    (403, "ExpiredTokenException", "ai_key_refused"),
    (403, "InvalidSignatureException", "ai_key_refused"),
    (401, "SomethingNewException", "ai_key_refused"),
    (429, "ThrottlingException", "ai_key_throttled"),
    (400, "ServiceQuotaExceededException", "ai_key_throttled"),
    (503, "ServiceUnavailableException", "ai_key_throttled"),
    (429, "TooManyRequestsException", "ai_key_throttled"),
    (404, "ResourceNotFoundException", "ai_key_model_unavailable"),
    (400, "ValidationException", "ai_key_model_unavailable"),
    (429, "ModelNotReadyException", "ai_key_model_unavailable"),
])
async def test_aws_refusals_map_to_key_codes(bedrock, status, aws_code, code):
    bedrock["answers"] = [_error(status, aws_code)]
    with pytest.raises(BedrockKeyError) as raised:
        await bedrock_service.bedrock_service.converse_json(
            [{"role": "user", "content": "hi"}], max_tokens=10, target=_target()
        )
    assert raised.value.code == code


@pytest.mark.asyncio
async def test_any_other_failure_propagates_as_before(bedrock):
    bedrock["answers"] = [_error(500, "InternalServerException")]
    with pytest.raises(ClientError):
        await bedrock_service.bedrock_service.converse_json(
            [{"role": "user", "content": "hi"}], max_tokens=10, target=_target()
        )
    bedrock["answers"] = [_ok("not json at all")]
    with pytest.raises(ValueError):
        await bedrock_service.bedrock_service.converse_json(
            [{"role": "user", "content": "hi"}], max_tokens=10, target=_target()
        )


@pytest.mark.asyncio
async def test_without_a_target_the_system_client_and_model_are_used(monkeypatch):
    seen = {}

    class _SystemClient:
        def converse(self, **request):
            seen.update(request)
            return _ok()[1]

    def no_user_client(_target):
        raise AssertionError("the System key built a user-key client")

    monkeypatch.setattr(bedrock_service, "user_key_client", no_user_client)
    monkeypatch.setattr(bedrock_service.bedrock_service, "_client", _SystemClient())
    result = await bedrock_service.bedrock_service.converse_json([{"role": "user", "content": "hi"}], max_tokens=10)
    assert seen["modelId"] == bedrock_service.HUNTER_MODEL_ID == result.model_id


# --- Models that refuse sampling parameters ---------------------------------------


SAMPLING_REFUSAL = (400, {"__type": "ValidationException", "message": "`temperature` is not supported on this model"})
HI = [{"role": "user", "content": "hi"}]


@pytest.mark.asyncio
async def test_a_user_key_model_refusing_sampling_is_asked_again_without_it(bedrock):
    bedrock["answers"] = [SAMPLING_REFUSAL, _ok()]
    result = await bedrock_service.bedrock_service.converse_json(HI, max_tokens=10, target=_target())
    assert result.data == {"ok": True}
    first, second = (_body(request) for request in bedrock["requests"])
    assert first["inferenceConfig"]["temperature"] == pytest.approx(0.2)
    assert second["inferenceConfig"] == {"maxTokens": 10}


@pytest.mark.asyncio
async def test_a_refusal_on_the_sampling_retry_still_maps_to_a_key_code(bedrock):
    bedrock["answers"] = [SAMPLING_REFUSAL]
    with pytest.raises(BedrockKeyError) as raised:
        await bedrock_service.bedrock_service.converse_json(HI, max_tokens=10, target=_target())
    assert raised.value.code == "ai_key_model_unavailable"
    assert len(bedrock["requests"]) == 2


@pytest.mark.asyncio
async def test_a_validation_failure_about_anything_else_is_not_retried(bedrock):
    bedrock["answers"] = [_error(400, "ValidationException")]
    with pytest.raises(BedrockKeyError):
        await bedrock_service.bedrock_service.converse_json(HI, max_tokens=10, target=_target())
    assert len(bedrock["requests"]) == 1


class _RefusingSystemClient:
    def __init__(self, message):
        self.message = message
        self.requests = []

    def converse(self, **request):
        self.requests.append(request)
        if len(self.requests) == 1:
            error = {"Error": {"Code": "ValidationException", "Message": self.message}}
            raise ClientError(error, "Converse")
        return _ok()[1]


@pytest.mark.parametrize(
    "message", ["temperature and top_p cannot both be set", "topP is not supported", "Sampling parameters are removed"]
)
@pytest.mark.asyncio
async def test_the_system_key_retries_a_sampling_refusal(monkeypatch, message):
    client = _RefusingSystemClient(message)
    monkeypatch.setattr(bedrock_service.bedrock_service, "_client", client)
    result = await bedrock_service.bedrock_service.converse_json(HI, max_tokens=10)
    assert result.data == {"ok": True}
    assert "temperature" in client.requests[0]["inferenceConfig"]
    assert client.requests[1]["inferenceConfig"] == {"maxTokens": 10}


@pytest.mark.asyncio
async def test_the_system_key_does_not_retry_another_validation_failure(monkeypatch):
    client = _RefusingSystemClient("The provided model identifier is invalid")
    monkeypatch.setattr(bedrock_service.bedrock_service, "_client", client)
    with pytest.raises(ClientError):
        await bedrock_service.bedrock_service.converse_json(HI, max_tokens=10)
    assert len(client.requests) == 1


@pytest.mark.asyncio
async def test_the_probe_sends_no_sampling(bedrock):
    await bedrock_service.bedrock_service.probe_key(_target())
    for request in bedrock["requests"]:
        assert set(_body(request)["inferenceConfig"]) == {"maxTokens"}
