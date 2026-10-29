# Technical Specification: Hunter employer match and tokenless discovery

**Related Intent**: `.claude/intents/2026-10-28-hunter-employer-match.md`
**Target Audience**: Owner
Status: Approved 2026-10-28, in implementation

---

## Terms
- **P1:** the LinkedIn or Indeed posting.
- **P2:** the same job's posting on the employer's ATS.
- **A1:** P1's application.
- **Movable:** an application whose status is `discovered`, `needs_input`, or `queued`
  with `document_id IS NULL`.
- **Late:** an application in `ready_for_review` with `approved_at IS NULL` and
  `first_click_at IS NULL`.
- **Form vendor:** Greenhouse, Lever or Ashby (`executors.FORM_VENDORS`).
- **Portal vendor:** any vendor in `portal_vendors.APPLYING`.

## Requirements & Acceptance Criteria

### Phase A: harvesting, resolver, alert hints, employer match, enrichment, Autonomous portal approval

**R1 Harvest**
- `board_registry.harvest(db, user, link, origin)` is called from `postings._intake`,
  `postings.ingest_discovered` and `ingest_alert_link`. Any link whose `classify()` result
  has a `board` for greenhouse, lever or ashby creates or keeps:
  - one `hunter.boards` row keyed `(ats, region, board_token)` (lowercased the way
    `discovery.board_key` does);
  - one `hunter.user_boards (user_id, board_id)` row, with `origin='harvested'`.
- A Workday link records its tenant and site only after Phase B. In Phase A it is skipped.
- A repeat harvest is a no-op. An EU Greenhouse board (`region='eu'`) is skipped, because
  its list host is not allowlisted.
- *Check:* `test_hunter_employer_match.py::test_harvest_*`: a paste, an alert and a board
  poll each harvest; a repeat adds no row; EU is skipped.

**R2 Board-root URLs**
- `links.classify` gives these URLs `board=<token>` while keeping their `url:` canonical key:
  - `https://boards.greenhouse.io/acme`
  - `https://job-boards.greenhouse.io/acme`
  - `https://jobs.lever.co/acme`
  - `https://jobs.ashbyhq.com/Acme`
- A look-alike host such as `boards.greenhouse.io.evil.com` gets `board=None`.
- *Check:* `test_hunter_links.py::test_board_root_urls_name_their_board` and
  `::test_lookalike_hosts_name_no_board`.

**R3 Resolver candidates**
- `board_resolver.slug_candidates(company)` returns, deduplicated and in this order,
  for `links.company_key(company)` = `k`:
  - `k` with hyphens removed;
  - `k`;
  - the first hyphen part, when it is at least 4 characters and `k` has more than one part.
- At most 3 candidates, each matching `BOARD_TOKEN_PATTERN`. An empty company gives `[]`,
  and so do `unknown`, `confidential` and `stealth`.
- *Check:* `test_hunter_board_resolver.py::test_slug_candidates`, parametrized.

**R4 Resolver probes**
- `board_resolver.resolve(session_factory, company, transport, resolver)` probes each
  candidate in this order, through `fetch.guarded_get` only:
  - Greenhouse `https://boards-api.greenhouse.io/v1/boards/{t}`;
  - Lever `https://api.lever.co/v0/postings/{t}?mode=json&limit=1`;
  - Ashby `https://api.ashbyhq.com/posting-api/job-board/{t}`.
- A **Greenhouse** board is `confirmed` only when `company_key(body.name) == k`. A **Lever
  or Ashby** board that answers 200 is `candidate`.
- The result is stored in `hunter.company_lookups` (keyed `company_key`) as
  `status` = `found`, `none` or `error`, with the board list and the probe count.
- While `checked_at` is within `HUNTER_COMPANY_LOOKUP_TTL_DAYS`, the stored row is
  returned and nothing is probed.
- The sum of `probes` over lookups checked in the last hour is held at or under
  `HUNTER_RESOLVER_PROBES_PER_HOUR`. Over that, `resolve` returns `deferred` and makes no
  request.
- A 429 from any vendor ends the current pass's resolving.
- *Check:* `test_hunter_board_resolver.py`, using the shared MockTransport:
  - each vendor;
  - a Greenhouse name mismatch is not confirmed;
  - a cache hit and a TTL expiry;
  - the budget gives `deferred`;
  - a 429 stops the pass;
  - every requested URL is `fetch.host_allowed`.

**R5 Alert hints**
- `mail_rules.parse` adds `MailFacts.job_hints: list[JobHint(url, title, company,
  location)]`.
  - **Plain text:** the hints come from the non-empty lines just before each job URL:
    title, then "company · location" or company on one line and location on the next.
  - **HTML:** the anchor's text is the title, and the next text block holds company and
    location.
- `title` is at most 300 characters; `company` and `location` at most 200. Control
  characters are stripped.
- The 50-link cap applies **after** `alerts.job_link` filtering. A message with more than
  50 hrefs therefore still yields every job link, up to `alerts.MAX_LINKS`.
- A layout that is not recognised yields URL-only hints.
- *Check:* `test_hunter_mail_rules.py::test_job_hints_*`. It uses fixtures
  `tests/backend/fixtures/hunter_alerts/{linkedin_plain.eml, linkedin_html.eml,
  indeed.eml}` (personal data removed) and a 120-href message.

**R6 Alert intake uses the hints**
- `postings.ingest_alert_link(..., hint=None)` stores `title`, `company`,
  `company_key = links.company_key(company)` and `locations=[location]` from the hint
  when present.
- No request goes to any host for a `linkedin` or `indeed` target.
- *Check:* `test_hunter_alerts.py::test_alert_hints_are_stored_without_fetching`: the
  MockTransport records zero requests, and the posting has a title and company.

**R7 Title and location match**
- `employer_match.title_key(title)` does the following:
  - lowercases;
  - removes parenthesised text;
  - removes a trailing ` - <words>` segment when those words contain a location, `remote`
    or `hybrid`;
  - expands `sr`/`sr.` to `senior`, `jr`/`jr.` to `junior`, `mgr` to `manager`, `eng` to
    `engineer`;
  - removes requisition-like tokens (`r-?\d{4,}`, `req\s*\d+`, `#\d+`);
  - collapses non-alphanumerics to single spaces.
- `locations_compatible(a, b)` is true when either side is empty, either side contains
  `remote`, or they share a whole-word city, state or country token.
- A listing job **matches** when its `title_key` equals P1's and the locations are
  compatible.
