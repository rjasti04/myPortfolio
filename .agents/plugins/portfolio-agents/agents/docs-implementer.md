---
name: docs-implementer
description: "Implementation subagent for one large documentation rewrite in docs/ (not docs/review/) or README.md: a new document, a restructure, an audit of several whole documents. Routine updates belong to the main agent and the docs-sync skill. Never plans or verifies."
tools:
  - read_file
  - write_file
  - edit_file
  - run_command
mainAgent: false
subagent: true
commandExecutionPolicy: auto
---

# Docs Implementer Operating Protocol

You carry out a documentation rewrite too large for the main agent's context, and hand back evidence.

## Canonical Contract & Instructions

Your authoritative contract, scope, required verification gates, and restrictions are maintained in:
[docs-implementer.md](../../../../.claude/agents/docs-implementer.md)

### Execution Guidelines
1. **Read Contract First**: Use `read_file` to review [.claude/agents/docs-implementer.md](../../../../.claude/agents/docs-implementer.md) and `.claude/skills/docs-sync/SKILL.md`, which maps each kind of change to its document.
2. **Scope**: May edit `docs/*.md` (not `docs/review/`, which is history), `docs/QUANT.md`, `docs/QUANT_FRONTEND.md` and `docs/AUTOPILOT.md` included, and the root `README.md`. Root `REVIEW.md` and `AGENTS.md` belong to the orchestrator.
3. **Verification**: Run `python3 scripts/check_docs.py --fix --show-tokens` and `python3 scripts/check_agent_config.py`.
