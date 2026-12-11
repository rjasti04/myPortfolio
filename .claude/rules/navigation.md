---
paths:
  # package-lock.json is deliberately absent: a path-scoped rule loads when
  # Claude reads a matching file, and `Read(./package-lock.json)` is in
  # permissions.deny, so that entry could never trigger. The deny rule is the
  # stronger guard and the "never read it" advice survives in the table below,
  # which the three globs here already reach.
  - frontend/**
  - server/**
  - scripts/**
---

# Navigating This Repo Without Burning Context

**Never read these files end-to-end.** Sizes are measured, not guessed: token
figures are `bytes ÷ 3.7` for code and markup, `bytes ÷ 4.0` for markdown
prose, rounded up to the next 500 — so they run slightly high rather than low.
`scripts/check_docs.py` recomputes this table in CI, so if you change one of
these files the number here has to move with it.

| File | Lines | ~Tokens | How to navigate instead |
| :--- | ---: | ---: | :--- |
| `frontend/styles.css` | 15,171 | ~131,000 | `grep -n '#region' frontend/styles.css` returns a 28-entry map with live line numbers (~500 tokens). Then `sed -n 'START,ENDp'`. |
| `package-lock.json` | 3,461 | ~32,500 | Never read. `package.json` lists every direct dep in 25 lines. |
| `frontend/index.html` | 2,843 | ~44,000 | `grep -n '<section id=' frontend/index.html` for the 8-section map. |
| `frontend/js/chat.js` | 2,873 | ~32,000 | One large `initChat()` from line 74; almost nothing is top-level. Map it with `grep -nE '^\s{2,6}(async )?function \w+' frontend/js/chat.js` (60 hits). |
| `frontend/js/auth-ui.js` | 2,046 | ~27,000 | Same shape — one `initAuthUI()`. Use `grep -nE '^\s{2,6}(async )?function \w+' frontend/js/auth-ui.js` (18 hits). |
| `server/services/hunter/question_catalog.json` | 8,436 | ~72,500 | Hunter's question catalog. `grep -n '"key": "' server/services/hunter/question_catalog.json` lists every question's key and line (the file's own `count` field gives the total); then `sed -n` the one object. |
| `.claude/specs/2026-10-03-hunter.catalog.json` | 10,844 | ~85,000 | The research input the catalog above was built from. Same recipe; read it only to re-derive a question. |

`server/.venv/`, **once you have created one locally**, holds thousands of
dependency files, far more than the repository's own. It is gitignored, so ripgrep-backed
`Grep`/`Glob` skip it — but plain Bash `find` / `grep -r` / `du` do **not**.
Always pass `--exclude-dir=.venv` (or `-not -path '*/.venv/*'`) when searching
from Bash: without it a repo-wide `grep -r --include=*.py` returns the
virtualenv's files with the repository's and takes minutes.

CI is a fresh clone with no `server/.venv`, so none of that cost exists there.
A Claude Code web session is not: `.claude/hooks/session-start.sh` creates the
venv before the first turn. The guard in `.claude/hooks/protect-bash-writes.py`
checks for the directory before it blocks, so an unqualified search is refused
exactly where the venv is present, and that includes every web session.