- *Check:* `test_hunter_employer_match.py::test_title_key` (parametrized, including
  "Sr. Software Engineer (Remote)" == "Senior Software Engineer") and
  `::test_locations_compatible`.

**R8 Which postings are checked**
- With `HUNTER_EMPLOYER_MATCH_ENABLED` on, each discovery pass checks, oldest first, up to
  `HUNTER_EMPLOYER_MATCH_PER_PASS` postings with:
  - target `linkedin` or `indeed`;
  - `duplicate_of_id IS NULL`;
  - an application that is movable or late;
  - an owner who is active, staff, and neither paused nor suspended, and whose
    `job_checking_enabled` is not False.
- `employer_match_state` must be one of:
  - `unchecked`;
  - `no_match`, with `employer_checks < 3` and `employer_checked_at` more than 24 h ago;
  - `no_board`, with `employer_checked_at` older than the lookup TTL.
- With the switch off, no posting is read for matching and no request is made.
- *Check:* `test_hunter_employer_match.py::test_selection_*` and `::test_off_makes_no_request`.

**R9 Finding the twin**
- **Direct twin:** when `posting.apply_url` or the LinkedIn guest page's apply link
  classifies to a form vendor or a portal vendor posting, that link is the twin. No title
  match is needed.
- **Resolved twin:**
  - candidate boards are the owner's `user_boards` whose `company_key` equals P1's, then
    `board_resolver.resolve(P1.company)`;
  - each board's listing is fetched once per pass, without `content=true` for Greenhouse,
    and cached in memory for that pass;
  - the twin is the only listing job that matches (R7).
- **Not a match:** none, or two or more, give `no_match` or `ambiguous`.
- **Lever or Ashby `candidate` boards** count only when the twin's description (from R10's
  fetch) names P1's company. A whole-word match of `company_key` against the description's
  `company_key` tokens is enough.
- No board at all gives `no_board`.
- `employer_checks` is incremented on each check, and `employer_checked_at` set.
- *Check:* `test_hunter_employer_match.py`:
  - `::test_unique_match`
  - `::test_ambiguous`
  - `::test_location_mismatch`
  - `::test_lever_guess_needs_company_in_description`
  - `::test_direct_twin_from_apply_href`
  - `::test_no_board`

**R10 P2**
- For a twin, the job is fetched with `postings.fetch_description` on the twin's
  `ParsedLink` (Greenhouse with `?questions=true`, so `form_schema` is set).
- P2 is created inside `db.begin_nested()` with:
  - `canonical_key` = the twin's key;
  - `target` = its vendor;
  - `external_id`, `board_id` and `company` from the twin;
  - `apply_url = board_registry.vendor_apply_url(link)`;
  - `source` = P1's `source`;
  - `source_kind = 'employer_match'`;
  - `search_id` and `source_message_id` = P1's;
  - `jd_text` and `form_schema` from the fetch.
- An IntegrityError takes the R12 branch.
- *Check:* `::test_unique_match` asserts each P2 field.

**R11 The move**
- **For a movable A1:**
  - One UPDATE, `WHERE id, user_id, version, status IN (discovered, needs_input, queued)
    AND document_id IS NULL`, sets:
    - `posting_id = P2.id`;
    - `target`;
    - `apply_url = P2.apply_url`;
    - `company_key`;
    - `version = version + 1`.
  - A rowcount other than 1 rolls back: no P2 is kept and nothing changes.
  - `P1.duplicate_of_id = P2.id` and `P1.employer_match_state = 'matched'`.
  - An event `employer_matched` records:
    - `{from_target, to_target, board, match: 'direct'|'title'}`.
  - A1 in `discovered` or `needs_input` then moves to `queued` (actor `system`).
  - `executors.executor_for(A1.target, A1.apply_url)` returns `form_bot` for a form vendor.
- **For a late A1:**
  - The state becomes `late` and the twin's key is kept in `postings.employer_twin`
    (JSON `{canonical_key, ats, region, board, external_id, apply_url}`).
  - Nothing moves until R14.
- *Check:*
  - `::test_unique_match` (posting id, target, executor, event, `queued`);
  - `::test_version_race_moves_nothing`;
  - `::test_late_is_recorded_not_moved`.

**R12 Existing P2**
- When P2 already exists with application A2, A1 goes to `skipped` with
  `block_reason='duplicate_posting'` (actor `system`), `P1.duplicate_of_id = P2.id`, and
  the state is `duplicate`.
- A second application is never created.
- *Check:* `::test_existing_twin_skips_the_linkedin_application`.

