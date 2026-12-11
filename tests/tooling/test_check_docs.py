"""scripts/check_docs.py --fix rewrites each drifted figure in its own row.

The reference table's heading counts were repaired with the count alone as the
anchor. Two rows can share a count, so when one doc moved from 17 headings to
18 in the same run as another moved from 18 to 19, the second repair found the
first row's fresh "(18 headings)" and wrote 19 there; the second row kept its
stale 18, and a re-run would have rewritten a third row reading "(19 headings)".
These tests rebuild that table in a throwaway root and run the real functions.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
RECIPE = "`grep -n '^#\\{2,3\\} '`"


@pytest.fixture
def check_docs(tmp_path, monkeypatch):
    spec = importlib.util.spec_from_file_location("check_docs_under_test", ROOT / "scripts/check_docs.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    monkeypatch.setattr(module, "ROOT", tmp_path)
    (tmp_path / "docs").mkdir()
    return module


def _doc(root: Path, name: str, headings: int) -> Path:
    path = root / "docs" / f"{name}.md"
    path.write_text(f"# {name}\n" + "".join(f"\n## Section {n}\n\nText.\n" for n in range(headings)), encoding="utf-8")
    return path


def _table(check_docs, root: Path, rows: list[tuple[str, int, int | None]]) -> Path:
    """`(doc, claimed headings, claimed tokens or None for the true figure)`."""
    lines = ["| Doc | ~Tokens | Read it before... | Jump to a section with |", "| :--- | ---: | :--- | :--- |"]
    for name, headings, claimed_tokens in rows:
        real = check_docs.tokens(root / "docs" / f"{name}.md", check_docs.DIV_PROSE)
        lines.append(
            f"| `docs/{name}.md` | ~{claimed_tokens or real:,} | you need it | {RECIPE} ({headings} headings) |"
        )
    src = root / ".claude" / "rules" / "reference-docs.md"
    src.parent.mkdir(parents=True)
    src.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return src


def _fix(check_docs, src: Path) -> tuple[int, list[str], list[str]]:
    report = check_docs.Report()
    check_docs.check_reference_table(src.read_text(encoding="utf-8"), report, src)
    applied, stuck = check_docs.apply_edits(report)
    return applied, stuck, report.problems


def _claimed(src: Path, name: str) -> str:
    row = next(line for line in src.read_text(encoding="utf-8").splitlines() if line.startswith(f"| `docs/{name}.md`"))
    return row


def test_two_rows_moving_through_each_others_counts_each_get_their_own(check_docs, tmp_path):
    _doc(tmp_path, "ARCHITECTURE", 19)
    _doc(tmp_path, "DATABASE", 18)
    _doc(tmp_path, "SECURITY", 19)
    src = _table(check_docs, tmp_path, [("ARCHITECTURE", 19, None), ("DATABASE", 17, None), ("SECURITY", 18, None)])

    applied, stuck, problems = _fix(check_docs, src)
    assert (applied, stuck, len(problems)) == (2, [], 2)
    assert "(19 headings)" in _claimed(src, "ARCHITECTURE")
    assert "(18 headings)" in _claimed(src, "DATABASE")
    assert "(19 headings)" in _claimed(src, "SECURITY")

    settled = src.read_text(encoding="utf-8")
    assert _fix(check_docs, src) == (0, [], []), "a second run finds nothing left to change"
    assert src.read_text(encoding="utf-8") == settled


def test_a_row_drifting_in_both_columns_settles_in_one_run(check_docs, tmp_path):
    _doc(tmp_path, "DATABASE", 18)
    src = _table(check_docs, tmp_path, [("DATABASE", 17, 99_500)])
    applied, stuck, problems = _fix(check_docs, src)
    assert (applied, stuck, len(problems)) == (1, [], 2), "one edit for the row, two figures reported"
    real = check_docs.tokens(tmp_path / "docs" / "DATABASE.md", check_docs.DIV_PROSE)
    assert _claimed(src, "DATABASE").startswith(f"| `docs/DATABASE.md` | ~{real:,} |")
    assert "(18 headings)" in _claimed(src, "DATABASE")
    assert _fix(check_docs, src) == (0, [], [])


def test_an_anchor_that_matches_twice_is_reported_not_guessed(check_docs, tmp_path):
    target = tmp_path / "doc.md"
    target.write_text("(18 headings) and again (18 headings)\n", encoding="utf-8")
    report = check_docs.Report()
    report.edit(target, "(18 headings)", "(19 headings)")
    applied, stuck = check_docs.apply_edits(report)
    assert applied == 0
    assert stuck == ["doc.md: `(18 headings)` matches 2 places; not rewritten"]
    assert target.read_text(encoding="utf-8") == "(18 headings) and again (18 headings)\n"


def test_a_lower_case_doc_row_is_checked_too(check_docs, tmp_path):
    """docs/quant-deployments.md and docs/design-system.md were in no table, and
    the row pattern read only upper-case names, so adding them would have left
    their figures unchecked (2026-12-11-claude-setup-audit-fixes R16)."""
    _doc(tmp_path, "quant-deployments", 5)
    src = _table(check_docs, tmp_path, [("quant-deployments", 4, 99_500)])
    applied, stuck, problems = _fix(check_docs, src)
    assert (applied, stuck, len(problems)) == (1, [], 2)
    assert "(5 headings)" in _claimed(src, "quant-deployments")
    assert _fix(check_docs, src) == (0, [], [])
