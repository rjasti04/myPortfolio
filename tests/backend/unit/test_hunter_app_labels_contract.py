"""The new Hunter app says what the live page says (ADR-039, spec 2026-12-23, R9).

`apps/hunter/src/domain/labels.ts` and `src/api/messages.ts` hold the same maps as the live
page's `hunter-labels.js` and `hunter-api.js`, word for word. Those are held to the server's
codes by `test_hunter_labels_contract.py`, so equal maps cover the codes too. When the live
files go, that test has to read these instead.
"""

import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
LIVE = ROOT / "frontend/js/hunter"
APP = ROOT / "apps/hunter/src"

def maps(path: Path) -> dict[str, str]:
    """Every exported object and list of a file, by name, without comments and line breaks."""
    text = re.sub(r"^\s*(//.*|/\*[\s\S]*?\*/)$", "", path.read_text(encoding="utf-8"), flags=re.M)
    found = re.findall(r"^export const ([A-Z_]+)\b[^=]*= ([{\[]\n.*?\n[}\]])", text, re.M | re.S)
    return {name: re.sub(r"\s+", " ", body) for name, body in found}


def test_the_app_has_every_map_of_the_live_page():
    live, app = maps(LIVE / "hunter-labels.js"), maps(APP / "domain/labels.ts")
    assert len(live) >= 40
    assert set(app) == set(live)


@pytest.mark.parametrize("name", sorted(maps(LIVE / "hunter-labels.js")))
def test_every_label_is_the_live_one(name):
    assert maps(APP / "domain/labels.ts")[name] == maps(LIVE / "hunter-labels.js")[name]


def test_every_error_sentence_is_the_live_one():
    live, app = maps(LIVE / "hunter-api.js")["MESSAGES"], maps(APP / "api/messages.ts")["MESSAGES"]
    assert live.count(": ") > 80
    assert app == live
