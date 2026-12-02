#!/usr/bin/env python3
"""Validate UI design standards across frontend HTML, CSS, and JS modules.

Enforces rules documented in .claude/rules/design-system.md:
1. Prohibit unstyled native <select> elements in modern application pages (SPA,
   Hunter, Admin). Any <select> in user-facing views must be an accessible,
   hidden control (carrying 'sr-only') synchronized with a bespoke Liquid Glass
   combobox component.
2. Ensure dynamic JavaScript modules create selects through standard helpers
   (e.g. `select()` in hunter-api.js or `selectField()` in admin-ui.js) with
   'sr-only' rather than unstyled ad-hoc DOM nodes.
3. Prohibit undefined CSS custom properties (`var(--*)`), invalid `box-shadow`
   recipes (`var(--glass-sheen)` in `box-shadow` or `inset 0 0 0 1px var(--glass-rim)`),
   and `[data-theme=` selectors across the SPA and staff stylesheets (`styles.css`,
   `auth-modal.css`, `admin.css`, `hunter.css`, `privacy.css`).

Exemptions:
- Standalone tournament predictors (`ucl.html`, `worldcup.html`) are exempt per ADR-016.
- Legacy dev tool pages (`diff.html`, `crypto.html`, `cron.html`, `json.html`) declare
  their own vocabulary per design-system.md#app-pages-speak-another-vocabulary.

Usage:
    python scripts/check_ui_standards.py
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# Pages governed by the modern Liquid Glass design system
MODERN_PAGES = [
    ROOT / "frontend" / "index.html",
    ROOT / "frontend" / "hunter.html",
    ROOT / "frontend" / "quant.html",
    ROOT / "frontend" / "admin.html",
    ROOT / "frontend" / "privacy.html",
]

# Modern JS module trees that construct UI controls
MODERN_JS_ROOTS = [
    ROOT / "frontend" / "js" / "hunter",
    ROOT / "frontend" / "js" / "quant",
    ROOT / "frontend" / "js" / "admin.js",
    ROOT / "frontend" / "js" / "admin-ui.js",
    ROOT / "frontend" / "js" / "admin-theme.js",
    ROOT / "frontend" / "js" / "chat.js",
]

# Stylesheets governed by the SPA / Liquid Glass token layer
MODERN_CSS_FILES = [
    ROOT / "frontend" / "styles.css",
    ROOT / "frontend" / "auth-modal.css",
    ROOT / "frontend" / "admin.css",
    ROOT / "frontend" / "hunter.css",
    ROOT / "frontend" / "quant.css",
    ROOT / "frontend" / "privacy.css",
]

# Inline / JS-set per-element custom properties consumed in styles.css
INLINE_CSS_VARS = {
    "--fam-reach-hue",
    "--chip-a",
    "--chip-b",
    "--chip-c",
    "--color-popover-top",
    "--stagger-delay",
    "--i",
    "--h",
    "--ptr-travel",
    "--ptr-progress",
}

SELECT_TAG_PATTERN = re.compile(r"<select\b([^>]*)>", re.IGNORECASE)
CLASS_ATTR_PATTERN = re.compile(r'class=["\']([^"\']*)["\']', re.IGNORECASE)
JS_SELECT_CREATION = re.compile(
    r'(?:el\(\s*["\']select["\']\s*,\s*["\']([^"\']*)["\']|createElement\(\s*["\']select["\']\s*\))'
)
CSS_COMMENT_PATTERN = re.compile(r"/\*.*?\*/", re.DOTALL)
CSS_DECL_TOKEN_PATTERN = re.compile(r"(?:^|[;{])\s*(--[a-zA-Z0-9_-]+)\s*:", re.MULTILINE)
CSS_VAR_REF_PATTERN = re.compile(r"var\(\s*(--[a-zA-Z0-9_-]+)")
BOX_SHADOW_SHEEN_PATTERN = re.compile(
    r"box-shadow\s*:[^;{}]*var\(\s*--glass-sheen(?:-dark)?\s*\)", re.IGNORECASE
)
BOX_SHADOW_RIM_WRAP_PATTERN = re.compile(
    r"box-shadow\s*:[^;{}]*inset\s+0\s+0\s+0\s+1px\s+var\(\s*--glass-rim(?:-dark)?\s*\)",
    re.IGNORECASE,
)
DATA_THEME_SELECTOR_PATTERN = re.compile(r"\[data-theme\s*=")


def check_html_selects(page: Path) -> list[str]:
    """Flag any <select> tag in a modern HTML page that lacks 'sr-only'."""
    errors = []
    if not page.is_file():
        return errors

    rel = page.relative_to(ROOT)
    content = page.read_text(encoding="utf-8")

    for line_num, line in enumerate(content.splitlines(), start=1):
        for match in SELECT_TAG_PATTERN.finditer(line):
            attrs = match.group(1)
            class_match = CLASS_ATTR_PATTERN.search(attrs)
            classes = class_match.group(1).split() if class_match else []

            if "sr-only" not in classes:
                errors.append(
                    f"{rel}:{line_num} Unstyled native <select> found. "
                    f"User-facing dropdowns must use the Liquid Glass combobox "
                    f"pattern; native selects must carry 'sr-only' for accessible "
                    f"two-way synchronization."
                )
    return errors


ALLOWED_JS_SELECT_CLASSES = {"sr-only"}


def check_js_selects(target: Path) -> list[str]:
    """Flag raw <select> creation in JS that doesn't mark the node with 'sr-only'."""
    errors = []
    files: list[Path] = []

    if target.is_dir():
        files = sorted(target.glob("**/*.js"))
    elif target.is_file():
        files = [target]

    for js_file in files:
        rel = js_file.relative_to(ROOT)
        content = js_file.read_text(encoding="utf-8")

        for line_num, line in enumerate(content.splitlines(), start=1):
            stripped = line.strip()
            if stripped.startswith("//") or stripped.startswith("*"):
                continue

            for match in JS_SELECT_CREATION.finditer(line):
                classes_str = match.group(1) or ""
                classes = set(classes_str.split())
                if not (classes & ALLOWED_JS_SELECT_CLASSES):
                    errors.append(
                        f"{rel}:{line_num} Direct unstyled <select> creation. "
                        f"Use the standard component factory (e.g. `select()` in "
                        f"hunter-api.js or `selectField()` in admin-ui.js) or ensure "
                        f"the native element carries 'sr-only'."
                    )
    return errors


