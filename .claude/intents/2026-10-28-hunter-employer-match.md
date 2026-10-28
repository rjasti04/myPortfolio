# Intent: Hunter finds employers' boards itself and applies to LinkedIn jobs on the employer's ATS

Status: Draft 2026-10-28 - plan approved by the owner, waiting for "Go" on this intent and spec
Spec: `.claude/specs/2026-10-28-hunter-employer-match.md`

## Goal

A LinkedIn or Indeed job, whether Hunter found it or the owner pasted it, is matched to the
same job on the employer's own Greenhouse, Lever, Ashby or Workday board. In Autonomous mode
it is then tailored and submitted there with no approval from the owner. Discovery stops
depending on board tokens typed into the Searches tab. Hunter builds its own list of
companies from four sources:

- every ATS link it sees;
- company names resolved to boards;
- an operator-imported public URL index (Common Crawl);
- optionally, a paid keyword-search API.

It polls those boards with the owner's search filters.

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter
  - [ ] 2. Portfolio as a Work Sample
  - [x] 3. Owner (Hunter is staff-only)
- **Problem Statement**:
  - Of the 54 jobs on the board, 50 came from LinkedIn alert emails (`target: linkedin`,
    so the owner submits them) and 4 from pasted links.
  - `hunter.boards` is empty. Discovery (R77) polls only the Greenhouse, Lever and Ashby
    tokens a user types into `criteria.boards`, and `discovery.register_boards` is the
    only code that creates a board.
  - `links.classify` pulls the board or tenant out of every link and then discards it.
    `application.target` and `apply_url` never change after intake, so a LinkedIn job
    stays user-submitted even when the employer posts it on Greenhouse.
  - The autopilot never approves a portal-vendor job, so Workday always waits for the
    owner, even in Autonomous mode.
  - `enrichment.py` breaks Hunter's recorded rules: it spoofs a Chrome user agent, makes
    raw httpx requests outside the SSRF guard, retries on a timer and logs as `actor="user"`.

## Scope

**In:**

- **Phase A: employer match, harvesting, alert text, enrichment, Autonomous portal approvals.**
  - Board harvesting into `hunter.boards`, plus a per-user `hunter.user_boards` watch list.
  - A company-to-board resolver with a global negative cache (`hunter.company_lookups`).
  - The employer match.
    - The application moves to the ATS posting.
    - The LinkedIn posting stays behind as an alias (`duplicate_of_id`).
  - A "Switch to employer site" action for jobs already tailored.
  - Title, company and location hints from alert emails.
  - Enrichment rebuilt on the guarded fetch, with one attempt per job.
  - Autonomous-mode approval of portal-vendor jobs, behind a new per-vendor opt-in,
    "Let Autonomous mode create employer accounts".
- **Phase B: search scope and Workday boards.**
  - `SearchCriteria` v3 `scope` (`listed | known | all`).
  - Discovery polls the user's known boards, with bounded concurrency.
  - Workday boards: a guarded POST to the public career-site search.
  - Add a board by careers URL, and mute a board.
  - The Searches tab is reworked around companies, not tokens.
- **Phase C: board directory.**
  - An operator CLI imports Common Crawl CDX or CSV files into a global directory and
    makes no network call.
  - A slow, budgeted directory sweep for `scope=all` searches.
- **Phase D: paid keyword-search API.** JSearch (RapidAPI). It is optional and off
  without a key and a daily budget.
- **Docs:** ADR-034, plus every reference doc the change makes wrong.

**Out:** see Non-Goals.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - **ADR-001:** vanilla ES modules.
  - **ADR-016:** no third-party asset in the SPA. The new egress is server-side only.
  - **ADR-023:** no client-chosen model or prompt.
  - **ADR-014:** Alembic only, a single head, new columns nullable.
  - **ADR-027:** every route `require_superuser`. LinkedIn and Indeed are never logged
    in to, scraped beyond R15's one guest GET, or submitted on, and nothing evades
    detection.
  - **ADR-028:** the worker holds no credential. A new table gets no worker grant, and a
    new secret goes on the worker's forbidden-environment list (exit 78).
  - **ADR-029:** the extension is unchanged.
  - **Egress:** every outbound request goes through `server/services/hunter/fetch.py` and
    is listed in `docs/SECURITY.md`'s egress table.
- **Explicit Non-Goals**:
  - **No LinkedIn/Indeed automation.** No bot, sign-in, Easy Apply submission, page
    reading by the extension, or detection evasion. This was the owner's first choice in
    the original Hunter plan and it stays declined: LinkedIn §8.2, account bans.
  - **No open-web crawling.** No search-engine scraping and no fetching of company career
    sites (the SSRF and cost reasons in the 2026-10-03 intent). The directory comes from a
    file the operator downloads.
  - **No guessing a Workday tenant.** Only harvested or imported Workday boards are used.
  - **No solving CAPTCHAs or one-time codes**, and no more than one sign-in attempt per
    task. The worker's adapters are unchanged.
  - **No submission of a package after it was built** for a different form. Applications
    that are scheduled or later are never moved.
  - **No paid provider on by default**, and no provider key exposed to the client.

## Decisions

