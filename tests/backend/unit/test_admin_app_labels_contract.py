"""The new Admin app says what the live Admin page says (ADR-039, spec 2026-12-24, R9).

Every map in `apps/admin/src/domain/labels/`, and `PERMISSION_INFO` in `permissions.ts`,
ports a constant of the live page (`admin.html`, `js/admin*.js`, `js/permissions.js`). The two
are written differently (a TypeScript `Record` against a JavaScript object, a tone against a
badge variant, no Font Awesome glyphs), so the values are parsed and their words compared, not
the raw text. A map added there without a twin here fails, as does a renamed or
reworded label on either side.
"""

import ast
import json
import re
from collections.abc import Callable
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
LIVE = ROOT / "frontend"
APP = ROOT / "apps/admin/src"

# The live badge variants (`admin-ui.js`, `badge()`) and the app's tones, by meaning.
VARIANT_TONES = {"ok": "good", "warn": "warn", "danger": "bad", "muted": "neutral"}

_TOKEN = re.compile(
    r"\"(?:\\.|[^\"\\])*\"|'(?:\\.|[^'\\])*'|-?\d+(?:\.\d+)?|[A-Za-z_$][\w$]*|\.\.\.|\S",
)


def _source(path: Path) -> str:
    """The file without comments (a `//` after a `:` is a URL, not a comment)."""
    text = re.sub(r"/\*[\s\S]*?\*/", "", path.read_text(encoding="utf-8"))
    return re.sub(r"(?<!:)//.*$", "", text, flags=re.M)


def _body(path: Path, name: str) -> str:
    """The text of the object or array `const name` is set to, brackets balanced."""
    text = _source(path)
    match = re.search(rf"^(?:export\s+)?const\s+{name}\b[^=]*=\s*", text, re.M)
    assert match, f"{path.relative_to(ROOT)} no longer has `const {name}`"
    start = match.end()
    assert text[start] in "[{", f"{name} in {path.name} is no literal object or list"
    i, depth = start, 0
    while True:
        char = text[i]
        if char in "\"'`":
            end = text.index(char, i + 1)
            while text[end - 1] == "\\":
                end = text.index(char, end + 1)
            i = end + 1
            continue
        depth += {"[": 1, "{": 1, "(": 1, "]": -1, "}": -1, ")": -1}.get(char, 0)
        i += 1
        if depth == 0:
            return text[start:i]


def _literal(body: str):
    """A JS/TS object or array literal as Python. Anything computed raises, so it is not skipped."""
    tokens = _TOKEN.findall(re.sub(r"\bas\s+const\b", "", body))
    out: list[str] = []
    for k, token in enumerate(tokens):
        following = tokens[k + 1] if k + 1 < len(tokens) else ""
        if token[0] in "\"'":
            out.append(json.dumps(ast.literal_eval(token)))
        elif re.fullmatch(r"[A-Za-z_$][\w$]*", token):
            if following == ":":
                out.append(json.dumps(token))
            elif token in ("true", "false", "null"):
                out.append(token)
            else:
                raise ValueError(f"not a literal: {token!r} in {body[:60]!r}")
        elif token == "," and following in ("}", "]"):
            continue  # a trailing comma
        elif token in "{}[],:" or re.fullmatch(r"-?\d+(?:\.\d+)?", token):
            out.append(token)
        else:
            raise ValueError(f"not a literal: {token!r} in {body[:60]!r}")
    return json.loads("".join(out))


def _code(body: str) -> str:
    """Code compared as text: whitespace, trailing commas and `as const` dropped."""
    text = re.sub(r"\s+", " ", re.sub(r"\bas\s+const\b", "", body))
    text = re.sub(r"\s*([\[\]{}(),])\s*", r"\1", text)
    return re.sub(r",([\]}])", r"\1", text)


# The words are split by who uses them (`shell.ts` for the first load, one file a tab), so that a
# tab's words do not ride on the first load. Each map lives in exactly one of these files.
LABEL_FILES = sorted((APP / "domain/labels").glob("*.ts"))


def _exported(path: Path) -> set[str]:
    return set(re.findall(r"^export const (\w+)\b", _source(path), re.M))


