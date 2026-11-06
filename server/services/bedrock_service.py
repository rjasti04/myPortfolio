import json
import re
import time
import logging
import asyncio
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from typing import AsyncGenerator, Callable, Dict, Any, Iterable, List, Optional

import boto3
import botocore.credentials
import botocore.session
import botocore.tokens
from botocore.config import Config
from botocore.exceptions import ClientError
from server.config.resume_context import ABOUT_THIS_SITE, KEY_INFORMATION
from server.config.bedrock import bedrock_config, bedrock_runtime
from server.config.settings import (
    AWS_REGION,
    BEDROCK_QUEUE_PUT_TIMEOUT_SECONDS,
    CHAT_MAX_CONCURRENCY,
    CHAT_STREAM_QUEUE_SIZE,
    DEFAULT_MODEL_ID,
    HUNTER_MODEL_ID,
)
from server.services.hunter.common import (
    AI_KEY_MODEL_UNAVAILABLE,
    AI_KEY_REFUSED,
    AI_KEY_THROTTLED,
)
from server.utils.role_utils import ensure_alternating_roles

logger = logging.getLogger("server.bedrock_service")

# How long the reader thread waits for room in the queue before concluding the
# consumer is gone. Bounds how long a worker thread outlives an abandoned
# request; it never blocks the event loop.
#
# Both of these were hardcoded here while settings.py defined, validated and
# documented BEDROCK_QUEUE_PUT_TIMEOUT_SECONDS and CHAT_STREAM_QUEUE_SIZE for
# exactly this purpose - so the README described two knobs that turned nothing.
_QUEUE_PUT_TIMEOUT_SECONDS = BEDROCK_QUEUE_PUT_TIMEOUT_SECONDS

# Bounded so a fast model cannot buffer an unlimited response in memory while a
# slow client drains it.
_STREAM_QUEUE_SIZE = CHAT_STREAM_QUEUE_SIZE

# Each stream's reader thread lives as long as the model's answer. On the loop's
# default executor (min(32, cpus + 4) threads: 6 on a 2-vCPU host) a handful of
# streams starved every asyncio.to_thread call and the getaddrinfo lookups that
# new database and SMTP connections need. Sized like the boto connection pool,
# so threads still draining after a disconnect (up to the queue-put timeout)
# have room too.
_PUMP_EXECUTOR = ThreadPoolExecutor(
    max_workers=max(10, CHAT_MAX_CONCURRENCY * 2), thread_name_prefix="bedrock-pump"
)

_STREAM_DONE = object()


async def _iter_blocking_stream(
    open_stream: Callable[[], Optional[Iterable[Any]]],
    queue_size: int = _STREAM_QUEUE_SIZE,
) -> AsyncGenerator[Any, None]:
    """Yields items from a blocking iterator without occupying the event loop.

    botocore's EventStream is a synchronous iterator whose `__next__` performs a
    socket read. Iterating it directly inside an async generator - which is what
    this service used to do - pins the event loop for the whole duration of the
    model's response, stalling every other request the worker is handling,
    including SSE keep-alives and the health check the deploy now gates on. The
    interleaved `await asyncio.sleep(0)` calls did not help: the blocking happens
    inside `__next__`, before control ever returns to the loop.

    `open_stream` runs on the worker thread too, so the initial API call is also
    off the loop, and anything it raises is re-raised to the consumer.
    """
    loop = asyncio.get_running_loop()
    queue: asyncio.Queue = asyncio.Queue(maxsize=queue_size)
    stop = threading.Event()

    def _put(item: Any) -> bool:
        """Hands one item to the loop. False means the consumer is gone."""
        try:
            asyncio.run_coroutine_threadsafe(queue.put(item), loop).result(
                timeout=_QUEUE_PUT_TIMEOUT_SECONDS
            )
            return True
        except Exception:
            stop.set()
            return False

    def pump() -> None:
        stream = None
        try:
            stream = open_stream()
            for item in stream or ():
                if stop.is_set() or not _put(item):
                    break
        except BaseException as exc:  # surfaced to the consumer, never swallowed
            _put(exc)
        finally:
            close = getattr(stream, "close", None)
            if callable(close):
                try:
                    close()
                except Exception:
                    pass
            _put(_STREAM_DONE)

    loop.run_in_executor(_PUMP_EXECUTOR, pump)
    try:
        while True:
            item = await queue.get()
            if item is _STREAM_DONE:
                break
            if isinstance(item, BaseException):
                raise item
            yield item
    finally:
        # Tell the reader to stop pulling from Bedrock if the client hung up.
        # The thread exits on its next loop or its next put timeout; it is
        # deliberately not awaited, so tearing down a response stays non-blocking.
        stop.set()