| Decision | Rejected alternative | Why |
| :--- | :--- | :--- |
| **Employer match:** move the application to the ATS posting, and keep the LinkedIn posting as an alias via the existing, unused `duplicate_of_id` | Retarget the LinkedIn posting in place, or add an `employer_key` column | In-place retargeting leaves LinkedIn's `external_id` in front of discovery closure (`discovery.py:532`), mail matching (`mail_sync.py:124`), the broker's Greenhouse sync (`broker.py:1027`) and the ghost repost check. The alias reuses `UNIQUE(user_id, canonical_key)` for dedupe |
| Move only `discovered`, `needs_input`, and `queued` with no document. `ready_for_review` gets a "Switch" action | Move any pre-submission application | `tailor.package_sha256` does not hash the destination. A package tailored for LinkedIn has no answers for the ATS form's questions, and an approval would carry it to a form it was never built for |
| **Greenhouse apply URL:** Greenhouse's own `boards.greenhouse.io/embed/job_app?for={t}&token={id}` | The listing's `absolute_url` | `absolute_url` is often the employer's own page (`?gh_jid=`), which by design has no executor (`executors.py:7-15`). The embed form is Greenhouse's and is already declared by the adapter. This applies to discovery's Greenhouse parser too |
| A guessed Lever/Ashby slug counts only with a unique title match, compatible locations **and** the company named in the description. Greenhouse needs its board name to match | Accept the first slug that exists | A wrong match means an automatic application to the wrong employer |
| Hints from alert emails are read before any LinkedIn request. Enrichment runs after the match, one honest guarded GET per job at most | Keep enrichment as built, or remove it | The owner chose "bring it in line". Most matches then need no LinkedIn request at all |
| Queue a matched alert job and follow the apply mode. This **amends R78** | Leave it for the owner to queue | The owner's choice |
| **Autonomous mode approves portal jobs and creates their accounts** (amends R63/R95 for `autonomous` only), behind a separate per-vendor opt-in with its own consent text, step-up, 30-day expiry and a daily cap on new accounts | Keep portal jobs user-approved | The owner's clarification: in Autonomous mode a LinkedIn job must reach the employer's ATS with no approval. The Workday consent text today covers only accounts "you approve an application for", so the change needs its own consent. A separate opt-in keeps today's consents valid |
| The **directory is imported** by an operator CLI from a downloaded file | The API crawls Common Crawl, or a search engine | No new egress in the API process, the same shape as the sponsor import, and a provenance row per import |
| The **paid search API is JSearch** behind a provider module, off by default | SerpApi, TheirStack, Adzuna | JSearch costs least for low volume and returns per-job apply links. The module boundary keeps a swap to one file |
| Next ADR is **034** | Amend ADR-027 in place | The change spans discovery, egress, the autopilot and consent, so it gets its own record. ADR-027's row gets a note |

## 3. Impacted Layer Matrix & Quality Gates
- [x] **Frontend**: `npm run lint` && `npm test` (this builds `dist/` and checks the budget) && `python3 scripts/check_ui_standards.py`
- [x] **Backend**: `ruff check server tests` && `PYTHONPATH=. pytest` (CI adds coverage ≥ 55%)
- [x] **Database**: `alembic check` (CI against Postgres; locally only if Postgres is available)
- [x] **Docs / Hashes**: `python3 scripts/check_docs.py --fix --show-tokens`. `check_csp_hashes.py` only if `index.html` changes, and the plan does not change it

## 4. Risks & Mitigations
- **Performance / Asset Size Impact:** the SPA changes stay inside existing Hunter modules,
  so the effect on bundle size is small, and `npm test` enforces the size budget.
  - **Discovery load:** at most 4 polls at a time, at most 25 boards per pass, no idle
    boards leased, and a directory sweep that is off by default and budgeted per hour.
  - **Greenhouse listings** are fetched without `content=true`, which keeps large boards
    under the 2 MB cap.
- **API Cost / Rate Limits:** no new Bedrock calls. Tailoring a matched job costs what it
  already costs. Resolver probes are budgeted per hour and counted in the database. JSearch
  calls are budgeted per day, and the setting defaults to 0.
- **Security / Authentication:**
  - New routes are `require_superuser` and own-row scoped.
  - Egress is limited to hosts already allowlisted, plus a Workday POST that only goes to
    one path and the JSearch host (key headers only there).
  - The API key is a SecretStr, never logged, and on the worker's forbidden-environment
    list.
  - New tables get no worker grant.
  - Autonomous account creation needs step-up, a separate consent and a daily cap.
- **Correctness:**
  - **Wrong-employer matches** are limited by the acceptance rules above.
  - **Alert layouts drift**, so hints are best effort and the URL-only path stays.
  - **The Workday adapter has only run against fixtures.** The first live tenant run is the
    real test.
  - **The Greenhouse embed URL** may redirect off-vendor. The worker's host guard then
    stops it safely, and the job falls back to the owner.

## Assumptions
- `GET boards-api.greenhouse.io/v1/boards/{token}` returns `{name, content}`, and
  `/v1/boards/{token}/jobs` (without `content`) returns titles, locations and ids. Lever's
  `?mode=json&limit=1` returns `[]` for an empty board and 404 for an unknown one. A 404
  from Ashby's list means no such board.
- LinkedIn and Indeed alert mails carry, as plain text or anchor text, each job's title on
  the line(s) before its URL, with company and location close by. Fixtures are written from
  real layouts, with personal data removed.
- JSearch's `/search` response carries `job_apply_link` (and `apply_options` where present),
  `employer_name`, `job_title`, `job_description` and location fields. One recorded sample
  response becomes the test fixture before the code is written.
- Workday's `POST /wday/cxs/{tenant}/{site}/jobs` accepts
  `{appliedFacets: {}, limit: 20, offset, searchText}` and returns
  `{total, jobPostings: [{title, externalPath, locationsText, postedOn}]}`.
