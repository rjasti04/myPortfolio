import os
import logging
from collections import OrderedDict

import structlog

# Secret values a request is handling right now - a revealed or imported portal
# password, an IMAP app password, an OAuth refresh token (Hunter, ADR-027). Code
# never logs one on purpose; this is the net under an exception message or a
# library's repr that might. Bounded, so it cannot grow with traffic.
_REGISTERED_SECRETS: "OrderedDict[str, None]" = OrderedDict()
_MAX_REGISTERED_SECRETS = 256
# Short values would redact ordinary words.
_MIN_SECRET_LENGTH = 8
REDACTED = "[redacted]"


def register_secret(value) -> None:
    """Redact `value` from every log line written after this call."""
    if not isinstance(value, str) or len(value) < _MIN_SECRET_LENGTH:
        return
    _REGISTERED_SECRETS[value] = None
    _REGISTERED_SECRETS.move_to_end(value)
    while len(_REGISTERED_SECRETS) > _MAX_REGISTERED_SECRETS:
        _REGISTERED_SECRETS.popitem(last=False)


def _scrub(value):
    if isinstance(value, str):
        for secret in _REGISTERED_SECRETS:
            if secret in value:
                value = value.replace(secret, REDACTED)
        return value
    if isinstance(value, dict):
        return {key: _scrub(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return type(value)(_scrub(item) for item in value)
    return value


def redact_registered_secrets(logger, method_name, event_dict):
    """structlog processor: replaces every registered secret with `[redacted]`."""
    if not _REGISTERED_SECRETS:
        return event_dict
    return {key: _scrub(value) for key, value in event_dict.items()}


def setup_logging():
    structlog.configure(
        processors=[
            structlog.stdlib.filter_by_level,
            structlog.stdlib.add_logger_name,
            structlog.stdlib.add_log_level,
            structlog.stdlib.PositionalArgumentsFormatter(),
            structlog.processors.TimeStamper(fmt="iso"),
            structlog.processors.StackInfoRenderer(),
            structlog.processors.format_exc_info,
            structlog.processors.UnicodeDecoder(),
            # After format_exc_info, so a secret inside a traceback is caught too.
            redact_registered_secrets,
            structlog.processors.JSONRenderer()
        ],
        context_class=dict,
        logger_factory=structlog.stdlib.LoggerFactory(),
        cache_logger_on_first_use=True,
    )

    logging.basicConfig(
        level=getattr(logging, os.getenv("LOG_LEVEL", "INFO").upper(), logging.INFO),
        format="%(message)s",
    )
    # httpx logs every request's full URL at INFO, and GeoJS's carries visitor
    # addresses in its query (geoip_service): keep both libraries to warnings.
    logging.getLogger("httpx").setLevel(logging.WARNING)
    logging.getLogger("httpcore").setLevel(logging.WARNING)
    # At DEBUG, botocore and urllib3 log each request with its headers, and a
    # user's own Bedrock key (ADR-030) travels as `Authorization: Bearer`. The
    # redactor only sees structlog, so keep both at INFO or above.
    for name in ("botocore", "urllib3"):
        logging.getLogger(name).setLevel(max(logging.INFO, logging.getLogger().level))

logger = structlog.get_logger(__name__)
