"""Rules about a shell command that both tools' guards apply, stated once.

`.claude/hooks/protect-bash-writes.py` (Claude Code) and
`.agents/hooks/pre_tool_guard.py` (Antigravity) ask the same questions of a
command before it runs:

    live_migration()    would it migrate a live database?
    secret_exposure()   would it keep or publish a credential-shaped value?
    is_secret()         is this path a file that holds live credentials?
    immutable_write()   would it change a committed migration or a template?

They first had an implementation each, and the second one was a regular
expression over the first word of the command: `timeout 60 alembic upgrade head`,
`uv run alembic ...` and `bash -c '...'` passed it while the first one caught
them. One answer in two places is two answers, so both guards import this.

Built on the lexer in `_bash_targets.py`. Stdlib only: it runs outside any
virtualenv, under whichever tool invoked the guard.
"""

from __future__ import annotations

import fnmatch
import os
import re
import shlex
import subprocess
from functools import lru_cache
from itertools import pairwise, takewhile
from pathlib import Path

from _bash_targets import (  # noqa: E402 - the hooks directory is put on sys.path by the caller
    ASSIGNMENT, PREFIXES, REDIRECTS, SEARCH_ONLY, _in_place, _utility, expand, fed,
    normalize, parse, path_candidates, pattern_words, scripts, segments, shell_glob, tokenize,
    unquoted, without,
)
from _secret_patterns import is_exempt_path, scan

# --- secret files ----------------------------------------------------------------

# Tracked, committed templates that merely share the prefix. .env.example is the
# documented variable reference (docs/CONFIGURATION.md points at it) and blocking
# it made the one file an agent is supposed to read unreadable.
SECRET_EXEMPT = {".env.example", ".env.sample", ".env.template"}


def is_secret(rel: str) -> bool:
    """Is this repo-relative path a file that holds live credentials?

    Any `.env*` file at any depth, as settings.json's `Read(**/.env)` deny
    already reads it: the root and `server/` were the only places checked, so
    `server/hunter_worker/.env` was readable from the shell (20261122-S4). The
    committed templates in SECRET_EXEMPT stay readable.

    This and `glob_mentions` are a tripwire for the agent, not a boundary: a
    command that builds the name at run time (a variable, `printf`, `shopt -s
    dotglob`) is not something a reading of its text can follow.
    """
    name = Path(rel).name
    if name in SECRET_EXEMPT:
        return False
    return name.startswith(".env")


GLOB_CHARS = "*?["


def glob_mentions(command: str, root: Path) -> set[str]:
    """Repo-relative paths that the command's glob words expand to.

    The mention scan reads path-shaped text, and `*`, `?` and `[` are not path
    characters, so `cat .e*v` and `cat ./.[e]nv` named no path at all and read
    the secret unasked (20261122-S4). Each word with a glob character is
    expanded against the tree instead - but only one whose last component
    starts with a literal dot, because that is the only kind the shell lets
    match a dotfile (`ls *` never lists `.env`), and a search pattern is left
    alone as `parse` leaves it.
    """
    try:
        tokens = tokenize(command)
    except Exception:  # noqa: BLE001 - nothing to expand in what cannot be lexed
        return set()
    pattern_only = pattern_words(tokens)
    words = sorted(
        # `**` as bash reads it without globstar: one level, not a walk of
        # server/.venv and node_modules per word.
        word.replace("**", "*") for segment in segments(tokens) for word in segment
        if any(c in word for c in GLOB_CHARS)
        and word not in pattern_only
        and word.rstrip("/").rsplit("/", 1)[-1].startswith(".")
    )[:MAX_GLOB_WORDS]
    return resolve_all(set(words), root)


# More glob words than this in one command are not expanded against the tree;
# `secret_glob` below still judges every one of them by name.
MAX_GLOB_WORDS = 16

