"""Renders a structured resume as a single-column DOCX and ATS-friendly PDF.

One column of plain paragraphs - no tables, text boxes, headers, footers or
images - so an applicant tracking system extracts the text in reading order,
which is the point of an ATS-friendly resume. Skills follow the Summary so the
stack sits in the top third of page 1. The PDF is set in the vendored DejaVu
Sans (`fonts/`, with its licence), so names and symbols outside Latin-1 render
rather than turning into "?". Metadata is minimal and true: the candidate's
name as author, "<name> - Resume" as title, the render time as the dates.
"""

from datetime import datetime, timezone
from pathlib import Path
from fpdf import FPDF
import io
import logging
import re
import zlib
from typing import Optional

from docx import Document
from docx.shared import Pt

from server.services.hunter.documents import ResumeStructure


FONT_DIR = Path(__file__).resolve().parent / "fonts"
# Family "DejaVu": the style fpdf2 is asked for, and the file that provides it.
FONT_FILES = {"": FONT_DIR / "DejaVuSans.ttf", "B": FONT_DIR / "DejaVuSans-Bold.ttf"}
FONT = "DejaVu"
# fontTools logs each table it subsets at INFO - a dozen lines per render.
logging.getLogger("fontTools.subset").setLevel(logging.WARNING)


def _register_fonts(pdf: FPDF) -> None:
    for style, path in FONT_FILES.items():
        if not path.is_file():
            raise RuntimeError(f"Resume font missing: {path}")
        pdf.add_font(FONT, style, str(path))


def _title(name: str) -> str:
    """The document title both formats carry."""
    return f"{name} - Resume" if name else "Resume"


def _clean_text(text: str) -> str:
    """Normalize punctuation for ATS readability. The font is Unicode, so
    anything else passes through; a glyph DejaVu lacks (CJK, say) is drawn
    blank by fpdf2 rather than raising."""
    if not text:
        return ""
    replacements = {
        "\u2022": "-",
        "\u2013": "-",
        "\u2014": "--",
        "\u2018": "'",
        "\u2019": "'",
        "\u201c": '"',
        "\u201d": '"',
        "\u2026": "...",
        "\u00a0": " ",
    }
    for orig, repl in replacements.items():
        text = text.replace(orig, repl)
    return text


def _dates(start, end) -> str:
    return " - ".join(part for part in (start, end) if part)


def render_docx(resume: ResumeStructure, headings: Optional[dict[str, str]] = None) -> bytes:
    """`headings` maps an English section heading to the one to print - a
    translated resume's (R119); any heading it omits stays English."""
    labels = headings or {}
    document = Document()
    normal = document.styles["Normal"]
    normal.font.name = "Calibri"
    normal.font.size = Pt(11)

    contact = resume.contact
    if contact.name:
        document.add_heading(contact.name, level=0)
    if resume.target_title:
        p_title = document.add_paragraph()
        run_title = p_title.add_run(resume.target_title)
        run_title.bold = True
        run_title.font.size = Pt(12)
    line = " | ".join(filter(None, [contact.email, contact.phone, contact.location, *contact.links]))
    if line:
        document.add_paragraph(line)

    if resume.summary:
        document.add_heading(labels.get("Summary", "Summary"), level=1)
        for bullet in resume.summary:
            document.add_paragraph(bullet.text)

    if resume.skills:
        document.add_heading(labels.get("Skills", "Skills"), level=1)
        document.add_paragraph(", ".join(resume.skills))

    if resume.experience:
        document.add_heading(labels.get("Experience", "Experience"), level=1)
        for role in resume.experience:
            heading = document.add_paragraph()
            heading.add_run(" - ".join(filter(None, [role.title, role.employer]))).bold = True
            detail = " | ".join(filter(None, [role.location, _dates(role.start, role.end)]))
            if detail:
                document.add_paragraph(detail)
            for bullet in role.bullets:
                document.add_paragraph(bullet.text, style="List Bullet")

    if resume.projects:
        document.add_heading(labels.get("Projects", "Projects"), level=1)
        for project in resume.projects:
            document.add_paragraph().add_run(project.name).bold = True
            for bullet in project.bullets:
                document.add_paragraph(bullet.text, style="List Bullet")

    if resume.education:
        document.add_heading(labels.get("Education", "Education"), level=1)
        for entry in resume.education:
            degree = ", ".join(filter(None, [entry.degree, entry.field]))
            document.add_paragraph(" - ".join(filter(None, [degree, entry.institution])))
            if entry.start or entry.end:
                document.add_paragraph(_dates(entry.start, entry.end))

    if resume.certifications:
        document.add_heading(labels.get("Certifications", "Certifications"), level=1)
        for cert in resume.certifications:
            document.add_paragraph(" - ".join(filter(None, [cert.name, cert.issuer, cert.date])))

    now = datetime.now(timezone.utc)
    properties = document.core_properties
    properties.author = contact.name or ""
    properties.last_modified_by = contact.name or ""
    properties.title = _title(contact.name)
    properties.created = now
    properties.modified = now
    properties.revision = 1

    buffer = io.BytesIO()
    document.save(buffer)
    return buffer.getvalue()


