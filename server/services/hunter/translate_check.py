"""The translation consistency check (R120). Pure and deterministic: no model
judges a model, and nothing here touches the database.

`check(source, target, protected)` compares a text with its translation:

- **Numbers.** Every number in the source must be in the target, and the
  target may add none. Integers, decimals, percentages, years and amounts are
  compared as values after the locale forms are normalised: `2,000`, `2.000`,
  `2 000` (a plain, no-break or narrow no-break space) and `2000` are one value,
  and so are `1.5` and `1,5`. A minus sign is never read, so `2019-2023` is two
  years, not a year and a negative one.
- **Protected entities.** Each glossary term the source contains, and every
  email address and URL in it, must appear verbatim (case-sensitive) in the
  target.
- **Length.** `len(target) / len(source)` outside 0.5-2.5 fails, or outside the
  target language's own band where its script is denser (`LENGTH_RATIO_BOUNDS`).

A failed check does not block anything: the caller stores the result and the
user decides (spec, "Design decisions (Revision 4)").
"""

import re
from dataclasses import dataclass
from typing import Iterable, Optional

# The target languages Hunter translates into (R119), with the English name
# the server-owned prompts use.
LANGUAGES: dict[str, str] = {
    "es": "Spanish",
    "fr": "French",
    "de": "German",
    "pt": "Portuguese",
    "it": "Italian",
    "nl": "Dutch",
    "pl": "Polish",
    "sv": "Swedish",
    "hi": "Hindi",
    "ja": "Japanese",
    "ko": "Korean",
    "zh": "Chinese (Simplified)",
}

MIN_LENGTH_RATIO = 0.5
MAX_LENGTH_RATIO = 2.5
# Chinese, Japanese and Korean carry an English sentence in far fewer
# characters, so R120's Latin-script band would fail a faithful translation.
LENGTH_RATIO_BOUNDS = {"ja": (0.15, 1.5), "ko": (0.2, 1.5), "zh": (0.15, 1.2)}

_SPACES = "    "
# A run of digit groups joined by `.`, `,` or a space. A Latin letter or digit
# just before it means an identifier (p99, EC2, H1), not a number.
_RAW_NUMBER = re.compile(rf"(?<![A-Za-z0-9])\d+(?:[.,{_SPACES}]\d+)*")
_PIECES = re.compile(rf"(\d+)|([.,])|([{_SPACES}])")
_EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+")
_URL = re.compile(r"(?:https?://|www\.)[^\s<>\"'()\[\]{}]+")
_TRAILING = ".,;:!?"


@dataclass(frozen=True)
class Number:
    value: str
    # For a run grouped by a space: each space-separated piece's own value, so
    # "3 100-person teams" written as "3 equipos de 100 personas" is no issue.
    pieces: tuple[str, ...] = ()


def _integer(digits: str) -> str:
    return str(int(digits))


def _decimal(whole: str, fraction: str) -> str:
    fraction = fraction.rstrip("0")
    return f"{_integer(whole or '0')}.{fraction}" if fraction else _integer(whole or "0")


def _canonical(groups: list[str], marks: list[str]) -> str:
    """One value for digit groups joined by `.`/`,` marks (spaces already
    removed). Thousands grouping is every mark followed by three digits; one
    mark otherwise, or a last mark unlike the rest, is the decimal point;
    anything else (a version, an address) is kept as its dotted groups."""
    if not marks:
        return _integer("".join(groups))
    tails = groups[1:]
    if len(set(marks)) == 1:
        if all(len(tail) == 3 for tail in tails) and (len(marks) > 1 or len(groups[0]) <= 3):
            return _integer("".join(groups))
        if len(marks) == 1:
            return _decimal(groups[0], groups[1])
        return ".".join(_integer(group) for group in groups)
    last = marks[-1]
    if last not in marks[:-1] and len(set(marks[:-1])) == 1 and all(len(tail) == 3 for tail in tails[:-1]):
        return _decimal("".join(groups[:-1]), groups[-1])
    return ".".join(_integer(group) for group in groups)