def _strip_comments_preserve_lines(css_text: str) -> str:
    """Replace CSS block comments with matching newlines so line numbers stay exact."""
    return CSS_COMMENT_PATTERN.sub(lambda m: "\n" * m.group(0).count("\n"), css_text)


def check_css_standards(css_files: list[Path]) -> list[str]:
    """Verify CSS custom property definitions, glass box-shadow recipes, and theme selectors."""
    errors: list[str] = []
    existing_files = [f for f in css_files if f.is_file()]
    if not existing_files:
        return errors

    defined_tokens = set(INLINE_CSS_VARS)
    stripped_by_file: dict[Path, str] = {}

    for css_file in existing_files:
        stripped = _strip_comments_preserve_lines(css_file.read_text(encoding="utf-8"))
        stripped_by_file[css_file] = stripped
        for match in CSS_DECL_TOKEN_PATTERN.finditer(stripped):
            defined_tokens.add(match.group(1))

    for css_file, stripped in stripped_by_file.items():
        rel = css_file.relative_to(ROOT)
        lines = stripped.splitlines()

        for line_num, line in enumerate(lines, start=1):
            for match in CSS_VAR_REF_PATTERN.finditer(line):
                token = match.group(1)
                if token not in defined_tokens:
                    errors.append(
                        f"{rel}:{line_num} Undefined CSS custom property '{token}'. "
                        f"Use a canonical token from frontend/styles.css (see .claude/rules/design-system.md)."
                    )

            if BOX_SHADOW_SHEEN_PATTERN.search(line):
                errors.append(
                    f"{rel}:{line_num} Invalid box-shadow containing '--glass-sheen'. "
                    f"--glass-sheen is a linear-gradient for background/background-image; "
                    f"use 'box-shadow: var(--glass-rim), var(--elev-N)' instead."
                )

            if BOX_SHADOW_RIM_WRAP_PATTERN.search(line):
                errors.append(
                    f"{rel}:{line_num} Invalid 'inset 0 0 0 1px var(--glass-rim)' in box-shadow. "
                    f"--glass-rim is already a full inset shadow list; use 'box-shadow: var(--glass-rim), var(--elev-N)'."
                )

            if DATA_THEME_SELECTOR_PATTERN.search(line):
                errors.append(
                    f"{rel}:{line_num} Invalid '[data-theme=...]' selector in SPA/staff CSS. "
                    f"Use 'body.dark-theme' instead."
                )

    return errors


def main() -> int:
    all_errors: list[str] = []

    # 1. Check modern HTML pages
    for page in MODERN_PAGES:
        all_errors.extend(check_html_selects(page))

    # 2. Check modern JavaScript UI modules
    for js_target in MODERN_JS_ROOTS:
        if js_target.exists():
            all_errors.extend(check_js_selects(js_target))

    # 3. Check modern CSS files for undefined tokens and glass-recipe violations
    all_errors.extend(check_css_standards(MODERN_CSS_FILES))

    if all_errors:
        print(f"check_ui_standards: {len(all_errors)} violation(s) found:\n")
        for err in all_errors:
            print(f"  ERROR {err}")
        print("\nSee .claude/rules/design-system.md for component specifications.")
        return 1

    print("check_ui_standards: all modern UI templates and components adhere to design standards.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