def render_pdf(resume: ResumeStructure, headings: Optional[dict[str, str]] = None) -> bytes:
    """Renders a single-column, ATS-optimized PDF using fpdf2, set in the
    vendored DejaVu Sans. Raises RuntimeError if a font file is missing."""
    labels = headings or {}
    pdf = FPDF(format="A4", unit="mm")
    _register_fonts(pdf)
    pdf.set_margins(18, 18, 18)
    pdf.set_auto_page_break(auto=True, margin=18)
    pdf.add_page()

    epw = pdf.epw
    contact = resume.contact
    if contact.name:
        pdf.set_x(pdf.l_margin)
        pdf.set_font(FONT, "B", 18)
        pdf.cell(w=epw, h=8, text=_clean_text(contact.name), new_x="LMARGIN", new_y="NEXT")

    if resume.target_title:
        pdf.set_x(pdf.l_margin)
        pdf.set_font(FONT, "B", 12)
        pdf.set_text_color(60, 60, 60)
        pdf.cell(w=epw, h=6, text=_clean_text(resume.target_title), new_x="LMARGIN", new_y="NEXT")

    pdf.set_text_color(0, 0, 0)
    line = " | ".join(filter(None, [contact.email, contact.phone, contact.location, *contact.links]))
    if line:
        pdf.set_x(pdf.l_margin)
        pdf.set_font(FONT, "", 9.5)
        pdf.set_text_color(90, 90, 90)
        pdf.cell(w=epw, h=5, text=_clean_text(line), new_x="LMARGIN", new_y="NEXT")
        pdf.set_text_color(0, 0, 0)

    pdf.ln(2)

    def _heading(title: str):
        pdf.ln(3)
        pdf.set_x(pdf.l_margin)
        pdf.set_font(FONT, "B", 12)
        pdf.cell(w=epw, h=6, text=_clean_text(title), new_x="LMARGIN", new_y="NEXT")
        pdf.set_draw_color(200, 200, 200)
        pdf.line(pdf.l_margin, pdf.get_y(), pdf.l_margin + epw, pdf.get_y())
        pdf.ln(2)

    if resume.summary:
        _heading(labels.get("Summary", "Summary"))
        pdf.set_font(FONT, "", 10)
        for bullet in resume.summary:
            pdf.set_x(pdf.l_margin)
            pdf.multi_cell(w=epw, h=5, text=_clean_text(bullet.text))
            pdf.ln(1)

    if resume.skills:
        _heading(labels.get("Skills", "Skills"))
        pdf.set_x(pdf.l_margin)
        pdf.set_font(FONT, "", 9.5)
        pdf.multi_cell(w=epw, h=4.5, text=_clean_text(", ".join(resume.skills)))

    if resume.experience:
        _heading(labels.get("Experience", "Experience"))
        for role in resume.experience:
            pdf.set_x(pdf.l_margin)
            pdf.set_font(FONT, "B", 10.5)
            role_header = " - ".join(filter(None, [role.title, role.employer]))
            pdf.cell(w=epw, h=5, text=_clean_text(role_header), new_x="LMARGIN", new_y="NEXT")
            detail = " | ".join(filter(None, [role.location, _dates(role.start, role.end)]))
            if detail:
                pdf.set_x(pdf.l_margin)
                pdf.set_font(FONT, "", 9)
                pdf.set_text_color(100, 100, 100)
                pdf.cell(w=epw, h=4.5, text=_clean_text(detail), new_x="LMARGIN", new_y="NEXT")
                pdf.set_text_color(0, 0, 0)
            pdf.set_font(FONT, "", 9.5)
            for bullet in role.bullets:
                pdf.set_x(pdf.l_margin)
                pdf.multi_cell(w=epw, h=4.5, text=_clean_text(f"-  {bullet.text}"))
            pdf.ln(2)

    if resume.projects:
        _heading(labels.get("Projects", "Projects"))
        for project in resume.projects:
            pdf.set_x(pdf.l_margin)
            pdf.set_font(FONT, "B", 10.5)
            pdf.cell(w=epw, h=5, text=_clean_text(project.name), new_x="LMARGIN", new_y="NEXT")
            pdf.set_font(FONT, "", 9.5)
            for bullet in project.bullets:
                pdf.set_x(pdf.l_margin)
                pdf.multi_cell(w=epw, h=4.5, text=_clean_text(f"-  {bullet.text}"))
            pdf.ln(2)

    if resume.education:
        _heading(labels.get("Education", "Education"))
        for entry in resume.education:
            pdf.set_x(pdf.l_margin)
            degree = ", ".join(filter(None, [entry.degree, entry.field]))
            pdf.set_font(FONT, "B", 10)
            edu_line = " - ".join(filter(None, [degree, entry.institution]))
            pdf.cell(w=epw, h=5, text=_clean_text(edu_line), new_x="LMARGIN", new_y="NEXT")
            if entry.start or entry.end:
                pdf.set_x(pdf.l_margin)
                pdf.set_font(FONT, "", 9)
                pdf.set_text_color(100, 100, 100)
                pdf.cell(w=epw, h=4.5, text=_clean_text(_dates(entry.start, entry.end)), new_x="LMARGIN", new_y="NEXT")
                pdf.set_text_color(0, 0, 0)
            pdf.ln(1)

    if resume.certifications:
        _heading(labels.get("Certifications", "Certifications"))
        pdf.set_font(FONT, "", 10)
        for cert in resume.certifications:
            pdf.set_x(pdf.l_margin)
            cert_line = " - ".join(filter(None, [cert.name, cert.issuer, cert.date]))
            pdf.cell(w=epw, h=5, text=_clean_text(cert_line), new_x="LMARGIN", new_y="NEXT")

    pdf.set_title(_clean_text(_title(contact.name)))
    pdf.set_author(_clean_text(contact.name or ""))
    pdf.set_creation_date(datetime.now(timezone.utc))

    return bytes(pdf.output())


