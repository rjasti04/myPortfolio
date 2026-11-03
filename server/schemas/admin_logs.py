from datetime import datetime
from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, Field

LogLevel = Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"]
LogService = Literal["fastapi", "httpd", "alembic", "system"]


class LogItem(BaseModel):
    id: str = Field(..., description="Unique entry ID or sequence identifier")
    timestamp: datetime = Field(..., description="Timestamp of the log entry")
    service: str = Field(default="system", description="Originating service: fastapi, httpd, alembic, system")
    level: str = Field(default="INFO", description="Normalized log level: DEBUG, INFO, WARNING, ERROR, CRITICAL")
    message: str = Field(..., description="Log message text with sensitive tokens scrubbed")
    host: Optional[str] = Field(default=None, description="Host or EC2 instance identifier")
    raw: Optional[Dict[str, Any]] = Field(default=None, description="Additional structured metadata")


class AdminLogsResponse(BaseModel):
    status: Literal["connected", "unconfigured", "empty", "error"] = Field(
        ..., description="Connection status to the log store"
    )
    key: str = Field(default="logs:list", description="Valkey/Redis key name")
    total_buffered: int = Field(default=0, description="Total number of buffered log entries currently retained")
    has_more: bool = Field(default=False, description="Whether more historical entries exist")
    logs: List[LogItem] = Field(default_factory=list, description="List of log entries matching search criteria")

