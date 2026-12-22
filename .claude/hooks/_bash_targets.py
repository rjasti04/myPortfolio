"""Shared Bash-command parsing for the hooks in this directory.

Claude Code matches hooks on tool name, so the `Write|Edit` guards here never
see a change made with `sed -i`, a heredoc or a shell redirection. Auto mode
routes edits through Bash by default, which left migration immutability, the
ADR-016 egress allowlist and the CSP-hash gate enforced on one write path and
unenforced on the other. These helpers pull the write targets out of a Bash
command so the same guards can cover it.

The lexer splits a command into the words and operators bash would, because a
difference between the two hides commands: `shlex` knows neither comments nor
heredocs, so two comments that say "it's" quoted everything between them. What the
words then mean is not worked out in full. The rules are deliberately
over-inclusive: a target they report may not really be written, and the cost of
that is one blocked command carrying a message that says what to do instead. The
cost of the opposite error is an invariant that silently does not hold.
"""

from __future__ import annotations

import re
from pathlib import Path

# Operators that end one simple command and begin the next. `(` and `)` are
# here because a subshell's first word is a command: without them `(sed -i …)`
# read as a command named `(`, and the `sed -i` inside was never seen.
SPLITTERS = {";", ";;", ";&", ";;&", "&&", "||", "|", "|&", "&", "\n", "(", ")"}

# What ends a word besides a blank. `\n` is in it because a line break ends a
# command the way `;` does.
PUNCTUATION = "();<>|&\n"

# The operators a run of punctuation can hold, longest first.
OPERATOR = re.compile(r"\n|;;&|;;|;&|;|&&|\|\||\|&|\||&>>|&>|>>|>\||>&|<>|<<<|<<|<&|>|<|&|\(|\)")

# Redirections that truncate or append to their operand.
REDIRECTS = {">", ">>", ">|", "&>", "&>>"}

# Utilities whose *last* operand is the destination.
DEST_LAST = {"cp", "mv", "install", "rsync"}

# Utilities that write every operand they are given.
DEST_ALL = {"rm", "unlink", "shred", "truncate"}

# Wrappers and shell keywords to step over before reading the real utility name.
# `if`, `while` and `{` were missing, so `if sed -i …; then` read as a command
# named `if`.
PREFIXES = {"sudo", "env", "nohup", "time", "command", "exec", "xargs", "then",
            "do", "else", "!", "if", "elif", "while", "until", "{"}

# Writers whose targets cannot be read off the command line. Their presence
# makes the whole command opaque, and the guards fall back to "was a protected
# path mentioned at all". The shells and `eval` run their argument as a whole
# new command, which is as unreadable as a Python one-liner: `bash -c "sed -i …"`
# rewrote a tracked migration with every guard passing it.
SHELLS = {"bash", "sh", "zsh", "dash", "ksh"}
OPAQUE = {"python", "python3", "node", "ruby", "awk", "gawk", "patch", "eval", "source", "."} | SHELLS

# What names a file in a script that arrives as a heredoc: a string that is one path and
# nothing else. Text the script only carries, such as a paragraph for a document, names
# none. In a patch, the lines of its header do.
SCRIPT_PATH = re.compile(r"""(?P<quote>['"])(?P<path>[^'"\s\\*?\[]*[/.][^'"\s\\*?\[]*)(?P=quote)""")
PATCH_PATH = re.compile(r"^(?:\+\+\+|---) (?:[ab]/)?(?P<path>\S+)", re.M)

# Command and process substitution run a command inside another one's words,
# where no segment ever sees it. Matched on the raw command, heredoc bodies
# included, because an unquoted heredoc delimiter expands `$(…)` in its body.
SUBSTITUTION = re.compile(r"\$\(|`|<\(|>\(")

# `find` actions that delete, write a file, or run a command per match.
FIND_ACTIONS = {"-delete", "-exec", "-execdir", "-ok", "-okdir",
                "-fprint", "-fprint0", "-fprintf", "-fls"}

# `git` subcommands that overwrite tracked files in the working tree.
OPAQUE_GIT = {"apply", "checkout", "restore", "clean", "stash", "reset"}

