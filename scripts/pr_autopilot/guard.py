"""The patch guard: what an agent's patch may and may not change.

Runs twice: in the agent job, so a refused patch fails early with a readable
report, and again in the privileged publish job, which is the authoritative run
because that job does not execute anything the agent produced. There it checks
git's own view of the change after `git apply` has staged it (`check_staged`),
not the patch text, so a patch git reads differently from this parser cannot
smuggle a file past it. The guard is
data-driven by `.github/pr-autopilot.json` (forbidden paths) and fixed here for
the things no configuration should relax: no path escapes, symlinks,
submodules or binary files, and no added line that skips a test or suppresses a
lint or security finding to turn CI green.
"""

from __future__ import annotations

import functools
import re
from dataclasses import dataclass, field

# Added lines matching these, beyond as many removed, mean "make the check
# pass by not checking". Refused in a remediation; flagged in development,
# where they can be legitimate, and a flag then requires a human approval.
SUPPRESSIONS: list[tuple[str, re.Pattern]] = [
    ("skips or expects failure of a Python test", re.compile(
        r"pytest\.mark\.(skip|skipif|xfail)\b|pytest\.(skip|xfail|importorskip)\(|unittest\.skip|@skip(If|Unless)?\b|raise SkipTest")),
    ("skips, focuses or defers a JavaScript test", re.compile(
        r"\b(it|test|describe|suite)\.(skip|only|todo)\(|\{\s*(skip|todo|only)\s*:|\bx(it|describe|test)\(|\bt\.(skip|todo)\(")),
    ("suppresses a lint or type finding", re.compile(
        r"#\s*noqa\b|#\s*ruff:\s*noqa|eslint-disable|stylelint-disable|prettier-ignore|#\s*type:\s*ignore|"
        r"@ts-(ignore|nocheck|expect-error)|#\s*pylint:\s*disable|#\s*mypy:\s*ignore")),
    ("suppresses a security finding", re.compile(
        r"#\s*nosec\b|gitleaks:allow|nosemgrep|NOSONAR|pip-audit.*--ignore-vuln|audit-level\s*=?\s*(none|critical)")),
    ("weakens a coverage or CI gate", re.compile(
        r"pragma:\s*no\s*cover|--cov-fail-under|continue-on-error|\|\|\s*true\b|--passWithNoTests|exit\s+0\s*$")),
]
TEST_FILE = re.compile(r"(^|/)tests?/|\.test\.[cm]?[jt]sx?$|_test\.py$|(^|/)test_[^/]*\.py$")


@functools.lru_cache(maxsize=256)
def glob_to_regex(pattern: str) -> re.Pattern:
    """`**` crosses directories, `*` and `?` do not; a trailing `/` means the whole directory."""
    if pattern.endswith("/"):
        pattern += "**"
    out, i = [], 0
    while i < len(pattern):
        if pattern.startswith("**/", i):
            out.append("(?:.*/)?")
            i += 3
        elif pattern.startswith("**", i):
            out.append(".*")
            i += 2
        elif pattern[i] == "*":
            out.append("[^/]*")
            i += 1
        elif pattern[i] == "?":
            out.append("[^/]")
            i += 1
        else:
            out.append(re.escape(pattern[i]))
            i += 1
    return re.compile("".join(out))


@dataclass
class FilePatch:
    old_path: str | None
    new_path: str | None
    old_mode: str = ""
    new_mode: str = ""
    binary: bool = False
    added: list[str] = field(default_factory=list)
    removed: list[str] = field(default_factory=list)

    @property
    def path(self) -> str:
        return self.new_path or self.old_path or ""

    @property
    def deleted(self) -> bool:
        return self.new_path is None


@dataclass
class GuardResult:
    files: list[str]
    violations: list[str]
    flags: list[str]
    added: int
    removed: int

    @property
    def ok(self) -> bool:
        return not self.violations

    def to_dict(self) -> dict:
        return {"files": self.files, "violations": self.violations, "flags": self.flags,
                "added": self.added, "removed": self.removed}


_C_ESCAPES = {"a": 7, "b": 8, "t": 9, "n": 10, "v": 11, "f": 12, "r": 13, '"': 34, "\\": 92}
HUNK_RE = re.compile(r"^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@")


def unquote(path: str) -> str:
    """A path as git prints it: C-quoted (`"a/caf\303\251"`) when it holds special characters."""
    path = path.strip()
    if not (len(path) >= 2 and path.startswith('"') and path.endswith('"')):
        return path
    body, out, i = path[1:-1], bytearray(), 0
    while i < len(body):
        ch = body[i]
        if ch == "\\" and i + 1 < len(body):
            nxt = body[i + 1]
            if nxt in "01234567" and re.fullmatch(r"[0-7]{3}", body[i + 1:i + 4]):
                out.append(int(body[i + 1:i + 4], 8))
                i += 4
                continue
            out.append(_C_ESCAPES.get(nxt, ord(nxt)))
            i += 2
            continue
        out += ch.encode("utf-8")
        i += 1
    return out.decode("utf-8", "replace")