def _label_file(name: str) -> Path:
    homes = [path for path in LABEL_FILES if name in _exported(path)]
    assert len(homes) == 1, f"`{name}` is in {len(homes)} files of domain/labels/, not one"
    return homes[0]


def _labels(path: Path, name: str) -> dict:
    return _literal(_body(path, name))


def _badges(app_name: str, live_file: str, live_name: str) -> tuple[dict, dict]:
    """`{key: [label, tone]}` on both sides, the live variant read as its tone."""
    app = _labels(_label_file(app_name), app_name)
    live = _labels(LIVE / "js" / live_file, live_name)
    return app, {key: [badge[0], VARIANT_TONES[badge[1]]] for key, badge in live.items()}


def _tabs() -> tuple[object, object]:
    html = (LIVE / "admin.html").read_text(encoding="utf-8")
    buttons = re.findall(r'data-tab="(\w+)"[\s\S]*?<span>([^<]+)</span>', html)
    app = _labels(_label_file("TAB_LABELS"), "TAB_LABELS")
    order = _literal(_body(APP / "domain/permissions.ts", "TABS"))
    # The words, and the order: `TABS` and the label map are both the live tab row's.
    live = [[list(pair) for pair in buttons], [key for key, _ in buttons]]
    return [[list(pair) for pair in app.items()], order], live


def _roles() -> tuple[object, object]:
    admin = _source(LIVE / "js/admin.js")
    ternary = re.search(r'el\("span", "", role === "admin" \? "([^"]+)" : "([^"]+)"\)', admin)
    assert ternary, 'admin.js no longer writes the role badge as `el("span", "", role === "admin" ? … : …)`'
    users = _labels(LIVE / "js/admin-users.js", "ROLE_BADGES")
    live = {"admin": ternary.group(1), "superuser": ternary.group(2)}
    assert live == {key: users[key][0] for key in live}, "the live page names its roles two ways"
    return _labels(_label_file("ROLE_BADGES"), "ROLE_BADGES"), live


def _same(app_name: str, live_file: str, live_name: str) -> Callable[[], tuple[object, object]]:
    return lambda: (_labels(_label_file(app_name), app_name), _labels(LIVE / "js" / live_file, live_name))


def _permission_options() -> tuple[object, object]:
    return (
        _code(_body(_label_file("PERMISSION_OPTIONS"), "PERMISSION_OPTIONS")),
        _code(_body(LIVE / "js/admin-users.js", "PERMISSION_OPTIONS")),
    )


def _level_tones() -> tuple[object, object]:
    live = _labels(LIVE / "js/admin-logs.js", "LEVEL_BADGE")
    return _labels(_label_file("LEVEL_TONES"), "LEVEL_TONES"), {key: VARIANT_TONES[v] for key, v in live.items()}


def _permission_info() -> tuple[object, object]:
    live = _labels(LIVE / "js/permissions.js", "PERMISSION_INFO")
    without_glyphs = {key: {k: v for k, v in info.items() if k != "glyph"} for key, info in live.items()}
    return _labels(APP / "domain/labels/permissions.ts", "PERMISSION_INFO"), without_glyphs


# Each app map, and how to read it and its live twin into comparable values.
TWINS: dict[str, Callable[[], tuple[object, object]]] = {
    "TAB_LABELS": _tabs,
    "ROLE_BADGES": _roles,
    "ROLE_OPTIONS": _same("ROLE_OPTIONS", "admin-users.js", "ROLE_OPTIONS"),
    "STATUS_OPTIONS": _same("STATUS_OPTIONS", "admin-users.js", "STATUS_OPTIONS"),
    "PERMISSION_OPTIONS": _permission_options,
    "STATUS_BADGES": lambda: _badges("STATUS_BADGES", "admin-users.js", "STATUS_BADGES"),
    "BLOCKED": _same("BLOCKED", "admin-users.js", "BLOCKED"),
    "INBOX_STATUSES": lambda: _badges("INBOX_STATUSES", "admin-inbox.js", "STATUS_BADGES"),
    "LOG_SERVICES": _same("LOG_SERVICES", "admin-logs.js", "SERVICES"),
    "LOG_LEVELS": _same("LOG_LEVELS", "admin-logs.js", "LEVELS"),
    "LEVEL_TONES": _level_tones,
    "THEME_MODES": _same("THEME_MODES", "admin-theme.js", "MODE_OPTIONS"),
    "THEME_COLOURS": _same("THEME_COLOURS", "admin-theme.js", "COLORS"),
    "PRESET_MODES": _same("PRESET_MODES", "admin-theme-library.js", "MODE_LABELS"),
    "PERMISSION_INFO": _permission_info,
}