# Options that take the rest of their short-option cluster as an argument. An
# `i` before one of them is the in-place flag; after it, the `i` is text.
GLUED_ARG = {"sed": set("efl"), "perl": set("0DFIlmMxeE")}


# Path-ish runs of characters. Used instead of shell tokens wherever a path can
# be buried inside a quoted argument: `python3 -c "open('a/b.py','w')"` is a
# single token to shlex but names a file all the same.
PATHLIKE = re.compile(r"[A-Za-z0-9_.@~/-]+")

# `NAME=value`. The value may hold a line break, inside quotes or a substitution.
ASSIGNMENT = re.compile(r"[A-Za-z_][A-Za-z0-9_]*=.*", re.S)

# Basenames that are configuration secrets wherever they appear.
SECRET_PREFIX = "." + "env"

# Utilities that only ever read, and whose first operand is a search program
# rather than a path. `grep -n 'Read(./.env)' .claude/settings.json` reads the
# settings file and no secret at all, but the pattern spells one - which made it
# impossible to grep, audit or document the deny list from the shell.
#
# Deliberately excludes sed, awk and perl. Each can write from inside its own
# program text (`awk '{print > "f"}'`, sed's `w` command), which is why awk and
# perl are in OPAQUE, so their scripts stay in the mention set.
SEARCH_ONLY = {"grep", "egrep", "fgrep", "rgrep", "rg"}

# Flags that introduce a pattern as the following argument.
PATTERN_FLAGS = {"-e", "--regexp"}

# Flags whose argument is a *file* of patterns. It is a real path grep opens, so
# it stays in the mention set - and it also means there is no positional pattern
# to skip, exactly like -e.
FILE_FLAGS = {"-f", "--file"}


def _is_operand(arg: str) -> bool:
    return not arg.startswith("-") and "=" not in arg.split("/")[0]


def path_candidates(command: str) -> set[str]:
    """Every path-shaped substring of a command, heredoc bodies excluded."""
    return {tok for tok in PATHLIKE.findall(command)
            if "/" in tok or Path(tok).name.startswith(SECRET_PREFIX)}


# --- the lexer --------------------------------------------------------------

# Characters bash acts on. A quoted one is replaced by a stand-in from the
# private-use area, so that `'$x'` is told from `$x`, and `';'` from `;`.
SPECIAL = "$`*?[]{}~;&|<>()#\n"
STAND_INS = {ord(c): chr(0xE000 + ord(c)) for c in SPECIAL}
# A `$` that is expanded but, being inside double quotes, never split into words.
QUOTED_DOLLAR = "\uE100"
ORIGINALS = {ord(stand_in): chr(code) for code, stand_in in STAND_INS.items()} | {ord(QUOTED_DOLLAR): "$"}
RESERVED = re.compile("[\uE000-\uE1FF]")

# `$'…'` escapes. Any other letter keeps its backslash.
ANSI_ESCAPE = re.compile(r"\\(x\{?[0-9A-Fa-f]{1,2}|u[0-9A-Fa-f]{1,4}|U[0-9A-Fa-f]{1,8}|[0-7]{1,3}|c.|.)", re.S)
ANSI = {"n": "\n", "t": "\t", "r": "\r", "a": "\a", "b": "\b", "f": "\f", "v": "\v",
        "e": "\x1b", "E": "\x1b", "\\": "\\", "'": "'", '"': '"', "?": "?"}


def quoted(text: str) -> str:
    """The text as the lexer returns it from inside quotes."""
    return text.translate(STAND_INS)


def unquoted(word: str) -> str:
    """A lexed word as its command receives it, expansions aside."""
    return word.translate(ORIGINALS)


# What the shell still expands in a lexed word. The first can make several words of
# it: a variable or backtick outside quotes, `"$@"`, or a brace list. The braces of
# `${x}` are stand-ins, so they are not taken for a list.
OPEN, CLOSE = quoted("{"), quoted("}")
SPLITS = re.compile(rf"[$`]|{QUOTED_DOLLAR}(?:@|{OPEN}[^{CLOSE}]*@)|\{{[^{{}}]*(?:,|\.\.)[^{{}}]*\}}")
EXPANDS = re.compile(rf"{SPLITS.pattern}|{QUOTED_DOLLAR}")
GLOB = re.compile(r"[*?\[]")
VARIABLE = re.compile(rf"[${QUOTED_DOLLAR}](?:{OPEN}([A-Za-z_]\w*){CLOSE}|([A-Za-z_]\w*))")


