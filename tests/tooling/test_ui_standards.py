"""Tests for scripts/check_ui_standards.py."""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture
def ui_standards(tmp_path, monkeypatch):
    spec = importlib.util.spec_from_file_location(
        "check_ui_standards_under_test", ROOT / "scripts/check_ui_standards.py"
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    monkeypatch.setattr(module, "ROOT", tmp_path)
    return module


def test_html_select_without_sr_only_fails(ui_standards, tmp_path):
    page = tmp_path / "frontend" / "test.html"
    page.parent.mkdir(parents=True)
    page.write_text('<div><select id="tone" class="native-tone"><option>1</option></select></div>', encoding="utf-8")

    errors = ui_standards.check_html_selects(page)
    assert len(errors) == 1
    assert "Unstyled native <select> found" in errors[0]


def test_html_select_with_sr_only_passes(ui_standards, tmp_path):
    page = tmp_path / "frontend" / "test.html"
    page.parent.mkdir(parents=True)
    page.write_text('<div><select id="tone" class="hunter-input sr-only"><option>1</option></select></div>', encoding="utf-8")

    errors = ui_standards.check_html_selects(page)
    assert errors == []


def test_js_select_without_allowed_class_fails(ui_standards, tmp_path):
    js_file = tmp_path / "frontend" / "js" / "component.js"
    js_file.parent.mkdir(parents=True)
    js_file.write_text('const s = el("select", "my-select-box");\n', encoding="utf-8")

    errors = ui_standards.check_js_selects(js_file)
    assert len(errors) == 1
    assert "Direct unstyled <select> creation" in errors[0]


def test_js_select_with_sr_only_passes(ui_standards, tmp_path):
    js_file = tmp_path / "frontend" / "js" / "component.js"
    js_file.parent.mkdir(parents=True)
    js_file.write_text('const s = el("select", "hunter-input sr-only");\n', encoding="utf-8")

    errors = ui_standards.check_js_selects(js_file)
    assert errors == []


def test_js_select_with_admin_select_passes(ui_standards, tmp_path):
    js_file = tmp_path / "frontend" / "js" / "component.js"
    js_file.parent.mkdir(parents=True)
    js_file.write_text('const s = el("select", "admin-select");\n', encoding="utf-8")

    errors = ui_standards.check_js_selects(js_file)
    assert errors == []


def test_real_repo_passes_ui_standards():
    spec = importlib.util.spec_from_file_location(
        "check_ui_standards_real", ROOT / "scripts/check_ui_standards.py"
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.main() == 0
