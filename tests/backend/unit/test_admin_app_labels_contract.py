"""The Admin app's words: the server's codes, the kept modules' words, and the old page's
(ADR-039, spec 2026-12-24, R9).

Every map in `apps/admin/src/domain/labels/`, and `PERMISSION_INFO` in `permissions.ts`, was
ported from a constant of the old Admin page (`admin.html`, `js/admin*.js`), and this test held
each to its twin there word for word. The page was removed in spec 2026-12-24 step 4, so each
map is now held three ways:

- **to the server**, wherever the server defines what the map is keyed by: a role, an account
  status, a permission, a contact message's status, a log service or level, a theme mode or
  colour, the statuses a grant is refused for. A code the server sends with no label, or a
  label for one it no longer has, fails;
- **to a module that stays**: `PERMISSION_INFO` to `js/permissions.js` (`auth-ui.js` reads
  it) and the failed-panel line to `js/admin-ui.js` (App activity's panels);
- **to the old page's own words**, written down here, where the server has none: the labels,
  the tones (its badge variants, by meaning) and the sentences of each tab, as they were on the
  day the page was removed.

A map added there without a check here fails, and so does one dropped from both: the number of
maps and of their entries has a floor.
"""

import ast
import inspect
import json
import re
from pathlib import Path
from typing import Literal, Union, get_args, get_origin

import pytest

from server.auth.permissions import Permission
from server.models.contact_message import CONTACT_STATUSES
from server.routes.admin_log_routes import list_admin_logs
from server.routes.admin_routes import _GRANT_REFUSALS, list_users
from server.schemas.admin import AccountStatus, Role
from server.schemas.admin_logs import LogLevel, LogService
from server.schemas.contact import ContactStatus
from server.schemas.theme import PresetIn, SiteThemeIn, ThemeMode

ROOT = Path(__file__).resolve().parents[3]
LIVE = ROOT / "frontend"
APP = ROOT / "apps/admin/src"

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


def _app(name: str):
    """An app map as Python: `{key: value}` or `[[key, label], …]`."""
    if name == "PERMISSION_OPTIONS":
        return _permission_options()
    return _labels(_label_file(name), name)


def _keys(value) -> list[str]:
    return list(value) if isinstance(value, dict) else [pair[0] for pair in value]


# --- the server --------------------------------------------------------------------------------


def _choices(route, parameter: str) -> list[str]:
    """The values a route's `Literal` query parameter accepts, in their order."""
    annotation = inspect.signature(route).parameters[parameter].annotation
    if get_origin(annotation) is Union or type(annotation).__name__ == "UnionType":
        (annotation,) = [arg for arg in get_args(annotation) if arg is not type(None)]
    assert get_origin(annotation) is Literal, f"{route.__name__}({parameter}) is no Literal"
    return list(get_args(annotation))


ROLES = _choices(list_users, "role")
STATUSES = _choices(list_users, "account_status")
COLOURS = [field for field in SiteThemeIn.model_fields if field != "mode"]


def test_the_server_values_are_read():
    """Guards the reading: the schema and the route agree, and none is read as empty."""
    assert ROLES == list(get_args(Role)) == ["admin", "superuser", "user"]
    assert sorted(STATUSES) == sorted(get_args(AccountStatus)) and len(STATUSES) == 5
    assert list(get_args(ContactStatus)) == list(CONTACT_STATUSES) and len(CONTACT_STATUSES) == 3
    assert _choices(list_admin_logs, "service") == [*get_args(LogService), "all"]
    assert _choices(list_admin_logs, "level") == [*get_args(LogLevel), "ALL"]
    assert COLOURS == ["primary", "secondary", "accent"]
    assert set(COLOURS) <= set(PresetIn.model_fields), "a saved theme holds the same colours"
    assert len(_GRANT_REFUSALS) == 3 and set(_GRANT_REFUSALS) < set(STATUSES)