def _ansi_character(match: re.Match[str]) -> str:
    code = match.group(1)
    if code.startswith("x{"):
        raise ValueError("`\\x{…}` is not followed")
    if code[0] in "xuU" and len(code) > 1:
        return chr(int(code[1:], 16))
    if code[0] in "01234567":
        return chr(int(code, 8) & 0xFF)
    if code[0] == "c" and len(code) > 1:
        return chr(ord(code[1]) & 0x1F)
    return ANSI.get(code, "\\" + code)


class _Lexer:
    """Reads a command as bash does: into words and operators, stepping over line
    continuations, comments and heredoc bodies.

    The commands inside `$(…)` and backticks run too, so they are kept as well, in
    `inner`. ValueError means that the command could not be followed.
    """

    def __init__(self, text: str) -> None:
        if RESERVED.search(text):
            raise ValueError("it holds characters the lexer uses itself")
        self.text = text
        self.at = 0
        self.tokens: list[str] = []
        self.inner: list[str] = []
        self.heredocs: list[tuple[str, bool, bool]] = []  # opened on this line: see bodies()
        self.spans: list[tuple[int, int, str]] = []  # what is not code: start, end, kind
        self.fed: set[str] = set()  # paths in the heredocs an interpreter runs
        self.scripts: list[str] = []  # those heredocs, a shell's aside
        self.commands()

    def commands(self, closer: str = "") -> None:
        """Up to the end of the text, or past the `)` that closes a substitution."""
        text, depth, arithmetic = self.text, 0, 0
        while self.at < len(text):
            c = text[self.at]
            if c in " \t":
                self.at += 1
            elif text.startswith("\\\n", self.at):
                self.at += 2
            elif c == "#":
                self.skip(text.find("\n", self.at), "comment")
            elif c in PUNCTUATION:
                if c == "(":
                    depth += 1
                    if text.startswith("((", self.at - 1):
                        arithmetic = arithmetic or depth
                elif c == ")":
                    if closer and not depth:
                        self.at += 1
                        return
                    depth = max(depth - 1, 0)
                    arithmetic = arithmetic if depth >= arithmetic else 0
                elif arithmetic and text.startswith("<<", self.at):
                    raise ValueError("`<<` after `((` may be a shift")
                self.operator()
            else:
                word = self.word()
                self.tokens.append(word.rstrip("\r") or word)  # a line may end in CRLF
        if closer:
            raise ValueError("a substitution is never closed")

    def skip(self, end: int, kind: str) -> None:
        end = len(self.text) if end < 0 else end
        self.spans.append((self.at, end, kind))
        self.at = end

    def operator(self) -> None:
        start = self.at
        op = OPERATOR.match(self.text, start).group()
        self.at += len(op)
        if re.compile(r"(?:\\\n)+[<>&|;-]").match(self.text, self.at):
            raise ValueError("a line break splits an operator")
        self.tokens.append(op)
        if op == "<<":
            dash = self.text.startswith("-", self.at)
            self.at += dash
            while self.text.startswith((" ", "\t"), self.at):
                self.at += 1
            opened = self.at
            word = self.word()
            if self.at == opened:
                raise ValueError("a heredoc names no closing word")
            self.tokens.append(word)
            joins = not re.search(r"[\\'\"]", self.text[opened:self.at])
            self.heredocs.append((unquoted(word), dash, joins))
            self.spans.append((start, self.at, "heredoc"))
        elif op == "\n":
            self.bodies()

    def bodies(self) -> None:
        """Step over the bodies of the heredocs the last line opened: each one's closing
        word, whether tabs may stand before it (`<<-`), and whether a backslash joins
        two lines, which quotes around the word turn off. A body that is never closed
        is left to be read as commands."""
        pending, self.heredocs = self.heredocs, []
        for word, tabs, joins in pending:
            ends = re.compile(r"(?:\\.|[^\\\n])*\\?(?:\n|$)" if joins else r"[^\n]*(?:\n|$)", re.S)
            at, line = self.at, None
            while line != word:
                if at >= len(self.text):
                    return
                raw = ends.match(self.text, at).group()
                at += len(raw)
                line = re.sub(r"\\(.)", lambda m: "" if m[1] == "\n" else m[0], raw, flags=re.S) if joins else raw
                line = line.removesuffix("\n")
                line = line.lstrip("\t") if tabs else line
            self.script(self.text[self.at:at - len(raw)])
            self.skip(at, "heredoc")

    def script(self, body: str) -> None:
        """A body is text, unless its line hands it to a shell, another interpreter or
        `patch`. A shell's is commands like any others."""
        line = self.tokens[:-1]
        line = line[len(line) - line[::-1].index("\n"):] if "\n" in line else line
        names = {unquoted(word).rsplit("/", 1)[-1] for word in line}
        if names & SHELLS:
            nested = _Lexer(body)
            self.inner += ["\n", *nested.tokens, *nested.inner]
            self.fed |= path_candidates(body) | nested.fed
            self.scripts += nested.scripts
        elif "patch" in names or {"git", "apply"} <= names:
            self.fed |= {found["path"] for found in PATCH_PATH.finditer(body)}
        elif names & (OPAQUE - {"."}):
            self.fed |= {found["path"] for found in SCRIPT_PATH.finditer(body)}
            self.scripts.append(body)

    def word(self) -> str:
        text, out = self.text, []
        while self.at < len(text) and text[self.at] not in " \t" + PUNCTUATION:
            c = text[self.at]
            if c == "\\":
                escaped = text[self.at + 1:self.at + 2]
                out.append("" if escaped == "\n" else quoted(escaped or c))
                self.at += 2
            elif c == "'":
                start, end = self.at + 1, text.find("'", self.at + 1)
                if end < 0:
                    raise ValueError("a quote is never closed")
                self.skip(end + 1, "single-quoted")
                out.append(quoted(text[start:end]))
            elif c == '"':
                self.at += 1
                out.append(self.double_quoted())
            elif c == "$":
                out.append(self.dollar("$"))
            elif c == "`":
                out.append(self.backticks("$`"))
            else:
                out.append(c)
                self.at += 1
        return "".join(out)

    def double_quoted(self) -> str:
        text, out = self.text, []
        while self.at < len(text):
            c = text[self.at]
            if c == '"':
                self.at += 1
                return "".join(out)
            if c == "\\":
                escaped = text[self.at + 1:self.at + 2]
                if escaped != "\n":
                    out.append(quoted(escaped if escaped and escaped in '$`"\\' else c + escaped))
                self.at += 2
            elif c == "$":
                out.append(self.dollar(QUOTED_DOLLAR))
            elif c == "`":
                out.append(self.backticks('$`"'))
            else:
                out.append(quoted(c))
                self.at += 1
        raise ValueError("a double quote is never closed")

    def dollar(self, sign: str) -> str:
        """An expansion, as `sign` and its own text; or a `$` that is only itself."""
        start, following = self.at, self.text[self.at + 1:self.at + 2]
        if self.text.startswith("\\\n", self.at + 1):
            raise ValueError("a line break splits an expansion")
        self.at += 1
        if following and following in "({":
            self.at += 1
            if following == "(":
                self.substitution()
            else:
                self.parameter(sign)
            return sign + quoted(self.text[start + 1:self.at])
        if sign == "$" and following == "'":
            return self.ansi_quoted()
        if sign == "$" and following == '"':
            return ""  # `$"…"` is a double-quoted string, up for translation
        return sign if re.match(r"[\w@*#?!$\[-]", following) else quoted("$")

    def substitution(self) -> None:
        outer, self.tokens = self.tokens, []
        opened, self.heredocs = self.heredocs, []
        self.commands(")")
        if "case" in self.tokens:
            raise ValueError("a `case` in a substitution has brackets of its own")
        self.inner += ["\n", *self.tokens]
        self.tokens, self.heredocs = outer, opened

    def parameter(self, sign: str) -> None:
        """The rest of `${…}`. No comment starts in it, and quotes nest."""
        while self.at < len(self.text):
            c = self.text[self.at]
            if c == "$":
                self.dollar(sign)
                continue
            if c == "`":
                self.backticks("$`")
                continue
            if c == "'":
                end = self.text.find("'", self.at + 1)
                if sign == QUOTED_DOLLAR or end < 0:
                    raise ValueError("a quote inside `${…}` cannot be followed")
                self.at = end
            self.at += 2 if c == "\\" else 1
            if c == "}":
                return
            if c == '"':
                self.double_quoted()
        raise ValueError("`${` is never closed")

    def ansi_quoted(self) -> str:
        start = end = self.at + 1
        while not self.text.startswith("'", end):
            if end >= len(self.text):
                raise ValueError("a quote is never closed")
            end += 2 if self.text[end] == "\\" else 1
        self.skip(end + 1, "single-quoted")
        value = ANSI_ESCAPE.sub(_ansi_character, self.text[start:end]).split("\0")[0]
        if RESERVED.search(value):
            raise ValueError("it spells characters the lexer uses itself")
        return quoted(value)

    def backticks(self, escapes: str) -> str:
        start, end = self.at, self.at + 1
        while not self.text.startswith("`", end):
            if end >= len(self.text):
                raise ValueError("a backtick is never closed")
            end += 2 if self.text[end] == "\\" else 1
        self.at = end + 1
        code = re.sub(rf"\\([\\{re.escape(escapes)}])", r"\1", self.text[start + 1:end])
        nested = _Lexer(code)
        self.inner += ["\n", *nested.tokens, *nested.inner]
        return self.text[start:self.at]