def _strip(path: str) -> str | None:
    path = unquote(path)
    if path == "/dev/null":
        return None
    return path[2:] if path[:2] in ("a/", "b/") else path


class PatchFormatError(ValueError):
    pass


def parse_patch(text: str, *, strict: bool = False) -> list[FilePatch]:
    """A `git diff --binary` patch, file by file.

    Lines split on newline only, as git splits them (`str.splitlines` also
    breaks on form feeds and other separators, which would hide the rest of an
    added line from the suppression checks), and each hunk is read for exactly
    the line counts its `@@` header gives, as `git apply` reads it. `strict`
    refuses anything git could apply that this parser would not attribute to a
    file: text before the first `diff --git` header, or anything but another
    hunk or file header after a hunk ends (a traditional `--- a/x` header).
    """
    files: list[FilePatch] = []
    current: FilePatch | None = None
    old_left = new_left = 0
    hunks_seen = False
    lines = text.split("\n")
    if lines and lines[-1] == "":
        lines.pop()
    for line in lines:
        if line.endswith("\r"):
            line = line[:-1]
        if current is not None and (old_left > 0 or new_left > 0):
            tag = line[:1]
            if tag in (" ", ""):
                old_left, new_left = old_left - 1, new_left - 1
            elif tag == "-":
                current.removed.append(line[1:])
                old_left -= 1
            elif tag == "+":
                current.added.append(line[1:])
                new_left -= 1
            elif tag == "\\":
                pass
            elif strict:
                raise PatchFormatError(f"{current.path}: a hunk ends before its header's line count")
            else:
                old_left = new_left = 0
            continue
        if line.startswith("diff --git "):
            match = re.match(r'diff --git ("(?:[^"\\]|\\.)*"|a/\S*|a/.*?) ("(?:[^"\\]|\\.)*"|b/.*)$', line)
            old, new = (match.group(1), match.group(2)) if match else ("", "")
            current = FilePatch(_strip(old), _strip(new))
            files.append(current)
            hunks_seen = False
            continue
        if current is None:
            if strict and line.strip():
                raise PatchFormatError("the patch has content before its first `diff --git` header")
            continue
        hunk = HUNK_RE.match(line)
        if hunk:
            old_left = int(hunk.group(1)) if hunk.group(1) is not None else 1
            new_left = int(hunk.group(2)) if hunk.group(2) is not None else 1
            hunks_seen = True
        elif current.binary:
            pass  # base85 data; a binary change is refused whatever it holds
        elif hunks_seen:
            if strict and line.strip() and not line.startswith("\\"):  # "\ No newline at end of file"
                raise PatchFormatError(f"{current.path}: unexpected line after a hunk: {line[:60]!r}")
        elif line.startswith("new file mode "):
            current.new_mode = line.split()[-1]
            current.old_path = None
        elif line.startswith("deleted file mode "):
            current.old_mode = line.split()[-1]
            current.new_path = None
        elif line.startswith("old mode "):
            current.old_mode = line.split()[-1]
        elif line.startswith("new mode "):
            current.new_mode = line.split()[-1]
        elif line.startswith("index ") and len(line.split()) == 3:
            current.new_mode = current.new_mode or line.split()[-1]
        elif line.startswith(("rename from ", "copy from ")):
            current.old_path = unquote(line.split(" ", 2)[2])
        elif line.startswith(("rename to ", "copy to ")):
            current.new_path = unquote(line.split(" ", 2)[2])
        elif line.startswith("--- "):
            if _strip(line[4:]) is None:
                current.old_path = None
        elif line.startswith("+++ "):
            if _strip(line[4:]) is None:
                current.new_path = None
        elif line.startswith(("GIT binary patch", "Binary files ")):
            current.binary = True
    if strict and current is not None and (old_left > 0 or new_left > 0):
        raise PatchFormatError(f"{current.path}: the patch ends inside a hunk")
    return files


def _unsafe(path: str) -> bool:
    parts = path.split("/")
    return (path.startswith("/") or "\\" in path or ".." in parts or ".git" in parts
            or any(p.lower() == ".git" for p in parts) or path != path.strip()
            or "\ufffd" in path or any(ord(c) < 32 or ord(c) == 127 for c in path))


