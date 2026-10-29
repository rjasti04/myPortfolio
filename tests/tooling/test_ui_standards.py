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


def test_js_select_with_admin_select_alone_fails(ui_standards, tmp_path):
    js_file = tmp_path / "frontend" / "js" / "component.js"
    js_file.parent.mkdir(parents=True)
    js_file.write_text('const s = el("select", "admin-select");\n', encoding="utf-8")

    errors = ui_standards.check_js_selects(js_file)
    assert len(errors) == 1
    assert "Direct unstyled <select> creation" in errors[0]


def test_js_select_with_sr_only_passes(ui_standards, tmp_path):
    js_file = tmp_path / "frontend" / "js" / "component.js"
    js_file.parent.mkdir(parents=True)
    js_file.write_text('const s = el("select", "admin-select sr-only");\n', encoding="utf-8")

    errors = ui_standards.check_js_selects(js_file)
    assert errors == []


def test_css_standards_flags_undefined_tokens_and_invalid_recipes(ui_standards, tmp_path):
    css_dir = tmp_path / "frontend"
    css_dir.mkdir(parents=True)
    styles = css_dir / "styles.css"
    styles.write_text(
        ":root {\n"
        "  --wash-raise: rgba(0, 0, 0, 0.04);\n"
        "  --glass-rim: inset 0 1px 0 #fff;\n"
        "  --glass-sheen: linear-gradient(#fff, transparent);\n"
        "  --elev-2: 0 2px 4px #000;\n"
        "}\n",
        encoding="utf-8",
    )
    hunter = css_dir / "hunter.css"
    hunter.write_text(
        ".bad-hover { background: var(--surface-hover); }\n"
        ".bad-shadow { box-shadow: var(--elev-2), var(--glass-sheen); }\n"
        ".bad-rim { box-shadow: inset 0 0 0 1px var(--glass-rim); }\n"
        '[data-theme="dark"] .bad-theme { background: var(--wash-raise); }\n',
        encoding="utf-8",
    )

    errors = ui_standards.check_css_standards([styles, hunter])
    assert len(errors) == 4
    assert any("Undefined CSS custom property '--surface-hover'" in e for e in errors)
    assert any("Invalid box-shadow containing '--glass-sheen'" in e for e in errors)
    assert any("Invalid 'inset 0 0 0 1px var(--glass-rim)'" in e for e in errors)
    assert any("Invalid '[data-theme=...]' selector" in e for e in errors)


def test_real_repo_passes_ui_standards():
    spec = importlib.util.spec_from_file_location(
        "check_ui_standards_real", ROOT / "scripts/check_ui_standards.py"
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.main() == 0