def _runs(raw: str) -> list[list[tuple[str, str]]]:
    """Split one raw match into numbers: a space joins two groups only as
    thousands grouping (a lead of 1-3 digits, then groups of exactly three,
    before any `.`/`,`), so "in 2019 500 users" stays two numbers."""
    runs: list[list[tuple[str, str]]] = []
    pending_sep = ""
    for digits, mark, space in _PIECES.findall(raw):
        if mark or space:
            pending_sep = mark or space
            continue
        current = runs[-1] if runs else None
        if current is None:
            runs.append([("", digits)])
        elif pending_sep in _SPACES:
            seps = [sep for sep, _ in current[1:]]
            grouped = (
                not any(sep in ".," for sep in seps)
                and len(current[0][1]) <= 3
                and all(len(group) == 3 for _, group in current[1:])
                and len(digits) == 3
            )
            if grouped:
                current.append((pending_sep, digits))
            else:
                runs.append([("", digits)])
        else:
            current.append((pending_sep, digits))
        pending_sep = ""
    return runs


def extract_numbers(text: str) -> list[Number]:
    found = []
    for match in _RAW_NUMBER.finditer(text or ""):
        for run in _runs(match.group()):
            groups = [group for _, group in run]
            marks = [sep for sep, _ in run[1:] if sep in ".,"]
            # Spaces are grouping only: drop them, keeping the `.`/`,` marks
            # between the groups they separate.
            merged_groups, merged_marks = [run[0][1]], []
            for sep, group in run[1:]:
                if sep in ".,":
                    merged_groups.append(group)
                    merged_marks.append(sep)
                else:
                    merged_groups[-1] += group
            value = _canonical(merged_groups, merged_marks)
            spaced = any(sep and sep in _SPACES for sep, _ in run[1:])
            pieces = tuple(_integer(group) for group in groups) if spaced and not marks else ()
            found.append(Number(value, pieces))
    return found


def number_forms(text: str) -> set[str]:
    """Every value a text's numbers may stand for, space-grouped pieces included."""
    forms: set[str] = set()
    for number in extract_numbers(text):
        forms.add(number.value)
        forms.update(number.pieces)
    return forms


def _unmatched(numbers: list[Number], other_forms: set[str]) -> list[str]:
    missing = set()
    for number in numbers:
        if number.value in other_forms:
            continue
        if number.pieces and all(piece in other_forms for piece in number.pieces):
            continue
        missing.add(number.value)
    return sorted(missing, key=lambda value: (len(value), value))


def protected_in(text: str) -> list[str]:
    """The email addresses and URLs a text contains, in order."""
    found = [match.rstrip(_TRAILING) for match in _URL.findall(text or "")]
    found += _EMAIL.findall(text or "")
    return list(dict.fromkeys(item for item in found if item))


def contains_term(text: str, term: str) -> bool:
    """`term` verbatim in `text`, not inside a longer Latin word or number
    ("Go" is not in "Good"). Only ASCII letters and digits bound it, so a term
    next to CJK text ("Kafkaを") still counts."""
    if not term:
        return False
    left = r"(?<![A-Za-z0-9])" if term[0].isascii() and term[0].isalnum() else ""
    right = r"(?![A-Za-z0-9])" if term[-1].isascii() and term[-1].isalnum() else ""
    return re.search(left + re.escape(term) + right, text or "") is not None


def check(source: str, target: str, protected: Iterable[str] = (), target_lang: Optional[str] = None) -> dict:
    """{passed, numbers: {missing, extra}, entities: {missing}, length_ratio}.

    `protected` is the glossary; a term the source does not contain is not
    required of the target. Emails and URLs in the source are always protected.
    """
    source, target = source or "", target or ""
    source_numbers, target_numbers = extract_numbers(source), extract_numbers(target)
    missing_numbers = _unmatched(source_numbers, number_forms(target))
    extra_numbers = _unmatched(target_numbers, number_forms(source))

    terms = [term.strip() for term in protected if term and term.strip()]
    required = [term for term in dict.fromkeys(terms) if contains_term(source, term)]
    required += [item for item in protected_in(source) if item not in required]
    missing_entities = [term for term in required if not contains_term(target, term)]

    length_ratio = round(len(target) / len(source), 3) if source else (1.0 if not target else 0.0)
    low, high = LENGTH_RATIO_BOUNDS.get(target_lang or "", (MIN_LENGTH_RATIO, MAX_LENGTH_RATIO))
    ratio_ok = low <= length_ratio <= high if source else not target
    return {
        "passed": not missing_numbers and not extra_numbers and not missing_entities and ratio_ok,
        "numbers": {"missing": missing_numbers, "extra": extra_numbers},
        "entities": {"missing": missing_entities},
        "length_ratio": length_ratio,
    }
