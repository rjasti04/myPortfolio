# Technical Specification: Hunter Tailoring Follow-ups

**Related Intent**: `.claude/intents/2026-10-27-hunter-tailoring-followups.md`
**Target Audience**: Owner
Status: Draft

---

## Requirements & Acceptance Criteria

### Rendering (`server/services/hunter/render.py`)

- **R1 - The font is vendored and pinned.**
  - `server/services/hunter/fonts/` holds `DejaVuSans.ttf`, `DejaVuSans-Bold.ttf` and `LICENSE`, all from the DejaVu 2.37 release.
  - Check: `tests/backend/unit/test_hunter_render.py` asserts each TTF's sha256 equals the value pinned in the Delivery plan, step 1.

- **R2 - The PDF renders Unicode.**
  - `render_pdf` registers the two TTFs as family `DejaVu` (regular and bold) and uses it for all text.
  - `_clean_text` no longer encodes to Latin-1.
  - A character the font lacks must not raise.
  - If a font file is missing, rendering raises `RuntimeError` with a message naming the path.
  - Checks:
    - A resume with contact name `Zoë Łukasz Ωmega` and a bullet `Cut p99 → 40 ms (≥ 2× faster)` renders, and `extract_text` returns both strings exactly, with no `?`.
    - A bullet containing `数据` renders without raising.

- **R3 - Text extraction reads the embedded font.**
  - For PDFs, `extract_text` maps glyph codes through each font's ToUnicode CMap (`beginbfchar` and `beginbfrange`), using only the standard library and `zlib`.
  - It still returns one entry per text-showing operation, in reading order. DOCX extraction is unchanged.
  - Check: the existing extract_text assertions still pass: `test_hunter_render.py`, `test_hunter_modes.py:149` and `test_hunter_documents.py:772`.

- **R4 - Skills come right after the Summary.**
  - Both `render_pdf` and `render_docx` emit: contact block, Summary (if any), Skills (if any), Experience, Projects, Education, Certifications.
  - Translated headings (the `headings` map) still apply.
  - Check: a unit test runs `extract_text` over both formats and asserts the Skills heading comes after the Summary text and before the Experience heading. With no summary, Skills follows the contact block.

- **R5 - Honest, minimal metadata.**
  - `render.py` has no `random` import, no `_human_timestamps`, and no "evade" or "bot" wording in its docstrings.
  - PDF:
    - the title is `"<name> - Resume"` (or `"Resume"`), and the author is the name (or empty);
    - no `set_creator` call, so fpdf2's own producer stays;
    - the creation date is the time of rendering.
  - DOCX core properties:
    - `author` and `last_modified_by` are the name (or empty);
    - `title` is the same as the PDF's;
    - `created` and `modified` are the render time;
    - `revision` is 1.
  - Checks, as unit tests:
    - `b"Microsoft"` is not in the PDF bytes;
    - the DOCX `core_properties` match the values above, with `created == modified` within 300 seconds of now;
    - `"Microsoft"` is not in `author`, `last_modified_by` or `title`.

### Tailoring (`server/services/hunter/tailor.py`)

- **R6 - The headline cannot claim more seniority.**
  - `headline_for(master, proposed) -> Optional[str]`. With `own` as the title of the master role with the latest end year (ties broken by master order):
    - when `fit.seniority_of(proposed)` is not None and its `fit.SENIORITY_LEVELS` value is greater than `own`'s, it returns `own`;
    - `own` counts as `mid` (2) when it has no seniority word;
    - otherwise it returns `proposed`;
    - with no experience, it returns `proposed`.
  - `run_agentic_tailoring` passes its `target_title` through it.
  - Checks, as unit tests. With the latest role "Senior Engineer":
    - "Staff Platform Engineer" gives "Senior Engineer";
    - "Senior Platform Engineer" is kept;
    - "Platform Engineer" is kept.

    With the latest role "Software Engineer":
    - "Senior Engineer" gives "Software Engineer".

    And the pipeline outcome's `target_title` is the fallback when the blueprint over-claims.