# --- Reading a PDF back -------------------------------------------------------
# Just enough of the PDF format to read back what render_pdf writes (and what
# the earlier core-font renders wrote): objects with direct /Length streams,
# Flate-compressed content, and Type0 fonts whose glyph codes map to text
# through a ToUnicode CMap. Standard library and zlib only (ADR-021).

_OBJ = re.compile(rb"(\d+)\s+(\d+)\s+obj\b")
_STREAM = re.compile(rb"stream\r?\n")
_REF = rb"(\d+)\s+\d+\s+R"
_WHITESPACE = b" \t\r\n\f\x00"
_DELIMITERS = b"()<>[]{}/%"
_ESCAPES = {ord("n"): 10, ord("r"): 13, ord("t"): 9, ord("b"): 8, ord("f"): 12}
# Bounds for a crafted file: a decoded stream past this is dropped, and a CMap
# maps at most this many glyph codes (a two-byte code space).
MAX_STREAM_BYTES = 8 * 1024 * 1024
MAX_CMAP_CODES = 0x10000


def _pdf_objects(content: bytes) -> dict[int, tuple[bytes, Optional[bytes]]]:
    """Object number -> (dictionary text, decoded stream or None). Each stream
    is skipped by its /Length, so binary font data is never scanned as objects."""
    objects: dict[int, tuple[bytes, Optional[bytes]]] = {}
    pos = 0
    while (match := _OBJ.search(content, pos)) is not None:
        start = match.end()
        end = content.find(b"endobj", start)
        if end < 0:
            break
        stream_at = _STREAM.search(content, start, end)
        data: Optional[bytes] = None
        if stream_at is None:
            head = content[start:end]
        else:
            head = content[start:stream_at.start()]
            length = re.search(rb"/Length\s+(\d+)(?!\s+\d+\s+R)", head)
            if length:
                data = content[stream_at.end():stream_at.end() + int(length.group(1))]
                end = content.find(b"endobj", stream_at.end() + len(data))
                if end < 0:
                    break
            else:
                tail = content.find(b"endstream", stream_at.end())
                data = content[stream_at.end():tail if tail >= 0 else end].rstrip(b"\r\n")
                end = content.find(b"endobj", max(tail, stream_at.end()))
                if end < 0:
                    break
            if b"/FlateDecode" in head:
                try:
                    inflater = zlib.decompressobj()
                    inflated = inflater.decompress(data, MAX_STREAM_BYTES)
                    data = b"" if inflater.unconsumed_tail else inflated
                except zlib.error:
                    pass
        objects[int(match.group(1))] = (head, data)
        pos = end + len(b"endobj")
    return objects


