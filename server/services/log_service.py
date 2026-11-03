import asyncio
import json
import os
import re
from datetime import datetime, timezone
from typing import Any, Dict, List, Literal, Optional, Tuple
from urllib.parse import urlparse

import structlog

from server.config.settings import LOGS_REDIS_URL
from server.schemas.admin_logs import AdminLogsResponse, LogItem

logger = structlog.get_logger(__name__)

# Sanitization regexes: scrubs credentials, bearer tokens, passwords, and secrets
# before log lines leave the server.
_BEARER_PATTERN = re.compile(r"(Bearer\s+)[A-Za-z0-9\-._~+/]+=*", re.IGNORECASE)
_AUTH_HEADER_PATTERN = re.compile(r"(?i)(authorization\s*:\s*(?:bearer\s+)?)[A-Za-z0-9\-._~+/]+=*")
_SENSITIVE_KV_PATTERN = re.compile(
    r'(?i)("?(?:password|token|secret|cookie|access_token|refresh_token)"?\s*[:=]\s*"?)[^",\s}]+("?)'
)
_AWS_KEY_PATTERN = re.compile(r"AKIA[0-9A-Z]{16}")
_REDACTED = "[redacted]"


def sanitize_text(text: str) -> str:
    """Scrub tokens, passwords, and sensitive strings from a log message."""
    if not text:
        return ""
    text = _AUTH_HEADER_PATTERN.sub(r"\1" + _REDACTED, text)
    text = _BEARER_PATTERN.sub(r"\1" + _REDACTED, text)
    text = _SENSITIVE_KV_PATTERN.sub(r"\1" + _REDACTED + r"\2", text)
    text = _AWS_KEY_PATTERN.sub("[redacted-aws-key]", text)
    return text


def sanitize_data(data: Any) -> Any:
    """Recursively scrub strings and dicts in raw structured metadata."""
    if isinstance(data, str):
        return sanitize_text(data)
    if isinstance(data, dict):
        return {
            k: (_REDACTED if any(s in k.lower() for s in ("password", "secret", "token", "auth", "cookie")) else sanitize_data(v))
            for k, v in data.items()
        }
    if isinstance(data, (list, tuple)):
        return [sanitize_data(x) for x in data]
    return data


def _parse_timestamp(val: Any) -> datetime:
    """Parse various timestamp representations into a tz-aware UTC datetime."""
    if isinstance(val, (int, float)):
        # Unix timestamp in seconds or milliseconds
        if val > 1e11:
            val = val / 1000.0
        return datetime.fromtimestamp(val, tz=timezone.utc)
    if isinstance(val, str):
        val_clean = val.replace("Z", "+00:00")
        try:
            dt = datetime.fromisoformat(val_clean)
            return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
        except ValueError:
            pass
    return datetime.now(timezone.utc)


def _normalize_log_record(raw_entry: Any, entry_id: str) -> LogItem:
    """Converts a raw JSON object or string from Valkey into a standardized LogItem."""
    parsed: Dict[str, Any] = {}
    if isinstance(raw_entry, str):
        try:
            parsed = json.loads(raw_entry)
        except Exception:
            parsed = {"message": raw_entry}
    elif isinstance(raw_entry, dict):
        parsed = dict(raw_entry)

    service_name = str(parsed.get("service") or parsed.get("unit") or parsed.get("_SYSTEMD_UNIT") or "system").lower()
    if "fastapi" in service_name:
        service_name = "fastapi"
    elif "httpd" in service_name or "apache" in service_name:
        service_name = "httpd"
    elif "alembic" in service_name:
        service_name = "alembic"
    else:
        service_name = "system"

    level = str(parsed.get("level") or parsed.get("severity") or parsed.get("status") or "INFO").upper()
    if level in ("WARN", "WARNING"):
        level = "WARNING"
    elif level in ("ERR", "ERROR", "CRITICAL", "FATAL"):
        level = "ERROR"
    elif level in ("DEBUG", "TRACE"):
        level = "DEBUG"
    else:
        level = "INFO"

    msg = str(parsed.get("message") or parsed.get("event") or parsed.get("msg") or parsed.get("log") or "")
    if not msg and parsed:
        # Fall back to compact json representation if no distinct message field
        msg = json.dumps({k: v for k, v in parsed.items() if k not in ("timestamp", "@timestamp", "host")})

    timestamp = _parse_timestamp(parsed.get("timestamp") or parsed.get("@timestamp") or parsed.get("time"))
    host = parsed.get("host") or parsed.get("hostname")

    # Exclude redundant root fields from metadata
    extra_metadata = {
        k: v
        for k, v in parsed.items()
        if k not in ("message", "event", "msg", "log", "service", "level", "timestamp", "@timestamp", "host")
    }

    return LogItem(
        id=entry_id,
        timestamp=timestamp,
        service=service_name,
        level=level,
        message=sanitize_text(msg),
        host=str(host) if host else None,
        raw=sanitize_data(extra_metadata) if extra_metadata else None,
    )