- **R7 - Dual acronym forms in Skills.**
  - In `_ranked_skills`, when the JD names a skill only by its `TECH_ALIASES` alias (either direction) and not by the skill's own form, the skill is printed as `"<long> (<short>)"`:
    - the longer of the two strings is the long form;
    - the JD-side form takes the JD's own spelling and case.
  - Ranking is unchanged.
  - An inventory skill whose own form or alias is already present is not added again.
  - Checks, as unit tests:
    - skills `["k8s"]` with JD "Kubernetes" gives `"Kubernetes (k8s)"`;
    - `["AWS"]` with JD "Amazon Web Services" gives `"Amazon Web Services (AWS)"`;
    - a JD naming "k8s" leaves `"k8s"` unchanged, and so does a JD naming both;
    - master `["k8s"]` plus inventory `["Kubernetes"]` yields one entry.

- **R8 - Acronyms reach the synthesis prompt.**
  - When the decomposition's `acronyms` is a non-empty dict, the synthesis prompt carries `ACRONYMS` followed by the JSON of up to 20 `str→str` pairs.
  - `_COMMON_RULES` says to write the job's form at first mention, with the other form in parentheses, and only for terms the cited bullets support.
  - Check: a unit test asserts `ACRONYMS` and a pair appear in the synthesis prompt when the decomposition supplies them, and are absent when it does not.

### API (`server/services/hunter/applications.py`)

- **R9 - Every tailoring call is metered.**
  - `_model_tailoring`'s call function sums `input_tokens` and `output_tokens` over every `converse_json` result of the run, and reports the last `model_id`.
  - Check: an integration test in `test_hunter_ai_key_routing.py` tailors at L2 on an active user key. It asserts the key row's `input_tokens` and `output_tokens` deltas equal 1000 × n and 500 × n, where n is the number of tailoring `converse_json` calls the run made.

- **R10 - The package exposes coverage.**
  - The `PackageOut.verification` projection includes `"coverage"`; it is None when the document has none.
  - Check: an integration test reads the application detail after an L2 tailor. It asserts `package.verification.coverage` has the six keys `supported`, `covered`, `in_bullets`, `missing`, `score` and `bullet_score`.

### Frontend (`frontend/js/hunter/hunter-review.js`, `frontend/hunter.css`)

- **R11 - The review card shows coverage.**
  - When `pkg.verification.coverage` exists and `supported` is non-empty, a `section.hunter-coverage` is rendered directly after the diff bar in "Resume changes". It contains:
    - a heading "Job match";
    - the line `Covers N of M job requirements you have (P%)`, where N is `covered.length`, M is `supported.length` and P is `round(score × 100)`;
    - when `missing` is non-empty, a `ul.hunter-coverage-missing` with `aria-label="Requirements not in this resume"` and one `li` per term, set with `textContent`, plus the hint "Add any you truly have to your skills inventory, then re-tailor.";
    - when nothing is missing, the line reads `Covers all M job requirements you have`.
  - It is not rendered when coverage is absent or `supported` is empty.
  - Styles use existing tokens in `hunter.css` only.
  - Checks, in `frontend/tests/hunter-review.test.js`:
    - the line and the list render;
    - the all-covered wording;
    - absent coverage renders nothing;
    - a missing term `<img src=x onerror=alert(1)>` produces no `img` element and appears as literal text.

- *Readings fixed during implementation (R11):*
  - When `score` is not a finite number, P falls back to `covered.length / supported.length`.
  - The wording keys on `missing`, which the backend always builds as `supported − covered`.
  - `in_bullets` and `bullet_score` are not displayed.