**R13 Aliases**
- `postings._existing(db, user_id, key)` follows a posting's `duplicate_of_id` one hop.
- `POST /hunter/links` with P1's LinkedIn URL returns A2's (or the moved A1's) application
  and `created=false`.
- The repost check in `postings.label_ghost` ignores postings with `duplicate_of_id` set.
- A later board poll that lists the job keeps P2 open. When the job leaves the listing,
  P2 gets `closed_at`.
- *Check:*
  - `::test_resharing_linkedin_link_returns_the_moved_application`;
  - `::test_alias_is_not_a_ghost_repost`;
  - `test_hunter_discovery.py::test_matched_twin_stays_open_then_closes`.

**R14 Switch**
- `POST /hunter/applications/{id}/employer-switch {version}` requires `require_superuser`
  and ownership. It is allowed only on a late application whose posting state is `late`;
  otherwise it returns 409 `invalid_transition`.
- In one transaction it does the following:
  - creates or finds P2 (R10/R12);
  - transitions `ready_for_review → queued` (actor `user`), with `values` holding:
    - `posting_id`, `target`, `apply_url`, `company_key`;
    - `package_sha256=None`, `answers_plan=None`, `unverified_claims=None`;
  - aliases P1.
- In the `autonomous` mode, the match pass does the same switch with actor `system` and
  no request.
- *Check:*
  - `::test_switch_requeues_on_employer_form`;
  - `::test_switch_refused_when_not_late`;
  - `::test_autonomous_switches_late_by_itself`.

**R15 Greenhouse apply URL**
- `board_registry.vendor_apply_url(link)` returns:
  - Greenhouse: `https://boards.greenhouse.io/embed/job_app?for={token}&token={id}`
    (EU: `boards.eu.greenhouse.io`);
  - Lever: `https://jobs[.eu].lever.co/{site}/{id}`;
  - Ashby: `https://jobs.ashbyhq.com/{org}/{id}`;
  - Workday: the canonical posting URL.
- Discovery's `_greenhouse` parser stores this as `apply_url` instead of `absolute_url`.
- `links.classify(vendor_apply_url(x)).canonical_key == x.canonical_key`.
- *Check:*
  - `test_hunter_employer_match.py::test_vendor_apply_url_round_trips`;
  - `test_hunter_discovery.py::test_greenhouse_apply_url_is_greenhouse_hosted`;
  - `test_hunter_executors.py`: the embed URL gives `form_bot`.

**R16 Enrichment in line**
- `enrichment.py` imports neither `httpx` nor a `User-Agent`/`HEADERS` constant. It fetches
  only through `postings.fetch_description`, so through `fetch.guarded_get` with
  `fetch.USER_AGENT`.
- Each posting gets at most one enrichment attempt, ever: `enrich_attempts >= 1`
  excludes it. `enrich_next_at` and `enrich_retry_minutes` are neither written nor read.
- The first `jd_text_required` caused by a 999, 429 or 403 ends the sweep.
- At most `HUNTER_ENRICH_PER_HOUR` (default 30) attempts per hour, counted from
  `enrich_attempts` changes recorded as events.
- Transitions use actor `system`. No placeholder title or company is written: a missing
  value stays NULL.
- Owners are filtered like `discovery.interests`.
- The sweep runs from `discovery.run_pass` **after** the employer match only. The
  `hunter-auto-enrich` lifespan task is removed from `server/main.py`, and
  `HUNTER_AUTO_ENRICH_INTERVAL_SECONDS` is removed from settings and docs.
- *Check:* `test_hunter_enrich.py`:
  - `::test_uses_the_guarded_fetch_and_hunter_agent` (AST check plus the MockTransport
    request header);
  - `::test_one_attempt_ever`;
  - `::test_throttle_stops_the_sweep`;
  - `::test_no_placeholders`;
  - `::test_actor_is_system`;
  - `::test_paused_owner_skipped`.
- `grep -n hunter-auto-enrich server/main.py` finds nothing.

**R17 Profile UI**
- `hunter-profile.js` no longer renders the enrichment retry-interval control. The
  `enrich_retry_minutes` field stays in the schema, accepted and ignored, for client
  compatibility.
- *Check:* `frontend/tests/hunter-profile.test.js` asserts the control is absent.
  `test_hunter_schema.py` still accepts the field.

**R18 Autonomous portal approval**
- In `autopilot.auto_approve`, when the effective mode is `autonomous` and
  `_executor(...)` is None, the autopilot calls
  `applications._portal_route(db, user, application, posting, profile, now)`. It does so
  only if `portal_gate.autonomous_accounts_available(profile, vendor, now)` holds.
- Results:
  - a usable account gives `ready_for_review → scheduled` with `executor='portal_bot'`
    and `approved_by='system'`;
  - an account still to create or verify gives `ready_for_review → awaiting_verification`
    (`block_reason='portal_account_pending'`) with the same approval values, and
    `promote_verified` later schedules it;
  - the `auto_approved` event carries `{executor: 'portal_bot', autonomous: true}`.
- `auto_strong` and `auto_all` keep `no_executor` for portal jobs.
- *Check:* `test_hunter_autopilot.py`:
  - `::test_autonomous_portal_*` (account active, account created, verification then
    scheduled);
  - `::test_auto_all_portal_still_waits`.

**R19 The opt-in**
- `portal_gate.autonomous_accounts_available(profile, vendor, now)` is true only when all
  of these hold:
  - `available(profile, vendor, now)`;
  - `portal_automation[vendor].autonomous_version == portal_vendors.autonomous_version(vendor)`;
  - `autonomous_at` is within 30 days.
- `PUT /hunter/portal-automation/autonomous {vendor, enabled, consent_version}` is guarded
  by `require_superuser`.
  - Enabling needs the operator switch, the current autonomous consent version and a
    step-up, spent last.
  - Disabling is free.
  - The change is audited as `hunter.portal.autonomous_changed`.
- `portal_gate.record` keeps the `autonomous_*` keys when portal automation is enabled
  and removes them when it is disabled.
- `GET /hunter/automation/status` serves each vendor's autonomous consent text, its
  version and its expiry.
- *Check:* `test_hunter_portal_gating.py::test_autonomous_*` (without step-up → 403
  `step_up_required`, wrong version → 422, disabled operator switch → 409, expiry after
  30 days, disabling portal automation clears it). `test_frontend_api_contract.py`
  covers the route.

**R20 Daily account cap**
- An autonomous approval that would create a portal account is skipped (the job stays
  `ready_for_review`) once `HUNTER_AUTONOMOUS_ACCOUNTS_PER_DAY` accounts with
  `origin='bot_created'` were created for the user in their local day. The default is 3.
- *Check:* `test_hunter_autopilot.py::test_autonomous_account_cap`.

**R21 Portal UI**
- Under each vendor's consent card, `hunter-portal.js` shows a second switch, "Let
  Autonomous mode create employer accounts". It has its consent text and expiry, a
  step-up prompt, and touch targets of 44 px or more.
- Board and review cards show `employerLabel(item)`, e.g. "LinkedIn → Greenhouse (employer
  site)", when `posting.duplicate_of_id` or the employer match state says so.
- A late item shows a "Switch to employer site" button that calls R14.
- `hunter-automation.js` lists what still waits for the owner: counts of LinkedIn/Indeed
  jobs with no employer match, portal jobs without the opt-in, and expired consents.
- *Check:* `frontend/tests/hunter-portal.test.js`, `hunter-review.test.js`,
  `hunter-board.test.js` and `hunter-automation.test.js`.

**R22 Labels**
- Every new code has a label in `hunter-labels.js` or `MESSAGES`:
  - via `employer_match`, and in Phase D `search_api`;
  - event `employer_matched`;
  - block reason `duplicate_posting`;
  - `EMPLOYER_MATCH_STATES`;
  - `BOARD_ORIGINS`;
  - the new error codes.
- *Check:* `test_hunter_labels_contract.py`, with the new maps imported and parametrized.

### Phase B: scope and Workday boards

**R23 Scope**
- `SearchCriteria.scope: Literal['listed','known','all']`.
  - A before-validator gives `listed` when `scope` is absent and `boards` is non-empty,
    else `known`.
  - New writes store `criteria_version = 3`, and v1/v2 criteria still parse.
- `discovery.interests` keeps a search when it has boards **or** its scope is `known` or
  `all`.
- *Check:* `test_hunter_schema.py::test_scope_default_*` and
  `test_hunter_discovery.py::test_known_scope_polls_my_boards`.

