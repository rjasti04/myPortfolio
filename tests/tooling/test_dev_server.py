"""Tests for scripts/serve.py development server."""

import io
from pathlib import Path

import pytest

import scripts.serve as serve
from scripts.serve import FRONTEND_DIR, ExtensionlessHandler


def _handler(path: str = "/") -> ExtensionlessHandler:
    handler = ExtensionlessHandler.__new__(ExtensionlessHandler)
    handler.directory = str(FRONTEND_DIR)
    handler.path = path
    handler.request_version = "HTTP/1.1"
    handler.requestline = f"GET {path} HTTP/1.1"
    handler.command = "GET"
    handler.client_address = ("127.0.0.1", 0)
    handler.wfile = io.BytesIO()
    return handler


@pytest.fixture
def quant_dist(tmp_path, monkeypatch):
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<!doctype html>")
    (tmp_path / "assets" / "app-abcd1234.js").write_text("")
    monkeypatch.setattr(serve, "QUANT_DIST_DIR", tmp_path)
    return tmp_path


@pytest.mark.parametrize(
    ("path", "location"),
    [("/quant.html", "/quant/"), ("/quant", "/quant/"), ("/quant.html?tab=risk", "/quant/?tab=risk")],
)
def test_quant_legacy_paths_redirect(path, location):
    handler = _handler(path)
    assert handler.send_head() is None
    response = handler.wfile.getvalue().decode()
    assert response.split(" ", 2)[1] == "301"
    assert f"Location: {location}\r\n" in response


def test_quant_serves_dist_files_and_falls_back_to_index(quant_dist):
    handler = _handler()
    assert Path(handler.translate_path("/quant/assets/app-abcd1234.js")) == quant_dist / "assets" / "app-abcd1234.js"
    assert Path(handler.translate_path("/quant/deployments/7?x=1")) == quant_dist / "index.html"
    assert Path(handler.translate_path("/quant/")) == quant_dist
    assert handler.directory == str(FRONTEND_DIR)


def test_quant_path_traversal_stays_inside_dist(quant_dist):
    translated = Path(_handler().translate_path("/quant/../../server/config/settings.py"))
    assert translated.is_relative_to(quant_dist)


def test_quant_unbuilt_returns_build_hint(tmp_path, monkeypatch):
    monkeypatch.setattr(serve, "QUANT_DIST_DIR", tmp_path / "missing")
    handler = _handler("/quant/")
    assert handler.send_head() is None
    response = handler.wfile.getvalue().decode()
    assert response.split(" ", 2)[1] == "404"
    assert "npm --prefix apps/quant run build" in response


@pytest.fixture
def shelf_dist(tmp_path, monkeypatch):
    (tmp_path / "shelf").mkdir()
    for name in ("cron.html", "shelf-sw.js", "shelf/cron-abcd1234.js"):
        (tmp_path / name).write_text("")
    monkeypatch.setattr(serve, "SHELF_DIST_DIR", tmp_path)
    return tmp_path


@pytest.mark.parametrize(
    ("path", "file"),
    [
        ("/cron", "cron.html"),
        ("/cron?expr=0+9+*+*+*", "cron.html"),
        ("/cron.html", "cron.html"),
        ("/shelf-sw.js", "shelf-sw.js"),
        ("/shelf/cron-abcd1234.js", "shelf/cron-abcd1234.js"),
    ],
)
def test_the_redesigned_apps_are_served_beside_the_portfolio(shelf_dist, path, file):
    handler = _handler()
    assert Path(handler.translate_path(path)) == shelf_dist / file
    assert handler.directory == str(FRONTEND_DIR)


def test_a_redesigned_app_that_is_not_built_returns_the_build_hint(shelf_dist):
    handler = _handler("/crypto#jwt")
    assert handler.send_head() is None
    response = handler.wfile.getvalue().decode()
    assert response.split(" ", 2)[1] == "404"
    assert "npm --prefix apps/shelf run build" in response


def test_extensionless_handler_maps_app_routes():
    handler = ExtensionlessHandler.__new__(ExtensionlessHandler)
    handler.directory = str(FRONTEND_DIR)

    for app in ["ucl", "worldcup", "arcade", "json", "diff"]:
        translated = Path(handler.translate_path(f"/{app}"))
        assert translated.is_file(), f"/{app} did not map to an existing file"
        assert translated.name == f"{app}.html", f"/{app} mapped to {translated.name} instead of {app}.html"


def test_extensionless_handler_strips_query_string():
    handler = ExtensionlessHandler.__new__(ExtensionlessHandler)
    handler.directory = str(FRONTEND_DIR)

    translated = Path(handler.translate_path("/ucl?s=abc12345"))
    assert translated.is_file()
    assert translated.name == "ucl.html"


def test_extensionless_handler_preserves_static_assets():
    handler = ExtensionlessHandler.__new__(ExtensionlessHandler)
    handler.directory = str(FRONTEND_DIR)

    translated = Path(handler.translate_path("/styles.css"))
    assert translated.is_file()
    assert translated.name == "styles.css"


def test_extensionless_handler_preserves_nonexistent_paths():
    handler = ExtensionlessHandler.__new__(ExtensionlessHandler)
    handler.directory = str(FRONTEND_DIR)

    translated = Path(handler.translate_path("/nonexistent_page_12345"))
    assert not translated.exists()
