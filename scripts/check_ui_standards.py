#!/usr/bin/env python3
"""Validate UI design standards across frontend HTML, CSS, and JS modules.

Enforces rules documented in .claude/rules/design-system.md:
1. Prohibit unstyled native <select> elements in modern application pages (SPA,
   Hunter, Admin). Any <select> in user-facing views must be an accessible,
   hidden control (carrying 'sr-only') synchronized with a bespoke Liquid Glass
   combobox component.
2. Ensure dynamic JavaScript modules create selects through standard helpers
   (e.g. `select()` in hunter-api.js) rather than unstyled ad-hoc DOM nodes.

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
    ROOT / "frontend" / "admin.html",
    ROOT / "frontend" / "privacy.html",
]

# Modern JS module trees that construct UI controls
MODERN_JS_ROOTS = [
    ROOT / "frontend" / "js" / "hunter",
    ROOT / "frontend" / "js" / "admin.js",
    ROOT / "frontend" / "js" / "admin-ui.js",
    ROOT / "frontend" / "js" / "chat.js",
]

SELECT_TAG_PATTERN = re.compile(r"<select\b([^>]*)>", re.IGNORECASE)
CLASS_ATTR_PATTERN = re.compile(r'class=["\']([^"\']*)["\']', re.IGNORECASE)
JS_SELECT_CREATION = re.compile(
    r'(?:el\(\s*["\']select["\']\s*,\s*["\']([^"\']*)["\']|createElement\(\s*["\']select["\']\s*\))'
)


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


ALLOWED_JS_SELECT_CLASSES = {"sr-only", "admin-select"}


def check_js_selects(target: Path) -> list[str]:
    """Flag raw <select> creation in JS that doesn't mark the node with an allowed class."""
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


def main() -> int:
    all_errors: list[str] = []

    # 1. Check modern HTML pages
    for page in MODERN_PAGES:
        all_errors.extend(check_html_selects(page))

    # 2. Check modern JavaScript UI modules
    for js_target in MODERN_JS_ROOTS:
        if js_target.exists():
            all_errors.extend(check_js_selects(js_target))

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