def _read(command: str) -> _Lexer:
    try:
        return _Lexer(command)
    except (RecursionError, OverflowError):
        raise ValueError("it is nested too deeply, or spells no character") from None


def lex(command: str) -> list[str]:
    """The command's words and operators, quoted characters as stand-ins, and then
    those of its substitutions. ValueError when it cannot be followed."""
    lexer = _read(command)
    return lexer.tokens + lexer.inner


def tokenize(command: str) -> list[str]:
    """The command's words, quotes removed, and its operators.

    A command that cannot be followed comes back split at every blank and operator,
    quoted or not, so the guards still see each path it names.
    """
    try:
        tokens = lex(command)
    except ValueError:
        text = re.sub(r"(?<!\\)((?:\\\\)*)\\\n", r"\1", command)  # an even run of backslashes joins nothing
        return [m.group() for m in re.finditer(rf"[^\s{re.escape(PUNCTUATION)}]+|{OPERATOR.pattern}", text)]
    # A quoted operator is a word. It keeps its stand-in, or it would read as one.
    return [tok if tok in QUOTED_OPERATORS else unquoted(tok) for tok in tokens]


QUOTED_OPERATORS = {quoted(op) for op in SPLITTERS | REDIRECTS | {"<", "<<", "<<<", "<&", "<>", ">&"}}


