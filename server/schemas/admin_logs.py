from datetime import datetime
from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, Field

LogLevel = Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"]
LogService = Literal["fastapi", "httpd", "alembic", "worker", "system"]
LogStoreStatus = Literal["connected", "empty", "unconfigured", "error"]


class LogItem(BaseModel):
    id: str = Field(..., description='SHA-1 prefix of the raw entry; "-n" suffix for in-response duplicates')
    timestamp: Optional[datetime] = Field(default=None, description="Source time of the entry; null when it has none")
    service: LogService = Field(..., description="Originating service")
    level: LogLevel = Field(..., description="Normalized severity")
    message: str = Field(..., description="Log message with sensitive values redacted")
    host: Optional[str] = Field(default=None, description="Host the entry was shipped from")
    request_id: Optional[str] = Field(default=None, description="The API request the entry belongs to")
    raw: Optional[Dict[str, Any]] = Field(default=None, description="Remaining fields, redacted, journald noise removed")


class ServiceSummary(BaseModel):
    service: LogService
    warnings: int
    errors: int = Field(..., description="ERROR plus CRITICAL")


class AdminLogsResponse(BaseModel):
    status: LogStoreStatus = Field(..., description="State of the log store")
    detail: Optional[str] = Field(default=None, description="Fixed reason when status is error or unconfigured")
    key: str = Field(default="logs:list", description="Valkey key the entries are read from")
    total_buffered: int = Field(default=0, description="Entries currently in the buffer")
    scanned: int = Field(default=0, description="Entries examined for this response")
    oldest_scanned_at: Optional[datetime] = Field(default=None, description="Time of the oldest examined entry")
    has_more: bool = Field(default=False, description="Older entries exist beyond the oldest examined one")
    next_cursor: Optional[str] = Field(default=None, description="Pass as `before` to read the next older page")
    gap: bool = Field(default=False, description="`after` id was not found, so the caller should reload")
    summary: Optional[List[ServiceSummary]] = Field(default=None, description="Warnings and errors per service")
    summary_scanned: int = Field(default=0, description="Entries the summary was counted over")
    logs: List[LogItem] = Field(default_factory=list, description="Matching entries, newest first")
