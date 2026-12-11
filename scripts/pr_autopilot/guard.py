"""The patch guard: what an agent's patch may and may not change.

Runs twice: in the agent job, so a refused patch fails early with a readable
report, and again in the privileged publish job, which is the authoritative run
because that job does not execute anything the agent produced. The guard is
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


def _strip(path: str) -> str | None:
    path = path.strip()
    if path.startswith('"') and path.endswith('"'):
        path = path[1:-1].encode("utf-8").decode("unicode_escape")
    if path == "/dev/null":
        return None
    return path[2:] if path[:2] in ("a/", "b/") else path


def parse_patch(text: str) -> list[FilePatch]:
    """A `git diff --binary` patch, file by file."""
    files: list[FilePatch] = []
    current: FilePatch | None = None
    in_hunk = False
    for line in text.splitlines():
        if line.startswith("diff --git "):
            match = re.match(r'diff --git ("?a/.*?"?) ("?b/.*"?)$', line)
            old, new = (match.group(1), match.group(2)) if match else ("", "")
            current = FilePatch(_strip(old), _strip(new))
            files.append(current)
            in_hunk = False
            continue
        if current is None:
            continue
        if line.startswith("@@"):
            in_hunk = True
        elif in_hunk and line.startswith("+"):
            current.added.append(line[1:])
        elif in_hunk and line.startswith("-"):
            current.removed.append(line[1:])
        elif in_hunk and (line.startswith(" ") or line.startswith("\\")):
            pass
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
            current.old_path = line.split(" ", 2)[2]
        elif line.startswith(("rename to ", "copy to ")):
            current.new_path = line.split(" ", 2)[2]
        elif line.startswith("--- "):
            in_hunk = False
            if _strip(line[4:]) is None:
                current.old_path = None
        elif line.startswith("+++ "):
            in_hunk = False
            if _strip(line[4:]) is None:
                current.new_path = None
        elif line.startswith(("GIT binary patch", "Binary files ")):
            current.binary = True
    return files


def _unsafe(path: str) -> bool:
    parts = path.split("/")
    return (path.startswith("/") or "\\" in path or ".." in parts or ".git" in parts
            or any(p.lower() == ".git" for p in parts) or path != path.strip())


def check_patch(text: str, *, mode: str, forbidden: list[str], max_bytes: int, max_files: int) -> GuardResult:
    """Check a patch for `mode` ("remediate" or "develop")."""
    violations: list[str] = []
    flags: list[str] = []
    files = parse_patch(text)
    paths = sorted({p for f in files for p in (f.old_path, f.new_path) if p})
    if not text.strip():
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


def check_with_config(text: str, cfg, mode: str) -> GuardResult:
    guard = cfg.guard
    return check_patch(text, mode=mode, forbidden=list(guard["forbidden_paths"].get(mode, [])),
                       max_bytes=guard["max_patch_bytes"], max_files=guard["max_files"])