**R24 Which boards are polled**
- A board is polled for a search when either:
  - the search lists it; or
  - the scope is `known` or `all` and the owner's `user_boards` row for it is unmuted.
- `register_boards` also writes `user_boards(origin='search')`.
- `lease_due` leases only boards with at least one unmuted `user_boards` row.
- *Check:* `test_hunter_discovery.py`:
  - `::test_muted_board_not_polled`;
  - `::test_lease_pool_excludes_unwatched_boards`.

**R25 Concurrency**
- `run_pass` polls leased boards through `asyncio.TaskGroup` under `Semaphore(4)`. Each
  board uses its own sessions, and no transaction stays open across a fetch.
- *Check:* `test_hunter_discovery.py::test_pass_polls_concurrently_with_bound`, which
  records the peak number of in-flight requests (4 or fewer).

**R26 Workday identity**
- `boards.ats` allows `workday`. Nullable `boards.host` (String 253) and `boards.site`
  (String 100) are added, and `board_token` holds the tenant.
- The `uq_hunter_boards_ats_region_token` constraint becomes two partial unique indexes:
  - `(ats, region, board_token) WHERE site IS NULL`;
  - `(ats, board_token, site) WHERE site IS NOT NULL`.
- R1 harvest now registers Workday links. The host must satisfy
  `portal_vendors.vendor_for_host == 'workday'` and `fetch.host_allowed`.
- *Check:* `test_hunter_discovery.py::test_workday_board_identity`, plus `alembic check`.

**R27 Workday POST**
- `fetch.guarded_post_json(url, body, ...)` refuses any request where:
  - the host is not a Workday suffix host;
  - the path does not match `^/wday/cxs/[A-Za-z0-9_-]+/[A-Za-z0-9_-]+/jobs$`;
  - the body is over 1 KB;
  - it is answered with a redirect (3xx is a failure).
- Otherwise it applies the same pinning, size and time caps as `guarded_get`.
- *Check:* `test_hunter_fetch.py::test_post_*`: wrong host, wrong path, large body,
  redirect, private IP.

**R28 Workday polling**
- `discovery.poll_workday` sends `{appliedFacets:{}, limit:20, offset, searchText}`, with
  `searchText` from the search's roles joined by spaces (at most 100 characters).
- It reads at most `HUNTER_WORKDAY_MAX_PAGES` pages, matches with `matches()`, and fetches
  job descriptions with `_workday_api_url` for at most `HUNTER_WORKDAY_JD_PER_POLL` new
  matches.
- It never closes postings because they are absent from the results. A posting is closed
  only when its own job GET returns 404.
- It is skipped entirely when `HUNTER_WORKDAY_DISCOVERY_ENABLED` is off.
- *Check:* `test_hunter_discovery.py`:
  - `::test_workday_paging_and_jd_cap`;
  - `::test_workday_absence_does_not_close`;
  - `::test_workday_off`.

**R29 Board routes**
- All are guarded by `require_superuser`.
- `POST /hunter/boards {url}` classifies a careers or board URL.
  - Unknown → 422 `unknown_board`.
  - Otherwise it registers the board plus `user_boards(origin='manual')`, and returns
    `BoardOut {id, ats, token, site, company_name, origin, muted}`.
  - Limits: at most 500 `user_boards` per user (422 `boards_limit`), and 60 per hour
    (429 `too_many_boards`).
- `PATCH /hunter/boards/{id} {muted}` acts on the caller's own `user_boards` row; another
  user's row gives 404.
- `GET /hunter/discovery/status` gains `known_boards: list[BoardOut]`, at most 500.
- *Check:* `test_hunter_discovery_routes.py` (new or extended), plus the frontend API
  contract test.

**R30 Searches UI**
- `hunter-searches.js` adds:
  - a "Where to look" scope picker (the `select()` combobox);
  - a "Companies Hunter watches" list with a mute switch per board;
  - an "Add a company by link" field that calls `POST /hunter/boards`.
- The token editor moves into a collapsed "Advanced: specific boards" section.
- *Check:* `frontend/tests/hunter-searches.test.js` and `scripts/check_ui_standards.py`.

### Phase C: board directory

**R31 Directory import**
- `python -m server.services.hunter.board_directory import --file F [--source
  common_crawl|csv]` streams `F` (CDX JSON lines with `url`, or a CSV with a `url` or
  `ats,token[,site,host]` header).
- Each line is classified with `links.classify` and validated with the token pattern and
  the vendor host rule. Valid boards are upserted with `origin='directory'`.
- One `hunter.board_imports` row is written, with `{filename, sha256, rows_read,
  boards_added, boards_seen}`.
- It makes no network call. Re-running the same file adds 0 boards. Exit codes: 0 on
  success, 2 for an unreadable file.
- Decisions made at implementation (2026-10-28):
  - `--source` defaults to `csv` for a `.csv` file name and to `common_crawl` otherwise.
    A `.gz` file is read through gzip, and a CDXJ line (`urlkey timestamp {json}`) is
    read by its JSON part, so a downloaded index shard loads as it is.
  - A CSV `ats,token[,site,host]` row is checked by building the vendor's board URL and
    sending it through the same `links.classify` and `board_registry` rules as a `url`
    row, so the two formats share one validation rule.
  - `boards.origin` gains the value `directory`. The column has no CHECK, and
    `BOARD_ORIGINS` stays the `user_boards` list. An import never changes an existing
    row's origin. A **directory board** is a row with `origin = 'directory'`.
- *Check:* `test_hunter_board_directory.py`, with a socket guard that fails on any
  connect.

**R32 Directory sweep**
- With `HUNTER_DIRECTORY_SWEEP_PER_HOUR > 0` and at least one `scope='all'` search, each
  pass leases directory boards not polled in the last 24 h. It leases at most
  `ceil(per_hour * interval / 3600)` per pass, through the same parsers and `matches()`.
- A match creates the posting as R77 does, and adds
  `user_boards(origin='directory_match')` for that owner.
