#!/usr/bin/env python3
"""PreToolUse guard that holds a read-only subagent to read-only commands.

The read-only agents in .claude/agents/ - the reviewers and the verifier - call
themselves read-only, and their `disallowedTools` remove Write, Edit and
NotebookEdit. Bash stays, and Bash can `sed -i`, redirect into a file and
`git commit`. A subagent runs in the main
session's permission mode whenever that is acceptEdits, auto or
bypassPermissions, and its own `permissionMode` is then ignored, so nothing else
held them to the promise.

This is registered in settings.json rather than in each agent's frontmatter.
Claude Code skips a project subagent's frontmatter hooks until the folder's
workspace-trust dialog is accepted, and a `-p` session never counts as trusted,
so a frontmatter hook would sit inert in exactly the headless runs nobody
watches. Settings hooks run inside subagents too, and their input names the
agent in `agent_type`.

Read-only is derived, not listed: an agent whose `disallowedTools` removes both
Write and Edit has declared it, which is the same criterion
scripts/check_agent_config.py enforces for the four. With no `agent_type`, or
any other agent, this exits 0 at once, so the main session is never judged.

The policy is an allow-list. A command passes only if everything in it is named
below, so a writer nobody thought to list (`install`, `patch`, `split`,
`curl -o`) is refused too. It stops the ways a well-meaning agent edits files
from a shell, and refuses what it cannot read.

Three rules keep the words it reads the ones the command gets:

- The shell has nothing left to expand in a word that could become an option, a
  script or a second file. `X=-i; sed $X …` edits in place.
- `xargs` feeds only tools that cannot write, whatever the words.
- A tool that runs code (RUNS_CODE) runs the repository's: it starts at the root,
  names nothing outside it and is given no variable that could load something else.
  The agent may redirect output under /tmp, and nowhere else.

It is not a sandbox. An allowed `npm test` runs project code, and an agent that sets
out to get round a reading of its words can: bash evaluates more than its command
line shows (arithmetic runs a substitution held in a variable). What bounds that
agent is the session it runs in.

Exit 2 blocks the call and returns stderr to the agent.
"""

from __future__ import annotations

import json
import os
import re
import sys
import tempfile
from itertools import pairwise
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

# A broken parser must refuse, not crash: a traceback exits 1, which Claude Code
# treats as non-blocking and runs the command unchecked. The import sits above
# main()'s guard, so its failure is kept here and acted on there, after the
# agent check - the main session is never judged (20260928-CS3).
try:
    from _bash_targets import (  # noqa: E402
        ASSIGNMENT, EXPANDS, GLOB, QUOTED_DOLLAR, SPLITS, SUBSTITUTION, VARIABLE, lex, normalize,
        quoted, segments, unquoted,
    )
    PARSER_ERROR = None
except Exception as exc:  # noqa: BLE001
    PARSER_ERROR = exc

# What an agent declares by removing both from itself.
READ_ONLY_MARK = {"Write", "Edit"}

# Utilities that only read, format or compare, with no way to write a file from
# their own arguments.
READERS = {
    "cat", "head", "tail", "wc", "nl", "od", "hexdump", "stat", "du", "df", "ls",
    "realpath", "readlink", "basename", "dirname", "pwd", "cd",
    "grep", "egrep", "fgrep", "cut", "tr", "paste", "join", "comm", "diff", "cmp",
    "column", "fold", "fmt", "expand", "unexpand", "rev", "tac", "jq",
    "sha256sum", "sha1sum", "md5sum", "cksum", "b2sum",
    "echo", "printf", "true", "false", "test", "[", "[[", ":", "read", "type",
    "which", "date", "id", "whoami", "uname", "printenv", "seq", "sleep", "expr",
    "exit", "export", "set", "unset",
}

# Shell words that open or close a construct rather than run anything.
KEYWORDS = {"if", "then", "else", "elif", "fi", "do", "done", "while", "until",
            "!", "{", "}", "time"}

# Output redirections. `>&` is duplication when a descriptor follows it.
REDIRECT_OUT = {">", ">>", ">|", "&>", "&>>", "<>", ">&"}
REDIRECT_IN = {"<", "<<", "<<<", "<&"}

GIT_READERS = {
    "status", "diff", "log", "show", "blame", "annotate", "grep", "ls-files",
    "ls-tree", "rev-parse", "rev-list", "cat-file", "describe", "shortlog",
    "merge-base", "diff-tree", "diff-index", "diff-files", "show-ref",
    "for-each-ref", "check-ignore", "check-attr", "name-rev", "whatchanged",
    "count-objects", "range-diff", "cherry", "show-branch", "version", "help", "var",
}
GIT_BRANCH_WRITES = {"-d", "-D", "--delete", "-m", "-M", "--move", "-c", "-C", "--copy",
                     "-f", "--force", "-u", "--set-upstream-to", "--unset-upstream",
                     "--edit-description", "-t", "--track", "--no-track", "--create-reflog"}
GIT_TAG_WRITES = {"-d", "--delete", "-a", "--annotate", "-s", "--sign", "-u",
                  "--local-user", "-f", "--force", "-m", "--message", "-F", "--file",
                  "-e", "--edit"}
GIT_CONFIG_WRITES = ("--unset", "--add", "--replace", "--rename", "--remove", "-e", "--edit")

# npm scripts, by what they do. test_readonly_bash_guard.py fails when
# package.json gains a script that is in neither set, so a new one is classified
# on purpose rather than refused or allowed by accident.
READ_SCRIPTS = {"lint", "lint:js", "lint:css", "test", "build", "format:check",
                "check:csp", "check:traces", "check:docs", "check:resume", "audit"}
WRITE_SCRIPTS = {"format", "generate:resume"}
# The same for apps/quant/package.json, reached with `npm --prefix apps/quant`. The ones left
# out start a server or a watcher, which never ends.
QUANT_READ_SCRIPTS = {"typecheck", "lint", "test", "build", "check:budget",
                      "check:boundaries", "test:e2e"}
QUANT_OTHER_SCRIPTS = {"dev", "preview", "test:watch"}
# Admin has the same scripts and two more, both on the built page. `test:visual` writes
# only the ignored apps/admin/test-results/visual/.
ADMIN_READ_SCRIPTS = QUANT_READ_SCRIPTS | {"test:dist", "test:visual"}
ADMIN_OTHER_SCRIPTS = {"dev", "preview", "test:watch"}
# The redesigned apps and Hunter have Admin's scripts without the screenshots.
SHELF_READ_SCRIPTS = QUANT_READ_SCRIPTS | {"test:dist"}
SHELF_OTHER_SCRIPTS = {"dev", "preview", "test:watch"}
# The packages `npm --prefix` may name, and what each may run. The Portfolio's `test:visual`
# writes only the ignored apps/portfolio/test-results/visual/, as Admin's does in its folder.
# test_every_app_script_is_classified fails when apps/ gains a package that is not here.
APP_READ_SCRIPTS = {"apps/quant": QUANT_READ_SCRIPTS, "apps/admin": ADMIN_READ_SCRIPTS,
                    "apps/shelf": SHELF_READ_SCRIPTS, "apps/hunter": SHELF_READ_SCRIPTS,
                    "apps/portfolio": ADMIN_READ_SCRIPTS}
NPM_TEST = {"test", "t", "tst"}
# `help` is left out: with `--viewer=browser` it hands `--browser` to a shell.
NPM_READERS = {"ls", "list", "ll", "la", "view", "v", "info", "show", "outdated",
               "explain", "why"}
