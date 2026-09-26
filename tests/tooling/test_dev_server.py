"""Tests for scripts/serve.py development server."""

from pathlib import Path

from scripts.serve import FRONTEND_DIR, ExtensionlessHandler


def test_extensionless_handler_maps_app_routes():
    handler = ExtensionlessHandler.__new__(ExtensionlessHandler)
    handler.directory = str(FRONTEND_DIR)

    for app in ["ucl", "worldcup", "arcade", "cron", "crypto", "json", "diff"]:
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