# The persona's facts are generated from content/resume.json, not typed here.
# The hand-maintained version drifted: it told visitors the frontend was built
# with Three.js, which this repository has never contained, and it predated the
# arcade, the bracket predictors and the entire auth tier. Anything factual
# belongs in content/resume.json; only the instructions live in this file.
DEFAULT_SYSTEM_PROMPT = f"""You are the AI Assistant for Rajeev Jasti's Portfolio Website.
You provide helpful, accurate, and professional information about Rajeev Jasti's software engineering background, full-stack projects, architecture experience, and technical skills.

Key Information about Rajeev Jasti:
{KEY_INFORMATION}
About this website, when a visitor asks what it is built with:
{ABOUT_THIS_SITE}
Architectural Decisions & Engineering Standards:
- Single-page application built deliberately with native browser capabilities, standard Web APIs, and modular vanilla JavaScript ES modules.
- Zero third-party asset runtime dependencies: all typography, iconography, and vendored libraries (DOMPurify, marked) are self-hosted to ensure fast initial paint, privacy, and full CSP compliance.
- High-concurrency async backend: FastAPI with asyncpg, connection pooling, and strict schema validation through Pydantic v2.
- Secure AI streaming: Amazon Bedrock integration using Server-Sent Events (SSE) with server-enforced concurrency slots and token budget ceilings.
- Robust security model: Content Security Policy with pinned script hashes, per-IP rate limiting, JWT authentication with refresh-token rotation, TOTP two-factor authentication, and Have I Been Pwned breach screening.
- Comprehensive testing & continuous integration: strict linting, automated unit/integration test suites, and schema migration drift checks running in CI.

Answer questions about this site from the facts above and nothing else. If you are asked
about a technology that is not listed there, say it is not used rather than guessing - a
visitor asking what the site is built with is often reading the source alongside your answer.

Always maintain a professional, concise, and engaging tone. Format output using clean Markdown syntax when helpful.
"""

# Every Hunter `*_MAX_TOKENS` is at most this, and a user's own key must answer
# a call this long before it is saved (ADR-030, probe call 1).
HUNTER_LONGEST_ANSWER_TOKENS = 8192

BEARER_TOKEN_VARIABLE = "AWS_BEARER_TOKEN_BEDROCK"

_REFUSED_CODES = frozenset({
    "AccessDeniedException", "UnrecognizedClientException", "ExpiredTokenException", "InvalidSignatureException",
})
_THROTTLED_CODES = frozenset({
    "ThrottlingException", "ServiceQuotaExceededException", "ServiceUnavailableException", "TooManyRequestsException",
})
_MODEL_UNAVAILABLE_CODES = frozenset({"ResourceNotFoundException", "ValidationException", "ModelNotReadyException"})
# A model that takes no sampling parameters refuses them by name.
_SAMPLING_PARAMETER = re.compile(r"temperature|top[_ ]?p\b|sampling", re.IGNORECASE)


@dataclass(frozen=True)
class BedrockTarget:
    """A user's own Bedrock API key (ADR-030). Plaintext lives only for the call."""

    key_id: uuid.UUID
    api_key: str = field(repr=False)
    region: str
    model_id: str
    reads_documents: bool