# Each map whose keys the server defines, and the server's keys. `""` is the app's "any" filter
# value, or a theme with no mode: System, each visitor's own setting (the schema's `None`).
SERVER_KEYS: dict[str, list[str]] = {
    "ROLE_OPTIONS": ["", *ROLES],
    # Only staff reach the page, so a plain user has no badge.
    "ROLE_BADGES": [role for role in ROLES if role != "user"],
    "STATUS_OPTIONS": ["", *STATUSES],
    "STATUS_BADGES": STATUSES,
    "PERMISSION_OPTIONS": ["", *Permission],
    "PERMISSION_INFO": list(Permission),
    # The statuses `PUT /admin/users/{id}/permissions` refuses a grant for, with a 409.
    "BLOCKED": list(_GRANT_REFUSALS),
    "INBOX_STATUSES": list(CONTACT_STATUSES),
    "LOG_SERVICES": _choices(list_admin_logs, "service"),
    "LEVEL_TONES": list(get_args(LogLevel)),
    "THEME_MODES": ["", *get_args(ThemeMode)],
    "PRESET_MODES": ["", *get_args(ThemeMode)],
    "THEME_COLOURS": COLOURS,
}

# A minimum level: the page offers four of the levels the route takes, so each has to be one.
SERVER_KEYS_WITHIN: dict[str, list[str]] = {
    "LOG_LEVELS": _choices(list_admin_logs, "level"),
}


@pytest.mark.parametrize("name", sorted(SERVER_KEYS))
def test_every_map_is_keyed_by_what_the_server_sends(name):
    app = _keys(_app(name))
    assert sorted(app) == sorted(SERVER_KEYS[name]), (
        f"{name}: no label for {sorted(set(SERVER_KEYS[name]) - set(app))}; "
        f"the server has none of {sorted(set(app) - set(SERVER_KEYS[name]))}"
    )


@pytest.mark.parametrize("name", sorted(SERVER_KEYS_WITHIN))
def test_every_filter_value_is_one_the_server_takes(name):
    app = _keys(_app(name))
    assert len(app) == len(set(app))
    assert not set(app) - set(SERVER_KEYS_WITHIN[name]), f"{name}: the server takes none of {set(app)}"


# --- the modules that stay ---------------------------------------------------------------------


def _permission_info() -> tuple[dict, dict]:
    live = _labels(LIVE / "js/permissions.js", "PERMISSION_INFO")
    without_glyphs = {key: {k: v for k, v in info.items() if k != "glyph"} for key, info in live.items()}
    return _labels(APP / "domain/labels/permissions.ts", "PERMISSION_INFO"), without_glyphs


def test_permission_info_is_the_spas():
    """Word for word `js/permissions.js`'s `PERMISSION_INFO`, without its Font Awesome glyphs."""
    app, live = _permission_info()
    assert len(app) == len(live) == 5
    assert all(info["label"] and info["description"] for info in app.values())
    assert app == live


def test_the_permissions_are_in_the_servers_order():
    """The app's (`shared/`), the SPA's and the server's canonical order (ADR-037)."""
    shared = _literal(_body(ROOT / "shared/auth/permissions.ts", "PERMISSIONS"))
    spa = _literal(_body(LIVE / "js/permissions.js", "PERMISSIONS"))
    assert shared == spa == [permission.value for permission in Permission]


def _permission_options() -> list:
    """`PERMISSION_OPTIONS` is built from `PERMISSIONS` and `PERMISSION_INFO`, as the old page's
    was: its code is held here, and what it builds is worked out from the two."""
    users = APP / "domain/labels/users.ts"
    code = _code(_body(users, "PERMISSION_OPTIONS"))
    assert code == '[["","Any access"],...PERMISSIONS.map((key)=>[key,PERMISSION_INFO[key].label])]', code
    source = _source(users)
    assert 'import { PERMISSIONS } from "../permissions";' in source
    assert 'import { PERMISSION_INFO } from "./permissions";' in source
    assert 'from "@shared/auth/permissions.ts"' in _source(APP / "domain/permissions.ts")
    info, _ = _permission_info()
    shared = _literal(_body(ROOT / "shared/auth/permissions.ts", "PERMISSIONS"))
    return [["", "Any access"], *([key, info[key]["label"]] for key in shared)]


def test_the_failed_panel_line_is_the_spas():
    """`messages.ts`'s `PANEL_FAILED` is `admin-ui.js`'s `failureCard` line."""
    found = re.search(r'PANEL_FAILED = "([^"]+)"', _source(APP / "api/messages.ts"))
    assert found
    assert f'"{found.group(1)}"' in _source(LIVE / "js/admin-ui.js")


# --- the old page's words ----------------------------------------------------------------------