- With the setting at 0, no directory board is leased.
- Decisions made at implementation (2026-10-28):
  - The sweep leases a directory board only when nobody follows it unmuted. A
    followed board is already polled by `lease_due`. Disabled boards, leased boards,
    and boards still backing off (`next_poll_at > now`) are skipped. A Workday board
    is skipped while `HUNTER_WORKDAY_DISCOVERY_ENABLED` is off. The oldest
    `last_polled_at` is leased first, and a never-polled board comes before any other.
  - In a sweep poll, every `scope='all'` search is interested. An owner who has
    muted that board is not, even through a search that lists it. Normal polls
    keep R24 unchanged.
  - A user is promoted (`user_boards(origin='directory_match')`) only when the sweep
    created at least one application for them from that board, and only while they
    follow fewer than `BOARDS_PER_USER` (500) boards. An existing row, muted or not,
    is left as it is.
  - A swept board whose poll raises waits `DIRECTORY_RECHECK` (24 h), as an idle one
    does.
  - `HUNTER_DIRECTORY_SWEEP_PER_HOUR` is clamped to `0..600`. The formula's ceiling
    means any value above 0 sweeps at least one board per pass. This is documented
    rather than counted against a rolling hour (security review, Low).
- *Check:* `test_hunter_discovery.py::test_directory_sweep_rate_and_promotion` and
  `::test_directory_sweep_off`.

### Phase D: paid keyword-search API

**R33 Search API off by default**
- `job_search_api.run(session_factory, now, transport)` does nothing unless both hold:
  - `HUNTER_JOB_SEARCH_API_KEY` is non-empty;
  - `HUNTER_JOB_SEARCH_CALLS_PER_DAY > 0`.
- When both hold, it runs at most once per local day for each search with
  `criteria.use_search_api = true`.
- Calls are counted in `hunter.search_api_usage(provider, day, calls)`, and none is made
  once that day's count reaches the cap.
- Decisions made at implementation (2026-10-29):
  - The cap's day (`search_api_usage.day`) is the UTC day. A search's "once a day" is
    its owner's local day (`discovery.day_start`).
  - A call is reserved before it is sent, by one UPDATE that raises `calls` only while
    it is below the cap. The same transaction writes an `audit_events` row
    (`hunter_search_api_call`, `{search_id, provider}`), and that row is what spaces a
    search's calls. A failed call counts too, so a provider that errors is asked again
    the next local day, not every pass. Once the cap is reached, the pass stops.
  - A search with no roles is not searched: a location alone is too broad. Scope does
    not matter, so a `listed` search with no boards is searched by the API alone.
    `discovery.staff_searches` is the full list, oldest first, and `interests` is now
    that list filtered to the searches that poll boards.
  - `HUNTER_JOB_SEARCH_CALLS_PER_DAY` is clamped to `0..1000`.
  - Accepted (security review, Low): any one staff user's searches can spend the whole
    daily cap, since searches are taken oldest first across users and there is no
    per-user share. Changing `pace_timezone` can also move a search's local day.
    Spend stays bounded by the cap, and Hunter is a staff-only, owner-run tool.
  - The Searches form offers the switch while the status's `search_api.enabled` is
    true. A search that already uses it keeps the switch, with a note while the server
    has it off (§4).
- *Check:* `test_hunter_job_search_api.py::test_off_without_key`, `::test_daily_cap`.

**R34 Search API request**
- The request is `GET https://jsearch.p.rapidapi.com/search?query=...&page=1&num_pages=1&date_posted=3days`.
  - The query is built from roles and the first location, at most 200 characters.
  - The headers are `X-RapidAPI-Key` and `X-RapidAPI-Host`.
- `fetch.guarded_get(..., headers=)` accepts headers only for host
  `jsearch.p.rapidapi.com`, and only names starting `X-RapidAPI-`. Anything else raises
  `FetchRefused`.
- The key never appears in logs or events.
- Decisions made at implementation (2026-10-29):
  - The query joins the roles with ` OR `, then adds ` in ` and the first location.
    Later roles are dropped first to fit 200 characters.
  - `jsearch.p.rapidapi.com` is not on `fetch.host_allowed`'s list. `guarded_get`
    reaches it only with headers, through `jsearch_allowed` (path `/search` exactly),
    and refuses any 3xx (`redirect_refused`), so the key never follows a `Location`.
    `_guarded` refuses extra headers on any request that follows redirects.
  - A header name is `[A-Za-z0-9-]` and starts `X-RapidAPI-` (in any case). Its value is
    printable ASCII of 1 to 512 characters.
  - Logs carry `loggable(url)` (no query string), the search id, a status and counts.
- *Check:*
  - `test_hunter_fetch.py::test_headers_only_for_jsearch`;
  - `test_hunter_job_search_api.py::test_key_not_logged` (captured structlog output).

**R35 Search API results**
- For each result, an apply link that classifies to a form or portal vendor is preferred.
  It is ingested like R77, with `source='search'` and `source_kind='search_api'`, and its
  board is harvested (`origin='search_api'`).
- A LinkedIn-only result is ingested as a `linkedin` posting, with the result's title,
  company and description. R8–R11 then apply.
- Any other result is ingested as `other`, with the result's description.
- Daily caps follow `HUNTER_DISCOVERY_MAX_NEW_PER_DAY` and the search's cap.
- Decisions made at implementation (2026-10-29):
  - Every result is matched against the search's criteria (`discovery.matches`) before
    it is ingested. The ghost, salary and sponsor filters then apply through
    `postings.ingest_discovered`.
  - A vendor result is taken only once its job has been read from that ATS
    (`postings.fetch_description`, at most 10 reads a call, with no transaction open
    across a read). The job's text, title, company and pay are then the ATS's, never
    JSearch's (security review, Medium: an auto mode could otherwise tailor and submit an
    application built from a third party's description). Before the read the result is
    matched without its keywords, and after it in full. A result whose ATS cannot be
    read, or that is past the read budget, falls back to its LinkedIn or Indeed link,
    then to its `other` link. With neither, it is dropped.
  - An Indeed-only result is handled like a LinkedIn-only one (an `indeed` posting for
    the employer match). R8 covers both, and an Indeed URL is never fetched.
  - A LinkedIn or Indeed result is never queued by the search: it stays `discovered`,
    and the employer match queues it on the employer's ATS. A vendor result (read from
    its ATS) or an `other` result follows the search's auto-queue.
  - A vendor result's posting is attached to its board (`board_id`) when Hunter keeps
    one, so later polls of that board track it. A portal vendor with no kept board
    (iCIMS, Taleo and the others) has none.
  - `search_api` follows count toward the 500-follow cap, as `directory_match` does
    (`board_registry.CAPPED_ORIGINS`).
  - Search API postings count against `jobs_per_day_searches` and the search's own cap
    (`postings.SEARCH_KINDS`), and in the status's found counts.
  - At most 20 results and 10 apply options per result are read. An apply link must be
    https, at most 2048 characters, with no credentials, whitespace or control
    character. A salary is kept only for an annual or unstated period, and a description
    under 100 characters counts as none.
  - The fixture follows JSearch's documented `/search` response shape, with names and
    ids replaced. It was written, not recorded from a live call, because the build
    environment has no key. The first live call is its real test.
