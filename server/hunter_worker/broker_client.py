"""The worker's side of the secrets broker (R51, R52).

One request in flight at a time over the API's Unix socket, framed by
`broker_protocol`. The broker closes a connection that stays silent for its
read timeout, so the client reconnects on demand - with a short backoff, and
proactively when the connection has idled close to that timeout. A refusal
comes back as `BrokerError(code)`; a code in `STOP_CODES` means the job must
stop at once, before any click.

Nothing here logs an argument or a result: they carry answers and codes.
"""

import asyncio
import itertools
import time
from typing import Any, Optional

from server.services.hunter import broker_protocol as protocol

IDLE_RECONNECT_SECONDS = protocol.READ_TIMEOUT_SECONDS - 2
CALL_TIMEOUT_SECONDS = 30.0
CONNECT_ATTEMPTS = 3
BACKOFF_SECONDS = 0.5


class BrokerError(Exception):
    """The broker refused, or could not be reached (`unavailable`)."""

    UNAVAILABLE = "unavailable"

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code

    @property
    def stop(self) -> bool:
        return self.code in protocol.STOP_CODES


class BrokerClient:
    def __init__(self, path: str, *, call_timeout: float = CALL_TIMEOUT_SECONDS):
        self.path = path
        self.call_timeout = call_timeout
        self._reader: Optional[asyncio.StreamReader] = None
        self._writer: Optional[asyncio.StreamWriter] = None
        self._last_used = 0.0
        self._lock = asyncio.Lock()
        self._ids = itertools.count(1)

    async def _connect(self) -> None:
        await self.close()
        delay = BACKOFF_SECONDS
        for attempt in range(CONNECT_ATTEMPTS):
            try:
                self._reader, self._writer = await asyncio.open_unix_connection(self.path)
                self._last_used = time.monotonic()
                return
            except OSError:
                if attempt == CONNECT_ATTEMPTS - 1:
                    break
                await asyncio.sleep(delay)
                delay *= 2
        raise BrokerError(BrokerError.UNAVAILABLE)

    async def close(self) -> None:
        writer, self._reader, self._writer = self._writer, None, None
        if writer is not None:
            writer.close()
            try:
                await writer.wait_closed()
            except (OSError, ConnectionError):
                pass

    async def _exchange(self, message: dict[str, Any]) -> dict[str, Any]:
        if self._writer is None or time.monotonic() - self._last_used > IDLE_RECONNECT_SECONDS:
            await self._connect()
        await protocol.write_frame(self._writer, message)
        reply = await protocol.read_frame(self._reader, timeout=self.call_timeout)
        self._last_used = time.monotonic()
        if reply is None:
            raise ConnectionError("broker closed the connection")
        return reply

    async def call(self, op: str, args: Optional[dict[str, Any]] = None) -> Any:
        request_id = next(self._ids)
        message = protocol.request(request_id, op, args)
        async with self._lock:
            reply = None
            for attempt in range(2):
                try:
                    reply = await self._exchange(message)
                    break
                except (ConnectionError, OSError, protocol.FrameError, asyncio.IncompleteReadError):
                    await self.close()
                    if attempt == 1:
                        raise BrokerError(BrokerError.UNAVAILABLE) from None
        try:
            reply_id, ok, value = protocol.parse_reply(reply)
        except protocol.FrameError:
            await self.close()
            raise BrokerError(BrokerError.UNAVAILABLE) from None
        if reply_id != request_id:
            await self.close()
            raise BrokerError(BrokerError.UNAVAILABLE)
        if not ok:
            raise BrokerError(value)
        return value

    # --- typed operations -------------------------------------------------------------

    async def ping(self, worker_id: str, version: str) -> Any:
        return await self.call("ping", {"worker_id": worker_id, "version": version})

    async def profile_fields(self, subject: dict, lease_token: str) -> dict[str, Any]:
        return await self.call("profile_fields", {"subject": subject, "lease_token": lease_token})

    async def resolve_fields(self, subject: dict, lease_token: str, fields: list[dict]) -> list[dict]:
        result = await self.call(
            "resolve_fields", {"subject": subject, "lease_token": lease_token, "fields": fields}
        )
        return list((result or {}).get("fields") or [])

    async def report_needs_input(self, subject: dict, lease_token: str, questions: list[dict]) -> Any:
        return await self.call(
            "report_needs_input", {"subject": subject, "lease_token": lease_token, "questions": questions}
        )

    async def pre_click(self, subject: dict, lease_token: str, document_sha256: Optional[str] = None) -> dict:
        args: dict[str, Any] = {"subject": subject, "lease_token": lease_token}
        if document_sha256:
            args["document_sha256"] = document_sha256
        return await self.call("pre_click", args)

    async def complete_submission(self, subject: dict, lease_token: str, proof: dict) -> Any:
        return await self.call(
            "complete_submission", {"subject": subject, "lease_token": lease_token, "proof": proof}
        )

    # --- Workday (R70-R72). The subject is `{"kind": "account", "id": ...}` for an
    # account job and `{"kind": "application", "id": ...}` while applying. -----------

    async def portal_credentials(self, subject: dict, lease_token: str, purpose: str, origin: str) -> dict:
        """`{login_email, username, password}`, released only for the tenant's own
        origin. `purpose='login'` spends the account's one attempt before it
        answers, so the caller must report the result with `portal_login_result`."""
        return await self.call(
            "portal_credentials",
            {"subject": subject, "lease_token": lease_token, "purpose": purpose, "origin": origin},
        )

    async def portal_account_created(self, subject: dict, lease_token: str, details_used: dict) -> Any:
        return await self.call(
            "portal_account_created",
            {"subject": subject, "lease_token": lease_token, "details_used": details_used},
        )

    async def portal_account_verified(self, subject: dict, lease_token: str) -> Any:
        return await self.call("portal_account_verified", {"subject": subject, "lease_token": lease_token})

    async def portal_login_result(self, subject: dict, lease_token: str, ok: bool) -> Any:
        return await self.call(
            "portal_login_result", {"subject": subject, "lease_token": lease_token, "ok": bool(ok)}
        )

    async def mail_code(
        self, subject: dict, lease_token: str, kind: Optional[str] = None, origin_host: Optional[str] = None
    ) -> dict:
        args: dict[str, Any] = {"subject": subject, "lease_token": lease_token}
        if kind:
            args["kind"] = kind
        if origin_host:
            args["origin_host"] = origin_host
        return await self.call("mail_code", args)

    async def portal_status_rows(self, subject: dict, lease_token: str, rows: list[dict]) -> dict:
        """MyGreenhouse's applications list for the API to match (R99): an
        account subject with a live lease; `{rows, matched, suggested}`."""
        return await self.call(
            "portal_status_rows", {"subject": subject, "lease_token": lease_token, "rows": rows[:100]}
        )