- *Readings fixed during implementation (backend):*
  - **R6, headlines:**
    - `headline_for` also applies to a headline that only the synthesis draft supplied. It is applied in the pipeline's `review()`, and `assemble` itself is unchanged.
    - A blank latest title yields no headline.
  - **R7:** a master that already lists both spellings keeps both, with no dual form.
  - **R9:** a run with no Bedrock result keeps the old 1000/500 fallback.
  - **Rendering off the event loop:** font parsing makes `render_pdf` about 30 ms of CPU, so every render call site uses `asyncio.to_thread`, as `translate.py` already did (`.claude/rules/python-async.md` §4):
    - `applications.py`;
    - `documents.update_target_title`;
    - `hunter_routes.download_document`.

- *Security review fixes (2026-10-27; no Critical or High findings):*
  - **Fence markers:** `tailor._MARKERS` strips whole runs of `[<>]{3,}`, so stripping cannot rebuild a fence marker (`>><<<>`).
  - **Headline rank:** `headline_for` ranks a title by its highest seniority word. Executive words (`vice`, `fellow`, `distinguished`, `chief`, `cto`, `ceo`) are ranked for this check only, so `fit.score` is unchanged.
  - **Extractor bounds:** `render._pdf_objects` drops a stream that inflates past `MAX_STREAM_BYTES` (8 MiB). `_parse_cmap` skips ranges of `MAX_CMAP_CODES` (65,536) or more and stops once it holds that many codes.
  - **Not fixed (outside this diff, reported to the owner):**
    - the pre-existing unbounded `zlib.decompress` in `documents.extract_pdf_text`;
    - partial-run token under-recording when a call fails mid-run.

### Docs and gates

- **R12 - Docs.**
  - `docs/BACKEND.md`: the render and tailor rows (font, section order, metadata, headline, acronym forms, metering).
  - `docs/API.md`: the application detail's `package.verification.coverage`.
  - `docs/JAVASCRIPT.md`: the `hunter-review.js` section on the Job match block.
  - `README.md` only if it lists the `server/services/hunter/` layout.
  - Check: `python3 scripts/check_docs.py` passes.

- **R13 - Gates and review.**
  - `ruff check server tests`, `PYTHONPATH=. pytest -n auto --dist worksteal --cov=server --cov-fail-under=55`, `npm run lint`, `npm test` and `python3 scripts/check_csp_hashes.py` all pass.
  - `security-reviewer` reports no open Critical or High finding.

### Round 2: the verifier's and security reviewer's leftovers (the owner said "fix all 5 left overs")

- **R14 - Acronym pairs point the job's way.**
  - `_acronym_pairs(acronyms, jd_text)` orients each decomposition pair, which arrives as `acronym → full phrase`:
    - when the JD names the full phrase as a whole word and not the acronym, the pair becomes `full → acronym`;
    - otherwise it stays `acronym → full`.
  - The prompt label "the job's form -> the other form" is then always true.
  - Check: a unit test in `test_hunter_tailor.py`. The pair `{"K8s": "Kubernetes"}` with JD "Kubernetes" gives `{"Kubernetes": "K8s"}`, and with JD "K8s" gives `{"K8s": "Kubernetes"}`.

- **R15 - The docs do not overstate the font.**
  - The render row of `docs/BACKEND.md` says Latin, Greek, Cyrillic and symbols render, and that a glyph DejaVu lacks (CJK) is drawn blank.
  - Check: `grep -n "any Unicode" docs/BACKEND.md` returns nothing.

- **R16 - Upload text extraction is bounded.**
  - `documents.extract_pdf_text` inflates each Flate stream with `zlib.decompressobj().decompress(data, MAX_STREAM_BYTES)` (8 MiB) and drops a stream that leaves an unconsumed tail. It reuses `render.MAX_STREAM_BYTES`, or an equal constant.
  - Check: a unit test feeds `extract_pdf_text` a PDF whose stream inflates past the cap. It returns without that stream's text and does not raise.

