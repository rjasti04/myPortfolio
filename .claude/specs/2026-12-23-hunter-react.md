# Technical Specification: Hunter in React, redesigned

**Date**: 2026-12-23
**Status**: Approved. Steps A to C are merged (#402, #403, #405); step D is in review (#407); step E is planned below
**Related Intent**: `.claude/intents/2026-12-23-hunter-react.md`
**Target Audience**: Owner, Work Sample

---

## Requirements & Acceptance Criteria

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R1 | Every capability of the live page is in the inventory (section 4) with its new place and step | Section 4 covers every module under `frontend/js/hunter/` |
| R2 | Production output is unchanged, but for one server fix in step B (section 2) | `git diff origin/main -- frontend server quant extension scripts/build.mjs .github/workflows/deploy.yml` is empty, or shows only `update_target_title` in `server/services/hunter/documents.py` |
| R3 | `apps/hunter` installs, type-checks, lints, tests and builds on its own, with base `/hunter/` | Its npm scripts pass; the built page names only `/hunter/` files |
| R4 | It imports only its own files, `shared/` and npm packages | `check:boundaries` |
| R5 | The page's policy is the live Hunter page's without the local API addresses: no inline script or style element | `tests/built/page.test.ts` on the built page; E2E fails on any console error |
| R6 | No `/hunter` request before `/auth/me` admits the account. Signed out, refused and unreachable each have their own state. A refusal from a Hunter route asks `/auth/me` again and ends in "no access" without looping | `session.test.tsx` |
| R7 | Signing out, signing in as somebody else (this tab or another) or losing access removes everything that was on the page and drops late answers | `session.test.tsx`, with an answer that arrives after the change |
| R8 | Nothing Hunter shows is written to web storage | `private.test.tsx` fails on any write other than the theme, the note names and the session |
| R9 | The labels and error sentences are the live ones and cover the server's codes | `tests/backend/unit/test_hunter_app_labels_contract.py`: every map equals the live one, which `test_hunter_labels_contract.py` holds to the server |
| R10 | Every API path the app calls is served | `tests/backend/integration/test_frontend_api_contract.py`, app part |
| R11 | Old addresses work: `#dashboard`, `#resumes`, `#profile`, `#answers`, `#searches`, `#mail`, `#vault`, and `?url&text&title&source` | `addresses.test.tsx` |
| R12 | A page that is not built yet says so and links to the live one. Once step E builds the last ones, the fallback goes and every page is checked as built | `shell.test.tsx` |
| R13 | A link is added by paste, share target, extension and bookmarklet, with the live rules for what is believed. A link that arrives early waits for admission, and is dropped on refusal | `intake.test.tsx`, `share.test.ts` |
| R14 | Today shows what needs the user, most urgent first: next steps, suggestions, follow-ups, setup. One part failing does not hide the others | `today.test.tsx` |
| R15 | Jobs lists every job with search, all the live filters, sorting, pages, list and board, and hides skipped ones until asked | `filters.test.ts` (the live cases), `jobs.test.tsx` |
| R16 | Skip, Reopen, "Move to" and bulk skip work, with Undo where the server offers it, a question before a closing move, and the job as it is now after a conflict | `jobs.test.tsx` |
| R17 | CSV and Excel downloads, named by the server, with the 5,000-row warning | `export.test.ts` |
| R18 | The job page does everything the review card does (section 4, B rows): each step the server allows, the one it waits for first, with its question, the version that was on screen and the job as it is after a conflict. Approve waits for every claim and names the package's hash. A package that changes while it is on screen has to be looked at again. A private answer is fetched when it is asked for and dropped when it is hidden | `job.test.tsx`, `detail.test.ts`, `private.test.tsx`; E2E: a review by keyboard, focus after a step, every moment of the page in both themes; `test_hunter_documents.py` for the hash |
| R19 | Resumes lists the base resumes, each with Default, Archived or "Could not be read", its file name, upload date, size and how many tailored copies it has. Make default, Retry reading, Rename (1 to 120 characters, in a field), Download and Delete work. Delete asks first and names the draft copies that go with it, or shows the server's reason why the resume cannot go. Tailored copies sit under their base resume with the copy's state and the job's status, Open job, Download, and Delete for a draft. Copies whose base resume is gone are under "Other tailored copies". Upload takes a PDF or Word file from the picker or by drop, an optional name, and "Make it the default" ticked. A warning stands while no resume is the default. Every change refreshes the list and Today's setup | `resumes.test.tsx` |
| R28 | Experiments lists every experiment, newest first, with its state, scope, dates and verdict in words, and per resume what was sent, what was answered and the rate with its 95% range. A running one has Stop and, once a resume leads, "Stop and make {name} active", each asked first. Start is offered only while none runs and two base resumes exist: a name of 1 to 80 characters, two or three resumes, a search to draw from (a search list that fails only loses the names), a minimum of 10 to 200, 20 by default | `experiments.test.ts` (the live module's cases), `resumes.test.tsx` |
| R29 | Translate takes a base resume or up to 20,000 pasted characters into a listed language. Its check reads in words and never blocks. A text translation has Copy, a resume one a Word download. LinkedIn writes a headline (220) and an About (2,600) from a chosen or the default resume, in a language and tone, each with a live count, Copy, the English version where another language was asked for, and the check in words. A note says Hunter never posts to LinkedIn. What the model wrote is shown as text only, and the pasted text and the results stay in memory for the session | `translate.test.ts` (the live module's cases), `resumes.test.tsx`, `private.test.tsx` |
| R30 | Insights has a window of 30 days, 90 days or a year, or a custom range of dates with the start no later than the end. It shows the response rate of what was sent ("—" with nothing sent), the funnel's seven stages, and the rate split by apply mode, rewrite level, source and base resume: a split with fewer than two parts is left out, a part with no value reads "Not recorded", and a resume is named, never shown by its id. Each window has its own empty state. Figures on screen stay, marked busy, until the new window's arrive | `insights.test.tsx` |
| R31 | Retargeting suggestions show the latest two-week report's period and each suggestion's title, rule, detail and evidence as a sentence. Its action opens Searches or Profile, or makes an experiment's winner the default after a question. Dismiss shows the report the server answers with. A server without the route (404) shows nothing there | `insights.test.tsx` (the live `evidenceText` cases) |
| R32 | Resumes' explanatory note can be hidden, and stays hidden under `hunter.notes.dismissed`, a list of note names. With storage blocked it stays hidden for the session | `notes.test.ts`, `private.test.tsx` |
| R20 | Profile, automation, AI model, Answers, step-up (D rows), in full as R33–R37 | R33–R37 |
| R21 | Searches, Email, Vault (E rows), in full as R38–R41 | R38–R41 |
| R33 | A sensitive action the server refuses with 403 `step_up_required` opens one step-up dialog: the account password, and the 6-digit code when `/auth/me` says two-step login is on. A grant retries the action once; Cancel leaves it undone and says so. One dialog is open at a time, and ending the session closes it. 403 `totp_required_for_step_up` says two-step login is not set up, and does not close the page as a refusal does (`isDenied` in `client.ts`). The password and code live only in the dialog, are cleared when it closes, and never reach the query cache, a draft, the address or web storage | `stepup.test.tsx`, `private.test.tsx` |
| R34 | Profile has About you (identity, contact, address with a country list, links, up to 20 regions from the catalog's codes, up to 200 skills with years and level) and Pace & budget (no-reply and follow-up windows, pace and per-company limits, next-slot preview; no AI budget field, as on the live page, whose form never draws the one its comment names), every field with the live page's limits, checked while typing. Save waits until all pass, and a field the server refuses says why beside it. Unsaved edits stay in memory while the user moves around the app, the page says so and offers Discard, and closing or reloading the tab asks first | `profile.test.tsx` |
| R35 | How Hunter works has the mode picker, rewrite level, auto fit score and cover letters. The automatic modes are offered only when the worker is enabled, otherwise they sit under "Coming later (Phase 2)". Choosing one shows the terms, which go on only with the box ticked, and Save sends `automation_terms_ack` (with a step-up when asked). Moving to Autonomous from another automatic mode asks again. The worker's state, the consent with its expiry and "Confirm again", the warm-up count, a pause in words with Resume (unless the account's lifecycle set it), "Pause everything" outside Copilot, and Autonomous's waiting list are shown. When the status cannot be read, the automatic modes stay unavailable | `automation.test.tsx` |
| R36 | AI model lists "System key" and each saved key with its model, region, last four characters, whether it reads files, its last error and its use ("1 call · 1,200 in / 340 out tokens"). Choosing one makes it active, and a refusal puts the previous choice back. Test probes a key again; Delete asks first. Adding one needs a step-up, and the key field is emptied before the request leaves, whatever the answer. Without a sealing key on the server, one sentence replaces the form; at the most keys allowed, the form is hidden. The key is never in the query cache, a draft, the address or web storage | `ai-keys.test.tsx`, `private.test.tsx` |
| R38 | Searches lists each saved search in words (criteria, paused or active, last match as a date) with its polling status from `/discovery/status`: boards, last and next check, jobs found in 24 hours, the last error in words, "Poll now". "New search" and Edit share one form with the live fields and limits (name required; roles, keywords, exclusions and locations as comma lists; minimum salary 0 to 10,000,000 in steps of 1,000, with a currency of three characters sent in capitals; at most 50 jobs a day; workplace; the three filters; "Where to look" with "Advanced: specific boards", at most 50 boards, each token matching `BOARD_TOKEN`). Edit sends only what changed, and says "Nothing changed." when nothing did. "Also look for this search on job sites once a day" is offered only while the server has the job search on, and a search that already uses it keeps the switch with a note. The H-1B filter notes when no sponsor data is loaded. A search with no boards says so and opens its editor at the boards. Delete asks first and says that jobs on the board stay. "Companies Hunter watches" lists the known boards newest first, each with a mute switch, and "Add a company by link" puts a new one at the top | `searches.test.tsx` |
| R39 | Email shows the operator access notice first, then one of four states, each with its own heading: not connected (the providers the server offers, the first marked Recommended: Gmail and Outlook sign-in, IMAP with an app password, forwarding), setup not finished (Continue or Cancel), connected, and needs reconnecting, whose Reconnect restarts the same provider and never disconnects. Disconnect asks first. Forwarding shows its address with Copy and the steps. Recent mail links to its job. Coming back from a sign-in (`?mail=` with a `reason`) says how it went in the live page's words, then takes `mail` and `reason` off the address. The IMAP app password lives only in its field and is emptied before the request leaves, whatever the answer | `email.test.tsx`, `private.test.tsx` |
| R40 | Vault shows the operator access notice, a purpose line, the accounts, then "Add a portal account", in that order. Adding one (import a password, or have one generated; for Oracle Recruiting Cloud and MyGreenhouse the password may be empty) and Rotate (to a typed or a generated password) save through a step-up when the server asks. A generated password is shown once, masked, with Show and Copy. Reveal, Export and Forget ask for a step-up; a revealed password is removed from the page after 30 seconds, and the live region hears "shown" once and "hidden again" once. Export asks first, downloads `hunter-portal-accounts.csv`, warns that it holds passwords in plain text, and downloads nothing if the session ended meanwhile. An error shows on its account's row, by Export, or in the add form. No password, revealed, typed or generated, nor the export, reaches the query or mutation cache, a draft, the address or web storage | `vault.test.tsx`, `private.test.tsx` |
| R41 | Above Vault's accounts, one consent card per portal vendor the automation status offers: its consent as plain text, "Experimental" where marked, MyGreenhouse reading statuses only. Enable goes on only with "I have read this and accept it" ticked, and a step-up when asked; Disable needs neither; "Confirm again" appears once the consent is 5 days or less from lapsing, or has. Under each vendor that applies, "Let Autonomous mode create employer accounts" has its own consent and expiry, and turning it on asks for a step-up. Each Workday account has "Let Hunter sign in" (on asks for a step-up) and "Check application status daily" with the last and next check | `portal.test.tsx` |
| R37 | Answers lists the catalog for the profile's regions with the saved answers: the key questions first with their progress and a done state, the rest by category. Each control is named by its question and sends what the server stores (an option's text, a list for several). A special-category question shows neither control nor value until Show, Hide takes both off the page, and it says that Hunter never sends that answer to the AI. Each save says how it went | `answers.test.tsx` |
| R22 | Keyboard and screen reader: one `h1` a page, focus after every action goes somewhere useful, results are announced, no serious axe finding in both themes | E2E on every page; `jobs.test.tsx` for focus |
| R23 | Works from 360 px up without sideways scrolling of the page | E2E, phone and 360 px |
| R24 | First load stays bounded | `check:budget` |
| R25 | CI builds and tests the app only when it, `shared/` or the live modules its tests read change, and required checks still report | `ci.yml` job; `tests/tooling` |
| R26 | Guard rails know the new paths | Risk paths, lockfile guard, session start, autopilot policy, Dependabot; tooling tests |
| R27 | Documentation matches, and says that the Portfolio conversion was dropped | `check_docs.py`, `check_agent_config.py` |

---

## 1. Structure

```text
apps/hunter/
  index.html          head and policy; a prepaint script sets the theme
  public/             .htaccess (own fallback and headers), prepaint, icon
  scripts/            size budget, boundaries
  src/app/            session gate, shell, addresses, theme, notices, questions
  src/api/            requests, error sentences, wire types, queries
  src/domain/         labels, filters, job helpers, shared links, export: no React
  src/ui/             buttons, panels, dialogs, menus, states, the trail
  src/pages/          one folder per page, loaded when first opened
  tests/unit  tests/built  e2e
```

**Session.** `SessionGate` asks `/auth/me`, then renders the admitted part of the app with a
`QueryClient` of its own. That part is keyed by the admission: when the session ends or
changes it is unmounted, and the client, the filters, the notices and every open dialog go
with it. An answer that comes later has nowhere to go.

**Requests.** `request(path, …)` over `shared/`'s `authenticatedFetch`. It throws a
`HunterError` with the status, the server's code and a sentence for the reader. A refusal
goes to the gate. A 401 whose renewal only failed for want of a connection is not a refusal.

**Server data.** One query per endpoint, shared by the pages that show it. A change answers
with fresh data for every page it touches, by invalidating those queries.

## 2. API Contract & Schemas
None added or changed.

**One fix, in step B.** `PATCH /hunter/documents/{id}/target-title` rendered the file again
but left the application's `package_sha256` as it was. An approval after it names the old
hash, so the worker stops before the click with `package_changed`, and a screen that still
shows the old headline can approve. The live page never gets that far, because its request
fails (section 4). This app's works, so the route now brings the hash up to date.

An approval can land while the file is rendered. The route therefore writes the document
only while it is unlocked, and the application only at the version it read, which goes up by
one. Whichever comes second gets a 409: `document_locked` for a late headline,
`version_conflict` for a late approval. While the job is being tailored again the route
answers `invalid_transition`, because tailoring ends with the version it began with, and the
draft is about to be replaced. No event is recorded: the approval's own event
already names the hash that it covers.

**Step C** calls only routes the live page calls: `/documents` (list, upload, `PATCH`,
`DELETE`, `/activate`, `/parse`, `/file`), `/experiments` (list, start, `/stop`),
`/searches` (names only), `/translations` (`POST`, `/docx`), `/linkedin-text`, `/metrics`
(`days`, or `start_date` and `end_date`) and `/insights/retargeting` (get, `/dismiss`). An
upload is multipart, so `respond` gains a `FormData` body, sent without a `Content-Type` of
its own. No server change and no new npm package (`package.json` and the lockfile stay as
they are).

**Step D** calls only routes the live page calls: `/step-up` (`POST`), `/profile` (get,
`PUT`), `/automation/status`, `/automation/confirm`, `/automation/pause`,
`/automation/resume`, `/discovery/status`, `/catalog?regions=`, `/answers` (get) and
`/answers/{question_key}` (`PUT`), and `/ai-keys` (get, `POST`), `/ai-keys/active` (`PUT`),
`/ai-keys/{id}/test` (`POST`) and `/ai-keys/{id}` (`DELETE`). The server asks for a step-up
on adding a key, turning an automatic mode on, "Confirm again" and Resume, and every grant is
spent by one action. No server change and no new npm package.

**Step E** calls only routes the live page calls: `/searches` (get, `POST`),
`/searches/{id}` (`PATCH`, `DELETE`), `/searches/{id}/poll-now`, `/discovery/status`,
`/sponsors/status`, `/boards` (`POST`) and `/boards/{id}` (`PATCH`); `/mail` (get,
`DELETE`), `/mail/google/start`, `/mail/microsoft/start`, `/mail/imap`, `/mail/forward` and
`/mail/messages`; `/vault/accounts` (get, `POST`), `/vault/accounts/{id}` (`DELETE`),
`/vault/accounts/{id}/reveal`, `/vault/accounts/{id}/rotate`, `/vault/export`,
`/automation/status`, `/portal-automation`, `/portal-automation/autonomous`,
`/vault/accounts/{id}/bot-access` and `/vault/accounts/{id}/status-checks`. Every id in a
path is `encodeURIComponent`'d. No server change and no new npm package.

**The mail sign-in comes back to the live page until the cutover.** Gmail and Outlook send
the browser to `HUNTER_APP_URL` (`/hunter.html` today). Step A already sends `?mail=` to
`/email`, so the cutover's pull request points `HUNTER_APP_URL` at `/hunter/` and nothing
else changes. Until then a sign-in started from the new Email page finishes on the live
page, which already handles it; step E tests the return on the new page with the address
the server will send after the cutover.

## 3. Database Schema & Migration Plan
None.

---

## 4. Feature inventory

Where each capability goes. "Step" is the delivery step in section 8.

| Live place | Capability | New place | Step |
| :--- | :--- | :--- | :--- |
| `hunter.js` | Sign-in, no access, unreachable, loading; re-check on sign-in changes in this or another tab; role and name; links to Admin and Quant by permission, and to the site; log out | Gate, account menu | A |
| `hunter.js` | Tabs with a fragment each, badge on Home, Refresh with a guard for unsaved edits | Navigation with counts, page addresses, Refresh | A |
| `hunter.js` | Light and dark from the site's choice | Same key, button in the shell | A |
| `hunter-share.js` | Paste form with Paste button, share target, extension, bookmarklet, result with "Open it" | "Add a job" in the frame of every page, and beside the next steps on a wide Today | A |
| `hunter-pipeline.js` | Figures: active, needs attention, with employers, each a filter | Summary on Today, linking to Jobs with the filter set | A |
| `hunter-pipeline.js` | Setup checklist, hidden when complete or not available | Today | A |
| `hunter-pipeline.js` | Next steps by urgency with the reason, pages, "Auto-fill details" | Today | A |
| `hunter-pipeline.js` | Suggestions from mail: accept (asks first where it closes or records), dismiss, decided elsewhere | Today | A |
| `hunter-followups.js` | Follow-ups due: draft, mail link, copy, sent, dismiss | Today | A |
| `hunter-pipeline.js`, `hunter-board.js` | List and board, groups, Closed fold, pages, age, fit, source, employer move, "No reply", `j`/`k` | Jobs | A |
| `hunter-filters.js` | Search, status and groups, attention, no reply, show skipped, eight more filters offered only where they can narrow, result line, clear | Jobs | A |
| `hunter-pipeline.js`, `hunter-board.js` | Skip, reopen, move with questions, undo, conflict, bulk skip | Jobs | A |
| `hunter-board.js` | CSV and Excel export | Jobs | A |
| `hunter-review.js` | Job facts, links, source, employer match, sponsor record with its disclaimer | Job page | B |
| `hunter-review.js` | Job text, fetch, paste, LinkedIn auto-fill | Job page | B |
| `hunter-review.js` | Tailor with base resume and rewrite level; changes, claims, coverage, warnings; PDF and Word; target headline | Job page | B |
| `hunter-review.js` | Approve with claims ticked and the package's hash, `Ctrl`+`Enter`; employer switch; applied; outcome; reopen; undo; skip; unschedule; resolve uncertain | Job page | B |
| `hunter-review.js` | Planned answers with sensitive ones shown on request; outreach drafts; sent claims; history; conflicts | Job page | B |
| `hunter-resumes.js` | Upload, parse, default, rename, download, delete, tailored copies with their job | Resumes | C |
| `hunter-experiments.js`, `hunter-translate.js` | Experiments; translation with its check, Word file; LinkedIn text | Resumes | C |
| `hunter-dashboard.js`, `hunter-insights.js` | Response rate, funnel, splits, window; retargeting suggestions | Insights | C |
| `hunter-stepup.js` | Password, and code, before a sensitive action | Dialog used by D and E | D |
| `hunter-profile.js` | About you, regions, skills, intake, mode, rewrite level, budget, pace, unsaved-edits guard | Profile | D |
| `hunter-automation.js` | Terms, consent, worker state, pause, resume, confirm, pace preview, waiting list | Profile | D |
| `hunter-ai-keys.js` | Own Bedrock keys: add, choose, test, delete, usage | Profile | D |
| `hunter-answers.js` | Key questions, categories, modes, sensitive answers | Answers | D |
| `hunter-searches.js` | Searches with criteria, boards, scope, caps, polling, job search; watched companies: add, mute | Searches | E |
| `hunter-mail.js` | Gmail, Outlook, IMAP, forwarding; setup, reconnect, disconnect; recent mail; return from sign-in | Email | E |
| `hunter-vault.js`, `hunter-portal.js` | Accounts: add, reveal for 30 seconds, rotate, forget, export; portal consent, Autonomous accounts, sign-in and status switches | Vault | E |
| `hunter-api.js` | Requests with the session; the server's codes as sentences; conflicts; no access told apart from a failure | `src/api/` | A |
| `hunter-api.js` | A question before a change, results read out, busy buttons, checked mail links, downloads | `questions.tsx`, `notices.tsx`, `src/ui/`, `src/domain/export.ts` | A |
| `hunter-api.js` | Fields that say what is wrong with them, a picker of several values, the calls for AI keys | `src/ui/Field.tsx`, which grows with each step that has a form; the last two in Profile | A–E |
| `hunter-labels.js` | The words for every status, reason, source, mode and provider | `src/domain/labels.ts`, without those of Network and Prep | A |
| `hunter-ui.js` | Notes that stay dismissed (`hunter.notes.dismissed`) | Same key | C |
| `hunter-network.js`, `hunter-prep.js` | Not on the live page since #349 | Left out: the owner decided on 2026-12-23 that they do not come back | – |

### Differences from the live page

Bugs found while reading it. The live page is not changed here; the owner is told.

| Step | Live page | New app |
| :--- | :--- | :--- |
| A | A 401 whose renewal failed only for want of a connection reads as "no access" | Says that it could not connect, and keeps the page |
| A | The figure "in progress" also counts jobs that are with employers | It counts those in progress, and the list it opens shows as many |
| A | A shared link is lost when the visitor has to log in first | It waits in the address for the log-in, until an account is let in or refused |
| A | "Skip selected" also skips jobs that a filter has hidden since they were ticked, and fails on more than 100 | Only what the filters still show counts, on every page. More than 100 go in turns |
| B | "Draft Outreach", "Copy Note", "Copy DM" and "Copy Email" do nothing | They work |
| B | Editing the target headline fails, because it is not sent as JSON | It works, in a field instead of a browser prompt, for as long as the copy is a draft |
| B | "Show answer" shows the private answer that is for every employer, also where one for this employer goes out | It finds the answer as the server does: this employer's, then the one for all, then one to a question in the same words. One that is not set to "saved" shows as declined, which is what Hunter does with it |

Changed on purpose, on the job page:

| Live page | New app |
| :--- | :--- |
| Location, pay and the parts of the fit score are not shown | They are, when the server has them, and so is the day the job came to each stage |
| "Skip" asks first | It does not ask. It offers Undo, as the list does |
| Tailoring says that it started | It says what came of it, also to a reader who has gone to another page |
| A pasted job description is lost when the page is left | It stays, in memory, until the session ends |
| `Ctrl`+`Enter` approves wherever the focus is | Not on a link, a button or a field, where it means something else |
| A package that was changed in another tab is refused when it is approved | That too. When the page has loaded the new one by then, the claims start over and Approve waits until "I have looked through it" |
| "You know N people" there | Left out, with Network |

Changed on purpose, on Resumes and Insights:

| Live page | New app |
| :--- | :--- |
| Experiments and Translate sit below the resume list on one long tab | Resumes has three parts, Your resumes, Experiments and Translate & LinkedIn, each with its own heading and address (`/resumes`, `/resumes#experiments`, `/resumes#translate`) |
| Bars drawn by the admin pages' bar list | Hunter's own bars, each with its number written beside it, so no bar is read by its length alone |
| The custom range is the site's date picker | Two date fields in a dialog |
| The empty Insights has "Go to Home" | "Open Jobs", where a job is marked as applied |
| A suggestion's action opens the Searches or Profile tab | It opens that page. Until steps D and E, that page says it is not built yet and links to the live one |

Changed on purpose, on Profile and Answers:

| Live page | New app |
| :--- | :--- |
| One form in three fieldsets, with AI model as a card below it | Profile has four parts, About you, How Hunter works, Pace & budget and AI model, each with its own heading and address (`/profile`, `/profile#automation`, `/profile#pace`, `/profile#ai-model`). AI model stays outside the form and its unsaved edits |
| Unsaved edits hold Refresh behind a question | They stay in memory while the user moves around the app, until saved, discarded or the session ends. Closing or reloading the tab still asks |
| The step-up is the live page's own modal | The app's dialog, with the same fields, rules and single retry |
| Answers' categories are chips | A category filter with a count on each |
| A step-up whose own request is refused for want of access says "That password or code was not accepted." | The dialog closes and the session asks `/auth/me` again, as every other refusal does (R6) |
| The pace preview says "Save to update it" but reloads only when the mode changes | It reloads after every save |
| Job intake is a fourth fieldset of the Profile form | It is a "Job intake" sub-heading under How Hunter works, same fields and wording |
| `/discovery/status` is asked on every Profile load | It is asked only in Autonomous mode, the one place that reads it |
| A field the server refuses is only marked | The server's words also appear beside it (a refused skill row gets only the sentence under Save, since blank rows are dropped) |
| Answers shows every question as unanswered when `GET /answers` fails | It says the saved answers could not be loaded, offers Try again, and shows no question to save over them |
| Vault puts account ids in a path as they are | Every id goes through `encodeURIComponent` |
| The IMAP app password field is emptied after the answer | It is emptied before the request leaves |
| A portal switch reloads the accounts and the automation status | It writes the status the server answers into the cache, and the account the switch changed |
| A board token's problem is one "Board N: …" alert above the boards | It shows beside that board's token field |
| Coming back from a mail sign-in that failed is said in the live region and in an alert | It is said once, in the alert; a success goes to the notice |
| A recent message's "View job" is a button | It is a link to `/jobs/{id}` |
| A step-up cancelled on Vault's Add, Rotate, Forget or a portal switch says nothing | It says "not saved" or "not changed", as step D's pages do; a cancelled Reveal or Export still says nothing |
| Export's plain-text warning goes to the live region | It stays beside the Export button |
| A mail sign-in may go to any `https:` address the server answers with | Only to `accounts.google.com` for Gmail and `login.microsoftonline.com` for Outlook |

---

## 5. Design

**Subject.** A long search on foot: Hunter follows many trails and says which one needs you
now. The look is park signage: painted boards, plain lettering, and blazes, the upright
painted marks that show a trail goes on.

- **Colour.** Hunter green for the frame and for actions. Blaze orange means one thing only:
  this waits for you. Blue means it is with the employer. Grey is closed. Never colour alone.
- **Type.** National Park for headings and figures, Public Sans for everything that is read.
- **The trail.** Each job carries six blazes: added, prepared, applied, reply, interview,
  offer. Painted ones are behind it, and the current one takes the colour of whose turn it
  is. It is the one ornament, and it says where the job is before its label is read.
- **Structure.** A side rail from 1024 px, with a count on what waits. Below that, a bar at the
  bottom with Today, Jobs, Searches and Insights, and a sheet for the rest.
- **Density.** Rows, not cards. A table from 1024 px, and two-line rows below.
- **Both themes** from the site's setting, each meeting WCAG AA.

## 6. Security & Rate Limiting Review
- [x] No raw HTML: ESLint refuses it, and React writes text.
- [x] Links from the server are used only as `https:`, `http:` or `mailto:`.
- [x] Session contract, step-up and consent rules unchanged.
- [x] Same request rate: no polling. A return to the tab refreshes data older than a minute.
- [x] `security-reviewer` on each step.

## 7. Verification Map

| ID | Test / gate | Command |
| :--- | :--- | :--- |
| R2 | Empty diff | as in the table |
| R3, R6–R8, R11–R17, R19, R28–R41 | Vitest, `tsc`, ESLint | `npm --prefix apps/hunter run typecheck && npm --prefix apps/hunter run lint && npm --prefix apps/hunter test` |
| R4, R24 | Boundaries, budget | `npm --prefix apps/hunter run check:boundaries && npm --prefix apps/hunter run check:budget` |
| R5 | Built page | `npm --prefix apps/hunter run build && npm --prefix apps/hunter run test:dist` |
| R9, R10, R25, R26 | Backend and tooling tests | `PYTHONPATH=. pytest tests/tooling tests/backend/unit/test_hunter_app_labels_contract.py tests/backend/integration/test_frontend_api_contract.py` |
| R22, R23 | Playwright | `npm --prefix apps/hunter run test:e2e` |
| R27 | Docs | `python3 scripts/check_docs.py && python3 scripts/check_agent_config.py` |

## 8. Delivery Plan

One draft pull request per step. Each is verified against the requirements it closes, and
R2–R12, R22–R27 for what exists by then.

| Step | Delivers | Closes |
| :--- | :--- | :--- |
| A | Package, design system, gate, shell, Today, Jobs, CI and guard rails | R1–R17, R22–R27 |
| B | The job page | R18 |
| C | Resumes and Insights (below) | R19, R28–R32 |
| D | Profile and Answers, step-up (below) | R20, R33–R37 |
| E | Searches, Email, Vault (below) | R21, R38–R41 |
| Then | The cutover, prepared as its own pull request. Merging it is the owner's approval | – |

**Step C, in order.** One draft pull request from `claude/great-babbage-951akp`.

1. `src/api/client.ts` (a `FormData` body), `src/api/types.ts`, `src/api/queries.ts`
   (documents, experiments, searches' names, metrics, retargeting), `src/lib/notes.ts`,
   `src/domain/experiments.ts`, `src/domain/translate.ts`, `src/domain/insights.ts`, with
   their unit tests ported from the live ones. Owner: `frontend-implementer`. R28–R32's
   domain cases.
2. `src/pages/resumes/` (list, upload, rename, copies, Experiments, Translate & LinkedIn) and
   `src/pages/insights/` (window, figures, funnel, splits, suggestions), any `src/ui/`
   piece they need (bars), routes in `src/app/App.tsx`, and `liveTab` taken off both pages
   in `src/app/pages.ts`. Owner: `frontend-implementer`, after step 1. R19, R28–R31.
3. `tests/unit/{resumes,insights,notes}.test.tsx`, `private.test.tsx` and
   `shell.test.tsx` brought up to date, and both pages added to `e2e/pages.spec.ts` (both
   themes, axe, 360 px). Owner: `frontend-implementer`. R8, R12, R22, R23.
4. `docs/MIGRATION.md`: the progress row. Owner: the orchestrator (one cell). The Network and
   Prep decision moves out of "Decisions waiting for the owner" in the removal's own PR
   (`.claude/specs/2026-12-23-hunter-remove-network-prep.md`), so the two branches do not
   edit the same lines. R27.
5. Gates (section 7), then `security-reviewer` (an upload, and model output on screen),
   then `verifier` on R2–R12, R19, R22–R32.

**Step D, in order.** One draft pull request from `claude/great-babbage-951akp`.

1. The shared layer: `src/api/types.ts`, `src/api/queries.ts` (profile, automation and
   discovery status, catalog, answers, AI keys), the mutations, the step-up dialog and the
   hook that asks and retries once (`src/app/`), `src/domain/` modules for what the live
   modules compute (modes, skills and regions, the pause in words, the pace preview, key
   use, the question control), with unit tests ported from the live ones; the
   `/profile` and `/answers` routes in `src/app/App.tsx` and `liveTab` taken off both in
   `src/app/pages.ts`, each page a stub that says it is loading. Owner:
   `frontend-implementer`. R33 and the domain cases of R34–R37.
2. `src/pages/profile/` (About you, How Hunter works with the terms, Pace & budget, AI model)
   and `tests/unit/{profile,automation,ai-keys}.test.tsx`. Owner: `frontend-implementer`,
   after step 1. R34–R36.
3. `src/pages/answers/` and `tests/unit/answers.test.tsx`. Owner: `frontend-implementer`,
   after step 1, beside step 2: neither touches the other's files. R37.
4. `tests/unit/stepup.test.tsx`, `private.test.tsx` and `shell.test.tsx` brought up to date,
   and both pages added to `e2e/pages.spec.ts` (both themes, axe, 360 px). Owner: the step 1
   `frontend-implementer`, after steps 2 and 3. R8, R12, R22, R23, R33.
5. `docs/MIGRATION.md`: the progress row. Owner: the orchestrator. R27.
6. Gates (section 7), then `security-reviewer` (the step-up, AI keys, consent and special
   answers), then `verifier` on R2–R12, R20, R22–R27, R33–R37.

**Step E, in order.** One draft pull request.

1. The shared layer: `src/api/types.ts`, `src/api/queries.ts` (searches, discovery and
   sponsor status, mail status and messages, vault accounts), the mutations (searches, boards,
   mail, vault, portal automation) using `useStepUp` from step D, `src/domain/` modules for
   what the live modules compute (a search's criteria in words, the board and field limits,
   the changed-fields patch, the polling status in words, the mail state and its words, the
   sign-in return, the reveal countdown, the consent states), with unit tests ported from
   the live ones; `liveTab` taken off Searches, Email and Vault in `src/app/pages.ts` and
   their routes in `src/app/App.tsx`, each page a stub that says it is loading. Owner:
   `frontend-implementer`. The domain cases of R38–R41.
2. `src/pages/searches/` and `tests/unit/searches.test.tsx`. Owner: `frontend-implementer`,
   after step 1. R38.
3. `src/pages/email/` and `tests/unit/email.test.tsx`. Owner: `frontend-implementer`, after
   step 1, beside step 2. R39.
4. `src/pages/vault/` (accounts and the portal pieces) and
   `tests/unit/{vault,portal}.test.tsx`. Owner: `frontend-implementer`, after step 1, beside
   steps 2 and 3. R40, R41.
   Steps 2 to 4 share no file. A new `src/ui/` piece goes in a new file named for its page's
   use; an edit to an existing `src/ui/` file is the step 1 implementer's, asked for in a
   report.
5. `private.test.tsx` (the IMAP app password, a revealed, typed and generated password and
   the export), `shell.test.tsx` and the three pages in `e2e/pages.spec.ts` (both themes, axe,
   360 px). Owner: the step 1 `frontend-implementer`, after steps 2 to 4. R8, R12, R22, R23.
6. `docs/MIGRATION.md`: the progress row. Owner: the orchestrator. R27.
7. Gates (section 7), then `security-reviewer` (the vault's passwords, reveal and export, the
   mail sign-in and its return, consent), then `verifier` on R2–R12, R21–R27, R38–R41.