def without(command: str, *kinds: str) -> str:
    """The command with each comment, heredoc or single-quoted string blanked, as
    `kinds` asks. One that cannot be followed is returned as it is."""
    try:
        spans = _read(command).spans
    except ValueError:
        return command
    out, at = [], 0
    for start, end, kind in sorted(spans):
        if kind in kinds and start >= at:
            out += [command[at:start], " "]
            at = end
    return "".join(out) + command[at:]


def strip_heredocs(command: str) -> str:
    """Drop heredocs, keeping the command lines around them.

    Without this the text being *written* is parsed as though it were operands,
    and a file whose contents merely mention a secret filename reads as an
    attempt to open one. This guard blocked its own patch that way once.
    """
    return without(command, "heredoc")


def fed(command: str) -> set[str]:
    """The paths named in the heredocs that an interpreter runs. A command that cannot
    be followed keeps its heredocs, so they are seen without this."""
    try:
        return _read(command).fed
    except ValueError:
        return set()


def scripts(command: str) -> list[str]:
    """The heredocs that an interpreter other than a shell runs, whole."""
    try:
        return _read(command).scripts
    except ValueError:
        return []


def segments(tokens: list[str]) -> list[list[str]]:
    out: list[list[str]] = [[]]
    for tok in tokens:
        if tok in SPLITTERS:
            out.append([])
        else:
            out[-1].append(tok)
    return [s for s in out if s]