- **R17 - A failed run still meters the calls it made.**
  - When `run_agentic_tailoring` raises partway, `_model_tailoring` attaches the summed tokens of the calls that did return to the exception as `exc.metered = (input_tokens, output_tokens)`.
  - In `budget.run_metered`:
    - **System key:** the failure settles `metered` plus the existing one-call estimate. The estimate covers the failed call, which Bedrock may have billed.
    - **User key:** `record_use` gets the partial sum before `record_error` records the failure, so the error stays on the row.
  - The happy path is unchanged.
  - Check: an integration test in `test_hunter_ai_key_routing.py`, user key. The fixture fails from the 3rd call onwards, so tailoring answers with the key's error code. The key row's `input_tokens` grew by 1000 × 2, and its `last_error` is the code.
  - Check: a unit or integration test proves the System-key branch settles more than the estimate when `metered` is set.

  - *Reading (round 2):*
    - **User key, other failures:** a failure that is not `BedrockKeyError` (any other `Exception`) also calls `record_use` with the partial sum, and records no key error. `BaseException` (cancellation) is re-raised untouched.
    - **Upload extraction:** `documents.py` keeps its own `MAX_STREAM_BYTES`, equal to render's, because of the render → documents import.

- **R18 - Hunter's bundle budget is reset by the file's own rule.**
  - `scripts/build.mjs` gets `HUNTER_BUDGETS_KIB = { js: 302, css: 58 }` and a dated comment:
    - measured 297.1 JS / 53.5 CSS;
    - the rule: round up to the next 2 KiB, then add 4 KiB;
    - reason: the Job match block (R11).
  - Any doc that states the old 300/54 figures is updated.
  - The SPA budget is untouched.
  - Check: `npm test` passes, including `holds Hunter to its own budget line`, and a grep for the old figures in docs returns nothing stale.

### Round 3: the verifier's two findings (the owner said "fix the two")

- **R19 - Upload extraction is bounded across the whole file and runs off the event loop.**
  - In `documents.extract_pdf_text`:
    - all Flate streams share one `MAX_TOTAL_INFLATED_BYTES` (8 MiB) allowance. A stream that would exceed what is left is dropped, and extraction stops once the allowance is spent;
    - kept text is capped at `MAX_TEXT_CHARS` (200,000).
  - The upload path (`docx_text` / `extract_pdf_text`) and the parse fallback in `ensure_parsed` call these through `asyncio.to_thread`.
  - Behaviour is otherwise unchanged: an empty DOCX still stores `""`.
  - Check: `tests/backend/unit/test_hunter_pdf_extract.py` has two tests:
    - `test_many_streams_share_one_inflation_allowance`: three streams each under the per-stream cap, totalling more than the allowance, give "First Second";
    - `test_the_text_kept_is_capped`.

- **R20 - A flipped acronym pair never overwrites another.**
  - `_acronym_pairs` keeps the first pair for a key: `setdefault`.
  - Check: `test_a_flipped_acronym_pair_never_overwrites_another`. `{"K8s": "Kubernetes", "Kubernetes": "Kube"}` with JD "We run Kubernetes." gives `{"Kubernetes": "K8s"}`.

### Round 4: the verifier's two Low findings (the owner said "fix them")

- **R21 - Every inflation attempt spends the allowance.**
  - `extract_pdf_text` charges `len(inflated)` for every attempt, whether it is kept, dropped as a bomb or retried with other `wbits`. Total inflation work per file is therefore bounded by `MAX_TOTAL_INFLATED_BYTES`.
  - Consequence: a bomb exhausts the allowance, so streams after it are not read. Streams before it still are.
  - Checks:
    - `test_a_bomb_spends_the_allowance_so_later_streams_are_not_inflated`: two bombs then text give `""`. Without the charge, the old code would return "After".
    - `test_a_stream_that_inflates_past_the_cap_is_dropped` now puts the text stream before the bomb and still gives "Jane Doe".

  - *Round 4 fix-loop amendment (the verifier failed R21: attempts that raised were not charged, and the allowance could reach 0 inside the loop, where zlib reads `max_length=0` as "no limit"):*
    - **Chunked inflation:** `_inflate` inflates in `INFLATE_CHUNK_BYTES` (64 KiB) chunks and charges each chunk as it is produced, so an attempt that fails or is truncated has paid for its output.
    - **No zero limit:** no `decompress` call ever gets `max_length` 0; an attempt starts only while the allowance is above 0.
    - **Checks:**
      - `test_an_attempt_that_fails_late_still_spends_the_allowance`: three checksum-corrupt streams, then text, give `""`;
      - `test_no_inflation_call_is_ever_unbounded`: a spy on `zlib.decompressobj` asserts every `max_length` is between 1 and `INFLATE_CHUNK_BYTES`.