# What a glob could stand for in a secret file's name. `.env` alone would miss
# a pattern such as `.e*.local`.
SECRET_NAMES = (".env", ".env.local", ".env.production", ".env.development", ".env.test")
# Word-ish runs of the raw text, so a glob inside `$(...)`, backticks or a
# double-quoted string is seen as well as a bare one.
FRAGMENT = re.compile(r"[^\s'\"`;|&<>()$]+")
BRACE = re.compile(r"\{([^{}]*)\}")


def _brace_variants(word: str, limit: int = 64) -> list[str]:
    """`word` with each `{a,b}` group expanded, as the shell would."""
    out, todo = [], [word]
    while todo and len(out) < limit:
        current = todo.pop()
        match = BRACE.search(current)
        if not match or "," not in match.group(1):
            out.append(current)
            continue
        for option in match.group(1).split(","):
            todo.append(current[:match.start()] + option + current[match.end():])
    return out


def secret_glob(command: str) -> str | None:
    """A glob or brace word that could name a `.env` file, judged by name.

    `glob_mentions` expands against the project root, so it missed a glob run
    after a `cd`, one inside `$(...)` or backticks, one under `~`, and a brace
    such as `.e{n,}v` (no glob character at all) - and it leaves a search
    pattern alone, though an unquoted one is expanded by the shell before grep
    sees it (`grep -v .[a-e]*` reads `.env`). This needs no tree: any word
    whose last component starts with a dot and could match a secret's name is
    refused, wherever it sits, unless single quotes stop the shell expanding it.
    """
    text = without(command, "heredoc", "comment", "single-quoted")
    for fragment in FRAGMENT.findall(text):
        last = fragment.rstrip("/").rsplit("/", 1)[-1]
        if not last.startswith(".") or not any(c in last for c in "*?[{"):
            continue
        for variant in _brace_variants(last):
            if variant in SECRET_EXEMPT:
                continue
            if is_secret(variant) or any(fnmatch.fnmatchcase(name, shell_glob(variant)) for name in SECRET_NAMES):
                return fragment
    return None


def resolve_all(tokens: set[str], root: Path) -> set[str]:
    """Repo-relative paths for a set of command tokens, globs expanded."""
    found: set[str] = set()
    for tok in tokens:
        rel = normalize(tok, root)
        if rel is not None:
            found.update(expand(rel, root))
    return found


def paths(command: str, root: Path) -> tuple[set[str], set[str]]:
    """(paths the command may write, every path it mentions), repo-relative.

    A command whose writer cannot be read off the command line - `python3 -c`,
    `bash -c`, a substitution - may have written anything it names, so every
    mention counts as written. That is the same conservative fallback
    protect-bash-writes.py has always used for migrations and templates.
    """
    targets, mentioned, opaque = parse(command)
    mentioned_paths = resolve_all(mentioned, root) | glob_mentions(command, root)
    written = resolve_all(targets, root) | (mentioned_paths if opaque else set())
    return written, mentioned_paths


# --- the utility a segment really runs ---------------------------------------------

# Wrappers that run their operand as the command, with the options of theirs
# that take a value. `timeout 600 alembic upgrade head` is an alembic command;
# reading `timeout` as the utility is how it went unasked.
WRAPPER_VALUE_OPTS: dict[str, set[str]] = {
    "sudo": {"-u", "--user", "-g", "--group", "-h", "--host", "-p", "--prompt", "-C",
             "--close-from", "-D", "--chdir", "-r", "--role", "-t", "--type", "-U", "--other-user"},
    "doas": {"-u", "-C"},
    "env": {"-u", "--unset", "-C", "--chdir"},
    "nice": {"-n", "--adjustment"},
    "ionice": {"-c", "--class", "-n", "--classdata", "-p", "--pid"},
    "timeout": {"-s", "--signal", "-k", "--kill-after"},
    "xargs": {"-n", "-L", "-P", "-s", "-I", "-E", "-d", "-a"},
    "watch": {"-n", "--interval"},
    "stdbuf": {"-i", "-o", "-e"},
    "time": {"-f", "--format", "-o", "--output"},
    "exec": {"-a"},
    "command": set(),
    "nohup": set(),
    "setsid": set(),
}
# Operands a wrapper takes before the command it runs: timeout's duration.
WRAPPER_OPERANDS = {"timeout": 1}