def _utility(segment: list[str]) -> tuple[str, list[str]]:
    """Utility name and its operands, stepping over env assignments/wrappers."""
    i = 0
    while i < len(segment):
        tok = segment[i]
        if tok in PREFIXES or ASSIGNMENT.fullmatch(tok):
            i += 1
            continue
        break
    if i >= len(segment):
        return "", []
    # `Path(".").name` is "", which read as "no utility" and dropped `. x.sh`.
    return Path(segment[i]).name or segment[i], segment[i + 1:]


def _operands(args: list[str]) -> list[str]:
    return [a for a in args if _is_operand(a)]


def _in_place(name: str, args: list[str]) -> bool:
    """`--in-place`, or an `i` anywhere in a short-option cluster.

    Testing `startswith("-i")` missed the clusters people actually type:
    `perl -pi -e …` is perl's own in-place idiom, and `sed -ni` or `sed -Ei`
    edit in place as surely as `sed -i`.
    """
    for a in args:
        if a == "--in-place" or a.startswith("--in-place="):
            return True
        if a.startswith("-") and not a.startswith("--"):
            for ch in a[1:]:
                if ch == "i":
                    return True
                if ch in GLUED_ARG[name]:
                    break
    return False


def _pattern_indexes(name: str, args: list[str]) -> set[int]:
    """Positions in `args` that hold a search program, not a path."""
    pattern_idx: set[int] = set()
    if name in SEARCH_ONLY:
        explicit = False
        for i, arg in enumerate(args):
            short = arg.startswith("-") and not arg.startswith("--")
            if arg in PATTERN_FLAGS or arg.startswith("--regexp="):
                explicit = True
                if arg in PATTERN_FLAGS and i + 1 < len(args):
                    pattern_idx.add(i + 1)
                elif arg.startswith("--regexp="):
                    pattern_idx.add(i)
            elif arg in FILE_FLAGS or arg.startswith("--file="):
                # -f names a pattern file: a real path, left in the mention
                # set, but it still means there is no positional pattern.
                explicit = True
            elif short and ("e" in arg[1:] or "f" in arg[1:]):
                # A short-flag cluster such as -ne or -nf takes the pattern
                # (or pattern file) as its own argument, so again there is no
                # positional one. Treating the cluster as opaque here is the
                # conservative side: the pattern stays in the mention set.
                explicit = True
        # Otherwise grep's first operand is the pattern and every operand
        # after it is a file to read.
        if not explicit:
            for i, arg in enumerate(args):
                if _is_operand(arg):
                    pattern_idx.add(i)
                    break
    return pattern_idx


def _split_search_patterns(tokens: list[str]) -> tuple[set[str], set[str]]:
    """Return (paths named only inside a search pattern, paths named elsewhere).

    Position decides, not text. `grep .env f && cat .env` names the secret in a
    pattern *and* as a real operand, and the second one still counts - which is
    why the two sets are collected separately and the caller subtracts only what
    appears nowhere but a pattern.
    """
    in_pattern: set[str] = set()
    elsewhere: set[str] = set()

    for segment in segments(tokens):
        clean = [t for t in segment if t not in REDIRECTS]
        name, args = _utility(clean)

        pattern_idx = _pattern_indexes(name, args)

        # The utility token itself, and any wrapper stepped over to reach it.
        for tok in clean[: len(clean) - len(args)]:
            elsewhere |= path_candidates(tok)
        for i, arg in enumerate(args):
            if i in pattern_idx:
                in_pattern |= path_candidates(arg)
            else:
                elsewhere |= path_candidates(arg)

    return in_pattern, elsewhere


def pattern_words(tokens: list[str]) -> set[str]:
    """The raw words that appear only in a search-pattern position, as
    `_split_search_patterns` places them - for a caller that needs the word
    itself (a glob) rather than the path-shaped text inside it. A word that is
    also an operand anywhere else in the command is not returned."""
    in_pattern: set[str] = set()
    elsewhere: set[str] = set()
    for segment in segments(tokens):
        clean = [t for t in segment if t not in REDIRECTS]
        name, args = _utility(clean)
        idx = _pattern_indexes(name, args)
        for i, arg in enumerate(args):
            (in_pattern if i in idx else elsewhere).add(arg)
    return in_pattern - elsewhere