- **R22 - The text-cap test proves text is kept.**
  - `test_the_text_kept_is_capped` asserts the result starts with `"x" * 1000` and that its length is within one chunk of `MAX_TEXT_CHARS`.

### Round 5: the four open items (the owner said "fix all 4")

- **R23 - A stream exactly at the limit is kept.**
  - It was established empirically that zlib reads the trailer in the call that fills the last chunk, at compression levels 0, 1, 6 and 9. So the reported "dropped at exactly the limit" case does not occur, and no probe code was added.
  - Check: `test_a_stream_exactly_at_the_limit_is_kept` pins this for every level under both zlib forms, and asserts that one byte more is reported over the cap.

- **R24 - `docs/DESIGN.md` states the real SPA budget.**
  - It says 442 KiB JS and 350 KiB CSS, from `scripts/build.mjs` `BUDGETS_KIB`.
  - Check: `python3 scripts/check_docs.py` passes.

- **R25 - The font archive is verified against published checksums.**
  - Procedure:
    - the release tarball's size (5,429,777 bytes) matches the GitHub release asset listing;
    - the official SourceForge `dejavu-fonts-ttf-2.37.zip` matches Homebrew's published sha256 `7576310b219e04159d35ff61dd4a4ec4cdba4f35c00e002a136f00e96a908b0a`;
    - its `DejaVuSans.ttf` and `DejaVuSans-Bold.ttf` are byte-identical (`cmp`) to the vendored copies.
  - Arch's package builds from a git commit, so its hash does not apply.
  - Check: R1's sha256 pins are unchanged.

- **R26 - The 2FA test flake: investigated, not reproduced, not changed.**
  - `test_auth.py::test_2fa_can_be_disabled_and_re_enrolled` passed in 6 parallel runs of the auth file and 5 full-suite runs.
  - Ruled out:
    - the rate limiter, which is skipped under `TESTING=true`;
    - a TOTP step-boundary race, since the test owns the clock and the server accepts a ±1 step;
    - session revocation, since `disable` keeps the caller's session and has no timestamp cut-off.
  - A change without a reproduced cause would be a guess, so the test is unchanged and the flake is reported to the owner.

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Frontend SPA (`frontend/js/hunter/hunter-review.js`, `frontend/hunter.css`)
  - [x] Backend API (`server/services/hunter/{render,tailor,applications}.py`, new `server/services/hunter/fonts/`)
  - [ ] Database Schema
  - [ ] CI/CD & Deploy. `deploy.yml` already rsyncs `server/` whole (excluding only venvs, caches, `.env*` and `.git`), so the fonts ship with no change.

## 2. API Contract & Schemas
- **Route**: the application-detail response, which carries `package` (`PackageOut`). Guard unchanged: staff (`require_superuser`).
- **Response Model**: `package.verification` gains `coverage: {supported, covered, in_bullets, missing: list[str], score, bullet_score: float} | null`. This is additive.
- **Error Responses**: unchanged.

## 3. Database Schema & Migration Plan
- None.

## 4. Frontend Implementation & DOM Contract
- Vanilla ES module, in the existing `createReview` closure. A new `renderCoverage(pkg)` helper is called from where `renderDiffHead` is used.
- It is built with the module's `el()` helper. Text goes through `textContent` only, never `innerHTML`, and DOMPurify is not needed.
- CSS goes in `frontend/hunter.css`, using existing tokens (`docs/DESIGN.md`), and works at mobile width.