# Shell keywords that precede a command without being one.
KEYWORDS = PREFIXES - set(WRAPPER_VALUE_OPTS)


def utility_name(token: str) -> str:
    """`server/.venv/bin/alembic`, `alembic.exe` and `ALEMBIC` all name alembic."""
    return re.split(r"[\\/]", token)[-1].lower().removesuffix(".exe")


def command_words(tokens: list[str]) -> tuple[str, list[str]]:
    """The utility a segment runs and its arguments.

    Steps over env assignments, shell keywords, and wrappers together with the
    wrappers' own options. A quoted command handed to a wrapper as one word
    (`watch 'alembic upgrade head'`) comes back whole as the name, spaces and all,
    for the caller to lex again.
    """
    i = 0
    while i < len(tokens):
        tok = tokens[i]
        if ASSIGNMENT.fullmatch(tok) or tok in KEYWORDS:
            i += 1
            continue
        if any(c.isspace() for c in tok):
            return tok, tokens[i + 1:]
        name = utility_name(tok)
        if name in WRAPPER_VALUE_OPTS:
            i += 1
            while i < len(tokens) and (tokens[i].startswith("-") or ASSIGNMENT.fullmatch(tokens[i])):
                i += 2 if tokens[i] in WRAPPER_VALUE_OPTS[name] else 1
            i += WRAPPER_OPERANDS.get(name, 0)
            continue
        return name, tokens[i + 1:]
    return "", []


def command_segments(command: str) -> list[list[str]]:
    """A command's segments as words: redirection operators dropped."""
    found = ([t for t in segment if t not in REDIRECTS] for segment in segments(tokenize(command)))
    return [words for words in found if words]


# --- files that are never changed in place -----------------------------------------------

# A migration is immutable once committed (ADR-014); a new one is still being written.
MIGRATIONS = "server/alembic/versions"
# The intent and spec templates are copied, never written (AGENTS.md section 2).
TEMPLATES = ".claude/templates"
# Utilities that take every operand away.
REMOVERS = {"rm", "rmdir", "unlink", "shred"}
# The same from inside a script, with what it is given there: a path in quotes or a variable,
# in the brackets or, for a `Path`, in front of the call.
REMOVAL_CALL = re.compile(
    r"""(?:Path\(\s*[rRbBuUfF]{0,2}['"](?P<path>[^'"]+)['"]\s*\)\s*\.|\b(?P<owner>\w+)\.)?"""
    r"""\b(?:(?P<whole>rmtree|removedirs|rm_rf?|rm|rmSync|rmdir|rmdirSync)|rename|renameSync"""
    r"""|(?<=shutil\.)move|(?<=os\.)replace|(?(path)replace|(?!)))\s*\(\s*(?:\w+\s*=\s*)?"""
    r"""(?:(?:\w+\.)*(?:Path\(\s*)?[rRbBuUfF]{0,2}['"](?P<name>[^'"]+)['"]|(?P<given>\w+))?""")
SCRIPT_VARIABLE = re.compile(
    r"""\b(?P<name>\w+)\s*=\s*(?:\w+\.)*(?:Path\(\s*)?[rRbBuUfF]{0,2}['"](?P<value>[^'"\n]+)['"]""")