def _strings(value) -> list[str]:
    """Every string a parsed value holds, keys included."""
    if isinstance(value, str):
        return [value]
    if isinstance(value, dict):
        return [s for k, v in value.items() for s in [k, *_strings(v)]]
    if isinstance(value, list):
        return [s for item in value for s in _strings(item)]
    return []


def test_every_map_of_the_app_has_a_live_twin():
    exported = {name for path in LABEL_FILES for name in _exported(path)}
    assert exported | {"PERMISSION_INFO"} == set(TWINS), "a map in domain/labels/ with no live twin here"


def test_the_comparison_is_not_blind():
    """Guards the parsing: a reshaped constant read as empty on both sides would pass."""
    assert len(TWINS) >= 12
    words = [s for read in TWINS.values() for side in read() for s in _strings(side)]
    assert len(words) >= 2 * 50, f"only {len(words)} strings read across both sides"
    tabs, _ = _tabs()
    assert len(tabs[0]) == 6
    app_info, live_info = _permission_info()
    assert len(app_info) == len(live_info) == 5
    assert all(info["label"] and info["description"] for info in app_info.values())


@pytest.mark.parametrize("name", sorted(TWINS))
def test_every_label_is_the_live_one(name):
    app, live = TWINS[name]()
    assert app == live, f"{name} differs from its live twin"


def test_the_failed_panel_line_is_the_live_one():
    """`messages.ts`'s `PANEL_FAILED` is `admin-ui.js`'s `failureCard` line."""
    found = re.search(r'PANEL_FAILED = "([^"]+)"', _source(APP / "api/messages.ts"))
    assert found
    assert f'"{found.group(1)}"' in _source(LIVE / "js/admin-ui.js")


def test_the_inbox_sentences_are_the_live_ones():
    """Every sentence of `domain/inbox.ts`'s `INBOX_WORDS` is a quoted string of `admin-inbox.js`."""
    block = re.search(r"export const INBOX_WORDS = \{(.*?)\n\} as const;", _source(APP / "domain/inbox.ts"), re.S)
    assert block
    sentences = re.findall(r'"([^"]+)"', block.group(1))
    assert len(sentences) == 10, f"read {len(sentences)} sentences; the shape of INBOX_WORDS probably changed"
    live = _source(LIVE / "js/admin-inbox.js")
    missing = [s for s in sentences if not any(f"{q}{s}{q}" in live for q in "\"'`")]
    assert missing == [], f"not on the live page: {missing}"


@pytest.mark.parametrize(
    ("module", "block", "live_file", "least"),
    [
        ("domain/theme.ts", "THEME_WORDS", "admin-theme.js", 11),
        ("domain/theme.ts", "LIBRARY_WORDS", "admin-theme-library.js", 14),
        ("domain/logs.ts", "LOGS_WORDS", "admin-logs.js", 20),
    ],
)
def test_the_theme_and_logs_sentences_are_the_live_ones(module, block, live_file, least):
    """Every plain sentence of the tab's words block is a quoted string of its live module.
    Sentences built round a value (a template) are held by the tab's own domain test."""
    found = re.search(rf"export const {block} = \{{(.*?)\n\}} as const;", _source(APP / module), re.S)
    assert found
    sentences = re.findall(r'"([^"]+)"', found.group(1))
    assert len(sentences) >= least, f"read {len(sentences)} sentences; the shape of {block} probably changed"
    live = _source(LIVE / "js" / live_file)
    missing = [s for s in sentences if not any(f"{q}{s}{q}" in live for q in "\"'`")]
    assert missing == [], f"not on the live page: {missing}"