# Each map as the old page had it when it was removed, its badge variants read as the app's tones
# (`ok` good, `warn` warn, `danger` bad, `muted` neutral). Change one here only with the app.
PINNED: dict[str, object] = {
    # `admin.html`'s tab buttons, in their order.
    "TAB_LABELS": {
        "overview": "Overview", "visitors": "Visitors", "users": "Users",
        "inbox": "Inbox", "theme": "Theme", "logs": "Logs",
    },
    # `admin.js`'s role badge.
    "ROLE_BADGES": {"admin": "Admin", "superuser": "Superuser"},
    # `admin-users.js`.
    "ROLE_OPTIONS": [["", "All roles"], ["admin", "Admin"], ["superuser", "Superuser"], ["user", "User"]],
    "STATUS_OPTIONS": [
        ["", "Any status"], ["active", "Active"], ["unverified", "Unverified"],
        ["locked", "Locked"], ["inactive", "Inactive"], ["deleted", "Deleted"],
    ],
    "STATUS_BADGES": {
        "active": ["Active", "good"], "unverified": ["Unverified", "warn"], "locked": ["Locked", "bad"],
        "inactive": ["Inactive", "neutral"], "deleted": ["Deleted", "bad"],
    },
    "BLOCKED": {
        "deleted": "Deleted accounts can't be granted access",
        "inactive": "Inactive accounts can't be granted access",
        "unverified": "The address must be verified first",
    },
    # `admin-inbox.js`'s `STATUS_BADGES`.
    "INBOX_STATUSES": {"sent": ["Emailed", "good"], "pending": ["Sending", "warn"], "failed": ["Email failed", "bad"]},
    # `admin-logs.js`'s `SERVICES`, `LEVELS` and `LEVEL_BADGE`.
    "LOG_SERVICES": [
        ["all", "All"], ["fastapi", "FastAPI"], ["httpd", "httpd"],
        ["alembic", "Alembic"], ["worker", "Worker"], ["system", "System"],
    ],
    "LOG_LEVELS": [["ALL", "All"], ["INFO", "Info+"], ["WARNING", "Warn+"], ["ERROR", "Error+"]],
    "LEVEL_TONES": {"DEBUG": "neutral", "INFO": "neutral", "WARNING": "warn", "ERROR": "bad", "CRITICAL": "bad"},
    # `admin-theme.js`'s `MODE_OPTIONS` and `COLORS`, `admin-theme-library.js`'s `MODE_LABELS`.
    "THEME_MODES": [["", "System"], ["light", "Light"], ["dark", "Dark"]],
    "THEME_COLOURS": [["primary", "Primary"], ["secondary", "Secondary"], ["accent", "Accent"]],
    "PRESET_MODES": {"": "System", "light": "Light", "dark": "Dark"},
}

# Every map, and the two held without a pin: `PERMISSION_INFO` to `js/permissions.js`, and
# `PERMISSION_OPTIONS`, which is built from it.
MAPS = {*PINNED, "PERMISSION_INFO", "PERMISSION_OPTIONS"}


def test_every_map_of_the_app_is_held_here():
    exported = {name for path in LABEL_FILES for name in _exported(path)}
    assert exported | {"PERMISSION_INFO"} == MAPS, "a map in domain/labels/ with no check here, or one gone"
    # Each is held to the server as well, but the tab row: the tabs are the app's own.
    assert {*SERVER_KEYS, *SERVER_KEYS_WITHIN} == MAPS - {"TAB_LABELS"}


def test_no_map_has_dropped_out():
    """A floor, so that a map removed from the app and from the lists above together, or one
    that has lost entries, is noticed: the old page had 15 of them, with 64 entries."""
    assert len(MAPS) == 15
    entries = {name: len(_app(name)) for name in MAPS}
    assert sum(entries.values()) >= 64, entries
    assert all(entries.values()), [name for name, count in entries.items() if not count]


@pytest.mark.parametrize("name", sorted(PINNED))
def test_every_label_is_the_old_pages(name):
    assert _app(name) == PINNED[name], f"{name} differs from the old page's words"


def test_the_tab_row_is_the_old_pages_in_order():
    """`TABS` (`permissions.ts`) and `TAB_LABELS` are both the old tab row, in its order."""
    order = _literal(_body(APP / "domain/permissions.ts", "TABS"))
    assert order == list(_app("TAB_LABELS")) == list(PINNED["TAB_LABELS"])


def test_the_role_badges_name_the_roles_as_the_role_filter_does():
    options = dict(map(tuple, _app("ROLE_OPTIONS")))
    assert _app("ROLE_BADGES") == {role: options[role] for role in _app("ROLE_BADGES")}