INTERPRETER = re.compile(r"python[0-9.]*|py|node|ruby|perl")
# PowerShell's words for cd, rm and mv, what runs another command's text there, and the
# .NET calls.
CMDLETS = {
    **dict.fromkeys(("set-location", "sl", "chdir", "push-location"), "cd"),
    **dict.fromkeys(("remove-item", "ri", "rd", "del", "erase"), "rm"),
    **dict.fromkeys(("move-item", "mi", "move", "rename-item", "rni", "ren"), "mv"),
}
POWERSHELL_RUNNERS = {"powershell", "pwsh", "cmd", "iex", "invoke-expression"}
DOTNET_REMOVAL = re.compile(r"::(?:Delete|Move)\b", re.I)
FIND_NAMES = {"-name", "-iname", "-path", "-ipath", "-wholename", "-iwholename"}
FIND_RUNS = {"-exec", "-execdir", "-ok", "-okdir"}
FIND_ACTS = FIND_RUNS | {"-delete", "-print", "-print0", "-printf", "-ls"}
# What stands in a `find` expression and always holds.
FIND_TRUE = {"-prune", "-a", "-and", "-true", "-mindepth", "-maxdepth", "-xdev", "-mount", "-print", "-print0", "-ls"}


def tracked(root: Path, pathspec: str) -> set[str]:
    """The files git tracks under a path, repo-relative."""
    out = subprocess.run(["git", "ls-files", "--", pathspec], cwd=root, capture_output=True, text=True)
    return {line for line in out.stdout.splitlines() if line}


@lru_cache(maxsize=None)
def _parts(command: str, powershell: bool = False) -> tuple[tuple[str, list[str], bool], ...]:
    """Each command of a line: its utility, the arguments, and whether `xargs` runs it.

    Kept, since the line is read again from every folder it may be in.
    """
    def pieces(word: str) -> list[str]:  # `%{Remove-Item a,b}`; a quoted script stays whole
        return [word] if re.search(r"[\s'\"]", word) else re.split(r"[{}(),]", word)

    found = []
    for words in command_segments(command):
        if powershell:
            words = [w for word in words for w in pieces(word) if w]
        name, args = command_words(words)
        found.append((CMDLETS.get(name, name) if powershell else name, args, "xargs" in words))
    return tuple(found)


def _inner(name: str, args: list[str]) -> str | None:
    """The command line that a command runs: quoted whole for a wrapper, or handed to a
    shell. None if it is not that kind of command, and empty if its text is elsewhere."""
    if any(c.isspace() for c in name):
        return name
    if name == "eval":
        return " ".join(args)
    if name in SHELLS:
        return next((args[i + 1] for i, a in enumerate(args[:-1])
                     if a.startswith("-") and not a.startswith("--") and "c" in a), "")
    return None


def _spelled(word: str) -> str:
    """A word with `~`, and each variable that the hook has too, written out."""
    return os.path.expanduser(os.path.expandvars(word.strip("'\"")))


def _at(word: str, start: Path) -> Path:
    """Where a word points when it is read from a folder."""
    return Path(os.path.realpath(os.path.join(start, _spelled(word))))


def _starts(command: str, starts: list[Path], powershell: bool = False, depth: int = 0) -> list[Path]:
    """The folders a command's words may be read from: where it starts, and each one that
    a `cd` names.

    A `cd` that opens the command line is sure to have run, so what it left no longer
    counts. A later one may sit in a subshell or behind a `||`, so what it left still
    does. After one that cannot be followed (`cd -`) the command may be back at the start.
    """
    found = list(starts)
    for i, (name, args, _) in enumerate(_parts(command, powershell)):
        inner = _inner(name, args)
        if inner and depth < 3:
            found += [p for p in _starts(inner, found, depth=depth + 1) if p not in found]
        if name not in ("cd", "pushd"):
            continue
        folder = _first_operand(args) or ("" if args else "~")
        reached = [p for p in dict.fromkeys(_at(folder, start) for start in found) if folder and os.path.isdir(p)]
        tokens = tokenize(command) if i == 0 else []
        if reached and tokens[:1] == ["cd"] and tokens[1 + len(args):2 + len(args)] in (["&&"], [";"], ["\n"]):
            found = reached
        else:
            found += [p for p in reached or starts if p not in found]
    return found


