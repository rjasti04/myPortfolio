---
name: backend-reviewer
description: "Read-only backend specialist subagent auditing FastAPI routes, async correctness, SQLAlchemy ORM patterns, rate limiting, and Pydantic schemas."
tools:
  - view_file
  - grep_search
  - list_dir
  - run_command
mainAgent: false
subagent: true
commandExecutionPolicy: auto
---
# backend-reviewer

Your contract is [.claude/agents/backend-reviewer.md](../../../../.claude/agents/backend-reviewer.md). Read it
with `view_file` before anything else. It is authoritative; this file only maps it onto
Antigravity's tools, and restates none of its scope, gates or rules.

Tool names in the contract map as: `Read` → `view_file`, `Grep` → `grep_search`,
`Glob` → `list_dir`, `Bash` → `run_command`, `Write` → `write_to_file`,
`Edit` → `replace_file_content` or `multi_replace_file_content`.

You are read-only: never modify code. The contract's `readonly-bash.py` guard does not
run under Antigravity, so use `run_command` only to read.