# npm's own options a script run may carry, and the ones a reader may carry as well.
# Others can point npm at another package.json, another shell or another program.
# The second set of names needs a value, which counts only when it is joined with
# "=": npm takes `--depth ls run format` for `npm run format`.
NPM_RUN_OPTIONS = {"-s", "--silent", "-q", "--quiet", "--if-present", "--no-color"}
NPM_READ_OPTIONS = {"--json", "--all", "-a", "--long", "-l", "--parseable", "-p",
                    "--package-lock-only", "--production"}
NPM_READ_VALUES = {"--depth", "--omit", "--include", "--audit-level"}
# What may follow an app's `test` or `test:e2e`. Vitest and Playwright also take options that
# rewrite snapshots, write reports or load a config, so this is a list of what is
# known to read, not of what is known to write.
APP_TEST_OPTIONS = {
    "test": {"-t", "--testNamePattern", "--reporter", "--bail", "--maxWorkers", "--minWorkers",
             "--testTimeout", "--no-file-parallelism", "--silent", "--no-color"},
    "test:e2e": {"-g", "--grep", "--grep-invert", "--project", "--reporter", "--workers", "-j",
                 "--retries", "--timeout", "--max-failures", "-x", "--trace", "--list"},
}
# Built-in reporters that print. Any other name loads a package, and `html` and
# `blob` write a report; Playwright's `html` then waits to serve it.
APP_REPORTERS = {
    "test": {"default", "verbose", "dot", "basic", "tree", "json", "tap", "tap-flat", "junit",
             "hanging-process", "github-actions"},
    "test:e2e": {"list", "line", "dot", "json", "junit", "github", "null"},
}

# node's options, by whether they take a value. Not listed: the ones that load code
# (`--import`, `--env-file`), write (`--cpu-prof`, `--test-update-snapshots`) or
# run a script (`--run`).
NODE_FLAGS = {"--test", "--check", "-c", "--version", "-v", "--test-only", "--test-force-exit",
              "--experimental-test-coverage", "--no-warnings", "--trace-warnings",
              "--enable-source-maps"}
NODE_VALUES = {"--test-name-pattern", "--test-skip-pattern", "--test-concurrency", "--test-timeout",
               "--test-shard", "--test-reporter", "--test-isolation", "--test-coverage-include",
               "--test-coverage-exclude", "--max-old-space-size", "--stack-trace-limit"}
NODE_REPORTERS = {"spec", "tap", "dot", "junit", "lcov"}
NODE_TEST_DIRS = ("frontend/tests", "scripts/tests")

# Repository scripts that only read. check_docs.py rewrites with --fix, and
# generate_resume.py writes unless it is given --check.
PY_SCRIPTS = {"scripts/check_agent_config.py", "scripts/check_backdrop_traces.py",
              "scripts/check_csp_hashes.py", "scripts/check_docs.py",
              "scripts/check_ui_standards.py", "scripts/verify_images.py",
              "scripts/generate_resume.py"}

ALEMBIC_READERS = {"check", "current", "history", "heads", "branches", "show"}
# These rewrite the version table and the schema of whatever database .env names,
# so only their offline form, which prints the SQL, is read-only (20260928-CS1).
ALEMBIC_OFFLINE_ONLY = {"upgrade", "downgrade"}

# ruff's options that neither rewrite a file nor write one. `--config` takes a setting
# as well as a path, `fix = true` among them.
RUFF_OPTIONS = {"--check", "--diff", "--no-fix", "--select", "--ignore", "--extend-select", "--extend-ignore",
                "--per-file-ignores", "--output-format", "--statistics", "--show-files", "--show-settings",
                "--target-version", "--line-length", "--preview", "--no-preview", "--exclude",
                "--extend-exclude", "--force-exclude", "--respect-gitignore", "--no-cache", "-n",
                "--exit-zero", "-e", "--quiet", "-q", "--silent", "-s", "--verbose", "-v"}

# Tools that run code: the repository's tests, scripts and migrations.
RUNS_CODE = {"npm", "node", "pytest", "python", "python3", "alembic"}

# What a command may set for the tools it runs. An allow-list, because the others
# steer a tool: NODE_OPTIONS and npm_config_* load code, PYTEST_ADDOPTS adds
# options, HOME, GIT_* and RIPGREP_CONFIG_PATH swap the configuration that names
# programs.
SETTABLE = {"CI", "TESTING", "NODE_ENV", "NO_COLOR", "FORCE_COLOR", "TERM", "COLUMNS",
            "LANG", "LC_ALL", "TZ", "PYTHONDONTWRITEBYTECODE", "PYTHONUNBUFFERED",
            "PYTHONHASHSEED", "DATABASE_URL", "AWS_REGION", "DEFAULT_MODEL_ID", "JWT_SECRET"}
# Programs that tests/tooling/test_secret_scan_config.py runs, wherever they are.
SCANNERS = {"GITLEAKS_BIN": "gitleaks", "ACTIONLINT_BIN": "actionlint"}
# These may be set to directories in the repository, plus their old value.
SEARCH_PATHS = {"PATH", "PYTHONPATH"}
# The browser the apps' Playwright suites launch. It names a program, so it may be the one
# a cloud session installs and no other.
CHROMIUM = "/opt/pw-browsers/chromium"
LOOPS = {"for", "while", "until"}
# `${x@P}` expands the value as a prompt, and runs the substitutions in it.
PROMPT = re.compile(r"\$\{[^}]*@[PE]\}")

# These count even where this process does not see them exported: the shell that runs
# the command has read the person's profile, and this has not. Shell.word writes the
# last two out, so no command may change them.
STEERING = re.compile(r"(?:NODE|NPM|PYTHON|PYTEST|GIT|LD|BASH|XDG|RIPGREP|RUFF|ALEMBIC|PLAYWRIGHT|VITEST)_?\w*"
                      r"|HOME|IFS|ENV|CDPATH|SHELLOPTS|TMPDIR|PATH|PAGER|EDITOR|VISUAL|CHROMIUM_PATH"
                      r"|PWD|CLAUDE_PROJECT_DIR", re.I)

# `{docs,tests}`: each word it makes starts the way it is written.
PLAIN_LIST = re.compile(r"\{[\w./][\w./*-]*(?:,[\w./][\w./*-]*)+\}")

# Tools installed into the repo rather than on PATH. AGENTS.md §6 names
# server/.venv/bin as the place to look when pytest is not on PATH; a path to one
# of these is judged as the tool it names (20260928-CS6).
LOCAL_TOOL_DIRS = ("server/.venv/bin/", "node_modules/.bin/", "apps/quant/node_modules/.bin/")

# awk's tokens, as far as telling a string or a regular expression from code needs. A
# `/` divides after an operand and opens a regular expression anywhere else.
AWK_TOKEN = re.compile(r'"(?:\\.|[^"\\\n])*"|#[^\n]*|(?:[ \t\r]|\\\n)+|[A-Za-z_]\w*|[\d.]+\w*'
                       r"|\+\+|--|&&|\|\||>=|>>|\|&|.", re.S)
AWK_REGEX = re.compile(r"/(?:\\.|\[\^?\]?(?:\\.|\[:\w+:\]|[^\]\\\n])*\]|[^/\\\[\n])*/")
# A line break after one of these does not end the statement.
AWK_CONTINUES = {",", "{", "&&", "||", "?", ":", "do", "else"}
# Words an operand follows, so a `/` after one opens a regular expression.
AWK_OPERATORS = {"print", "printf", "return", "in", "case", "if", "while", "do", "else", "for",
                 "function", "func", "delete", "exit"}