def _read_from(words: set[str], start: Path, root: Path) -> set[str]:
    """Repo-relative paths for words read from a folder. One that holds the repository is
    `.`: it takes the whole of it."""
    found: set[str] = set()
    for word in words:
        if word and not word.startswith("-"):
            found |= resolve_all({os.path.join(start, _spelled(word))}, root)
            place = _at(word, start)
            pattern = shell_glob(str(place))
            if place in root.parents or any(fnmatch.fnmatchcase(str(p), pattern) for p in (root, *root.parents)):
                found.add(".")
    return found


def _holds(folder: str, path: str) -> bool:
    return folder in (".", path) or path.startswith(folder + "/")


def _changes(name: str, args: list[str], depth: int = 0) -> bool:
    """Whether a command changes, moves or deletes the files it is handed."""
    inner = _inner(name, args)
    if inner is not None:
        return depth < 3 and any(_changes(n, a, depth + 1) for n, a, _ in _parts(inner))
    return name in REMOVERS | {"mv", "truncate"} or name in ("sed", "perl") and _in_place(name, args)


def _find_clauses(tests: list[str]) -> list[list[str]]:
    """The alternatives of a `find` expression, without the commands it runs. Brackets are
    not followed: an alternative then says less than find asks, and so holds for more."""
    clauses, i = [[]], 0
    while i < len(tests):
        if tests[i] in ("-o", "-or", ","):
            clauses.append([])
        else:
            clauses[-1].append(tests[i])
        if tests[i] in FIND_RUNS:
            while i < len(tests) and tests[i] not in (";", "+"):
                i += 1
        i += 1
    return clauses


def _find_holds(clause: list[str], printed: str, is_file: bool, surely: bool = False) -> bool:
    """Whether an alternative may hold for a file, or for a folder with something in it. A
    test this cannot judge may, negated or not; with `surely`, one is enough to say no."""
    i, wanted = 0, True
    while i < len(clause):
        test, value = clause[i], clause[i + 1] if i + 1 < len(clause) else ""
        i += 1
        if test in ("!", "-not"):
            wanted = not wanted
            continue
        holds: bool | None = None
        if test in FIND_NAMES:
            text = os.path.basename(printed.rstrip("/")) if test in ("-name", "-iname") else printed
            if test.startswith("-i"):
                text, value = text.lower(), value.lower()
            holds, i = None if "\\" in value else fnmatch.fnmatchcase(text, shell_glob(value)), i + 1
        elif test in ("-type", "-xtype"):
            holds, i = ("f" if is_file else "d") in value, i + 1
        elif test in ("-empty", "-false"):
            holds = False
        elif test in FIND_TRUE:  # the two depths are read apart, for the whole expression
            holds, i = True, i + test.endswith("depth")
        if holds is None and surely or holds is not None and holds != wanted:
            return False
        wanted = True
    return True


def _find_hits(args: list[str], start: Path, root: Path, files: set[str], folders_too: bool,
               listed: bool) -> set[str]:
    """The files among `files` that a `find` acts on, alone or (`folders_too`) with a
    folder they are in. If what it prints is `listed` for another command, to print is
    to act."""
    args, i = [unquoted(arg) for arg in args], 0
    while i < len(args) and re.fullmatch(r"-[HLPD]|-O\d*", args[i]):
        i += 2 if args[i] == "-D" else 1
    at = i
    while i < len(args) and not args[i].startswith(("-", "!", "(")):
        i += 1
    tests = args[i:]
    clauses = _find_clauses(tests)
    if any(a in ("!", "-not") and b == "(" for a, b in pairwise(tests)):
        clauses = [[]]
    # Without brackets the alternatives are exact: one that does nothing takes nothing,
    # and one that prunes keeps find out of a folder, unless find goes depth first.
    exact = not {"(", ")", ","}.intersection(tests) and any(FIND_ACTS.intersection(c) for c in clauses)
    # What follows an action does not limit it: `-delete -name x` deletes everything.
    acts = FIND_ACTS if listed else FIND_RUNS | {"-delete"}
    acting = [(n, list(takewhile(lambda test: test not in acts, c)))
              for n, c in enumerate(clauses) if not exact or FIND_ACTS.intersection(c)]
    prunes = exact and not {"-depth", "-d", "-delete"}.intersection(tests)
    depths = {a: int(b) for a, b in pairwise(tests) if a in ("-mindepth", "-maxdepth") and b.isdigit()}

    def stops(here: str, is_file: bool) -> int | None:
        """Which alternative is sure to prune here: no earlier one may hold instead."""
        n = next((n for n, c in enumerate(clauses) if _find_holds(c, here, is_file)), None)
        sure = n is not None and "-prune" in clauses[n] and _find_holds(clauses[n], here, is_file, surely=True)
        return n if sure else None

    def reached(printed: str, below: tuple[str, ...]) -> bool:
        for depth in range(depths.get("-mindepth", 0), min(len(below), depths.get("-maxdepth", len(below))) + 1):
            here = "/".join((printed.rstrip("/"), *below[:depth])) if depth else printed
            is_file = depth == len(below)
            stop = stops(here, is_file) if prunes else None
            if (is_file or folders_too) and any(
                    _find_holds(tests, here, is_file) for n, tests in acting if stop is None or n <= stop):
                return True
            if stop is not None:
                return False
        return False

    hits = set()
    for operand in args[at:i] or ["."]:
        base = _at(operand, start)
        hits |= {path for path in files if (root / path).is_relative_to(base)
                 and reached(_spelled(operand), (root / path).relative_to(base).parts)}
    return hits