def parse(command: str) -> tuple[set[str], set[str], bool]:
    """Return (write_targets, all_mentioned_paths, opaque).

    `opaque` is True when the command contains a writer whose targets cannot be
    determined from the command line.
    """
    opaque = bool(SUBSTITUTION.search(command))
    tokens, scripts = tokenize(command), fed(command)
    command = strip_heredocs(command)
    targets: set[str] = set()
    mentioned = path_candidates(command)

    # Safety net for a command that could not be lexed.
    for m in re.finditer(r"(?:^|[\s;&|])\d?>{1,2}\s*([^\s;|&<>()]+)", command):
        targets.add(m.group(1))

    for segment in segments(tokens):
        # Redirections are positional and exact, so reading them off never makes
        # a command opaque. Pull them out before looking for the utility.
        clean: list[str] = []
        skip = False
        for i, tok in enumerate(segment):
            if skip:
                skip = False
                continue
            if tok in REDIRECTS:
                if i + 1 < len(segment):
                    targets.add(segment[i + 1])
                    skip = True
                continue
            clean.append(tok)

        name, args = _utility(clean)
        if not name:
            continue
        operands = _operands(args)

        # `xargs` runs its utility on words read from stdin, so its operands
        # are not on the command line at all: `… | xargs rm` named nothing.
        if "xargs" in clean[: len(clean) - len(args) - 1]:
            opaque = True
        if name == "find" and FIND_ACTIONS.intersection(args):
            opaque = True

        if name in ("sed", "perl") and _in_place(name, args):
            # sed's script is the first operand unless it was given with -e/-f.
            script_given = any(a.startswith(("-e", "-f")) for a in args)
            targets.update(operands if script_given else operands[1:])
        elif name == "tee":
            targets.update(operands)
        elif name in DEST_LAST and operands:
            targets.add(operands[-1])
        elif name in DEST_ALL:
            targets.update(operands)
        elif name == "dd":
            targets.update(a.split("=", 1)[1] for a in args if a.startswith("of="))
        elif name == "git" and args and args[0] in OPAQUE_GIT:
            opaque = True
        elif name in OPAQUE:
            opaque = True

    # Drop path-shaped text that exists only as a read-only search pattern. The
    # mention-level check stays otherwise untouched: it is the right conservative
    # default when a shell command cannot be fully parsed, and argument position
    # is unambiguous only for the utilities in SEARCH_ONLY.
    in_pattern, elsewhere = _split_search_patterns(tokens)
    mentioned -= in_pattern - elsewhere
    mentioned |= scripts

    return {t for t in targets if t}, mentioned | targets, opaque


def normalize(token: str, root: Path) -> str | None:
    """Repo-relative POSIX path for a command token, or None if outside."""
    token = token.strip().strip("'\"")
    if not token or token.startswith("-"):
        return None
    p = Path(token)
    try:
        p = (root / p).resolve() if not p.is_absolute() else p.resolve()
        return p.relative_to(root.resolve()).as_posix()
    except (ValueError, OSError):
        return None


GLOB_CLASSES = {
    "alpha": "a-zA-Z", "digit": "0-9", "alnum": "a-zA-Z0-9", "lower": "a-z", "upper": "A-Z", "xdigit": "0-9a-fA-F",
    "word": "a-zA-Z0-9_", "punct": "#-.:-@[-`{-~\"!", "graph": "\"-~!", "print": " -~", "blank": " \t", "space": " \t-\r",
}


def shell_glob(pattern: str) -> str:
    """A shell's pattern in the words Python's glob knows: there `[^a]` is the set of `^`
    and `a`, `[[:digit:]]` is no class, and a `**` inside a name is an error."""
    pattern = re.sub(r"\[:(\w+):\]", lambda m: GLOB_CLASSES.get(m[1], " -~"), pattern.replace("[^", "[!"))
    return "/".join(part if part == "**" else re.sub(r"\*+", "*", part) for part in pattern.split("/"))


def expand(rel: str, root: Path) -> list[str]:
    """Glob a repo-relative token, or return it unchanged when it is literal."""
    if not any(c in rel for c in "*?["):
        return [rel]
    try:
        return sorted(p.relative_to(root).as_posix() for p in root.glob(shell_glob(rel)))
    except (ValueError, OSError):
        return []
