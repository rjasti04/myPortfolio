"""The lexer the Bash guards share reads a command line as bash does.

`.claude/hooks/_bash_targets.py` splits every command into words for
protect-bash-writes.py, readonly-bash.py, protect-lockfiles.py and the lint hook. It
was built on `shlex`, which knows neither comments nor heredocs: two comments that say
"it's" quoted the commands between them, and no guard saw those (2026-11-12 R31,
security review of phase 4). So bash itself is the reference here. It runs made-up
names with an empty PATH, and a handler records the words each one got.
"""
from __future__ import annotations

import importlib.util
import random
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
BASH = shutil.which("bash")
# A file for each command, named by its process. The two sides of a pipe run at once, and
# printf writes a word that holds a line break in pieces: in one file they mix.
HANDLER = "command_not_found_handle() { builtin printf '%s\\0' \"$@\" >> \"log/$BASHPID\"; }\n"


def load():
    spec = importlib.util.spec_from_file_location("bash_targets", ROOT / ".claude/hooks/_bash_targets.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


lexer = load()


def bash_is_current() -> bool:
    if not BASH:
        return False
    out = subprocess.run([BASH, "-c", "echo ${BASH_VERSINFO[0]}"], capture_output=True, text=True).stdout
    return out.strip().isdigit() and int(out) >= 5


needs_bash = pytest.mark.skipif(not bash_is_current(), reason="needs bash 5")


def ran(text: str, where: Path) -> list[list[str]]:
    """The commands bash runs, each as the words it got."""
    log = where / "log"
    shutil.rmtree(log, ignore_errors=True)
    log.mkdir()
    subprocess.run([BASH, "--noprofile", "--norc", "-c", HANDLER + text], cwd=where, capture_output=True,
                   stdin=subprocess.DEVNULL, env={"PATH": "/nonexistent"}, timeout=20)
    return [record.read_bytes().decode("utf-8", "replace").split("\0")[:-1] for record in sorted(log.iterdir())]


def seen(text: str) -> list[list[str]]:
    """The commands as the lexer has them, redirections dropped."""
    out = []
    for segment in lexer.segments(lexer.lex(text)):
        words: list[str] = []
        skip = False
        for word in segment:
            if skip or re.fullmatch(r"[0-9]*(?:&>>?|>>?|>\||>&|<<?<?|<>|<&)", word):
                if not skip and words and words[-1].isdigit():
                    words.pop()  # `2>`
                skip = not skip
            else:
                words.append(word)
        out.append([lexer.unquoted(word) for word in words])
    return out


def hidden(commands: list[list[str]], found: list[list[str]]) -> list[list[str]]:
    """The commands bash ran that the lexer has nowhere. It may have keywords and
    assignments in front."""
    def is_in(command: list[str], segment: list[str]) -> bool:
        before = len(segment) - len(command)
        return before >= 0 and segment[before:] == command and all(
            word in ("!", "{", "}") or lexer.ASSIGNMENT.fullmatch(word) for word in segment[:before])
    return [c for c in commands if c and not any(is_in(c, segment) for segment in found)]


# Each hid the command after it, `zz`, or one of its options, from the guards.
HIDDEN = [
    ("apostrophes in two comments", "# it's\nzz\n# it's"),
    ("a comment after a command", "aa # it's\nzz # it's"),
    ("a comment that ends in a backslash", "aa # b \\\nzz"),
    ("an escaped backslash at a line end", "aa b\\\\\nzz"),
    ("a heredoc inside quotes", "aa '<<X'\nzz"),
    ("a here-string", "aa <<< word\nzz"),
    ("a closing word that is no identifier", "aa <<END-X\nb\nEND-X\nzz\nEND"),
    ("a closing word a line break splits", "aa <<EF\nE\\\nF\nzz\nEF"),
    ("a line joined to the closing word", "aa <<E\nb\\\nE\n'\nE\nzz #'"),
    ("tabs before the closing word", "aa <<-E\n\tb\n\tE\nzz\nE"),
    ("an ANSI-C quote", "aa $'\\'' ; zz #'"),
    ("quoted operators", "aa ';' '#' '>' zz"),
    ("a shift", "((1<<y))\nzz\ny"),
    ("a shift in an expansion", "aa $((1<<y))\nzz\ny"),
    ("an operator a line break splits", "aa <\\\n<E\n'\nE\nzz #'"),
    ("an option spelled in hex", "zz $'\\x2di'"),
    ("an option spelled in braced hex", "zz $'\\x{2d}i'"),
    ("CRLF line ends", "aa\r\nzz\r\n"),
]


@needs_bash
@pytest.mark.parametrize("text", [c[1] for c in HIDDEN], ids=[c[0] for c in HIDDEN])
def test_what_bash_runs_is_seen(text: str, tmp_path: Path) -> None:
    commands = [[word.rstrip("\r") for word in command] for command in ran(text, tmp_path)]
    assert any("zz" in command for command in commands), "the case itself is wrong"
    try:
        found = seen(text)
    except ValueError:  # refused by the read-only guard, split at every blank by the other
        assert "zz" in lexer.tokenize(text)
    else:
        assert hidden(commands, found) == []


@needs_bash
def test_random_command_lines_hide_nothing(tmp_path: Path) -> None:
    """No expansions here, so the words have to match exactly."""
    pieces = ["aa", "bb", "cc", "-i", "x=1", "b#c", "#d", "E", "'", '"', "\\", "\n", " ", ";", "&&", "|", "(", ")", "$'",
              '$"', "<<E", "<<'E'", "<<-E", "\nE\n", "\n\tE\n", "<<<", "\\\n", "\\'", '\\"', "#", "\t", "''", '""', "> ", ">>",
              " 2>&1 ", "((1<<E", "))", "b\\\nE\n", "E\\\n\n", "<\\\n"]
    rng = random.Random(20261222)
    compared = 0
    for _ in range(600):
        text = "".join(rng.choice(pieces) + rng.choice(["", " "]) for _ in range(rng.randint(3, 14)))
        commands = ran(text, tmp_path)
        if not commands:
            continue  # a syntax error
        try:
            found = seen(text)
        except ValueError:
            continue
        compared += 1
        assert hidden(commands, found) == [], repr(text)
    assert compared > 100


@pytest.mark.parametrize("text,words", [
    ("a 'b c' \"d e\" f\\ g", ["a", "b c", "d e", "f g"]),
    ("a \"$(b 'c d')\"", ["a", "$(b 'c d')", "\n", "b", "c d"]),
    ("a `b \\`c\\``", ["a", "`b \\`c\\``", "\n", "b", "`c`", "\n", "c"]),
    ("a ${b:-\"c d\"} e", ["a", "${b:-\"c d\"}", "e"]),
    ("a>b 2>&1", ["a", ">", "b", "2", ">&", "1"]),
])
def test_words_and_substitutions(text: str, words: list[str]) -> None:
    assert lexer.tokenize(text) == words


def test_quoting_is_kept_apart_from_what_the_shell_expands() -> None:
    def expands(text: str) -> bool:
        return bool(lexer.EXPANDS.search(lexer.lex(text)[0]))

    assert [t for t in ("'$x'", "\\$x", "'{a,b}'", "a$", "$'$x'") if expands(t)] == []
    assert [t for t in ("$x", '"$x"', "${x}", '"$@"', "{a,b}", "{1..3}", "$1") if not expands(t)] == []
    # One word, or several.
    assert not lexer.SPLITS.search(lexer.lex('"$x"')[0])
    assert lexer.SPLITS.search(lexer.lex('"$@"')[0]) and lexer.SPLITS.search(lexer.lex('"${x[@]}"')[0])


@pytest.mark.parametrize("text", ["a 'b", 'a "b', "a $(b", "a `b", "a ${b", "a $(case b in c) d;; esac)",
                                  "a \ue024b", "a $'\\UFFFFFFFF'", "a " + "$(" * 5000])
def test_a_command_that_cannot_be_followed_is_split_everywhere(text: str) -> None:
    with pytest.raises(ValueError):
        lexer.lex(text)
    assert lexer.tokenize(text + "; sed -i x")[-4:] == [";", "sed", "-i", "x"]


def test_only_heredocs_are_stripped() -> None:
    text = "cat <<'E' > f # it's\nbody\nE\nls 'a'"
    assert lexer.strip_heredocs(text).split() == ["cat", ">", "f", "#", "it's", "ls", "'a'"]
    assert lexer.without(text, "heredoc", "comment", "single-quoted").split() == ["cat", ">", "f", "ls"]