# awk and sed options that only read. gawk's `-o` and `-p` write a file, and both
# tools accept a long option cut short, so an unknown one is refused.
AWK_OPTIONS = re.compile(r"-[Fv].*|--(?:field-separator|assign)(?:=.*)?")
SED_LONG = {"--expression", "--quiet", "--silent", "--regexp-extended", "--separate", "--null-data",
            "--zero-terminated", "--line-length", "--posix", "--debug", "--unbuffered", "--sandbox",
            "--help", "--version"}


class Refused(Exception):
    """The reason a command was refused, worded to follow 'refused: '."""


def refuse(reason: str) -> None:
    raise Refused(reason)


def outside_repo(token: str, root: Path) -> bool:
    """True only for an absolute path that resolves outside the repository.

    A relative path is never outside: after a `cd` there is no telling where it
    points. Shell follows only the first `cd`, for the tools that run code.
    """
    token = token.strip("'\"")
    if not token.startswith("/"):
        return False
    try:
        Path(token).resolve().relative_to(root.resolve())
    except ValueError:
        return True
    return False


def scratch(target: str, root: Path) -> bool:
    """Whether a redirect may write here: the null device, or a temporary file."""
    if target in ("/dev/null", "/dev/stdout", "/dev/stderr"):
        return True
    if not outside_repo(target, root):
        return False
    parents = Path(target).resolve().parents
    return any(Path(tmp).resolve() in parents for tmp in ("/tmp", tempfile.gettempdir()))


class Word(str):
    """A word as its command receives it. `lexed` still tells what the shell expands."""

    lexed: str

    def __new__(cls, lexed: str) -> Word:
        word = super().__new__(cls, unquoted(lexed))
        word.lexed = lexed
        return word


def lexed(word: str) -> str:
    return word.lexed if isinstance(word, Word) else quoted(word)


class Shell:
    """What a command line has done to the shell, as far as its words tell: where it
    may have gone, and which variables hold a plain operand."""

    def __init__(self, root: Path, cwd: object = None) -> None:
        self.root = root.resolve()
        self.cwd: Path | None = Path(cwd).resolve() if isinstance(cwd, str) and cwd else self.root
        # An agent in a worktree of this repository starts at that checkout's root.
        in_worktree = self.cwd.parent == self.root / ".claude" / "worktrees"
        self.home = self.cwd if in_worktree else self.root
        # Everywhere it may be. A `cd` can sit in a subshell or behind a `||` that
        # never runs, so only one that starts the command line takes a place away.
        self.places: set[Path | None] = {self.cwd}
        self.plain: dict[str, bool] = {}
        self.unseen = False  # inside `xargs`, whose operands arrive on standard input

    def start(self, args: list[str]) -> None:
        """A `cd` at the head of the command line, which is sure to have run."""
        self.cd([self.word(a) for a in args])
        if self.cwd and self.cwd.is_dir():
            self.places = {self.cwd}

    def cd(self, args: list[Word]) -> None:
        words = [a for a in args if a not in ("-L", "-P", "-e", "-@", "--")]
        target = words[0] if words else Word("~")
        unknown = (len(words) > 1 or target.startswith("-") or EXPANDS.search(target.lexed)
                   or GLOB.search(target.lexed))
        self.cwd = None if unknown else self.resolve(target)
        self.places.add(self.cwd)

    def resolve(self, path: str, start: Path | None = None) -> Path | None:
        """A path read from `start`, or from where the shell is."""
        start = start or self.cwd
        try:
            target = Path(path).expanduser()
            return target.resolve() if target.is_absolute() else start and (start / target).resolve()
        except (OSError, RuntimeError, ValueError):
            return None

    def within(self, path: Path | None) -> bool:
        return path is not None and (path == self.root or self.root in path.parents)

    def holds(self, path: str) -> bool:
        """Whether a path, read from here, is inside the repository."""
        return self.within(self.resolve(path))

    def inside(self) -> bool:
        return all(map(self.within, self.places))

    def word(self, token: str) -> Word:
        """The word, with the two variables whose value is known written out."""
        known = {"CLAUDE_PROJECT_DIR": self.root, "PWD": self.cwd}

        def value(match: re.Match[str]) -> str:
            found = known.get(match[1] or match[2])
            return quoted(str(found)) if found else match[0]
        return Word(VARIABLE.sub(value, token))

    def assign(self, name: str, value: str | None) -> None:
        """Remember whether each value a variable got (lexed; None for one from
        elsewhere) is one word that no command takes for an option."""
        plain = bool(value) and name != "_" and not re.search(r"\s", unquoted(value)) \
            and value[0] not in "-" + quoted("*?[~") and self.operand(value)
        self.plain[name] = plain and self.plain.get(name, True)

    def operand(self, token: str) -> bool:
        """Whether a lexed word stays what it looks like: no option, and no more words
        than it shows, comes out of what the shell expands in it."""
        first = EXPANDS.search(token) or GLOB.search(token)
        if not first:
            return True
        # Any plain value will do; an empty one would let what follows it come first.
        if VARIABLE.sub("", token).startswith("-") and not token.startswith("-"):
            return False
        rest = VARIABLE.sub(lambda m: "x" if self.plain.get(m[1] or m[2]) else m[0], token)
        rest = PLAIN_LIST.sub("x", rest)
        if token.startswith("-"):
            return bool(re.match(r"--[\w-]+=", token[:first.start()])) and not SPLITS.search(rest)
        if SPLITS.search(rest):
            return False
        # A quoted variable with an unknown value, or a glob, may not come first. In the
        # repository no file is named like an option.
        return rest[0] != QUOTED_DOLLAR and (not GLOB.match(rest) or self.inside())


def check_operands(name: str, args: list[Word], shell: Shell) -> None:
    for arg in args:
        if not shell.operand(arg.lexed):
            refuse(f"the shell expands `{arg}` after this check has read it, and `{name}` could take the "
                   "result for an option or a command; write it out, or loop over names that are written out")


def check_one_operand_each(name: str, args: list[str]) -> None:
    """For a tool that writes to its second operand."""
    if any(SPLITS.search(lexed(a)) or GLOB.search(lexed(a)) for a in args):
        refuse(f"`{name}` writes to its second operand, and the shell may expand this into two; name the file")


def check_script(name: str, script: str) -> str:
    """A sed or awk program, which is read as it stands."""
    if EXPANDS.search(lexed(script)):
        refuse(f"the shell expands part of this `{name}` script after the check has read it; write it out in "
               "single quotes")
    return script


def check_own_code(name: str, args: list[Word], shell: Shell) -> None:
    """A tool that runs code runs the repository's, and nothing a command adds to it."""
    starts = {shell.home, shell.home / "server"} if name == "alembic" else {shell.home}
    if not shell.places <= starts:
        hint = ("; an app's scripts are `npm --prefix apps/<app> run …`"
                if name == "npm" else "")
        refuse(f"`{name}` runs the code of the directory it starts in; run it from the repository root, "
               f"in a command with no other `cd`{hint}")
    for arg in args:
        if EXPANDS.search(arg.lexed):
            refuse(f"the shell expands `{arg}` after this check has read it; write it out")
        # `--config=/tmp/x`, `-c/tmp/x`, `name:/tmp/x` and `@/tmp/x` all name a path.
        for piece in (*re.split(r"[=:,@]", arg), arg[2:] if re.match(r"-[A-Za-z]", arg) else ""):
            if (piece.startswith(("/", "~")) or ".." in piece.split("/")) and piece != "/dev/null" \
                    and not shell.holds(piece):
                refuse(f"`{piece}` is outside the repository, and `{name}` could run code from it")


