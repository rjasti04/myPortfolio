"""Credential shapes no tracked file should carry, shared by every guard.

Read by `protect-secrets.py` (Claude Code, Write/Edit/NotebookEdit), by
`_shell_rules.py` for both tools' shell guards, and by
`.agents/hooks/pre_tool_guard.py` (Antigravity, file edits), for the reason
`spa-egress.json` is shared: a list kept in three places is three lists within a
month.

Every pattern is anchored on a vendor's own prefix or shape, or on the name of a
variable this project reads a key from, so there is nothing to tune: no entropy
threshold and no "looks like a password" heuristic. That is deliberately narrower
than a scanner. The gitleaks job in `.github/workflows/ci.yml` is the wide
net; this is the tripwire that stops the obvious paste before it is written at all.

Stdlib only, and imported by scripts that run outside any virtualenv.
"""

from __future__ import annotations

import fnmatch
import re

# (rule name, pattern). A lookbehind keeps each one from matching inside a longer
# run of the same alphabet, which is how a base64 blob or a hash would otherwise
# trip the short prefixes.
PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("AWS access key id",
     re.compile(r"(?<![A-Z0-9])(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Z0-9])")),
    ("private key block",
     re.compile(r"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----")),
    ("GitHub token",
     re.compile(r"(?<![A-Za-z0-9_])(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})")),
    ("Slack token",
     re.compile(r"(?<![A-Za-z0-9])xox[abprs]-[A-Za-z0-9-]{10,}")),
    ("Anthropic API key",
     re.compile(r"(?<![A-Za-z0-9])sk-ant-[A-Za-z0-9_-]{20,}")),
    ("Bedrock API key",
     re.compile(r"(?<![A-Za-z0-9+/])ABSK[A-Za-z0-9+/=]{20,}")),
    # Quant's paper-trading key id (ADR-035). Live ids start AK and would overlap
    # the AWS rule above; live trading is out of scope, so they are not matched.
    ("Alpaca API key id",
     re.compile(r"(?<![A-Za-z0-9])PK[A-Z0-9]{18}(?![A-Za-z0-9])")),
    # Hunter's JSearch key (ADR-034): RapidAPI keys carry `msh` and `jsn` at
    # fixed points in a lower-case hex run.
    ("RapidAPI key",
     re.compile(r"(?<![A-Za-z0-9])[0-9a-f]{8,12}msh[0-9a-f]{12,18}p1[0-9a-f]{4,14}"
                r"jsn[0-9a-f]{8,14}(?![A-Za-z0-9])")),
    # The worker keys with no vendor prefix (a Nasdaq Data Link key, an Alpaca
    # secret), caught by the name they are held under: the environment variable,
    # the config field (`alpaca_secret_key`) or Alpaca's header, in any case. The
    # name may be followed by a closing quote or `]` (`os.environ["…"] = …`), a
    # type annotation (`: str = …`) or a comma and a quote (`setenv("…", "…")`),
    # all on one line: a list of names (`"QUANT_ALPACA_KEY_ID",` then the next
    # line) is not an assignment. The value has to mix letters and digits, so
    # `<key>`, `changeme`, `field(...)` and `SecretStr(...)` pass.
    ("worker API key assignment",
     re.compile(r"(?i:NASDAQ_(?:DATA_LINK_)?API_KEY|(?:QUANT_)?ALPACA_(?:KEY_ID|SECRET_KEY)"
                r"|HUNTER_JOB_SEARCH_API_KEY|APCA-API-(?:KEY-ID|SECRET-KEY))"
                r"[\"'\]]*[ \t]*(?::[ \t]*[A-Za-z_][\w.\[\]]*[ \t]*=[ \t]*[\"']?"
                r"|[:=][ \t]*[\"']?|,[ \t]*[\"'])"
                r"(?=[A-Za-z0-9/+_-]*[0-9])(?=[A-Za-z0-9/+_-]*[A-Za-z])[A-Za-z0-9/+_-]{16,}")),
]

# Test suites carry deliberate fakes: the log redactor's cases, the Hunter key
# vault's fixtures. fnmatch's `*` crosses `/`, so each entry covers its subtree.
#
# A path is the only exemption. An inline marker such as gitleaks' own
# `gitleaks:allow` comment was honoured here at first and the refusal named it,
# which taught an agent holding a value it believed fake to append the comment and
# pass this guard and the CI scan in one step. A deliberate fake outside the test
# directories is a person's decision, recorded where a reviewer sees it: a
# fingerprint in `.gitleaksignore`, or a path in `.gitleaks.toml`.
EXEMPT_PATHS = ["tests/*", "frontend/tests/*", "scripts/tests/*"]


def is_exempt_path(rel: str) -> bool:
    """Is this repo-relative POSIX path somewhere fakes are expected?"""
    return any(fnmatch.fnmatch(rel, pattern) for pattern in EXEMPT_PATHS)


def mask(value: str) -> str:
    """Enough of a match to recognise it by, and no more."""
    return value[:4] + "…"


def scan(text: str) -> list[tuple[str, int, str]]:
    """Every (rule, 1-based line number, masked match) in `text`.

    The matched value is never returned: a guard's message goes back into the
    transcript, and repeating the credential there would be a second disclosure.
    """
    hits: list[tuple[str, int, str]] = []
    for number, line in enumerate(text.splitlines(), 1):
        for rule, pattern in PATTERNS:
            match = pattern.search(line)
            if match:
                hits.append((rule, number, mask(match.group(0))))
    return hits
