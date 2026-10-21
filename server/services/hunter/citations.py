"""The company brief's citation check (R115). Pure: no I/O, no database.

The model answers `{sections: [{heading, bullets: [{text, source_id, quote}]}]}`.
A bullet is kept only when `source_id` names one of the brief's sources and its
`quote` - 8 to 300 characters - appears verbatim in that source's text, after
both sides are case-folded, their curly quotes and dashes made plain and their
whitespace collapsed. Everything else is dropped and counted, so a brief never
shows a citation it cannot point at.
"""

import re
from typing import Any

QUOTE_MIN_CHARS = 8
QUOTE_MAX_CHARS = 300
MAX_SECTIONS = 8
MAX_BULLETS_PER_SECTION = 8
HEADING_MAX_CHARS = 120
BULLET_MAX_CHARS = 500

_WHITESPACE = re.compile(r"\s+")
_PLAIN = str.maketrans({
    "‘": "'", "’": "'", "‚": "'", "‛": "'", "′": "'",
    "“": '"', "”": '"', "„": '"', "‟": '"', "″": '"',
    "‐": "-", "‑": "-", "‒": "-", "–": "-", "—": "-", "―": "-", "−": "-",
    " ": " ",
})


def normalise(text: str) -> str:
    """Case-folded, curly quotes and dashes made plain, whitespace collapsed."""
    return _WHITESPACE.sub(" ", text.translate(_PLAIN).casefold()).strip()


def quote_found(quote: Any, source_text: str) -> bool:
    if not isinstance(quote, str):
        return False
    needle = normalise(quote)
    if not QUOTE_MIN_CHARS <= len(needle) <= QUOTE_MAX_CHARS:
        return False
    return needle in normalise(source_text)


def _text(value: Any, limit: int) -> str:
    return value.strip()[:limit] if isinstance(value, str) else ""


def check(data: Any, sources: dict[str, str]) -> tuple[list[dict], int]:
    """(kept sections, dropped bullet count) for the model's reply.

    `sources` maps a source id to its stored text. A section whose bullets are
    all dropped is dropped too. Raises ValueError when the reply is not the
    shape asked for at all - a model failure, not a citation one.
    """
    if not isinstance(data, dict) or not isinstance(data.get("sections"), list):
        raise ValueError("the reply has no sections list")
    kept: list[dict] = []
    dropped = 0
    for position, section in enumerate(data["sections"]):
        bullets = section.get("bullets") if isinstance(section, dict) else None
        if not isinstance(bullets, list):
            continue
        heading = _text(section.get("heading"), HEADING_MAX_CHARS)
        if position >= MAX_SECTIONS or not heading:
            dropped += len(bullets)
            continue
        survivors = []
        for bullet in bullets:
            if not isinstance(bullet, dict) or len(survivors) >= MAX_BULLETS_PER_SECTION:
                dropped += 1
                continue
            text = _text(bullet.get("text"), BULLET_MAX_CHARS)
            source_id = bullet.get("source_id")
            quote = bullet.get("quote")
            if not text or not isinstance(source_id, str) or source_id not in sources:
                dropped += 1
                continue
            if not quote_found(quote, sources[source_id]):
                dropped += 1
                continue
            survivors.append({"text": text, "source_id": source_id, "quote": quote.strip()})
        if survivors:
            kept.append({"heading": heading, "bullets": survivors})
    return kept, dropped
