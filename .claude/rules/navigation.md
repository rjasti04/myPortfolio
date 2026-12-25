---
trigger: glob
globs: "frontend/**, server/**, scripts/**, apps/quant/**"
description: "The files never to read end to end, and the grep recipe that replaces each one."
paths:
  # The root package-lock.json is deliberately absent: a path-scoped rule loads
  # when Claude reads a matching file, and `Read(./package-lock.json)` is in
  # permissions.deny, so that entry could never trigger. The deny rule is the
  # stronger guard and the "never read it" advice survives in the table below,
  # which the four globs here already reach.
  - frontend/**
  - server/**
  - scripts/**
  - apps/quant/**
---

# Navigating This Repo Without Burning Context

**Never read these files end-to-end.** Sizes are measured, not guessed: token
figures are `bytes ÷ 3.7` for code and markup, `bytes ÷ 4.0` for markdown
prose, rounded up to the next 500 — so they run slightly high rather than low.
`scripts/check_docs.py` recomputes this table in CI, so if you change one of
these files the number here has to move with it.

| File | Lines | ~Tokens | How to navigate instead |
| :--- | ---: | ---: | :--- |
| `frontend/styles.css` | 15,263 | ~131,500 | `grep -n '#region' frontend/styles.css` returns a 28-entry map with live line numbers (~500 tokens). Then `sed -n 'START,ENDp'`. |
| `package-lock.json` | 3,461 | ~32,500 | Never read. `package.json` lists every direct dep in 25 lines. |
| `frontend/index.html` | 2,843 | ~44,000 | `grep -n '<section id=' frontend/index.html` for the 8-section map. |
| `frontend/js/chat.js` | 2,929 | ~32,500 | One large `initChat()`; almost nothing is top-level. Map it with `grep -nE '^\s{2,6}(async )?function \w+' frontend/js/chat.js` (61 hits). |
| `frontend/js/auth-ui.js` | 2,141 | ~24,500 | Same shape — one `initAuthUI()`. Use `grep -nE '^\s{2,6}(async )?function \w+' frontend/js/auth-ui.js` (21 hits). |
| `apps/quant/package-lock.json` | 6,699 | ~63,000 | Never read. `apps/quant/package.json` lists every direct dep. |
| `apps/quant/src/pages/DeploymentWorkspacePage.tsx` | 1,588 | ~16,500 | The page is its last component. `grep -nE '^(export )?function \w+' apps/quant/src/pages/DeploymentWorkspacePage.tsx` (6 hits), then `sed -n`. |
| `apps/quant/src/pages/ValidationPage.tsx` | 977 | ~12,000 | Same shape: `grep -nE '^(export )?function \w+' apps/quant/src/pages/ValidationPage.tsx` (7 hits). |
| `apps/quant/src/pages/RiskPage.tsx` | 1,099 | ~11,500 | One component per panel: `grep -nE '^(export )?function \w+' apps/quant/src/pages/RiskPage.tsx` (5 hits). |
| `apps/quant/src/components/charts/QuantCharts.tsx` | 1,115 | ~10,500 | One component per chart: `grep -nE '^(export )?function \w+' apps/quant/src/components/charts/QuantCharts.tsx` (9 hits). |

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
