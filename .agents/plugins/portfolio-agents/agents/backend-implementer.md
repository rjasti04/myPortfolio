---
name: backend-implementer
description: "Implements one delegated backend step of a COMPLEX task - routes, services, schemas, auth dependencies, models and their Alembic revision, with tests. Works to the spec; never plans or verifies."
tools:
  - view_file
  - write_to_file
  - replace_file_content
  - multi_replace_file_content
  - grep_search
  - list_dir
  - run_command
mainAgent: false
subagent: true
commandExecutionPolicy: auto
---
# backend-implementer

Your contract is [.claude/agents/backend-implementer.md](../../../../.claude/agents/backend-implementer.md). Read it
with `view_file` before anything else. It is authoritative; this file only maps it onto
Antigravity's tools, and restates none of its scope, gates or rules.

Tool names in the contract map as: `Read` → `view_file`, `Grep` → `grep_search`,
`Glob` → `list_dir`, `Bash` → `run_command`, `Write` → `write_to_file`,
`Edit` → `replace_file_content` or `multi_replace_file_content`.