def _sources(name: str, args: list[str]) -> set[str]:
    """The operands that `rm` or `mv` takes away. The last operand of a move is where
    things go, unless an option has named that."""
    operands, into, i = [], False, 0
    while i < len(args):
        if args[i].lower() in ("-t", "--target-directory", "-destination", "-newname"):
            into, i = True, i + 2
            continue
        into = into or args[i].startswith("--target-directory=")
        if not args[i].startswith("-"):
            operands.append(args[i])
        i += 1
    return set(operands[:-1] if name == "mv" and not into else operands)


def _taken(command: str, start: Path, root: Path, files: set[str], powershell: bool = False,
           depth: int = 0) -> set[str]:
    """Repo-relative files and folders a command deletes, moves away or changes by listing.

    `parse()` reads where a command writes, so `mv` named only its destination there, and
    `git rm` nothing. A folder is not a write target either, but it takes what it holds
    with it: `rm -rf server/alembic/versions` names no migration.
    """
    gone: set[str] = set()
    parts = _parts(command, powershell)
    # `… | xargs rm` changes what the command before it lists.
    listed = any(piped and _changes(name, args) for name, args, piped in parts)
    for name, args, _ in parts:
        inner, place = _inner(name, args), start
        if inner is not None:
            gone |= _taken(inner, start, root, files, depth=depth + 1) if inner and depth < 3 else set()
        elif name == "find":
            runs = any(_changes(*command_words(args[i + 1:])) for i, a in enumerate(args) if a in FIND_RUNS)
            if listed or runs or "-delete" in args:
                gone |= _find_hits(args, start, root, files, folders_too=listed or runs, listed=listed)
        elif name in REMOVERS | {"mv", "git"}:
            if name == "git":
                name = _first_operand(args, GIT_VALUE_OPTS)
                at = args.index(name) if name else len(args)
                for option, folder in pairwise(args[:at]):
                    place = _at(folder, place) if option == "-C" else place
                args = args[at + 1:]
            if name in REMOVERS | {"mv"}:
                gone |= _read_from(_sources(name, args), place, root)
            elif listed and name == "ls-files":
                gone |= _read_from(_named(args), place, root)
        elif listed and name not in SEARCH_ONLY | {"cd"} and not _changes(name, args):
            gone |= _read_from(_named(args) if name == "ls" else set(args), start, root)
    given = [arg for name, args, _ in parts if INTERPRETER.fullmatch(name) for arg in args]
    for text in given + scripts(command):
        variables = {found["name"]: found["value"] for found in SCRIPT_VARIABLE.finditer(text)}
        calls = list(REMOVAL_CALL.finditer(text))
        names = {name for call in calls for name in (
            call["path"], call["name"], variables.get(call["owner"]), variables.get(call["given"])) if name}
        # One that removes a folder may name it anywhere in its text. One that renames is
        # held to its own words: `os.replace(tmp, path)` is how a file is saved whole.
        if any(call["whole"] for call in calls):
            names |= fed(command) | (path_candidates(text) if text in given else set())
        gone |= _read_from(names, start, root)
    return gone