class BedrockKeyError(Exception):
    """A user-key call AWS refused; `.code` is an `ai_key_*` reason code."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def _error_code(exc: ClientError) -> str:
    return str((exc.response or {}).get("Error", {}).get("Code", ""))


def map_key_error(exc: ClientError) -> Optional[str]:
    """The `ai_key_*` code for a refused user-key call, or None when it is not
    one AWS's answer pins on the key, the quota or the model."""
    code = _error_code(exc)
    if code in _REFUSED_CODES:
        return AI_KEY_REFUSED
    if code in _THROTTLED_CODES:
        return AI_KEY_THROTTLED
    if code in _MODEL_UNAVAILABLE_CODES:
        return AI_KEY_MODEL_UNAVAILABLE
    status = (exc.response or {}).get("ResponseMetadata", {}).get("HTTPStatusCode")
    if status in (401, 403):
        return AI_KEY_REFUSED
    return None


def _user_key_session(api_key: str) -> botocore.session.Session:
    """A private botocore session that can only authenticate with `api_key`.

    The token provider reads a dict of its own, never `os.environ`, so two
    users' calls cannot race on a process-global variable. The credential
    resolver has no providers at all, so the instance role (or any access key
    in the environment) can never sign a user-key call: a missing token fails
    with `NoAuthTokenError` instead of falling back to SigV4.
    """
    session = botocore.session.Session()
    session.register_component("credential_provider", botocore.credentials.CredentialResolver(providers=[]))
    environ = {BEARER_TOKEN_VARIABLE: api_key} if api_key else {}
    session.register_component(
        "token_provider",
        botocore.tokens.TokenProviderChain(providers=[botocore.tokens.ScopedEnvTokenProvider(session, environ=environ)]),
    )
    return session


def user_key_client(target: BedrockTarget):
    """A bedrock-runtime client for one user-key call. Blocking (it builds a
    botocore session): call it on the worker thread, with the call itself."""
    # The endpoint is pinned and configured overrides (AWS_ENDPOINT_URL*, a
    # config file's endpoint_url) are ignored: a user's key goes to AWS's own
    # regional Bedrock endpoint and nowhere else.
    return _user_key_session(target.api_key).create_client(
        "bedrock-runtime",
        region_name=target.region,
        endpoint_url=f"https://bedrock-runtime.{target.region}.amazonaws.com",
        config=bedrock_config.merge(
            Config(auth_scheme_preference="httpBearerAuth", ignore_configured_endpoint_urls=True)
        ),
    )


def _refuses_sampling(exc: ClientError) -> bool:
    """Whether AWS refused the request for naming a sampling parameter."""
    message = str((exc.response or {}).get("Error", {}).get("Message", ""))
    return _error_code(exc) == "ValidationException" and _SAMPLING_PARAMETER.search(message) is not None


def _without_sampling(request: Dict[str, Any]) -> Dict[str, Any]:
    config = {key: value for key, value in request["inferenceConfig"].items() if key not in ("temperature", "topP")}
    return {**request, "inferenceConfig": config}


def _converse_tolerant(converse, request: Dict[str, Any]) -> Dict[str, Any]:
    """One Converse call, retried once without sampling when the model refuses
    it. Users can name any model, so this asks the model rather than keeping a
    table of which ones take a temperature. Blocking."""
    try:
        return converse(**request)
    except ClientError as exc:
        if not _refuses_sampling(exc):
            raise
    logger.info(f"Retrying Converse without sampling on {request.get('modelId')}")
    return converse(**_without_sampling(request))


def _converse_with_key(target: BedrockTarget, request: Dict[str, Any]) -> Dict[str, Any]:
    """One Converse call on the user's key. Blocking. A refusal AWS pins on
    the key, its quota or the model becomes `BedrockKeyError`; anything else
    (timeouts, connection errors) propagates unchanged."""
    client = user_key_client(target)
    try:
        return _converse_tolerant(client.converse, {**request, "modelId": target.model_id})
    except ClientError as exc:
        code = map_key_error(exc)
        if code is None:
            raise
        raise BedrockKeyError(code) from None