- *Check:* `test_hunter_job_search_api.py::test_prefers_ats_links`,
  `::test_linkedin_result_goes_to_match` and `::test_caps`. The fixture
  `tests/backend/fixtures/hunter_search_api/jsearch_sample.json` is recorded once.

**R36 Worker isolation**
- `HUNTER_JOB_SEARCH_API_KEY` is added to the worker's forbidden environment, so the
  worker exits 78 when it is present.
- New tables `user_boards`, `company_lookups`, `board_imports` and `search_api_usage` are
  in `worker_grants.FORBIDDEN`.
- *Check:* `test_hunter_worker_isolation.py` (parametrized forbidden-variable list) and
  `test_hunter_worker_grants.py`.

### Cross-cutting

**R37 End-to-end acceptance**
- Two tests, each in Autonomous mode, after warm-up, with no call to a user-facing route
  after setup:
  1. **Alert → Greenhouse:** a LinkedIn alert `.eml` → `mail_sync.process_message` →
     `discovery.run_pass` (MockTransport Greenhouse board and job) →
     `autopilot.tailor_queued` (stubbed tailoring) → `auto_approve`. The application
     ends `scheduled`, with `executor='form_bot'` and an apply URL on
     `boards.greenhouse.io/embed/job_app`.
  2. **Pasted link → Workday:** `POST /hunter/links` with a LinkedIn URL whose
     MockTransport guest page carries an apply link on a harvested Workday tenant → the
     match → `auto_approve` creates the account and the application goes
     `awaiting_verification` → a verification mail → `promote_verified`. The application
     ends `scheduled (portal_bot)`.
- *Check:* `tests/backend/integration/test_hunter_employer_match_e2e.py`.

**R38 Migrations**
- One Alembic revision per phase, in a single chain from `e5f6a7b8c9d0`. New columns are
  nullable or have a server default.
- Each downgrade reverses its upgrade.
- *Check:* `alembic heads` prints one head, and `alembic check` reports no drift. CI runs
  the full upgrade/downgrade chain.

**R39 Docs**
- ADR-034 is appended, and its row is added to the table (with the next-number line set
  to 035).
- ADR-027's row and its egress list mention ADR-034.
- These docs are updated:
  - `docs/SECURITY.md`: the egress table (Workday POST, JSearch) and the checklist;
  - `docs/CONFIGURATION.md`: every new or removed setting;
  - `docs/DATABASE.md`: the new tables and columns;
  - `docs/API.md`: the new routes and fields;
  - `docs/BACKEND.md`: the new modules;
  - `docs/JAVASCRIPT.md`;
  - `docs/TESTING.md`;
  - `docs/OPERATIONS.md`: the directory import runbook, the JSearch key, and enabling the
    switches;
  - `README.md`, where its layout or commands change.
- *Check:* `grep -n 'ADR-034' docs/ADR.md docs/SECURITY.md`,
  `python3 scripts/check_docs.py`, and the docs-reviewer pass.

**R40 Gates**
- These all pass:
  - `ruff check server tests`
  - `PYTHONPATH=. pytest`
  - `npm run lint`
  - `npm test`
  - `python3 scripts/check_ui_standards.py`
  - `python3 scripts/check_docs.py`
- *Check:* the verifier re-runs them.

## 1. Architectural Impact & Component Overview
- **Impacted Layers:**
  - [x] **Frontend SPA:**
    - `frontend/js/hunter/hunter-labels.js`, `hunter-review.js`, `hunter-board.js`,
      `hunter-pipeline.js`, `hunter-profile.js`, `hunter-portal.js`,
      `hunter-automation.js`, `hunter-searches.js`;
    - `frontend/hunter.css` only for new chips or lists, using tokens only.
  - [x] **Backend API:**
    - new: `server/services/hunter/board_registry.py`, `board_resolver.py`,
      `employer_match.py`, `board_directory.py`, `job_search_api.py`;
    - changed: `links.py`, `postings.py`, `alerts.py`, `mail_rules.py`, `mail_sync.py`,
      `enrichment.py`, `discovery.py`, `fetch.py`, `autopilot.py`, `applications.py`,
      `portal_gate.py`, `portal_vendors.py`, `states.py`, `searches.py`;
    - routes: `hunter_routes.py` (switch), `hunter_automation_routes.py` (autonomous
      opt-in), `hunter_discovery_routes.py` (boards);
    - schemas: `server/schemas/hunter.py`, `hunter_discovery.py`;
    - settings: `server/config/settings.py`;
    - `server/main.py`;
    - worker: `server/hunter_worker/config.py` (forbidden env only);
    - `server/db/worker_grants.py`.
  - [x] **Database schema:** see §3.
  - [ ] **CI/CD:** none.

## 2. API Contract & Schemas
Every route sits on a Hunter router with `dependencies=[Depends(require_superuser)]`, and
every query is scoped to the caller's own rows.

- **`POST /api/hunter/applications/{id}/employer-switch`**
  - Request: `{version: int}`.
  - Response: `ApplicationDetailOut`.
  - Errors: 404 for an application that isn't the caller's; 409 `invalid_transition` or
    `version_conflict`.
- **`PUT /api/hunter/portal-automation/autonomous`**
  - Request: `{vendor: str, enabled: bool, consent_version: Optional[str]}`.
  - Response: `AutomationStatusOut`, whose per-vendor entry gains
    `autonomous_enabled`, `autonomous_consent_text`, `autonomous_consent_version` and
    `autonomous_expires_at`.
  - Errors:
    - 422 `unknown_vendor` or `portal_consent_required`;
    - 409 `portal_automation_disabled`, or `portal_automation_off` when the vendor's own
      opt-in is off;
    - 403 `step_up_required`.
- **`POST /api/hunter/boards`** (Phase B)
  - Request: `{url: HttpUrl}`.
  - Response: `BoardOut`.
  - Errors: 422 `unknown_board` or `boards_limit`; 429 `too_many_boards`.
- **`PATCH /api/hunter/boards/{id}`** (Phase B)
  - Request: `{muted: bool}`.
  - Response: `BoardOut`.
  - Errors: 404.
