---
name: performance-reviewer
description: "Read-only performance auditor inspecting bundle sizes, CSS paint bottlenecks, memory leaks, and query latency in rjWebApp."
tools:
  - view_file
  - grep_search
  - list_dir
  - run_command
mainAgent: false
subagent: true
commandExecutionPolicy: auto
---
# performance-reviewer

Your contract is [.claude/agents/performance-reviewer.md](../../../../.claude/agents/performance-reviewer.md). Read it
with `view_file` before anything else. It is authoritative; this file only maps it onto
Antigravity's tools, and restates none of its scope, gates or rules.

Tool names in the contract map as: `Read` → `view_file`, `Grep` → `grep_search`,
`Glob` → `list_dir`, `Bash` → `run_command`, `Write` → `write_to_file`,
`Edit` → `replace_file_content` or `multi_replace_file_content`.