def test_every_tone_is_one_the_app_has():
    found = re.search(r"^export type Tone = ([^;]+);", _source(APP / "domain/labels/shell.ts"), re.M)
    assert found
    tones = set(re.findall(r'"(\w+)"', found.group(1)))
    assert tones == {"neutral", "accent", "good", "warn", "bad"}
    used = {badge[1] for name in ("STATUS_BADGES", "INBOX_STATUSES") for badge in _app(name).values()}
    used |= set(_app("LEVEL_TONES").values())
    assert used and used <= tones, f"no such tone: {sorted(used - tones)}"


# Every plain sentence of each tab's words block, in its order, as the old page's module had it.
# Sentences built round a value (a template) are held by the tab's own domain test.
SENTENCES: dict[tuple[str, str], list[str]] = {
    ("domain/inbox.ts", "INBOX_WORDS"): [  # `admin-inbox.js`
        "Contact messages, with archived",
        "Contact messages",
        "No contact messages yet.",
        "No messages in the inbox.",
        "Message archived.",
        "Message moved back to the inbox.",
        "Message deleted.",
        "Could not archive the message. Try again.",
        "Could not restore the message. Try again.",
        "Could not delete the message. Try again.",
    ],
    ("domain/theme.ts", "THEME_WORDS"): [  # `admin-theme.js`
        "Site default theme",
        "Visitors who have not chosen their own colours or light/dark mode see these. A visitor's own "
        "choice always wins.",
        "Built-in theme",
        "Fix the highlighted colour before saving.",
        "Site theme saved.",
        "Could not save the theme. Try again.",
        "Reset the site theme to built-in?",
        "Visitors without their own theme go back to the shipped colours and their system's light or "
        "dark setting. Visitors who saved their own colours keep them.",
        "Reset to built-in",
        "Site theme reset to built-in.",
        "Could not reset the theme. Try again.",
    ],
    ("domain/theme.ts", "LIBRARY_WORDS"): [  # `admin-theme-library.js`
        "Saved themes",
        "No saved themes yet.",
        "Theme name",
        "Enter a name for this theme.",
        "Save as theme",
        "A saved theme already has this name. Replacing it keeps the name and takes the editor's mode "
        "and colours. The published site theme does not change.",
        "Replace",
        "That saved theme no longer exists. Try saving again.",
        "Could not save the theme. Try again.",
        "Could not replace the theme. Try again.",
        "The saved theme is removed. The published site theme does not change.",
        "Delete",
        "Could not delete the theme. Try again.",
        "Live",
    ],
    ("domain/logs.ts", "LOGS_WORDS"): [  # `admin-logs.js`
        "Service logs",
        "Newest first, from the Valkey buffer Vector fills from journald and the httpd and Alembic logs.",
        "Live tail",
        "Start live tail",
        "Pause live tail",
        "Live tail on",
        "Live tail paused",
        "Filter by service",
        "Filter by minimum level",
        "Search logs",
        "Clear the request filter",
        "Reset",
        "Log entries",
        "Load older",
        "Copied",
        "Could not copy - the browser refused clipboard access.",
        "Copy this line",
        "Copy JSON",
        "Show details",
        "Hide details",
        "Logs unavailable",
        "Log store unavailable",
        "The API could not read the log buffer.",
        "The log store is unavailable.",
        "The buffer is empty: nothing has been logged since Vector started writing to it.",
        "no warnings or errors",
        "No older entries match",
        # The two plurals of the new-entries and showing-new templates.
        "entry",
        "entries",
        "entry",
        "entries",
    ],
}


def test_no_sentence_block_has_dropped_out():
    assert len(SENTENCES) == 4
    assert sum(map(len, SENTENCES.values())) >= 66


@pytest.mark.parametrize(("module", "block"), sorted(SENTENCES), ids=[block for _, block in sorted(SENTENCES)])
def test_every_sentence_is_the_old_pages(module, block):
    found = re.search(rf"export const {block} = \{{(.*?)\n\}} as const;", _source(APP / module), re.S)
    assert found, f"{module} no longer has `export const {block} = {{ … }} as const;`"
    sentences = re.findall(r'"([^"]+)"', found.group(1))
    assert sentences == SENTENCES[(module, block)], f"{block} differs from the old page's sentences"