def _utf16(hex_digits: bytes) -> str:
    raw = bytes.fromhex(hex_digits.decode("ascii"))
    return raw.decode("utf-16-be", errors="ignore")


def _parse_cmap(data: bytes) -> dict[int, str]:
    """Glyph code -> text, from a ToUnicode CMap's bfchar and bfrange blocks."""
    mapping: dict[int, str] = {}
    for block in re.findall(rb"beginbfchar(.*?)endbfchar", data, re.DOTALL):
        for src, dst in re.findall(rb"<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]*)>", block):
            mapping[int(src, 16)] = _utf16(dst)
    for block in re.findall(rb"beginbfrange(.*?)endbfrange", data, re.DOTALL):
        pattern = rb"<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(<[0-9A-Fa-f]*>|\[[^\]]*\])"
        for lo_hex, hi_hex, dst in re.findall(pattern, block):
            lo, hi = int(lo_hex, 16), int(hi_hex, 16)
            if hi < lo or hi - lo >= MAX_CMAP_CODES or len(mapping) >= MAX_CMAP_CODES:
                continue
            if dst.startswith(b"["):
                for offset, item in enumerate(re.findall(rb"<([0-9A-Fa-f]*)>", dst)):
                    mapping[lo + offset] = _utf16(item)
            else:
                # The destination's last UTF-16 unit counts up across the range.
                base = bytes.fromhex(dst[1:-1].decode("ascii"))
                prefix, last = base[:-2], int.from_bytes(base[-2:], "big") if len(base) >= 2 else 0
                for offset in range(hi - lo + 1):
                    unit = (last + offset) & 0xFFFF
                    mapping[lo + offset] = (prefix + unit.to_bytes(2, "big")).decode("utf-16-be", errors="ignore")
    return mapping


def _literal(data: bytes, pos: int) -> tuple[bytes, int]:
    """A `( ... )` string starting just after its `(`, with escapes and nested
    parentheses resolved. Returns the bytes and the index after the closing `)`."""
    out = bytearray()
    depth = 1
    while pos < len(data):
        char = data[pos]
        if char == 0x5C:  # backslash
            pos += 1
            if pos >= len(data):
                break
            char = data[pos]
            if char in _ESCAPES:
                out.append(_ESCAPES[char])
            elif 0x30 <= char <= 0x37:
                digits = data[pos:pos + 3]
                count = 1
                while count < len(digits) and 0x30 <= digits[count] <= 0x37:
                    count += 1
                out.append(int(digits[:count], 8) & 0xFF)
                pos += count - 1
            elif char == 0x0D:  # line continuation
                if data[pos + 1:pos + 2] == b"\n":
                    pos += 1
            elif char != 0x0A:
                out.append(char)
        elif char == 0x28:
            depth += 1
            out.append(char)
        elif char == 0x29:
            depth -= 1
            if depth == 0:
                return bytes(out), pos + 1
            out.append(char)
        else:
            out.append(char)
        pos += 1
    return bytes(out), pos


