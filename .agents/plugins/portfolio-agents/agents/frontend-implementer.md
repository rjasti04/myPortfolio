---
name: frontend-implementer
description: "Implements one delegated frontend step of a COMPLEX task - vanilla ES modules, markup, CSS tokens and their tests, under ADR-001 and ADR-016. Works to the spec; never plans/verifies."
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
# frontend-implementer

Your contract is [.claude/agents/frontend-implementer.md](../../../../.claude/agents/frontend-implementer.md). Read it
with `view_file` before anything else. It is authoritative; this file only maps it onto
Antigravity's tools, and restates none of its scope, gates or rules.

Tool names in the contract map as: `Read` → `view_file`, `Grep` → `grep_search`,
`Glob` → `list_dir`, `Bash` → `run_command`, `Write` → `write_to_file`,
`Edit` → `replace_file_content` or `multi_replace_file_content`.
