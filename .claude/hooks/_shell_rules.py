"""Rules about a shell command that both tools' guards apply, stated once.

`.claude/hooks/protect-bash-writes.py` (Claude Code) and
`.agents/hooks/pre_tool_guard.py` (Antigravity) ask the same questions of a
command before it runs:

    live_migration()    would it migrate a live database?
    secret_exposure()   would it keep or publish a credential-shaped value?
    is_secret()         is this path a file that holds live credentials?
    is_outside_secret() is this token one outside the project (/etc, ~/.aws, ~/.ssh)?
    outside_secret_word() a word, a glob included, that names one of those

They first had an implementation each, and the second one was a regular
expression over the first word of the command: `timeout 60 alembic upgrade head`,
`uv run alembic ...` and `bash -c '...'` passed it while the first one caught
them. One answer in two places is two answers, so both guards import this.

Built on the lexer in `_bash_targets.py`. Stdlib only: it runs outside any
virtualenv, under whichever tool invoked the guard.
"""

from __future__ import annotations

import fnmatch
import re
from pathlib import Path

from _bash_targets import (  # noqa: E402 - the hooks directory is put on sys.path by the caller
    KEY_NAMES, KEY_PREFIXES, KEY_SUFFIXES, PREFIXES, REDIRECTS, expand, normalize, parse,
    pattern_words, segments, strip_heredocs, tokenize,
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

    Key material counts too (2026-12-11-claude-setup-audit-fixes R3): a
    `*.pem` or `*.key` file, an SSH private key (`id_rsa*` and its kin) and a
    worker's `worker.env`, the names settings.json denies to Read and Edit.
    """
    name = Path(rel).name
    if name in SECRET_EXEMPT:
        return False
    return (name.startswith(".env") or name in KEY_NAMES or name.startswith(KEY_PREFIXES)
            or (name.endswith(KEY_SUFFIXES) and not name.startswith(".")))


def is_key_file(rel: str) -> bool:
    """Judged by suffix alone, which a word such as `item.key` in a one-liner
    also has: the shell guard refuses these only when the file exists."""
    name = Path(rel).name
    return name.endswith(KEY_SUFFIXES) and not name.startswith(".")


# Outside the project, where a repo-relative check never looks: the workers'
# environment files (`EnvironmentFile=` in both deploy units) and the AWS CLI's
# credentials, the paths settings.json denies as //etc/... and ~/.aws/**.
OUTSIDE_SECRET_DIRS = ("/etc/hunter-worker", "/etc/quant-worker")
# The AWS CLI's credentials and SSH's private keys: every file in either is one.
CREDENTIAL_DIRS = (".aws", ".ssh")
AWS_DIRS = tuple(f"{home}/{d}" for home in ("~", "$HOME", "${HOME}") for d in CREDENTIAL_DIRS)


def is_outside_secret(token: str) -> bool:
    """Is this raw command token a credential file outside the project?"""
    tok = token.strip("'\"")
    # Any `.aws` or `.ssh` directory: the mention scan drops `$`, so
    # "$HOME/.aws/x" arrives as "HOME/.aws/x".
    if tok in AWS_DIRS or any(f"/{d}/" in tok or tok.endswith(f"/{d}") for d in CREDENTIAL_DIRS):
        return True
    if not tok.startswith(("/", "~", "$")):
        return False
    if any(tok == d or tok.startswith(d + "/") for d in OUTSIDE_SECRET_DIRS):
        return True
    # By name alone here, a glob's name included (`*.pem` ends in `.pem`): an
    # absolute or home path is not the `item.key` word a one-liner carries.
    name = Path(tok).name
    return name not in SECRET_EXEMPT and (name.startswith(".env") or name in KEY_NAMES
                                          or name.startswith(KEY_PREFIXES)
                                          or name.endswith(KEY_SUFFIXES))


def outside_secret_word(command: str) -> str | None:
    """A word of the command that names a credential file outside the project.

    The mention scan reads path-shaped text, and `*` is not a path character,
    so `~/certs/*.pem` reached `is_outside_secret` as `~/certs/` and `.pem`
    (security review). These are the shell's own words instead, a glob kept
    whole, with single-quoted text dropped as `secret_glob` drops it.
    """
    text = SINGLE_QUOTED.sub(" ", strip_heredocs(command))
    for fragment in FRAGMENT.findall(text):
        # FRAGMENT stops at `$`, so `$HOME/x` arrives as `HOME/x`.
        word = "~" + fragment[fragment.index("/"):] if fragment.startswith(("HOME/", "{HOME}/")) else fragment
        if is_outside_secret(word):
            return word
    return None


GLOB_CHARS = "*?["


def glob_mentions(command: str, root: Path) -> set[str]:
    """Repo-relative paths that the command's glob words expand to.

    The mention scan reads path-shaped text, and `*`, `?` and `[` are not path
    characters, so `cat .e*v` and `cat ./.[e]nv` named no path at all and read
    the secret unasked (20261122-S4). Each word with a glob character is
    expanded against the tree instead - but only one whose last component
    could name a secret (`_could_name_secret`): a literal leading dot, the only
    kind the shell lets match a dotfile (`ls *` never lists `.env`), or a key
    glob such as `*.pem` or `id_*`. A search pattern is left alone as `parse`
    leaves it.
    """
    try:
        tokens = tokenize(strip_heredocs(command))
    except Exception:  # noqa: BLE001 - nothing to expand in what cannot be lexed
        return set()
    pattern_only = pattern_words(tokens)
    words = sorted(
        # `**` as bash reads it without globstar: one level, not a walk of
        # server/.venv and node_modules per word.
        word.replace("**", "*") for segment in segments(tokens) for word in segment
        if any(c in word for c in GLOB_CHARS)
        and word not in pattern_only
        and _could_name_secret(word.rstrip("/").rsplit("/", 1)[-1])
    )[:MAX_GLOB_WORDS]
    return resolve_all(set(words), root)


def _could_name_secret(last: str) -> bool:
    """A glob's last component that can match a dotfile or key material.

    A dotfile needs the literal dot (`ls *` never lists `.env`). A key glob
    such as `*.pem` or `id_*` is expanded too; what it matches is then judged
    by `is_secret`, and a key suffix only when the file exists (security review).
    """
    return last.startswith((".", "id_")) or last.endswith(KEY_SUFFIXES)


# More glob words than this in one command are not expanded against the tree;
# `secret_glob` below still judges every one of them by name.
MAX_GLOB_WORDS = 16

# What a glob could stand for in a secret file's name. `.env` alone would miss
# a pattern such as `.e*.local`.
SECRET_NAMES = (".env", ".env.local", ".env.production", ".env.development", ".env.test")
SINGLE_QUOTED = re.compile(r"'[^']*'")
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
    text = SINGLE_QUOTED.sub(" ", strip_heredocs(command))
    for fragment in FRAGMENT.findall(text):
        last = fragment.rstrip("/").rsplit("/", 1)[-1]
        if not last.startswith(".") or not any(c in last for c in "*?[{"):
            continue
        for variant in _brace_variants(last):
            if variant in SECRET_EXEMPT:
                continue
            if is_secret(variant) or any(fnmatch.fnmatchcase(name, variant) for name in SECRET_NAMES):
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

ASSIGNMENT = re.compile(r"[A-Za-z_][A-Za-z0-9_]*=.*")

# Wrappers that run their operand as the command, with the options of theirs
# that take a value. `timeout 600 alembic upgrade head` is an alembic command;
# reading `timeout` as the utility is how it went unasked.
WRAPPER_VALUE_OPTS: dict[str, set[str]] = {
    "sudo": {"-u", "--user", "-g", "--group", "-h", "--host", "-p", "--prompt", "-C",
             "--close-from", "-D", "--chdir", "-r", "--role", "-t", "--type", "-U", "--other-user"},
    "doas": {"-u", "-C"},
    # Long options are listed only when their value is required: an optional
    # one (xargs --max-lines, --replace, --eof) binds only as `--opt=value`.
    "env": {"-u", "--unset", "-C", "--chdir", "-a", "--argv0"},
    "nice": {"-n", "--adjustment"},
    "ionice": {"-c", "--class", "-n", "--classdata", "-p", "--pid"},
    "timeout": {"-s", "--signal", "-k", "--kill-after"},
    "xargs": {"-n", "-L", "-P", "-s", "-I", "-E", "-d", "-a", "--arg-file", "--delimiter",
              "--max-args", "--max-procs", "--max-chars", "--process-slot-var"},
    "watch": {"-n", "--interval"},
    "stdbuf": {"-i", "-o", "-e", "--input", "--output", "--error"},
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
    """A command's segments as words: redirection operators and comments dropped."""
    out: list[list[str]] = []
    for segment in segments(tokenize(strip_heredocs(command))):
        words = [t for t in segment if t not in REDIRECTS]
        # A word that begins with `#` starts a comment. `alembic upgrade head
        # # --sql` is not the offline form, whatever the comment says.
        for k, word in enumerate(words):
            if word.startswith("#"):
                words = words[:k]
                break
        if words:
            out.append(words)
    return out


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
PYTHON_VALUE_OPTS = ("-X", "-W", "--check-hash-based-pycs")


def python_module(args: list[str]) -> tuple[str, list[str]]:
    """`python [-X v] [-W v] -m mod args` (or the glued `-mmod`) as (mod, args).

    ("", []) when the interpreter runs no module: a script, stdin, or `-c` code,
    which ends the options - what follows it is the code's own argv. The one
    copy every guard reads, so `-m` cannot mean one thing to one hook and
    another to the next.

    A single-dash word is read as CPython reads it, one flag at a time, so `-m`
    is found inside a cluster (`-Im pip`, `-Impip`, `-sm pip`): `c` or `m` ends
    the options, and `X` or `W` takes the rest of the word, or else the next one.
    """
    j = 0
    while j < len(args) and args[j].startswith("-") and args[j] != "-":
        arg = args[j]
        if arg == "--":
            return "", []  # what follows is the script
        if arg.startswith("--"):
            j += 2 if arg in PYTHON_VALUE_OPTS else 1
            continue
        for k, flag in enumerate(arg[1:], start=2):
            if flag == "c":
                return "", []
            if flag == "m":
                if arg[k:]:
                    return arg[k:], args[j + 1:]
                return (args[j + 1] if j + 1 < len(args) else ""), args[j + 2:]
            if f"-{flag}" in PYTHON_VALUE_OPTS:
                j += 1 if arg[k:] else 2
                break
        else:
            j += 1
    return "", []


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
        if any(c.isspace() for c in name):
            # A whole command quoted into one word, for a wrapper to run.
            found = live_migration(name, depth + 1) if depth < 3 else None
            if found:
                return found
            continue
        if PYTHON.fullmatch(name):
            module, rest = python_module(args)
            if module.lower() == "alembic":
                name, args = "alembic", rest
        if name == "eval" or name in SHELLS:
            inner = " ".join(args) if name == "eval" else next(
                (args[i + 1] for i, a in enumerate(args[:-1])
                 if a.startswith("-") and not a.startswith("--") and "c" in a), "")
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