def check_repository(args: list[Word], shell: Shell) -> None:
    """git runs programs its repository's configuration names (`core.fsmonitor`,
    `diff.external`), so it reads no repository but this one."""
    ours, here = shell.inside(), shell.cwd
    words = iter(args)
    for arg in words:
        if not arg.startswith("-"):
            break
        name, joined, value = lexed(arg).partition("=")
        if arg == "-C" or name in ("--git-dir", "--work-tree"):
            value = value if joined else lexed(next(words, ""))
            target = shell.resolve(unquoted(value), here)
            ours = ours and shell.within(target) and not EXPANDS.search(value)
            here = target if arg == "-C" else here  # each `-C` starts from the one before
    if not ours:
        refuse("git runs programs that a repository's configuration names, so it may read only this one")


def check_variable(word: Word, shell: Shell, exported: bool, before: str = "") -> None:
    """`NAME=value`, or a bare `NAME`. A shell variable that is not in the environment
    reaches no program, so it is free to be anything. `before` is the command that an
    assignment stands in front of."""
    name, joined, value = word.lexed.partition("=")
    if EXPANDS.search(name) or GLOB.search(name):
        refuse(f"which variable `{word}` sets is not known until the shell expands it")
    if joined:
        shell.assign(name, value)
    if name == "IFS" and before == "read":
        return  # `while IFS= read -r line` changes how this one line is split
    if not exported and name not in os.environ and not STEERING.fullmatch(name):
        return
    if name in SEARCH_PATHS:
        for entry in value.split(":"):
            if unquoted(entry) not in ("", f"${name}", f"${{{name}}}") \
                    and (EXPANDS.search(entry) or not shell.holds(unquoted(entry))):
                refuse(f"`{name}` may name only directories of the repository, not `{unquoted(entry)}`")
    elif name in SCANNERS:
        if Path(unquoted(value)).name != SCANNERS[name] or EXPANDS.search(value):
            refuse(f"`{name}` may name only a `{SCANNERS[name]}` program")
    elif name == "CHROMIUM_PATH":
        if value != CHROMIUM:
            refuse(f"`{name}` may name only `{CHROMIUM}`")
    elif name not in SETTABLE:
        refuse(f"setting `{name}` can change which code or configuration a tool loads")


def is_long(arg: str, option: str) -> bool:
    """Whether a GNU tool or git reads this as `option`, which it may be cut short to."""
    name = arg.partition("=")[0]
    return len(name) > 2 and option.startswith(name)


def short_flags(args: list[str]) -> str:
    """Every letter given in a short-option cluster: `-uo` gives "uo"."""
    return "".join(a[1:] for a in args if a.startswith("-") and not a.startswith("--") and len(a) > 1)


def operands(args: list[str], takes_value: set[str] = frozenset()) -> list[str]:
    out, skip = [], False
    for a in args:
        if skip:
            skip = False
        elif a in takes_value:
            skip = True
        elif not a.startswith("-") or a == "-":
            out.append(a)
    return out


# --- conditional readers ----------------------------------------------------


def check_sort(args: list[str], root: Path) -> None:
    if "o" in short_flags(args) or any(is_long(a, "--output") for a in args):
        refuse("`sort -o` writes its result to a file")
    if any(is_long(a, "--compress-program") for a in args):
        refuse("`sort --compress-program` runs a program")


def check_uniq(args: list[str], root: Path) -> None:
    check_one_operand_each("uniq", args)
    if len(operands(args, {"-f", "-s", "-w", "--skip-fields", "--skip-chars", "--check-chars"})) > 1:
        refuse("`uniq` writes to its second operand")


def check_xxd(args: list[str], root: Path) -> None:
    check_one_operand_each("xxd", args)
    takes = {"-c", "-g", "-l", "-o", "-s", "-n", "-cols", "-groupsize", "-len", "-offset", "-seek", "-name"}
    if any(a.startswith(("-r", "--r")) for a in args) or len(operands(args, takes)) > 1:
        refuse("`xxd` writes to its second operand, and `-r` rebuilds a file")


def check_rg(args: list[str], root: Path) -> None:
    if any(a.partition("=")[0] in ("--pre", "--hostname-bin") for a in args):
        refuse("`rg --pre` and `rg --hostname-bin` run a command")


def check_tree(args: list[str], root: Path) -> None:
    if "o" in short_flags(args):
        refuse("`tree -o` writes its listing to a file")


def check_base64(args: list[str], root: Path) -> None:
    if any(a == "-o" or is_long(a, "--output") for a in args):
        refuse("`base64 -o` writes a file")


def check_file(args: list[str], root: Path) -> None:
    if "C" in short_flags(args) or any(is_long(a, "--compile") for a in args):
        refuse("`file -C` compiles a magic file")


def sed_part(script: str, i: int, end: str, brackets: bool) -> int:
    """The index past the unescaped `end` that closes a sed pattern or replacement."""
    while i < len(script) and script[i] != end:
        if brackets and script[i] == "[":
            found = re.compile(r"\[\^?\]?(?:\[[.:=].*?[.:=]\]|[^\]])*").match(script, i)
            i = found.end() if found else i
        i += 2 if script[i:i + 1] == "\\" else 1
    if i >= len(script):
        raise ValueError("a pattern is never closed")
    return i + 1


def sed_only_prints(script: str, brackets: bool) -> bool:
    """Whether no command of a sed script writes a file (`w`, `W`, `s///w`) or runs a
    program (`e`, `s///e`). ValueError for a script that cannot be followed."""
    i = 0
    while i < len(script):
        c = script[i]
        i += 1
        if c in " \t\n;{}!,$+~0123456789":  # between commands, and the plain addresses
            continue
        if c == "#" or c in "aicrRv":  # up to the end of the line: a comment, a text, a file it reads
            i = re.compile(r"(?:\\.|[^\\\n])*" if c in "aic" else r"[^\n]*", re.S).match(script, i).end()
        elif c == "/" or c == "\\" and script[i:i + 1] not in ("", "\n"):
            i = sed_part(script, i, c, brackets) if c == "/" else sed_part(script, i + 1, script[i], brackets)
            i = re.compile(r"[IM]*").match(script, i).end()
        elif c in "wWe":
            return False
        elif c in ":btT":
            i = re.compile(r"[ \t]*[\w.-]*").match(script, i).end()
        elif c in "sy":
            if script[i:i + 1] in ("", "\n", "\\"):
                raise ValueError("a command names no delimiter")
            end = script[i]
            i = sed_part(script, i + 1, end, brackets and c == "s")
            i = sed_part(script, i, end, False)
            flags = re.compile(r"[gpiImM0-9]*").match(script, i) if c == "s" else None
            i = flags.end() if flags else i
            if flags and script[i:i + 1] in ("w", "e"):
                return False
        elif c not in "=dDgGhHnNpPxzFlLqQ":
            raise ValueError(f"`{c}` is not a command")
        # A command ends here. Text left over means that it was misread.
        if c not in "/\\" and not re.compile(r"[ \t]*\d*[ \t]*(?:[;}\n#]|$)").match(script, i):
            raise ValueError("a command is followed by something else")
    return True