## 5. Security & Rate Limiting Review
- [x] No auth, rate-limit, token or CSP change. No inline script.
- [x] User-controlled output: JD-derived terms reach the DOM, through `textContent` only, and an XSS test proves it. `security-reviewer` is dispatched.
- [x] The vendored binary is pinned by sha256. It is server-side only and never served to the SPA (ADR-016 unaffected).

## 6. Verification & Test Plan
| R-ID | Proven by |
| :--- | :--- |
| R1 | sha256 test in `tests/backend/unit/test_hunter_render.py` |
| R2 | Unicode round-trip and CJK no-raise tests in `test_hunter_render.py` |
| R3 | existing extract_text assertions (`test_hunter_render.py`, `test_hunter_modes.py`, `test_hunter_documents.py`) |
| R4 | section-order test, PDF and DOCX, in `test_hunter_render.py` |
| R5 | metadata tests in `test_hunter_render.py` |
| R6 | unit tests in `tests/backend/unit/test_hunter_tailor.py` |
| R7 | unit tests in `test_hunter_tailor.py` |
| R8 | unit test in `test_hunter_tailor.py` |
| R9 | integration test in `tests/backend/integration/test_hunter_ai_key_routing.py` |
| R10 | integration test in `test_hunter_ai_key_routing.py` |
| R11 | `frontend/tests/hunter-review.test.js` |
| R12 | `python3 scripts/check_docs.py` |
| R13 | all gates plus the `security-reviewer` report |

```bash
server/.venv/bin/ruff check server tests
PYTHONPATH=. server/.venv/bin/pytest -q -n auto --dist worksteal --cov=server --cov-fail-under=55
npm run lint
npm test
python3 scripts/check_csp_hashes.py
python3 scripts/check_docs.py
```

## Delivery plan
1. **Orchestrator** (R1):
   - Download `dejavu-fonts-ttf-2.37.tar.bz2` from the official GitHub release into an isolated scratch directory and extract it.
   - Copy `DejaVuSans.ttf`, `DejaVuSans-Bold.ttf` and `LICENSE` into `server/services/hunter/fonts/`.
   - Record their sha256 here before step 2:
     - `DejaVuSans.ttf`: `7da195a74c55bef988d0d48f9508bd5d849425c1770dba5d7bfc6ce9ed848954`
     - `DejaVuSans-Bold.ttf`: `e6476c1b80502924294eed40894c5b18e06c181444ca953e5334262df9c27724`
     - Release archive `dejavu-fonts-ttf-2.37.tar.bz2`: `fa9ca4d13871dd122f61258a80d01751d603b4d3ee14095d65453b4e846e17d7`
2. **`backend-implementer`** (R1 test, R2-R10):
   - Files: `server/services/hunter/render.py`, `tailor.py`, `applications.py`.
   - Tests: `tests/backend/unit/test_hunter_render.py`, `tests/backend/unit/test_hunter_tailor.py` and `tests/backend/integration/test_hunter_ai_key_routing.py`. Also existing tests whose fixtures assert the old section order, metadata or `extract_text` behaviour, which are rewritten, not deleted.
3. **`frontend-implementer`** (R11), in parallel with step 2:
   - Files: `frontend/js/hunter/hunter-review.js`, `frontend/hunter.css`, `frontend/tests/hunter-review.test.js`.
   - Interface fixed by §2: `pkg.verification.coverage`.
4. **`docs-implementer`** (R12): `docs/BACKEND.md`, `docs/API.md`, `docs/JAVASCRIPT.md`. **`readme-implementer`** only if `README.md` lists the hunter package layout. Runs after steps 2 and 3.
5. **Orchestrator** (R13):
   - run all the gates and `python3 scripts/check_docs.py --fix --show-tokens`;
   - dispatch `security-reviewer` and fix any Critical or High finding;
   - then `verify`.
