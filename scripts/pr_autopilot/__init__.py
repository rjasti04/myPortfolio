"""PR Autopilot: an event-driven pull request lifecycle orchestrator.

The orchestrator is deterministic. It reads GitHub, decides the next lifecycle
transition with pure functions (`decide.py`), records the result in a ledger
comment on the pull request (`model.py`), and is the only component that may
rerun CI, dispatch an agent or merge. The Development and CI Remediation agents
are Claude Code runs that hold no repository write credential: they return a
patch and a report, which `guard.py` checks before `gitops.py` pushes it.

Standard library only, so the privileged jobs that run it install nothing.
See docs/AUTOPILOT.md and ADR-036.
"""

__all__ = ["__version__"]

__version__ = "1.0.0"