def check_sed(args: list[str], root: Path) -> None:
    scripts: list[str] = []
    explicit = False
    i = 0
    while i < len(args):
        a = args[i]
        if a == "-f" or is_long(a, "--file"):
            refuse("a sed script read from a file cannot be checked")
        if is_long(a, "--in-place"):
            refuse("`sed -i` edits files in place")
        if a.startswith("--") and a != "--" and a.partition("=")[0] not in SED_LONG:
            refuse(f"`sed {a}` is not an option known to leave files alone")
        if a in ("-e", "--expression"):
            scripts += (check_script("sed", s) for s in args[i + 1:i + 2])
            explicit = True
            i += 2
            continue
        if a.startswith("--expression="):
            scripts.append(check_script("sed", a).split("=", 1)[1])
            explicit = True
        elif a in ("-l", "--line-length"):
            i += 1
        elif a.startswith("-") and not a.startswith("--") and len(a) > 1:
            cluster = a[1:]
            if "i" in cluster.partition("e")[0]:
                refuse("`sed -i` edits files in place")
            if "f" in cluster.partition("e")[0]:
                refuse("a sed script read from a file cannot be checked")
            if "e" in cluster:
                rest = cluster[cluster.index("e") + 1:]
                if rest:
                    scripts.append(rest)
                else:
                    scripts += (check_script("sed", s) for s in args[i + 1:i + 2])
                    i += 1
                explicit = True
        elif not a.startswith("-") and not explicit:
            scripts.append(check_script("sed", a))
            explicit = True
        i += 1
    # GNU sed lets a bracket expression hold the delimiter and others do not. The
    # script has to be harmless read either way, and make sense read one way.
    readings = []
    for brackets in (True, False):
        try:
            readings.append(sed_only_prints("\n".join(scripts), brackets))
        except ValueError:
            continue
    if False in readings:
        refuse("the sed script writes a file (`w`) or runs a command (`e`)")
    if not readings:
        refuse("the sed script could not be followed; use a simpler one, or the Read tool")


def awk_only_reads(program: str) -> bool:
    """Whether an awk program neither prints into a file, nor uses a pipe, nor runs a
    command, nor loads more code. One with a string left open is not vouched for."""
    printing, depth, last, i = False, 0, "", 0
    while i < len(program):
        operand = re.match(r"[\w.\")\]]|\+\+|--", last) and last not in AWK_OPERATORS
        regex = None if operand or program[i] != "/" else AWK_REGEX.match(program, i)
        token = (regex or AWK_TOKEN.match(program, i)).group()
        i += len(token)
        if token[0] in " \t\r\\#":
            continue
        if token in ('"', "system", "@", "|", "|&", ">>") or token == ">" and printing and depth <= 0:
            return False
        if token in ("print", "printf"):
            printing, depth = True, 0
        elif token in ("(", "[", ")", "]"):
            depth += 1 if token in "([" else -1
        elif token in (";", "}") or token == "\n" and last not in AWK_CONTINUES:
            printing = False
        if token != "\n" or last not in AWK_CONTINUES:
            last = token
    return True


def check_awk(args: list[str], root: Path) -> None:
    programs: list[str] = []
    i = 0
    while i < len(args) and args[i].startswith("-") and args[i] not in ("-", "--"):
        a = args[i]
        if a in ("-e", "--source"):
            programs += args[i + 1:i + 2]
            i += 2
        elif AWK_OPTIONS.fullmatch(a):
            i += 2 if a in ("-F", "-v", "--field-separator", "--assign") else 1
        else:
            refuse(f"`awk {a}` is not an option known to read only: a program or an extension "
                   "from a file cannot be checked, and `-o` and `-p` write one")
    # With no `-e`, the first operand is the program; the rest are its input.
    if not programs:
        programs = args[i + 1:i + 2] if args[i:i + 1] == ["--"] else args[i:i + 1]
    for program in programs:
        if not awk_only_reads(check_script("awk", program)):
            refuse("the awk program writes into a file or a pipe, runs a command, loads a file or "
                   "leaves a string open")


def check_find(args: list[str], root: Path) -> None:
    for a in args:
        if a == "-delete" or a.startswith("-fprint") or a == "-fls":
            refuse(f"`find {a}` deletes or writes files")
        if a in ("-execdir", "-okdir"):
            refuse(f"`find {a}` runs its command in another directory; use `-exec`")
        if a == "-files0-from":
            refuse("`find -files0-from` reads names that cannot be checked; name the directories")


def find_commands(args: list[Word]) -> list[list[Word]]:
    """Each command `find -exec` runs, once per starting point, with that starting
    point in place of `{}`: what it runs is as far inside the repository as that."""
    starts = []
    for a in args:
        if a in ("-H", "-L", "-P"):
            continue
        if a.startswith("-") or a in ("(", "!"):
            break
        starts.append(a)
    found = []
    for i, a in enumerate(args):
        if a in ("-exec", "-ok"):
            command = []
            for word in args[i + 1:]:
                if word in (";", "+"):
                    break
                command.append(word)
            if not command:
                refuse(f"`find {a}` names no command")
            found += [[Word(w.lexed.replace("{}", start.lexed).replace(quoted("{}"), start.lexed))
                       for w in command] for start in starts or [Word(".")]]
    return found


# --- project tooling --------------------------------------------------------


def gives(args: list[str], options: set[str]) -> bool:
    """Whether any argument is one of these options, a long one cut short included."""
    return any(a in options or a.startswith("--") and any(is_long(a, o) for o in options if o.startswith("--"))
               for a in args)


def check_git(args: list[str], root: Path) -> None:
    i = 0
    while i < len(args) and args[i].startswith("-"):
        a = args[i]
        if a == "-c" or a.startswith("--config-env"):
            refuse("`git -c` can set a pager, an editor or an alias; use `--no-pager` instead")
        if a.startswith("--exec-path"):
            refuse("`git --exec-path` changes which programs git runs")
        i += 2 if a in ("-C", "--git-dir", "--work-tree", "--namespace") else 1
    if i >= len(args):
        return
    sub, rest = args[i], args[i + 1:]
    if any(a.startswith("--output") or is_long(a, "--output") for a in rest):
        refuse("`--output` writes the result to a file")
    ops = [a for a in rest if not a.startswith("-")]
    if sub in GIT_READERS:
        if sub == "grep" and any(
                a.startswith("-O") or is_long(a, "--open-files-in-pager") for a in rest):
            refuse("`git grep -O` opens a program on the matches")
        return
    if sub == "branch":
        if not gives(rest, GIT_BRANCH_WRITES) and (not ops or "-l" in rest or "--list" in rest):
            return
    elif sub == "tag":
        if not gives(rest, GIT_TAG_WRITES) and (not ops or "-l" in rest or "--list" in rest):
            return
    elif sub == "stash":
        if rest[:1] in (["list"], ["show"]):
            return
    elif sub == "remote":
        if not rest or set(rest) <= {"-v", "--verbose"} or rest[0] == "get-url":
            return
    elif sub == "config":
        reads = rest[:1] in (["get"], ["list"]) or any(
            a.startswith("--get") or a in ("--list", "-l") for a in rest)
        if reads and not any(a.startswith(GIT_CONFIG_WRITES) for a in rest):
            return
    elif sub == "worktree":
        if rest[:1] == ["list"]:
            return
    elif sub == "reflog":
        if not rest or rest[0] == "show" or rest[0].startswith("-"):
            return
    refuse(f"`git {sub}` is not a read-only git command")


