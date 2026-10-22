import json
import re
import time
import logging
import asyncio
import threading
from dataclasses import dataclass
from typing import AsyncGenerator, Callable, Dict, Any, Iterable, List, Optional

import boto3
from server.config.resume_context import ABOUT_THIS_SITE, KEY_INFORMATION
from server.config.bedrock import bedrock_config, bedrock_runtime
from server.config.settings import (
    AWS_REGION,
    BEDROCK_QUEUE_PUT_TIMEOUT_SECONDS,
    CHAT_STREAM_QUEUE_SIZE,
    DEFAULT_MODEL_ID,
    HUNTER_MODEL_ID,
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

    loop.run_in_executor(None, pump)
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
        max_tokens: int = 2048,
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
    ) -> "ConverseJSONResult":
        """One non-streaming Converse call whose answer is a JSON document.

        Hunter's resume parsing, tailoring and mail fallback (ADR-027). The
        model is the server's - HUNTER_MODEL_ID - as every prompt and ceiling
        is (ADR-023): callers pass content and a `max_tokens` they own, never a
        model or a temperature. `documents` (`{"format", "name", "bytes"}`) are
        attached to the first user message as Converse DocumentBlocks.

        Runs on a worker thread, like the streaming path, so the call never
        holds the event loop. Raises ValueError when the answer is not JSON.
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
            "inferenceConfig": {"maxTokens": max_tokens, "temperature": 0.2},
        }
        if system:
            request["system"] = [{"text": system}]
        response = await asyncio.to_thread(self.client.converse, **request)
        blocks = response.get("output", {}).get("message", {}).get("content", [])
        text = "".join(block.get("text", "") for block in blocks)
        usage = response.get("usage", {})
        if response.get("stopReason") == "max_tokens":
            # The answer was cut off, so its JSON is too; say so rather than
            # leave only the ValueError below.
            logger.warning(f"Converse JSON answer hit max_tokens={max_tokens} on {HUNTER_MODEL_ID}")
        return ConverseJSONResult(
            data=extract_json(text),
            input_tokens=int(usage.get("inputTokens", 0) or 0),
            output_tokens=int(usage.get("outputTokens", 0) or 0),
            model_id=HUNTER_MODEL_ID,
        )


@dataclass(frozen=True)
class ConverseJSONResult:
    data: Any
    input_tokens: int
    output_tokens: int
    model_id: str


_FENCE = re.compile(r"^```[a-zA-Z]*\s*|\s*```$")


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
            try:
                return json.loads(cleaned[start : end + 1])
            except ValueError:
                pass
    raise ValueError("the model's answer was not JSON")


bedrock_service = BedrockService()