class ValkeyLogClient:
    """Minimal, robust async RESP client for Valkey and Redis.

    Works without external python dependencies using standard asyncio streams.
    """

    def __init__(self, url: str):
        self.url = url or "redis://127.0.0.1:6379/0"
        parsed = urlparse(self.url)
        self.host = parsed.hostname or "127.0.0.1"
        self.port = parsed.port or 6379

    async def _send_command(self, *args: str) -> Any:
        """Send a RESP command and parse the response."""
        reader, writer = await asyncio.wait_for(
            asyncio.open_connection(self.host, self.port),
            timeout=1.5,
        )
        try:
            # Build RESP array
            lines = [f"*{len(args)}\r\n"]
            for arg in args:
                encoded = str(arg).encode("utf-8")
                lines.append(f"${len(encoded)}\r\n{str(arg)}\r\n")
            writer.write("".join(lines).encode("utf-8"))
            await writer.drain()

            return await self._read_resp(reader)
        finally:
            writer.close()
            try:
                await writer.wait_closed()
            except Exception:
                pass

    async def _read_resp(self, reader: asyncio.StreamReader) -> Any:
        line = await reader.readline()
        if not line:
            return None
        prefix = chr(line[0])
        content = line[1:-2].decode("utf-8", errors="replace")

        if prefix == "+":  # Simple string
            return content
        if prefix == "-":  # Error
            raise RuntimeError(f"Valkey error: {content}")
        if prefix == ":":  # Integer
            return int(content)
        if prefix == "$":  # Bulk string
            length = int(content)
            if length == -1:
                return None
            data = await reader.readexactly(length + 2)
            return data[:-2].decode("utf-8", errors="replace")
        if prefix == "*":  # Array
            count = int(content)
            if count == -1:
                return None
            items = []
            for _ in range(count):
                items.append(await self._read_resp(reader))
            return items
        return content

    async def fetch_recent_logs(self, limit: int = 100) -> Tuple[List[str], int, str]:
        """Fetches recent log entries from logs:list or logs:stream."""
        # 1. Try logs:list (from Vector redis sink data_type=list)
        try:
            raw_list = await self._send_command("LRANGE", "logs:list", "0", str(limit - 1))
            total_len = await self._send_command("LLEN", "logs:list")
            if raw_list and isinstance(raw_list, list):
                return raw_list, int(total_len or len(raw_list)), "logs:list"
        except Exception:
            pass

        # 2. Try logs:stream (if stream is used)
        try:
            stream_entries = await self._send_command("XREVRANGE", "logs:stream", "+", "-", "COUNT", str(limit))
            total_stream_len = await self._send_command("XLEN", "logs:stream")
            if stream_entries and isinstance(stream_entries, list):
                # Format of stream entry: [ [id, [k1, v1, k2, v2, ...]], ... ]
                extracted: List[str] = []
                for item in stream_entries:
                    if isinstance(item, list) and len(item) == 2:
                        entry_id, fields = item[0], item[1]
                        if isinstance(fields, list):
                            field_dict = {}
                            for i in range(0, len(fields) - 1, 2):
                                field_dict[fields[i]] = fields[i + 1]
                            field_dict["_stream_id"] = entry_id
                            extracted.append(json.dumps(field_dict))
                return extracted, int(total_stream_len or len(extracted)), "logs:stream"
        except Exception:
            pass

        return [], 0, "logs:list"


async def get_admin_logs(
    service: Optional[str] = None,
    level: Optional[str] = None,
    query: Optional[str] = None,
    limit: int = 50,
    offset: int = 0,
) -> AdminLogsResponse:
    """Fetches, sanitizes, and filters operational logs from Valkey/Redis."""
    limit = max(1, min(limit, 200))
    client = ValkeyLogClient(LOGS_REDIS_URL)

    raw_items: List[str] = []
    total_count: int = 0
    key_name: str = "logs:list"
    status_str: Literal["connected", "unconfigured", "empty", "error"] = "connected"

    try:
        raw_items, total_count, key_name = await client.fetch_recent_logs(limit=limit * 3)
        if not raw_items:
            status_str = "empty"
    except Exception as exc:
        logger.warning("Valkey log store unreachable or unconfigured", error=str(exc))
        status_str = "unconfigured"
        # Return fallback mock items in test/development when store is unconfigured
        if os.getenv("TESTING") == "true" or not raw_items:
            return AdminLogsResponse(
                status=status_str,
                key=key_name,
                total_buffered=0,
                has_more=False,
                logs=[],
            )

    normalized_logs: List[LogItem] = []
    for idx, item in enumerate(raw_items):
        log_obj = _normalize_log_record(item, entry_id=f"log-{idx}")
        normalized_logs.append(log_obj)

    # Apply filters
    filtered_logs = normalized_logs

    if service and service.lower() != "all":
        service_target = service.strip().lower()
        filtered_logs = [log for log in filtered_logs if log.service == service_target]

    if level and level.upper() != "ALL":
        level_target = level.strip().upper()
        # Level hierarchy filtering
        level_order = {"DEBUG": 10, "INFO": 20, "WARNING": 30, "ERROR": 40, "CRITICAL": 50}
        min_threshold = level_order.get(level_target, 20)
        filtered_logs = [log for log in filtered_logs if level_order.get(log.level, 20) >= min_threshold]

    if query and query.strip():
        q = query.strip().lower()
        filtered_logs = [
            log
            for log in filtered_logs
            if (q in log.message.lower())
            or (log.host and q in log.host.lower())
            or (log.raw and q in json.dumps(log.raw).lower())
        ]

    # Paginate / slice
    sliced = filtered_logs[offset : offset + limit]
    has_more = len(filtered_logs) > (offset + limit)

    return AdminLogsResponse(
        status=status_str,
        key=key_name,
        total_buffered=total_count,
        has_more=has_more,
        logs=sliced,
    )