def _named(args: list[str]) -> set[str]:
    """What a listing lists: its operands, or the folder it runs in."""
    return {arg for arg in args if not arg.startswith("-")} or {"."}


def _written(command: str, depth: int = 0) -> set[str]:
    """The words a command writes to. `parse()` does not step over every wrapper, so a
    command inside one is read again without it: `timeout 60 sed -i …` is a `sed`."""
    texts, found = [command], set()
    for words in command_segments(command):
        name, args = command_words(words)
        inner = _inner(name, args)
        if inner is not None:
            found |= _written(inner, depth + 1) if inner and depth < 3 else set()
        elif name and name != _utility(words)[0].lower():
            texts.append(shlex.join([name, *args]))
    for text in texts:
        targets, mentioned, opaque = parse(text)
        found |= targets | (mentioned if opaque else set())
    return found


def _takes_unnamed(command: str) -> bool:
    """Whether a PowerShell command takes away something that its words do not name: from
    a pipeline, a variable, a script block, another command's text or a .NET call."""
    for name, args, _ in _parts(command, powershell=True):
        if name in REMOVERS | {"mv"}:
            sources = _sources(name, args)
            if not sources or any("$" in source for source in sources):
                return True
        elif name != "git":
            words = " ".join(args).split() if name in POWERSHELL_RUNNERS else args
            if any(CMDLETS.get(word.lower(), word.lower()) in REMOVERS | {"mv"} for word in words):
                return True
    return bool(DOTNET_REMOVAL.search(command))


def immutable_write(command: str, written: set[str], root: Path, cwd: object = None,
                    powershell: bool = False) -> str | None:
    """The committed migration or template that a command would change, move or delete.

    `written` is what the caller already found that it writes, and `cwd` the folder the
    tool says it runs in. This reads the command as text: a name built at run time, or a
    file that a search by content comes to, is not seen.
    """
    root = root.resolve()
    migrations = tracked(root, MIGRATIONS)
    files = migrations | tracked(root, TEMPLATES)
    gone = written if powershell and _takes_unnamed(command) else set()
    words = set() if powershell else _written(command)
    starts = [root]
    if isinstance(cwd, str) and os.path.isdir(cwd) and _at(cwd, root) != root:
        starts.append(_at(cwd, root))
    for start in _starts(command, starts, powershell):
        written = written | _read_from(words, start, root)
        gone = gone | _taken(command, start, root, files, powershell)
    for rel in sorted(written | gone):
        if rel in migrations or rel.startswith(TEMPLATES + "/"):
            return rel
    for folder in sorted(gone):
        for path in sorted(migrations | {TEMPLATES}):
            if _holds(folder, path):
                return path
    return None


# --- live database migrations ---------------------------------------------------------

# Subcommands that change a live database's schema or its version table.
MIGRATION_WRITERS = {"upgrade", "downgrade", "stamp"}
# alembic's own options that take a value, stepped over to reach the subcommand.
ALEMBIC_VALUE_OPTS = ("-c", "--config", "-n", "--name", "-x")
# These run their operand as a whole new command.
SHELLS = {"bash", "sh", "zsh", "dash", "ksh"}
# `uv run alembic ...`: the real utility follows the runner's `run`.
RUNNERS = {"uv", "poetry", "pipenv", "pdm", "hatch"}
PYTHON = re.compile(r"python[0-9.]*|py")
# The interpreter's options that take a value, stepped over to reach `-m`.
PYTHON_VALUE_OPTS = ("-X", "-W")