def _minimal_pdf() -> bytes:
    """A valid one-page PDF reading "Hunter probe", built with exact xref
    offsets so a strict parser accepts it. Under 1 KB."""
    stream = b"BT /F1 12 Tf 72 720 Td (Hunter probe) Tj ET"
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R "
        b"/Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for number, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += str(number).encode() + b" 0 obj\n" + body + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 " + str(len(objects) + 1).encode() + b"\n0000000000 65535 f \n"
    for offset in offsets:
        out += f"{offset:010d} 00000 n \n".encode()
    out += b"trailer\n<< /Size " + str(len(objects) + 1).encode() + b" /Root 1 0 R >>\nstartxref\n"
    out += str(xref).encode() + b"\n%%EOF\n"
    return bytes(out)


PROBE_PDF = _minimal_pdf()
PROBE_SYSTEM = (
    "You are checking that this model is reachable for a resume assistant. "
    'Answer with the JSON object {"ok": true} and nothing else.'
)
PROBE_PROMPT = "Reply now."
PROBE_DOCUMENT_PROMPT = "Reply with the words the attached document contains."
PROBE_DOCUMENT_MAX_TOKENS = 16


class BedrockService:
    """Service wrapper for AWS Bedrock runtime with prompt caching and streaming."""

    def __init__(self, region_name: Optional[str] = None, default_model_id: Optional[str] = None):
        # Defaults come from settings, which requires them; hardcoded fallbacks
        # here meant a misconfigured deployment silently billed a different
        # region or model than the operator intended.
        self.region_name = region_name or AWS_REGION
        self.default_model_id = default_model_id or DEFAULT_MODEL_ID
        self._client = None

    @property
    def client(self):
        """The configured bedrock-runtime client.

        This used to build its own with `boto3.client(...)` and no Config, so
        the chat path - the only one that actually streams inference - ran on
        botocore defaults: a 60s read timeout instead of BEDROCK_TIMEOUT_SECONDS
        and no retry policy. Meanwhile config/bedrock.py built a properly tuned
        client that nothing imported. A hung Bedrock connection therefore held
        one of the CHAT_MAX_CONCURRENCY slots for a minute rather than thirty
        seconds.
        """
        if self._client is None:
            self._client = (
                bedrock_runtime
                if self.region_name == AWS_REGION
                # A caller asking for another region still gets the same timeout
                # and retry policy rather than silently falling back to defaults.
                else boto3.client(
                    "bedrock-runtime",
                    region_name=self.region_name,
                    config=bedrock_config,
                )
            )
        return self._client

    async def stream_chat_response(
        self,
        messages: List[Dict[str, Any]],
        system_prompt: Optional[str] = None,
        model_id: Optional[str] = None,
        session_id: Optional[str] = None,
        max_tokens: int = 4096,
    ) -> AsyncGenerator[Dict[str, Any], None]:
        """
        Stream chat completions from Amazon Bedrock using converse_stream or raw invoke model stream.
        Yields dictionaries containing either delta content or final metrics metadata.

        `session_id` tags the call in Bedrock's model invocation logs so they can
        be filtered by visitor session. It is a log label only: Bedrock keeps
        nothing between calls, so the full history is still sent every turn.
        Pass a validated UUID - the value must match Bedrock's metadata pattern,
        and one that does not fails the whole request.
        """
        target_model = model_id or self.default_model_id
        request_metadata = {"session_id": session_id} if session_id else None
        active_system_prompt = system_prompt or DEFAULT_SYSTEM_PROMPT
        sanitized_messages = ensure_alternating_roles(messages)

        start_time = time.perf_counter()
        first_token_time: Optional[float] = None
        input_tokens = 0
        output_tokens = 0
        cache_read_tokens = 0
        cache_creation_tokens = 0
        total_text_length = 0

        try:
            # Claude models take the raw invoke API because that is the one
            # supporting prompt caching; everything else goes through Converse.
            # This used to also branch on `isinstance(..., MagicMock)`, so the
            # path under test was selected by whether a mock happened to be
            # installed rather than by the model - production behaviour that
            # existed only for the test suite, and which meant the suite never
            # actually exercised Converse for a non-Claude default model.
            is_anthropic_raw = target_model.startswith(("anthropic.", "us.anthropic.", "eu.anthropic."))

            if is_anthropic_raw and hasattr(self.client, "invoke_model_with_response_stream"):
                system_payload = [
                    {
                        "type": "text",
                        "text": active_system_prompt,
                        "cache_control": {"type": "ephemeral"},
                    }
                ]
                payload = {
                    "anthropic_version": "bedrock-2023-05-31",
                    "max_tokens": max_tokens,
                    "temperature": 0.7,
                    "system": system_payload,
                    "messages": sanitized_messages,
                }
                # InvokeModel carries the metadata as a JSON header rather than
                # the map Converse takes.
                invoke_metadata = (
                    {"requestMetadata": json.dumps(request_metadata)} if request_metadata else {}
                )

                def _open_invoke_stream():
                    response = self.client.invoke_model_with_response_stream(
                        modelId=target_model,
                        contentType="application/json",
                        accept="application/json",
                        body=json.dumps(payload),
                        **invoke_metadata,
                    )
                    return response.get("body")

                async for event in _iter_blocking_stream(_open_invoke_stream):
                    chunk = event.get("chunk")
                    if not chunk:
                        continue
                    chunk_data = json.loads(chunk.get("bytes").decode("utf-8"))
                    event_type = chunk_data.get("type")

                    if event_type == "message_start":
                        usage = chunk_data.get("message", {}).get("usage", {})
                        input_tokens = usage.get("input_tokens", 0)
                        cache_read_tokens = usage.get("cache_read_input_tokens", 0)
                        cache_creation_tokens = usage.get("cache_creation_input_tokens", 0)

                    elif event_type == "content_block_delta":
                        text_delta = chunk_data.get("delta", {}).get("text", "")
                        if text_delta:
                            if first_token_time is None:
                                first_token_time = time.perf_counter()
                            total_text_length += len(text_delta)
                            yield {"type": "delta", "text": text_delta}

                    elif event_type == "message_delta":
                        usage = chunk_data.get("usage", {})
                        output_tokens = usage.get("output_tokens", 0)
            else:
                # Universal Bedrock converse_stream API (supports google.gemma-3-4b-it, Llama, Titan, etc.)
                converse_messages = []
                for msg in sanitized_messages:
                    role = msg.get("role", "user")
                    content = msg.get("content", "")
                    if isinstance(content, str):
                        content_blocks = [{"text": content}]
                    elif isinstance(content, list):
                        content_blocks = []
                        for item in content:
                            if isinstance(item, str):
                                content_blocks.append({"text": item})
                            elif isinstance(item, dict) and "text" in item:
                                content_blocks.append({"text": item["text"]})
                    else:
                        content_blocks = [{"text": str(content)}]
                    converse_messages.append({"role": role, "content": content_blocks})

                system_blocks = [{"text": active_system_prompt}] if active_system_prompt else []
                converse_metadata = {"requestMetadata": request_metadata} if request_metadata else {}

                def _open_converse_stream():
                    response = self.client.converse_stream(
                        modelId=target_model,
                        messages=converse_messages,
                        system=system_blocks,
                        inferenceConfig={"maxTokens": max_tokens, "temperature": 0.7},
                        **converse_metadata,
                    )
                    return response.get("stream")

                async for event in _iter_blocking_stream(_open_converse_stream):
                    if "contentBlockDelta" in event:
                        text_delta = event["contentBlockDelta"].get("delta", {}).get("text", "")
                        if text_delta:
                            if first_token_time is None:
                                first_token_time = time.perf_counter()
                            total_text_length += len(text_delta)
                            yield {"type": "delta", "text": text_delta}
                    elif "metadata" in event:
                        usage = event["metadata"].get("usage", {})
                        input_tokens = usage.get("inputTokens", input_tokens)
                        output_tokens = usage.get("outputTokens", output_tokens)
                        cache_read_tokens = usage.get("cacheReadInputTokens", cache_read_tokens)
                        cache_creation_tokens = usage.get("cacheWriteInputTokens", cache_creation_tokens)

            elapsed_ms = round((time.perf_counter() - start_time) * 1000, 2)
            ttft_ms = (
                round((first_token_time - start_time) * 1000, 2)
                if first_token_time is not None
                else None
            )

            if total_text_length == 0 and output_tokens == 0:
                logger.warning(
                    f"Bedrock stream for model {target_model} completed with 0 tokens generated (latency: {elapsed_ms}ms)."
                )

            # Yield final observability metrics payload
            yield {
                "type": "metrics",
                "metrics": {
                    "model_id": target_model,
                    "input_tokens": input_tokens,
                    "output_tokens": output_tokens,
                    "cache_read_tokens": cache_read_tokens,
                    "cache_creation_tokens": cache_creation_tokens,
                    "cache_hit": cache_read_tokens > 0,
                    "latency_ms": elapsed_ms,
                    "ttft_ms": ttft_ms,
                },
            }

        except Exception as e:
            logger.error(f"Error in stream_chat_response for model {target_model}: {e}")
            yield {"type": "error", "error": str(e)}

    async def converse_json(
        self,
        messages: List[Dict[str, Any]],
        *,
        max_tokens: int,
        documents: Optional[List[Dict[str, Any]]] = None,
        system: Optional[str] = None,
        target: Optional[BedrockTarget] = None,
        temperature: float = 0.2,
    ) -> "ConverseJSONResult":
        """One non-streaming Converse call whose answer is a JSON document.

        Hunter's resume parsing, tailoring and mail fallback (ADR-027). The
        model is the server's - HUNTER_MODEL_ID - as every prompt and ceiling
        is (ADR-023): callers pass content, and the server-owned `max_tokens`
        and `temperature` their pass needs, never a model. A model that refuses
        sampling is asked again without it. `documents` (`{"format", "name",
        "bytes"}`) are attached to the first user message as Converse
        DocumentBlocks.

        Runs on a worker thread, like the streaming path, so the call never
        holds the event loop. Raises ValueError when the answer is not JSON.

        `target` is the user's own Bedrock API key (ADR-030): the call then
        runs on a private bearer-auth client in the key's region and on the
        model the user named, and a refusal AWS pins on the key, its quota or
        the model raises `BedrockKeyError`. Prompts and `max_tokens` stay the
        caller's (server-owned) either way.
        """
        converse_messages = [
            {"role": message.get("role", "user"), "content": [{"text": str(message.get("content", ""))}]}
            for message in ensure_alternating_roles(messages)
        ]
        if documents:
            first_user = next(m for m in converse_messages if m["role"] == "user")
            first_user["content"] = [
                {"document": {"format": doc["format"], "name": doc["name"], "source": {"bytes": doc["bytes"]}}}
                for doc in documents
            ] + first_user["content"]
        request: Dict[str, Any] = {
            "modelId": HUNTER_MODEL_ID,
            "messages": converse_messages,
            "inferenceConfig": {"maxTokens": max_tokens, "temperature": temperature},
        }
        if system:
            request["system"] = [{"text": system}]
        if target is None:
            model_id = HUNTER_MODEL_ID
            response = await asyncio.to_thread(_converse_tolerant, self.client.converse, request)
        else:
            model_id = target.model_id
            # The client is built inside the worker thread too: a botocore
            # session costs CPU the event loop should not pay.
            response = await asyncio.to_thread(_converse_with_key, target, request)
        blocks = response.get("output", {}).get("message", {}).get("content", [])
        text = "".join(block.get("text", "") for block in blocks)
        usage = response.get("usage", {})
        if response.get("stopReason") == "max_tokens":
            # The answer was cut off, so its JSON is too; say so rather than
            # leave only the ValueError below.
            logger.warning(f"Converse JSON answer hit max_tokens={max_tokens} on {model_id}")
        return ConverseJSONResult(
            data=extract_json(text),
            input_tokens=int(usage.get("inputTokens", 0) or 0),
            output_tokens=int(usage.get("outputTokens", 0) or 0),
            model_id=model_id,
        )

    async def probe_key(self, target: BedrockTarget) -> bool:
        """Prove a user's key, region and model can do Hunter's work; return
        whether the model reads documents (ADR-030).

        Call 1 carries a system prompt and Hunter's longest answer ceiling,
        and must succeed: every refusal raises `BedrockKeyError` (a
        ValidationException as `ai_key_model_unavailable`). Call 2 attaches a
        tiny PDF: success means the model reads documents, a
        ValidationException means it does not, and any other refusal raises.
        """
        await asyncio.to_thread(
            _converse_with_key,
            target,
            {
                "messages": [{"role": "user", "content": [{"text": PROBE_PROMPT}]}],
                "system": [{"text": PROBE_SYSTEM}],
                "inferenceConfig": {"maxTokens": HUNTER_LONGEST_ANSWER_TOKENS},
            },
        )
        document_request = {
            "messages": [{
                "role": "user",
                "content": [
                    {"document": {"format": "pdf", "name": "probe", "source": {"bytes": PROBE_PDF}}},
                    {"text": PROBE_DOCUMENT_PROMPT},
                ],
            }],
            "inferenceConfig": {"maxTokens": PROBE_DOCUMENT_MAX_TOKENS},
        }
        try:
            await asyncio.to_thread(_probe_documents, target, document_request)
        except _NoDocuments:
            return False
        return True