def npm_package(own: list[str], root: Path) -> tuple[str, list[str]]:
    """("" for the root package or a key of APP_READ_SCRIPTS, npm's arguments without the prefix)."""
    prefixes: list[str] = []
    rest: list[str] = []
    words = iter(own)
    for word in words:
        if word in ("--prefix", "-C"):
            prefixes.append(next(words, ""))
        elif word.startswith("--prefix="):
            prefixes.append(word.split("=", 1)[1])
        else:
            rest.append(word)
    if not prefixes:
        return "", rest
    packages = {normalize(prefix, root) for prefix in prefixes}
    for prefix in prefixes:
        if normalize(prefix, root) not in APP_READ_SCRIPTS:
            refuse(f"`npm --prefix {prefix}` runs another package's scripts; only "
                   f"{' and '.join(f'`{p}`' for p in APP_READ_SCRIPTS)} are known here")
    if len(packages) > 1:
        refuse("npm runs one package's scripts at a time; give one `--prefix`")
    return packages.pop(), rest


def check_reporter(args: list[str], option: str, builtin: set[str]) -> None:
    """A reporter named by anything but a built-in name is a module that gets loaded."""
    for i, arg in enumerate(args):
        name, joined, value = arg.partition("=")
        if name == option and not set((value if joined else "".join(args[i + 1:i + 2])).split(",")) <= builtin:
            refuse(f"`{option}` may name only a built-in reporter that prints: {', '.join(sorted(builtin))}")


def check_script_arguments(package: str, script: str, extra: list[str], root: Path) -> None:
    """What follows the script's name. `lint -- --fix` and `check:docs -- --fix` write."""
    if not extra:
        return
    if not package and script == "test":
        return check_node(["--test", *extra], root)
    allowed = APP_TEST_OPTIONS.get(script) if package else None
    if allowed is None:
        refuse(f"`{script}` is read-only as package.json has it; run it without extra arguments")
    for arg in extra:
        name = arg.partition("=")[0]
        if arg.startswith("-") and name not in allowed:
            refuse(f"`{name}` is not an option known to leave the app's files alone")
    check_reporter(extra, "--reporter", APP_REPORTERS[script])


def check_npm(args: list[str], root: Path) -> None:
    cut = args.index("--") if "--" in args else len(args)
    package, own = npm_package(args[:cut], root)
    options = [a for a in own if a.startswith("-")]
    # npm takes every word after `--` as one more word, the command's own name
    # included: `npm -- install x` installs, and `npm audit -- fix` fixes.
    words = [a for a in own if not a.startswith("-")] + args[cut + 1:]
    if not words:
        if set(options) <= {"--version", "-v"}:
            return
        refuse("npm with no command")
    sub, rest = words[0], words[1:]
    known, script = set(NPM_RUN_OPTIONS), None
    if sub in NPM_READERS or sub == "audit":
        if sub == "audit" and "fix" in rest:
            refuse("`npm audit fix` changes the installed packages")
        known |= NPM_READ_OPTIONS | {a.partition("=")[0] + "=" for a in options
                                     if a.partition("=")[0] in NPM_READ_VALUES}
    elif sub in ("run", "run-script"):
        script = rest[0] if rest else None  # with no name it lists the scripts
    elif sub in NPM_TEST:
        script, rest = "test", ["test", *rest]
    else:
        refuse(f"`npm {sub}` is not a read-only npm command")
    for option in options:
        name, joined, _ = option.partition("=")
        if name + joined not in known:
            refuse(f"`{option}` can change what npm runs; arguments for a script go after `--`")
    if script is None:
        return
    if script not in (APP_READ_SCRIPTS[package] if package else READ_SCRIPTS):
        homes = [] if package else [p for p, scripts in APP_READ_SCRIPTS.items() if script in scripts]
        hint = "; an app's is " + " or ".join(f"`npm --prefix {p} run {script}`" for p in homes) if homes else ""
        refuse(f"`npm run {script}` is not a read-only script{hint}")
    check_script_arguments(package, script, rest[1:], root)


def check_pytest(args: list[str], root: Path) -> None:
    writers = ("--basetemp", "--junitxml", "--junit-xml", "--report-log", "--result-log", "--pastebin",
               "--log-file", "--debug")
    if any(a.startswith(writers) or "log_file" in a or "cache_dir" in a for a in args):
        refuse("that pytest option writes or deletes files outside the usual caches")
    for i, a in enumerate(args):
        kind = a.split("=", 1)[1] if a.startswith("--cov-report=") else (
            args[i + 1] if a == "--cov-report" and i + 1 < len(args) else None)
        if kind is not None and kind.split(":", 1)[0] not in ("term", "term-missing"):
            refuse(f"`--cov-report={kind}` writes a report file")


def check_python(args: list[str], root: Path) -> None:
    i = 0
    while i < len(args):
        a = args[i]
        if a in ("--version", "-V"):
            return
        if a == "-":
            refuse("Python reading its program from stdin cannot be checked")
        if a == "-m":
            module = args[i + 1] if i + 1 < len(args) else ""
            if module == "pytest":
                return check_pytest(args[i + 2:], root)
            if module == "json.tool":
                check_one_operand_each("json.tool", args[i + 2:])
                if len(operands(args[i + 2:], {"--indent"})) > 1:
                    refuse("`json.tool` writes to its second operand")
                return None
            refuse(f"`python -m {module}` is not a read-only module")
        if a.startswith("-") and not a.startswith("--"):
            if "c" in a[1:]:
                refuse("`python -c` runs code that cannot be checked")
            if "m" in a[1:]:
                refuse("a module run from a short-option cluster cannot be checked")
            i += 2 if a in ("-W", "-X") else 1
            continue
        if a.startswith("--"):
            i += 1
            continue
        script = normalize(a, root)
        if script not in PY_SCRIPTS:
            refuse(f"`{a}` is not one of the repository's read-only scripts")
        rest = args[i + 1:]
        if script == "scripts/check_docs.py" and any(is_long(a, "--fix") for a in rest):
            refuse("`check_docs.py --fix` rewrites documentation; run it without --fix and report the drift")
        if script == "scripts/generate_resume.py" and "--check" not in rest:
            refuse("`generate_resume.py` rewrites the resume unless it is given --check")
        return None
    refuse("Python with no script reads its program from stdin, which cannot be checked")


def check_node(args: list[str], root: Path) -> None:
    for arg in args:
        name = arg.partition("=")[0]
        if arg.startswith("-") and name not in NODE_FLAGS | NODE_VALUES:
            refuse(f"`node {name}` is not an option known to load and write nothing")
    check_reporter(args, "--test-reporter", NODE_REPORTERS)
    files = operands(args, NODE_VALUES)
    if {"--check", "-c"} & set(args):
        return  # parses a file and runs none of it
    if "--test" in args:
        for name in files:
            if not (normalize(name, root) or "").startswith(NODE_TEST_DIRS):
                refuse(f"`node --test {name}` runs a file that is not in {' or '.join(NODE_TEST_DIRS)}")
        return
    if args and set(args) <= {"--version", "-v"}:
        return
    if files and normalize(files[0], root) == "scripts/build.mjs":
        return
    refuse("node may run only `--test`, `--check` or scripts/build.mjs here")