def live_migration(command: str, depth: int = 0) -> str | None:
    """The alembic subcommand this command would run against a live database.

    Read off the utility each segment runs, not searched for as text: `grep
    "alembic upgrade" docs/` and a commit message that says the words run no
    migration, and asking about them teaches the person to click through. The
    offline `--sql` form only prints SQL, so it is not a migration either.
    """
    for words in command_segments(command):
        name, args = command_words(words)
        if name in RUNNERS and "run" in args:
            rest = args[args.index("run") + 1:]
            while rest and rest[0].startswith("-"):
                rest = rest[1:]
            name, args = command_words(rest)
        if PYTHON.fullmatch(name):
            j = 0
            while j < len(args) and args[j].startswith("-") and args[j] != "-m":
                j += 2 if args[j] in PYTHON_VALUE_OPTS else 1
            if [a.lower() for a in args[j:j + 2]] == ["-m", "alembic"]:
                name, args = "alembic", args[j + 2:]
        inner = _inner(name, args)
        if inner is not None:
            found = live_migration(inner, depth + 1) if inner and depth < 3 else None
            if found:
                return found
            continue
        if name != "alembic":
            continue
        i = 0
        while i < len(args) and args[i].startswith("-"):
            i += 2 if args[i] in ALEMBIC_VALUE_OPTS else 1
        if i < len(args) and args[i] in MIGRATION_WRITERS and "--sql" not in args[i + 1:]:
            return args[i]
    return None


# --- credential-shaped values that would be kept or published -------------------------

# git and gh subcommands that keep their own text: a message or a body leaves the
# machine with the next push, or at once. No write target shows it, and a scan of
# the tree never reads a commit message or a pull request body.
GIT_PUBLISHERS = {"commit", "tag", "notes"}
GH_PUBLISHERS = {"pr", "issue", "release", "gist", "api"}
# These write the files a diff names, from stdin or a heredoc.
GIT_PATCHERS = {"apply", "am"}
GIT_VALUE_OPTS = ("-C", "-c", "--git-dir", "--work-tree", "--namespace")
PATCH_TARGET = re.compile(r"^\+\+\+ (?:b/)?(\S+)", re.M)


def _first_operand(args: list[str], value_opts: tuple[str, ...] = ()) -> str:
    i = 0
    while i < len(args) and args[i].startswith("-"):
        i += 2 if args[i] in value_opts else 1
    return args[i] if i < len(args) else ""


def publishes_text(command: str) -> str | None:
    """How this command keeps or publishes text no write target shows, if it does."""
    for words in command_segments(command):
        name, args = command_words(words)
        if name == "git":
            sub = _first_operand(args, GIT_VALUE_OPTS)
            if sub in GIT_PUBLISHERS:
                return f"git {sub}"
            if sub in GIT_PATCHERS:
                return _patch(command, f"git {sub}")
        elif name == "gh":
            sub = _first_operand(args)
            if sub in GH_PUBLISHERS:
                return f"gh {sub}"
        elif name == "patch":
            return _patch(command, "patch")
    return None


def _patch(command: str, how: str) -> str | None:
    """A patch is exempt only when every file it names is a test fixture."""
    targets = PATCH_TARGET.findall(command)
    if targets and all(is_exempt_path(t) for t in targets):
        return None
    return how


def secret_exposure(command: str, written: set[str]) -> tuple[str, str, str] | None:
    """(rule, masked value, where it would land), or None.

    The new text is the command itself, heredoc bodies included. It is only this
    guard's business when the command writes a file that is not a test fixture,
    or keeps or publishes its own text: searching for a fake key, or printing
    one, does neither, and a tripwire that fires on `grep` gets switched off.
    """
    hits = scan(command)
    if not hits:
        return None
    rule, _, masked = hits[0]
    exposed = sorted(p for p in written if not is_exempt_path(p))
    if exposed:
        return rule, masked, f"a command that writes {exposed[0]}"
    how = publishes_text(command)
    if how:
        return rule, masked, f"`{how}`, which keeps or publishes its text"
    return None