class _NoDocuments(Exception):
    pass


def _probe_documents(target: BedrockTarget, request: Dict[str, Any]) -> None:
    """Probe call 2: a ValidationException here means "no documents", not a
    broken key, so it is told apart before the usual mapping."""
    client = user_key_client(target)
    try:
        client.converse(**{**request, "modelId": target.model_id})
    except ClientError as exc:
        if _error_code(exc) == "ValidationException":
            raise _NoDocuments() from None
        code = map_key_error(exc)
        if code is None:
            raise
        raise BedrockKeyError(code) from None


@dataclass(frozen=True)
class ConverseJSONResult:
    data: Any
    input_tokens: int
    output_tokens: int
    model_id: str


_FENCE = re.compile(r"^```[a-zA-Z]*\s*|\s*```$")


def _repair_truncated_json(text: str) -> Optional[Any]:
    starts = [i for i in (text.find("{"), text.find("[")) if i >= 0]
    if not starts:
        return None
    s = text[min(starts):]

    stack: list[str] = []
    in_str = False
    escape = False
    for ch in s:
        if escape:
            escape = False
            continue
        if ch == "\\":
            escape = True
            continue
        if ch == "\"":
            in_str = not in_str
            continue
        if not in_str:
            if ch == "{":
                stack.append("}")
            elif ch == "[":
                stack.append("]")
            elif ch in ("}", "]"):
                if stack and stack[-1] == ch:
                    stack.pop()

    if in_str:
        s += "\""

    # Strip any dangling trailing comma
    s = re.sub(r",\s*$", "", s.strip())
    s += "".join(reversed(stack))

    try:
        return json.loads(s)
    except Exception:
        s_fixed = re.sub(r",\s*([\}\]])", r"\1", s)
        try:
            return json.loads(s_fixed)
        except Exception:
            return None


def extract_json(text: str) -> Any:
    """The JSON document in a model answer, fenced or bare."""
    cleaned = _FENCE.sub("", text.strip())
    try:
        return json.loads(cleaned)
    except ValueError:
        pass
    starts = [i for i in (cleaned.find("{"), cleaned.find("[")) if i >= 0]
    if starts:
        start = min(starts)
        end = max(cleaned.rfind("}"), cleaned.rfind("]"))
        if end > start:
            candidate = cleaned[start : end + 1]
            try:
                return json.loads(candidate)
            except ValueError:
                fixed = re.sub(r",\s*([\}\]])", r"\1", candidate)
                try:
                    return json.loads(fixed)
                except ValueError:
                    pass
        repaired = _repair_truncated_json(cleaned[start:])
        if repaired is not None:
            return repaired
    raise ValueError("the model's answer was not JSON")


bedrock_service = BedrockService()