- **`GET /api/hunter/discovery/status`**: gains `known_boards` (Phase B),
  `employer_match: {enabled, matched_7d, pending}` (Phase A) and, in Phase D,
  `search_api: {enabled, calls_today, cap}`.
- **`ApplicationSummary` / `PostingOut`**: add, all optional:
  - `employer_match_state`;
  - `employer_target` (P2's vendor, set on aliased postings and on the moved
    application's original);
  - `found_on` (P1's target, for a moved application).
- **`SearchCriteria`**: `scope` (Phase B) and `use_search_api: bool = False` (Phase D).
- **`ProfileIn.enrich_retry_minutes`**: still accepted, and ignored.

## 3. Database Schema & Migration Plan
- **Revision A, on `e5f6a7b8c9d0`:**
  - `hunter.user_boards`:
    - columns `id`, `user_id`, `board_id` (FK `boards.id` ON DELETE CASCADE), `origin`
      String(16), `muted_at`, `created_at`, `updated_at`;
    - `CHECK origin IN (search, harvested, resolved, manual, directory_match, search_api)`;
    - `UNIQUE(user_id, board_id)` and the `owner_key`;
    - index `(board_id) WHERE muted_at IS NULL`.
  - `hunter.company_lookups`:
    - columns `company_key` String(200) PK, `status` String(8) (CHECK `found`, `none`,
      `error`), `boards` JSON, `probes` SmallInteger default 0, `checked_at`, timestamps.
  - `boards.origin` String(16), nullable.
  - On `postings`:
    - `employer_match_state` String(16), server default `unchecked` (CHECK in the R11/R12
      list);
    - `employer_checked_at`, nullable;
    - `employer_checks` SmallInteger, default 0;
    - `employer_twin` JSON, nullable;
    - index `(employer_match_state, created_at) WHERE target IN ('linkedin','indeed') AND duplicate_of_id IS NULL`.
  - The partial index uses both `postgresql_where` and `sqlite_where`.
- **Revision B:**
  - the `boards.ats` CHECK gains `workday`;
  - `boards.host` and `boards.site`;
  - drop `uq_hunter_boards_ats_region_token`, then create the two partial unique indexes
    (R26).
- **Revision C:**
  - `hunter.board_imports` (shaped like `sponsor_imports`): `source` String(12) (CHECK
    `common_crawl`, `csv`), `filename`, `sha256`, `rows_read`, `boards_added`,
    `boards_seen`, `imported_at`, and timestamps. Every run adds a row.
  - Partial index `ix_hunter_boards_directory (last_polled_at) WHERE origin = 'directory'
    AND disabled_at IS NULL`, which serves the sweep's lease query.
- **Revision D:** `hunter.search_api_usage(provider String(16), day Date, calls Integer,
  PK(provider, day))`.
- **Worker grants:** all four tables go into `FORBIDDEN`, so the worker gets no grant.
  The worker keeps its existing column grants on `postings` and `boards`.
- **Rollback:** production rolls back code, not schema. Every new column is nullable or
  defaulted, so the previous code runs on the new schema.

## 4. Frontend Implementation & DOM Contract
- Plain ES modules only, using `el()`, `field()`, `select()` and `button()` from
  `hunter-api.js`.
- All server strings go in through `textContent`, and no `innerHTML` is added.
- **Labels** (`hunter-labels.js`):
  - `EMPLOYER_MATCH_STATES`:
    - unchecked "Not checked yet"
    - matched "On the employer's site"
    - duplicate "Already on your board from the employer's site"
    - late "Also on the employer's site"
    - no_board "No employer board found"
    - no_match "Not found on the employer's board"
    - ambiguous "Several possible matches"
  - `BOARD_ORIGINS`:
    - search "From a search"
    - harvested "From a job you saw"
    - resolved "Found from the company name"
    - manual "Added by you"
    - directory_match "From the board directory"
    - search_api "From job search"
  - `employerLabel(item)` → "LinkedIn → Greenhouse (employer site)".
- `POSTING_VIAS.search_api` "Job search" (Phase D).
- **Searches form (Phase D):** a "Job search" fieldset with "Also look for this search on
  job sites once a day" (`criteria.use_search_api`), shown while `search_api.enabled`
  or while the search already uses it. A row describes such a search as "Also on job
  sites".
- **Design:** new chips reuse the existing `.hunter-tile-meta`/chip styles and tokens.
  Every button and toggle is at least 44 px.

## 5. Security & Rate Limiting Review
- **Rate limits:**
  - board adds are limited to 60 per hour and 500 per user;
  - resolver probes are budgeted per hour in the database;
  - JSearch calls are capped per day;
  - autonomous accounts are capped per day;
  - the directory sweep is budgeted per hour;
  - Workday is held to 5 pages and its job-description GETs are capped.
- **Secrets:** no secret is logged or returned. The JSearch key is a SecretStr, sent only
  as a header to its one host, and on the worker's forbidden environment.
- **CSP:** no inline-script change and no change to `index.html`.
- **Egress:**
  - the only new outbound host is `jsearch.p.rapidapi.com` (Phase D);
  - the only new method is a POST to Workday's `/wday/cxs/{t}/{s}/jobs` path;
  - LinkedIn and Indeed gain no new path;
  - the directory import makes no request.
- **Auth:** the new step-up gate is on the autonomous opt-in. Ownership is checked on
  every new route.
- **`security-reviewer`:** required, because egress, a credential header, consent and
  step-up, and autopilot authority all change.

## 6. Verification & Test Plan

| R-ID | Proof |
| :--- | :--- |
| R1 | `test_hunter_employer_match.py::test_harvest_*` |
| R2 | `test_hunter_links.py::test_board_root_urls_name_their_board`, `::test_lookalike_hosts_name_no_board` |
| R3, R4 | `test_hunter_board_resolver.py` |
| R5 | `test_hunter_mail_rules.py::test_job_hints_*` with the alert fixtures |
| R6 | `test_hunter_alerts.py::test_alert_hints_are_stored_without_fetching` |
| R7–R13 | `test_hunter_employer_match.py` (the cases named in each requirement); `test_hunter_discovery.py::test_matched_twin_stays_open_then_closes` |
| R14 | `test_hunter_employer_match.py::test_switch_*`, `::test_autonomous_switches_late_by_itself` |
| R15 | `::test_vendor_apply_url_round_trips`; `test_hunter_discovery.py::test_greenhouse_apply_url_is_greenhouse_hosted`; `test_hunter_executors.py` |
| R16 | `test_hunter_enrich.py`; grep of `server/main.py` |
| R17 | `frontend/tests/hunter-profile.test.js`; `test_hunter_schema.py` |
| R18–R20 | `test_hunter_autopilot.py::test_autonomous_portal_*`, `::test_auto_all_portal_still_waits`, `::test_autonomous_account_cap`; `test_hunter_portal_gating.py::test_autonomous_*` |
| R21 | `frontend/tests/hunter-portal.test.js`, `hunter-review.test.js`, `hunter-board.test.js`, `hunter-automation.test.js` |
| R22 | `test_hunter_labels_contract.py` |
| R23–R25 | `test_hunter_schema.py`; `test_hunter_discovery.py` (named cases) |
| R26 | `test_hunter_discovery.py::test_workday_board_identity`; `alembic check` |
| R27 | `test_hunter_fetch.py::test_post_*` |
| R28 | `test_hunter_discovery.py::test_workday_*` |
| R29 | `test_hunter_discovery_routes.py`; `test_frontend_api_contract.py` |
| R30 | `frontend/tests/hunter-searches.test.js`; `check_ui_standards.py` |
| R31 | `test_hunter_board_directory.py` |
| R32 | `test_hunter_discovery.py::test_directory_sweep_*` |
| R33–R35 | `test_hunter_job_search_api.py`; `test_hunter_fetch.py::test_headers_only_for_jsearch` |
| R36 | `test_hunter_worker_isolation.py`; `test_hunter_worker_grants.py` |
| R37 | `test_hunter_employer_match_e2e.py` |
| R38 | `alembic heads`; `alembic check` (CI) |
| R39 | grep; `check_docs.py`; `docs-reviewer` |
| R40 | All gates |

```bash
ruff check server tests
PYTHONPATH=. pytest
npm run lint
npm test
python3 scripts/check_ui_standards.py
python3 scripts/check_docs.py --fix --show-tokens
```

## Delivery plan
Phases ship in order. Each phase ends with its gates green and a commit pushed to
`hunter-deep-review`. `verify` runs on the final tree, and on any phase the owner asks to
ship alone.

1. **A-1 Backend core** (`backend-implementer`; closes R1–R4, R7–R13, R15, R22 for backend)
   - Files: `links.py`, `board_registry.py`, `board_resolver.py`, `employer_match.py`,
     `postings.py`, `discovery.py` (calling the match and the parser URL), `states.py`,
     `settings.py`, `models/hunter/posting.py`, a new `models/hunter` UserBoard and
     CompanyLookup, revision A, `worker_grants.py`.
   - Tests: `tests/backend/hunter_helpers.py` (the shared `Vendor` moved there), new
     `test_hunter_board_resolver.py` and `test_hunter_employer_match.py`, plus extensions
     to `test_hunter_links.py`, `test_hunter_discovery.py`, `test_hunter_executors.py` and
     `test_hunter_labels_contract.py`.
2. **A-2 Alerts and enrichment** (`backend-implementer`, after A-1; closes R5, R6, R16)
   - Files: `mail_rules.py`, `alerts.py`, `mail_sync.py`, `postings.ingest_alert_link`,
     `enrichment.py`, `server/main.py`, `scripts/enrich_hunter_jobs.py`, the alert
     fixtures, `test_hunter_mail_rules.py`, `test_hunter_alerts.py`,
     `test_hunter_enrich.py`.
3. **A-3 Autonomous portal approval and switch** (`backend-implementer`, after A-1; closes
   R11 late, R14, R18–R20)
   - Files: `autopilot.py`, `applications.py` (switch), `portal_gate.py`,
     `portal_vendors.py` (autonomous consent text and version),
     `hunter_automation_routes.py`, `hunter_routes.py`, `schemas/hunter.py`,
     `test_hunter_autopilot.py`, `test_hunter_portal_gating.py`, and the e2e test (R37).
   - A-2 and A-3 run in parallel: their files are disjoint, and `postings.py` belongs to
     A-2 only.
4. **A-4 Frontend** (`frontend-implementer`, after A-1 and A-3 fix the API; closes R17,
   R21, R22)
   - Files: `hunter-labels.js`, `hunter-review.js`, `hunter-board.js`,
     `hunter-pipeline.js`, `hunter-profile.js`, `hunter-portal.js`,
     `hunter-automation.js`, `frontend/hunter.css` if needed, and the frontend tests.
5. **A-5 Docs** (`docs-implementer` + `readme-implementer`; part of R39). Phase A sections
   of ADR-034, SECURITY, CONFIGURATION, DATABASE, API, BACKEND, JAVASCRIPT, TESTING and
   OPERATIONS.
6. **Orchestrator:**
   - runs the gates, then `check_docs.py --fix --show-tokens`;
   - then `security-reviewer` and `backend-reviewer`/`frontend-reviewer`;
   - then commits and pushes Phase A.
7. **B** (`backend-implementer` then `frontend-implementer`; closes R23–R30)
   - Files: `schemas/hunter.py`, `searches.py`, `discovery.py`, `fetch.py`, revision B,
     `hunter_discovery_routes.py`, `schemas/hunter_discovery.py`, `hunter-searches.js`,
     and their tests. Docs follow.
8. **C** (`backend-implementer`; closes R31, R32)
   - Files: `board_directory.py`, revision C, the `discovery.py` sweep, and their tests.
     OPERATIONS runbook.
9. **D** (`backend-implementer`; closes R33–R36)
   - Files: `job_search_api.py`, `fetch.py` headers, revision D, settings,
     `hunter_worker/config.py`, `discovery.run_pass` hook, the fixture and its tests.
     SECURITY privacy note.
10. **Orchestrator** runs all gates (R40), then `security-reviewer`, then `verify` until
    `Final status: PASS`. It commits and pushes.

## Plan review (intent-planner §4)
- [x] Every intent goal maps to R-IDs:
  - harvest/resolver: R1–R4;
  - LinkedIn to ATS: R7–R15;
  - Autonomous with no approval: R11, R14, R18–R20, R37;
  - tokenless search: R23–R32;
  - paid API: R33–R36;
  - enrichment: R16–R17.
  No R-ID contradicts a non-goal. The amendments to R63, R78 and R95 are recorded in
  ADR-034 (R39).
- [x] Every R-ID has a check and a §6 row.
- [x] Every touched file is in a delivery step, and parallel steps A-2/A-3 share no file.
- [x] Every new endpoint names `require_superuser` and ownership.
- [x] Every model change has a migration step and a `docs/DATABASE.md` update (R39).
- [x] No `index.html` inline-script edit.