def _tokens(data: bytes):
    """Content-stream tokens: ("str", bytes), ("name", bytes), ("[", None),
    ("]", None), ("op", bytes) or ("num", bytes)."""
    pos, size = 0, len(data)
    while pos < size:
        char = data[pos]
        if char in _WHITESPACE:
            pos += 1
        elif char == 0x25:  # % comment
            newline = re.compile(rb"[\r\n]").search(data, pos)
            pos = newline.end() if newline else size
        elif char == 0x28:
            text, pos = _literal(data, pos + 1)
            yield "str", text
        elif data.startswith(b"<<", pos) or data.startswith(b">>", pos):
            yield "dict", None
            pos += 2
        elif char == 0x3C:
            close = data.find(b">", pos)
            close = size if close < 0 else close
            digits = re.sub(rb"\s", b"", data[pos + 1:close])
            if len(digits) % 2:
                digits += b"0"
            try:
                yield "str", bytes.fromhex(digits.decode("ascii"))
            except ValueError:
                pass
            pos = close + 1
        elif char in (0x5B, 0x5D):
            yield chr(char), None
            pos += 1
        else:
            start = pos + 1 if char == 0x2F else pos
            pos = start
            while pos < size and data[pos] not in _WHITESPACE and data[pos] not in _DELIMITERS:
                pos += 1
            if char == 0x2F:
                yield "name", data[start:pos]
            elif pos == start:
                pos += 1  # a stray delimiter such as `{`
            else:
                word = data[start:pos]
                yield ("num" if re.fullmatch(rb"[+-]?(\d+\.?\d*|\.\d+)", word) else "op"), word


def _show(raw: bytes, cmap: Optional[dict[int, str]]) -> str:
    if cmap is None:
        return raw.decode("latin-1", errors="ignore")
    # Identity-H: two bytes per glyph. A code with no entry (a glyph the font
    # lacked) and the .notdef glyph's U+0000 read as nothing.
    chars = (cmap.get(int.from_bytes(raw[i:i + 2], "big"), "") for i in range(0, len(raw) - 1, 2))
    return "".join(chars).replace("\x00", "")


def _pdf_lines(content: bytes) -> list[str]:
    objects = _pdf_objects(content)
    cmaps: dict[int, dict[int, str]] = {}
    for number, (head, _data) in objects.items():
        ref = re.search(rb"/ToUnicode\s+" + _REF, head)
        if ref and objects.get(int(ref.group(1)), (b"", None))[1] is not None:
            cmaps[number] = _parse_cmap(objects[int(ref.group(1))][1])
    # Resource name (/F1) -> font object. fpdf2 names fonts uniquely per file.
    fonts: dict[bytes, int] = {}
    for head, _data in objects.values():
        for block in re.findall(rb"/Font\s*<<(.*?)>>", head, re.DOTALL):
            for name, number in re.findall(rb"/([^\s/<>\[\]()]+)\s+" + _REF, block):
                fonts[name] = int(number)
    pages = [head for _number, (head, _data) in sorted(objects.items()) if re.search(rb"/Type\s*/Page\b", head)]
    content_ids: list[int] = []
    for head in pages:
        contents = re.search(rb"/Contents\s*(\[[^\]]*\]|\d+\s+\d+\s+R)", head)
        if contents:
            content_ids.extend(int(n) for n in re.findall(_REF, contents.group(1)))
    streams = [objects[n][1] for n in content_ids if n in objects and objects[n][1] is not None]
    if not content_ids:
        streams = [data for _head, data in objects.values() if data is not None]

    lines: list[str] = []
    for data in streams:
        operands: list = []
        font: Optional[bytes] = None
        saved: list[Optional[bytes]] = []
        array: Optional[list] = None
        for kind, value in _tokens(data):
            if kind == "[":
                array = []
            elif kind == "]":
                operands.append(("array", array or []))
                array = None
            elif array is not None:
                array.append((kind, value))
            elif kind != "op":
                operands.append((kind, value))
            else:
                shown: Optional[list[bytes]] = None
                if value == b"Tf":
                    names = [v for k, v in operands if k == "name"]
                    font = names[-1] if names else font
                elif value == b"q":
                    saved.append(font)
                elif value == b"Q":
                    font = saved.pop() if saved else font
                elif value in (b"Tj", b"'", b'"'):
                    shown = [v for k, v in operands[-1:] if k == "str"]
                elif value == b"TJ" and operands and operands[-1][0] == "array":
                    shown = [v for k, v in operands[-1][1] if k == "str"]
                if shown is not None:
                    cmap = cmaps.get(fonts.get(font, -1)) if font is not None else None
                    text = "".join(_show(raw, cmap) for raw in shown).strip()
                    if text:
                        lines.append(text)
                operands = []
    return lines


def extract_text(content: bytes) -> list[str]:
    """The paragraphs of a DOCX or PDF in reading order - what an ATS would read.
    For a PDF, one entry per text-showing operation (one per printed line)."""
    if content.startswith(b"%PDF"):
        return _pdf_lines(content)
    return [p.text for p in Document(io.BytesIO(content)).paragraphs if p.text.strip()]