def check_ruff(args: list[str], root: Path) -> None:
    if not args or args[0] in ("--version", "-V", "version", "rule", "linter", "config"):
        return
    sub, rest = args[0], args[1:]
    if sub == "check" or sub == "format" and ("--check" in rest or "--diff" in rest):
        for a in rest:
            if a.startswith("-") and a.partition("=")[0] not in RUFF_OPTIONS:
                refuse(f"`ruff {sub} {a}` is not an option known to leave files alone")
        return
    refuse(f"`ruff {sub}` rewrites files; `ruff check` and `ruff format --check` only read")


def check_alembic(args: list[str], root: Path) -> None:
    i = 0
    while i < len(args) and args[i].startswith("-"):
        i += 2 if args[i] in ("-c", "--config", "-n", "--name", "-x") else 1
    if i >= len(args) or args[i] in ALEMBIC_READERS:
        return
    if args[i] in ALEMBIC_OFFLINE_ONLY and "--sql" in args[i + 1:]:
        return
    refuse(f"`alembic {args[i]}` writes a migration or rewrites the version table"
           + (" (its `--sql` form only prints the SQL)" if args[i] in ALEMBIC_OFFLINE_ONLY else ""))


def check_claude(args: list[str], root: Path) -> None:
    """`claude plugin validate <dir>`, `claude plugin test <dir>` and
    `claude --version` only.

    The first two are a Claude Code mod's gates (a plugin of function hooks),
    which the verifier re-runs. `validate` reads the plugin's manifest and
    source; `test` runs its `*.test.ts` files in an environment with no fs,
    network or process, so, like an allowed `npm test`, it runs code but writes
    no file of the repo. One operand and no other flag: anything else, from
    `claude -p` to `plugin install`, starts a session or changes the installed
    plugins.
    """
    if args == ["--version"]:
        return
    if len(args) == 3 and args[0] == "plugin" and args[1] in ("validate", "test") \
            and not args[2].startswith("-"):
        return
    refuse("claude may run only `claude plugin validate <dir>`, `claude plugin test <dir>` "
           "or `claude --version` here")


CONDITIONAL = {
    "sort": check_sort, "uniq": check_uniq, "xxd": check_xxd, "rg": check_rg,
    "tree": check_tree, "base64": check_base64, "file": check_file,
    "sed": check_sed, "awk": check_awk, "gawk": check_awk, "find": check_find,
    "git": check_git, "npm": check_npm, "pytest": check_pytest,
    "python": check_python, "python3": check_python, "node": check_node,
    "ruff": check_ruff, "alembic": check_alembic, "claude": check_claude,
}


# --- wrappers and segments --------------------------------------------------


def unwrap(name: str, args: list[Word], shell: Shell) -> list[Word] | None:
    """The command a wrapper runs, or None when it runs nothing."""
    i = 0
    if name == "command":
        if args[:1] in (["-v"], ["-V"]):
            return None
        return args[1:] if args[:1] == ["-p"] else args
    if name == "env":
        while i < len(args):
            a = args[i]
            if a.startswith("-S") or is_long(a, "--split-string"):
                refuse("`env -S` splits a string into a command that cannot be checked")
            if a.startswith("-C") or is_long(a, "--chdir"):
                refuse("`env -C` runs its command in another directory")
            if ASSIGNMENT.fullmatch(a):
                check_variable(a, shell, exported=True)
            if a in ("-u", "--unset"):
                i += 2
            elif a.startswith("-") or ASSIGNMENT.fullmatch(a):
                i += 1
            else:
                break
    elif name == "time":
        if any(a in ("-o", "--output") or a.startswith("--output=") for a in args):
            refuse("`time -o` writes a file")
        while i < len(args) and args[i].startswith("-"):
            i += 1
    elif name == "nice":
        while i < len(args) and args[i].startswith("-"):
            i += 2 if args[i] == "-n" else 1
    elif name == "timeout":
        while i < len(args) and args[i].startswith("-"):
            i += 2 if args[i] in ("-s", "--signal", "-k", "--kill-after") else 1
        i += 1  # the duration
    elif name == "xargs":
        while i < len(args) and args[i].startswith("-"):
            i += 2 if args[i] in ("-n", "-L", "-P", "-s", "-I", "-E", "-d", "-a") else 1
    elif name == "exec":
        while i < len(args) and args[i].startswith("-"):
            i += 2 if args[i] == "-a" else 1
    return args[i:] or None


WRAPPERS = {"command", "env", "time", "nice", "nohup", "timeout", "xargs", "exec"}


def local_tool(head: str, root: Path) -> str | None:
    """The tool a path into LOCAL_TOOL_DIRS names, or None."""
    rel = head.strip("'\"")
    if rel.startswith("/"):
        try:
            rel = str(Path(rel).resolve().relative_to(root.resolve()))
        except ValueError:
            return None
    rel = rel.removeprefix("./")
    for prefix in LOCAL_TOOL_DIRS:
        name = rel.removeprefix(prefix)
        if name != rel and name and "/" not in name:
            return name
    return None


def check_builtin(name: str, args: list[Word], shell: Shell) -> None:
    """The builtins that move the shell or change a variable. None of them writes."""
    if name == "cd":
        return shell.cd(args)
    if name in ("export", "read", "set", "unset", "printf"):
        check_operands(name, args[:1] if name == "printf" else args, shell)
    if name == "export":
        for a in args:
            if not a.startswith("-"):
                check_variable(a, shell, exported=True)
    elif name == "read":
        array = [Word(m[1]) for m in (re.match(r"-[A-Za-z]*?a(.+)", a) for a in args) if m]
        for a in [*operands(args, {"-d", "-n", "-N", "-p", "-t", "-u", "-i"}), *array, Word("REPLY")]:
            check_variable(a, shell, exported=False)
            shell.assign(a, None)
    elif name == "unset":
        for a in operands(args):
            shell.assign(a, None)
    elif name == "printf" and args and args[0].startswith("-v"):
        for a in [Word(args[0][2:])] if args[0] != "-v" else args[1:2]:
            check_variable(a, shell, exported=False)
            shell.assign(a, None)
    elif name == "set" and (set(short_flags(args)) & {"a", "k"} or {"allexport", "keyword"} & set(args)):
        refuse("`set -a` and `set -k` export variables that this check takes for unexported ones")


def check_command(words: list[Word], root: Path, shell: Shell) -> None:
    head, args = words[0], words[1:]
    if EXPANDS.search(head.lexed) or GLOB.search(head.lexed) and head not in ("[", "[["):
        refuse(f"which command `{head}` runs is not known until the shell expands it")
    if head.startswith("~/"):
        head = str(Path(head).expanduser())
    tool = local_tool(head, root) if "/" in head else None
    if tool:
        head = tool
    elif "/" in head and not outside_repo(head, root):
        refuse(f"`{head}` runs a file from the repository directly")
    name = Path(head).name or head
    if name in WRAPPERS:
        inner = unwrap(name, args, shell)
        check_operands(name, args[:len(args) - len(inner or [])], shell)
        if inner:
            unseen, shell.unseen = shell.unseen, shell.unseen or name == "xargs"
            check_segment(inner, root, shell)
            shell.unseen = unseen
        elif shell.unseen:
            refuse(f"`xargs {name}` runs whatever command arrives on standard input")
        return
    if name == "date" and (shell.unseen or any(re.match(r"-[uR]*s", a) or is_long(a, "--set") for a in args)):
        refuse("`date -s` sets the clock")
    if name in READERS:
        return check_builtin(name, args, shell)
    check = CONDITIONAL.get(name)
    if check is None:
        refuse(f"`{name}` is not on the read-only list")
    if shell.unseen:
        refuse(f"`xargs {name}` takes words from standard input, where an option or a script cannot be "
               "checked; name the files on the command line, or pipe into a tool that only reads (cat, grep, wc)")
    # `node --check` parses a file and runs none of it, so any file will do.
    if name in RUNS_CODE and not (name == "node" and {"--check", "-c"} & set(args) and "--test" not in args):
        check_own_code(name, args, shell)
    check_operands(name, args, shell)
    if name == "git":
        check_repository(args, shell)
    check(args, root)
    if name == "find":
        for inner in find_commands(args):
            try:
                check_command(inner, root, shell)
            except Refused as reason:
                refuse(f"`find -exec` runs a refused command: {reason}")


