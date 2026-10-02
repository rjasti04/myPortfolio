# Technical Specification: Tier-Driven Effort on a Pinned Opus 5.5

**Related Intent**: `.claude/intents/2026-10-02-tier-effort.md`
**Target Audience**: Owner / Work Sample

---

## Requirements & Acceptance Criteria

| ID | Requirement | Acceptance check |
| :--- | :--- | :--- |
| R1 | Three tier skills set the effort for their tier: `tier-trivial` `low`, `tier-small` `medium`, `tier-complex` `xhigh`. | Each `.claude/skills/tier-*/SKILL.md` carries that `effort`. `check_tier_skills` rejects a wrong value (`test_a_tier_skill_with_the_wrong_effort_is_rejected`). |
| R2 | No tier skill switches the model. | No tier skill has a `model` key. `check_tier_skills` rejects one (`test_a_tier_skill_that_switches_model_is_rejected`). |
| R3 | The main session is pinned to `claude-opus-5-5`, at a `medium` baseline effort for the turn that classifies. | `.claude/settings.json` has `"model": "claude-opus-5-5"` and `"effortLevel": "medium"`. `check_model_pin` rejects any other model, the `opus` alias included (`test_a_session_off_the_pinned_model_is_rejected`). |
| R4 | Every agent pins `claude-opus-5-5` and an explicit, valid `effort`: `high` for the verifier, security-reviewer and both implementers, `medium` for the frontend and backend reviewers. | Frontmatter of all six agents. `check_model_pin` rejects `sonnet`, `inherit`, a missing effort and an invalid one (`test_an_agent_off_the_pinned_model_is_rejected`, `test_an_agent_without_a_valid_effort_is_rejected`). |
| R5 | `AGENTS.md` §2 tells the orchestrator to invoke the tier's skill straight after classifying and again on each continuing turn, gives each tier's effort, says the model never changes and why, and that ultracode is the owner's opt-in. | §2's table has an Effort column naming each skill, and the bullet that follows covers the rest. `check_tier_skills` requires all three skill names in `AGENTS.md`. |
| R6 | A `UserPromptSubmit` hook reminds the orchestrator to re-invoke the tier skill of the latest `Task classification:` line, and adds nothing before the first classification. | `tests/tooling/test_tier_carry.py`: `test_a_complex_task_is_carried_into_the_next_turn`, `test_each_tier_names_its_own_skill`, `test_the_latest_classification_wins`, `test_markdown_around_the_line_still_parses`, `test_no_classification_adds_nothing`. |
| R7 | Only the orchestrator's own text counts, a blockquoted example or a Unicode case-fold is not a tier, and transcript text never reaches the context. | `test_only_the_orchestrators_own_text_counts` (user prompt, subagent sidechain, tool input), `test_a_quoted_example_is_not_a_classification`, `test_a_unicode_case_fold_is_not_a_tier`, `test_text_is_never_echoed_into_the_context`. |
| R8 | The hook cannot block or break a prompt: bad input, a missing transcript or a malformed line exits 0, and its scan stays linear. | `test_bad_input_exits_quietly`, `test_malformed_transcript_lines_are_skipped`, `test_a_long_run_of_blank_lines_stays_fast`. |
| R9 | The hook is registered under `UserPromptSubmit`, and the validator fails if it is not. | `.claude/settings.json`; `test_tier_carry_must_be_registered_under_user_prompt_submit`. |
| R10 | The tier skills are project skills, mirrored byte-identically into `.agents/skills/`. | `PROJECT_SKILLS` lists them; `check_mirror_drift` and `check_vendored_ecc` pass. |
| R11 | Docs rows and counts match the tree. | `docs/ECC.md` counts ten hooks. `docs/TESTING.md` lists `test_tier_carry.py`, with each tooling file's collected test count. `check_docs.py` and `check_csp_hashes.py` pass. |
| R12 | Nothing under `frontend/`, `server/` or `.claude/templates/` changes. | `git diff --stat` names none of them. |

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [ ] Frontend SPA - not touched.
  - [ ] Backend API - not touched.
  - [ ] Database Schema - not touched.
  - [ ] CI/CD & Deploy - not touched. CI already runs `check_agent_config.py` and the
    tooling tests.
  - [x] Agent configuration: `.claude/skills/tier-*`, `.agents/skills/tier-*`,
    `.claude/hooks/tier-carry.py`, `.claude/settings.json`, `.claude/agents/*.md`,
    `AGENTS.md`, `scripts/check_agent_config.py`.
- **Components**:
  - **Tier skills.** Frontmatter `name`, `description`, `effort` only. The body names the
    §2 workflow for its tier, re-invocation on continuing turns, and raising a tier.
    `tier-complex` adds that agents keep their own level and that ultracode is the
    owner's opt-in.
  - **`tier-carry.py`.** Reads `transcript_path`, json-parses only the lines that contain
    "task classification", and keeps the last tier found in a main-conversation
    assistant text block. It prints one `hookSpecificOutput.additionalContext` sentence
    naming the tier and its skill.
  - **Validator.** `PINNED_MODEL`, `TIER_EFFORT`, `VALID_EFFORTS`, `check_model_pin` and
    `check_tier_skills`, both called from `main`.

## 2. API Contract & Schemas
None. No route changes.

## 3. Database Schema & Migration Plan
None.

## 4. Frontend Implementation & DOM Contract
None.

## 5. Security & Rate Limiting Review
- [x] No secrets logged or returned. The hook reads the session's own transcript and
  prints a fixed sentence whose only variable is a tier from a closed set, so transcript
  content - including anything a fetched page or file put there - cannot reach the
  prompt through it (R7).
- [x] It cannot block a prompt: it never exits non-zero and never sets `decision`.
- [x] It writes nothing. Its registration is in the project `settings.json`, alongside
  the other hooks, and `check_vendored_ecc`'s authorship rule covers it.
- [ ] Rate limits, the CSP and inline scripts: not touched.

## 6. Verification & Test Plan

```bash
python3 scripts/check_agent_config.py
PYTHONPATH=. pytest            # includes tests/tooling
ruff check server tests
python3 scripts/check_csp_hashes.py
python3 scripts/check_docs.py
```

| R-ID | Proven by |
| :--- | :--- |
| R1, R2, R5, R9 | `check_tier_skills` and its tests in `tests/tooling/test_agent_config_check.py` |
| R3, R4 | `check_model_pin` and its tests in `tests/tooling/test_agent_config_check.py` |
| R6, R7, R8 | `tests/tooling/test_tier_carry.py` |
| R10 | `check_agent_config.py` (mirror and closed-set checks) |
| R11 | `check_docs.py`; the counts against `pytest tests/tooling --collect-only -q` |
| R12 | `git diff --stat` |

`test_repository_passes_its_own_validator` runs both new checks against the real tree.

## Delivery plan
1. Orchestrator: intent and this spec.
2. Orchestrator: the three tier skills and their mirrors (R1, R2, R10).
3. Orchestrator: `tier-carry.py` and its registration, the session pin (R3, R6-R9).
4. Orchestrator: agent frontmatter (R4) and `AGENTS.md` §2 (R5).
5. Orchestrator: validator and tests (R1-R4, R9), then the docs rows (R11).
6. `security-reviewer` on the hook and settings; `verifier` through `verify` until PASS.

All steps share `.claude/` and run in sequence, so there is no parallel delegation.