@dataclass
class Staged:
    """One path as git staged it: `git diff --cached --raw -z --no-renames` plus `--numstat -z`."""
    path: str
    status: str
    old_mode: str
    new_mode: str
    binary: bool = False


def check_patch(text: str, *, mode: str, forbidden: list[str], max_bytes: int, max_files: int) -> GuardResult:
    """Check a patch for `mode` ("remediate" or "develop")."""
    try:
        files = parse_patch(text, strict=True)
    except PatchFormatError as exc:
        return GuardResult([], [str(exc)], [], 0, 0)
    return _check_files(files, text, mode=mode, forbidden=forbidden, max_bytes=max_bytes, max_files=max_files)


def check_staged(text: str, staged: list[Staged], *, mode: str, forbidden: list[str], max_bytes: int,
                 max_files: int) -> GuardResult:
    """The authoritative check: git's own record of what the commit will change.

    `text` is git's canonical diff of the staged change and `staged` its raw
    listing, both read back after `git apply --index`. Paths, modes, deletions
    and binary status come from the raw listing, which git prints verbatim;
    added and removed lines from the canonical diff. If the two disagree about
    which paths changed, the change is refused rather than reconciled.
    """
    try:
        files = parse_patch(text, strict=True)
    except PatchFormatError as exc:
        return GuardResult([], [f"git's diff of the staged change is unreadable: {exc}"], [], 0, 0)
    by_path = {f.path: f for f in files}
    if sorted(by_path) != sorted(s.path for s in staged) or len(files) != len(staged):
        return GuardResult(sorted(s.path for s in staged),
                           ["git's diff and raw listing of the staged change disagree; refusing it"], [], 0, 0)
    merged: list[FilePatch] = []
    for s in staged:
        lines = by_path[s.path]
        merged.append(FilePatch(old_path=None if s.status == "A" else s.path,
                                new_path=None if s.status == "D" else s.path,
                                old_mode=s.old_mode if s.old_mode != "000000" else "",
                                new_mode=s.new_mode if s.new_mode != "000000" else "",
                                binary=s.binary or lines.binary, added=lines.added, removed=lines.removed))
    return _check_files(merged, text, mode=mode, forbidden=forbidden, max_bytes=max_bytes, max_files=max_files)


def _check_files(files: list[FilePatch], text: str, *, mode: str, forbidden: list[str], max_bytes: int,
                 max_files: int) -> GuardResult:
    violations: list[str] = []
    flags: list[str] = []
    paths = sorted({p for f in files for p in (f.old_path, f.new_path) if p})
    if not text.strip() or not files:
        violations.append("the patch is empty")
    if len(text.encode("utf-8")) > max_bytes:
        violations.append(f"the patch is {len(text.encode('utf-8'))} bytes, over the {max_bytes}-byte limit")
    if len(files) > max_files:
        violations.append(f"the patch changes {len(files)} files, over the {max_files}-file limit")
    for f in files:
        for path in {p for p in (f.old_path, f.new_path) if p}:
            if _unsafe(path):
                violations.append(f"{path}: unsafe path")
                continue
            hit = next((p for p in forbidden if glob_to_regex(p).fullmatch(path)), None)
            if hit:
                violations.append(f"{path}: forbidden path for the {mode} agent ({hit})")
        for m in (f.old_mode, f.new_mode):
            if m == "120000":
                violations.append(f"{f.path}: symbolic links are not accepted")
            elif m == "160000":
                violations.append(f"{f.path}: submodule changes are not accepted")
        if f.binary:
            violations.append(f"{f.path}: binary changes are not accepted")
        if mode == "remediate" and f.deleted and TEST_FILE.search(f.old_path or ""):
            violations.append(f"{f.old_path}: a remediation may not delete a test file")
    for reason, pattern in SUPPRESSIONS:
        for f in files:
            added = sum(1 for line in f.added if pattern.search(line))
            removed = sum(1 for line in f.removed if pattern.search(line))
            if added > removed:
                message = f"{f.path}: {reason} ({added - removed} added line(s))"
                (violations if mode == "remediate" else flags).append(message)
    return GuardResult(paths, sorted(set(violations)), sorted(set(flags)),
                       sum(len(f.added) for f in files), sum(len(f.removed) for f in files))


def check_with_config(text: str, cfg, mode: str, staged: list[Staged] | None = None) -> GuardResult:
    guard = cfg.guard
    limits = {"mode": mode, "forbidden": list(guard["forbidden_paths"].get(mode, [])),
              "max_bytes": guard["max_patch_bytes"], "max_files": guard["max_files"]}
    if staged is not None:
        return check_staged(text, staged, **limits)
    return check_patch(text, **limits)