def check_segment(words: list[Word], root: Path, shell: Shell) -> None:
    i = 0
    while i < len(words) and (words[i] in KEYWORDS or ASSIGNMENT.fullmatch(words[i])):
        i += 1
    before, words = words[:i], words[i:]
    # In front of a command an assignment is that command's environment. On its own
    # it is a shell variable, unless the name was exported already.
    for word in before:
        if ASSIGNMENT.fullmatch(word):
            check_variable(word, shell, exported=bool(words), before=words[0] if words else "")
    if not words:
        if shell.unseen:  # `xargs time`
            refuse("`xargs` runs whatever command arrives on standard input here")
        return  # nothing runs: a closing keyword
    if words[0] == "for":
        for name in words[1:2]:
            check_variable(name, shell, exported=False)
            # With no list it walks the script's own arguments.
            for value in words[3:] or [None]:
                shell.assign(name, value and value.lexed)
        return
    check_command(words, root, shell)


def split_redirects(segment: list[str], root: Path) -> list[str]:
    """The segment's lexed words, with every redirection checked and removed."""
    words: list[str] = []
    i = 0
    while i < len(segment):
        tok = segment[i]
        target = segment[i + 1] if i + 1 < len(segment) else ""
        if tok in REDIRECT_OUT:
            if words and words[-1].isdigit():
                words.pop()  # the descriptor in `2>`
            if tok == ">&" and (target.isdigit() or target == "-"):
                i += 2
                continue
            if EXPANDS.search(target) or GLOB.search(target) or not scratch(unquoted(target), root):
                refuse(f"it writes `{unquoted(target)}`; a read-only agent may redirect only onto /dev/null "
                       "or a file under /tmp, written out in full")
            i += 2
            continue
        if tok in REDIRECT_IN:
            if words and words[-1].isdigit():
                words.pop()
            i += 2
            continue
        words.append(tok)
        i += 1
    return words


def refusal(command: str, root: Path, cwd: object = None) -> str | None:
    """Why the command is refused, or None if it only reads."""
    try:
        shell = Shell(root, cwd)
        if SUBSTITUTION.search(command):
            refuse("command and process substitution (`$(…)`, backticks, `<(…)`, `>(…)`) run a "
                   "command where it cannot be checked; run the inner command on its own")
        try:
            tokens = lex(command)
        except ValueError as exc:
            refuse(f"its quoting could not be parsed ({exc})")
        # Two quotes, or an escape in `$'…'`, can spell what the text does not show.
        if PROMPT.search(command) or any(SUBSTITUTION.search(unquoted(token)) for token in tokens):
            refuse("it spells a substitution in parts, which bash may run later; write it out")
        if ("(", ")") in pairwise(tokens):
            refuse("it defines a function or an array; write the commands out")
        parts = segments(tokens)
        if tokens[:1] == ["cd"] and {"&&", ";", "\n"}.intersection(tokens[len(parts[0]):len(parts[0]) + 1]):
            shell.start(split_redirects(parts.pop(0), root)[1:])
        # A loop comes back to its first command with what its last one left, so it is
        # read again until a reading adds nothing.
        start, again = shell.cwd, True
        while again:
            before = set(shell.places), dict(shell.plain)
            shell.cwd = start
            for part in parts:
                check_segment([shell.word(tok) for tok in split_redirects(part, root)], root, shell)
            again = LOOPS.intersection(tokens) and before != (shell.places, shell.plain)
    except Refused as reason:
        return str(reason)
    return None


def frontmatter(text: str) -> dict[str, str | list[str]]:
    """`name` and `disallowedTools` from an agent file's YAML frontmatter.

    Values may be a YAML block list, a flow list or a comma string, which is
    everything the sub-agents docs accept for a tool list.
    """
    if not text.startswith("---"):
        return {}
    fields: dict[str, str | list[str]] = {}
    key = ""
    for line in text.split("---", 2)[1].splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if stripped.startswith("- "):
            if isinstance(fields.get(key), list):
                fields[key].append(stripped[2:].strip())
            continue
        if ":" in line and not line[:1].isspace():
            key, value = (part.strip() for part in line.split(":", 1))
            if key == "disallowedTools" or not value:
                fields[key] = [t.strip() for t in value.strip("[]").split(",") if t.strip()]
            else:
                fields[key] = value
    return fields


def read_only_agents(root: Path) -> set[str]:
    names = set()
    for path in sorted((root / ".claude" / "agents").glob("*.md")):
        fields = frontmatter(path.read_text(encoding="utf-8"))
        tools = fields.get("disallowedTools") or []
        if isinstance(tools, list) and READ_ONLY_MARK <= set(tools):
            name = fields.get("name")
            names.add(name if isinstance(name, str) and name else path.stem)
    return names


def die(agent: str, reason: str) -> None:
    print(f"readonly-bash: {agent} is read-only (its disallowedTools remove Write and Edit),",
          file=sys.stderr)
    print(f"so this command was refused: {reason}.", file=sys.stderr)
    print("Read with the Read, Grep and Glob tools, or run a read-only command. If a gate you "
          "were told to run was refused, report that rather than working around it.",
          file=sys.stderr)
    sys.exit(2)


def main() -> int:
    try:
        payload = json.load(sys.stdin)
    except (json.JSONDecodeError, ValueError):
        return 0  # Like protect-bash-writes.py: never block the main session on a harness change.
    agent = payload.get("agent_type") if isinstance(payload, dict) else None
    if not agent:
        return 0
    root = Path(os.environ.get("CLAUDE_PROJECT_DIR") or os.getcwd())
    try:
        if agent not in read_only_agents(root):
            return 0
        if PARSER_ERROR is not None:
            raise PARSER_ERROR
        if payload.get("tool_name") == "PowerShell":
            # This guard lexes POSIX shell and cannot vouch for a PowerShell
            # command; a read-only agent has Bash for anything it needs to run.
            die(agent, "PowerShell commands are not checked by this guard; use Bash")
        reason = refusal((payload.get("tool_input") or {}).get("command") or "", root, payload.get("cwd"))
    except Exception as exc:
        # Only exit 2 blocks, and a traceback exits 1. A subagent whose
        # definitions cannot be read, or a command the guard trips over, is
        # refused rather than trusted.
        die(agent, f"the guard could not check it ({type(exc).__name__}: {exc})")
    if reason:
        die(agent, reason)
    return 0


if __name__ == "__main__":
    sys.exit(main())
