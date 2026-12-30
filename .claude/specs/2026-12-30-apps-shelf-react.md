# Technical Specification: The seven shelf apps in React

**Date**: 2026-12-30
**Status**: Approved (owner, 2026-12-30); releases 1 (#453) and 2 (#468) live; release 3 built, being reviewed
**Related Intent**: `.claude/intents/2026-12-30-apps-shelf-react.md`
**Target Audience**: Visitor / Recruiter, Work Sample

---

## Requirements & Acceptance Criteria
"Live" means the page `frontend/` serves today. "Every page" means the pages of the release
being verified.

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R1 | Each page answers at its address of today, and `/regex`, `/encode`, `/yaml`, `/jsonpath`, `/patch` and every live `#tab` open the part that does that job | e2e opens each address and finds its heading |
| R2 | Data saved by the live page is read: `rj-json:*`, `rj-diff:*`, `rj-inspector:state`, `rj-crypto:*`, `rj-arcade:*`, `ucl-predictor-state`, `predictor-state`, their `:own` copies, and `theme` | Tests load fixtures written by the live code |
| R3 | Share links made by the live page open the same state: `/cron?expr=`, `?pattern=&flags=&text=`, `/crypto?format=&gen=&batch=&len=`, `/ucl?s=`, `/worldcup?s=` | Tests decode links recorded from the live code; a new link decodes in the live code |
| R4 | Every page ships today's policy, with `connect-src 'none'`, and makes no request to another host | `test:dist` reads the policy; e2e fails on any other-host request |
| R5 | No `dangerouslySetInnerHTML`, `innerHTML` or `eval` in the app, and no `style` attribute in served HTML | ESLint rule; `test:dist` |
| R6 | Engines import no React and touch no DOM, and every live engine test is ported and passes | `check:boundaries`; the ported tests |
| R7 | On `/json`, `/diff`, `/cron` and `/crypto` the result is inside the first 844px at 390px wide, and the first 768px at 1360px wide, with the sample loaded | e2e measures the result's position |
| R8 | JSON: the steps in section 4 can be added, removed, reordered and saved; a failing step names its line and pauses those under it; a saved or shared recipe never holds the document | Unit and e2e |
| R9 | Diff: ribbons join the lines the engine paired; under 900px the unified list replaces them; prose compares by word; applying a patch gives the live result | Unit on ribbon geometry; e2e; ported patch tests |
| R10 | Cron: dial, fields, sentence and run list always agree, including hour ranges, steps and lists; a run the clock change skips or repeats is marked | Property test over 500 schedules; daylight-saving fixtures |
| R11 | Crypto: one text gives every encoding and digest at once; a pasted digest is matched; an HS256, HS384 or HS512 signature is checked with a key that is never stored or shared | Unit with published vectors; storage and URL asserted empty of the key |
| R12 | Predictors: both run on one engine; every state the live page can reach gives the same pairings; undo and redo; a picture can be saved | Golden pairings recorded from the live pages, 200 random states each |
| R13 | World Cup: the pyramid above 640px, one match at a time at 640px and under, with the pyramid as its last step; flags come from this site | e2e at 1360 and 390 |
| R14 | Arcade: all six games play by keyboard, touch and on-screen buttons; scores and mute carry over; leaving the tab pauses | e2e per game; ported tests |
| R15 | No serious or critical axe finding in light or dark; text at 4.5:1; every control reachable by keyboard; targets at least 44px on touch, except ticks inside a drawing that has a list beside it | axe and a size check in e2e |
| R16 | No sideways page scroll at 320, 390, 768, 1024 and 1360px | e2e |
| R17 | First load per page, gzipped: JS 110 KiB with React, CSS 14 KiB, fonts 60 KiB, pictures 110 KiB | `check:budget` |
| R18 | A page works offline after one visit | e2e with the built service worker |
| R19 | At a cutover the live files leave `frontend/`, nothing links to them, and the deploy fails if a page is missing | `impact-reviewer`; build tests; the release check in `deploy.yml` |
| R20 | Before each cutover the owner sees screenshots of its pages at 390 and 1360px, light and dark | Sent in the session |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Frontend SPA: tiles, links; the seven pages leave at cutover
  - [ ] Backend API: one descriptive line at most
  - [ ] Database Schema
  - [ ] Hunter worker or extension
  - [x] CI/CD & Deploy
  - [x] Docs & README
  - [x] Agent config
- **Components**:

```text
apps/shelf/
  json.html diff.html cron.html crypto.html ucl.html worldcup.html arcade.html
  src/engines/   json/ diff/ cron/ regex/ crypto/ bracket/   no React, no DOM
  src/games/     engine, input, audio, six games             canvas, no React
  src/shell/     header, app switcher, theme, toast, undo, share, drop zone
  src/apps/      one folder per page: screens and CSS modules
  src/assets/    fonts, flags
```

- Vite builds at base `/` with assets in `/shelf/`. The release step copies the output over
  `dist/`, so `/json` is still served from `json.html` by the rule in `.htaccess`.
- `scripts/build.mjs` stops building a page in the same change that starts shipping it.
- Each page registers a worker of its own, `/shelf-sw.js` with the page's address as its scope.
  The portfolio's `sw.js` leaves the shelf's addresses alone, as it does Admin's, so no page is
  kept twice (amended 2026-12-30, while building release 1).
- A visitor's own pattern runs in a web worker and is stopped after a second: a running pattern
  cannot be interrupted, and a link can carry one. The file is `/cron-search.worker-<hash>.js`,
  outside `/shelf/`, because a browser asks an offline worker only for workers in its scope
  Its response carries `default-src 'none'`, and a pattern over 2,000 characters is not explained
  part by part, because that runs on the page (added 2026-12-30, after the security reviews).

---

## 2. API Contract & Schemas
None. No route is called, added or changed.

---

## 3. Database Schema & Migration Plan
None.

---

## 4. Frontend Implementation

### Every page
The same small header: back to the portfolio, app switcher, share where it applies, light or
dark. Clearing anything offers Undo, which stays until the visitor types on. The keys pressed
alone (`/`, `?`, `1` to `9`) can be turned off for all apps, kept as `rj-shelf:shortcuts`. The
About tabs become one "How it works" sheet per app, with today's limits kept word for word.

### What changes in each app
"Kept" is everything the live page does that is not listed as removed.

| App | Added | Removed |
| :--- | :--- | :--- |
| JSON | Steps you can reorder; saved recipes; a link that shares a recipe but never the document; YAML and CSV recognised on paste | The five tabs; the Bracket path style, which JSONPath covers; "Use as document" |
| Diff | Ribbons between the sides; a list of changes to jump by; two files dropped at once; compare by word for prose | The context-lines menu: unchanged parts fold and open on a click |
| Cron & Regex | A dial you can drag; day buttons; clock-change warnings; a preview of replacing matches | The five drop-down menus: fields are typed, with suggestions |
| Crypto | Everything at once from one text; check a digest; check a JWT signature; paste is recognised | Three of the four sample buttons; the separate uppercase switches, now one |
| Champions League | Table and circle together; undo; save a picture | The three tabs; the title banner; three outside hosts |
| World Cup | Flag pyramid; match view on phones; undo; save a picture | The same three; "retired" wording on the shelf |
| Arcade | On-screen pad and buttons; live game pictures on the cartridges; pause when you leave the tab | The separate launcher screen; the "New" labels |

### Release 1: what differs from the old pages, and why
Found while the engines were ported (2026-12-30). Everything else gives the old result.

| Where | The old page | Now |
| :--- | :--- | :--- |
| Cron, when an hour is skipped | Listed a daily 02:30 job at 01:30 that day, and a half-hourly one twice in the hour before the jump | The daily job runs once, at the jump, and is marked; the half-hourly one goes straight on |
| Cron, when an hour repeats | A half-hourly job lost the second hour | It runs in both. A job at a fixed time runs the first time only. Both are marked |
| Cron, `7/2` as a weekday | Accepted, and never ran | `7` is Sunday wherever it stands |
| Cron, a number with letters after it | `5x` was read as 5 | An error, so that a slip is seen |
| Cron, time zone | Chosen from a menu and forgotten on the next visit | In the link as `tz` and stored as `cronZone`, only once chosen |
| Regex, a link with no flags or no text | Opened with the visitor's own | Opens as it was shared |
| Regex, a pattern that never finishes | Froze the tab | Stopped after a second, and said so |
| Regex, a link to a long text | Left the text out without a word | Says that it is left out |
| Regex, named groups | In `(a)(?<x>a)` the name went to group 1, whose text was the same | A name belongs to its own group |
| Crypto, `&#x110000;` | The decoder threw | Left as it was typed |
| Crypto, half an emoji | The URL encoder threw | Encoded as the replacement character |
| Crypto, a link where no format was used | Named Base64 | Names none, so no row is pointed out |
| Crypto, files | Turned into a data address | Also digested, from their bytes |
| Crypto, "How it works" | Said that JWT signatures are not checked | Says which are |

### Release 2: what differs from the old pages, and why
Found while the engines were ported and the pages built (2026-12-30). Everything else gives
the old result.

| Where | The old page | Now |
| :--- | :--- | :--- |
| JSON, a member named `__proto__` | Lost on repair, key sort, YAML and CSV | Kept |
| JSON, repair of a large file | Counted the lines again for each repair, and froze | One pass |
| JSON, repair | Offered beside the error | A step of the recipe |
| JSON, a query such as `$..*..*..*`, or `$..*[?(@ == $)]` | Could fill the memory, or hold the tab for minutes | Stopped, and said so. A query holds 2,000 characters |
| JSON, a document nested too deeply | Failed without a word | Says so |
| JSON, YAML it cannot read | Lines were dropped in silence | Each is named with its line, and tabs are refused. Flow documents, `- -` and quoted keys in a list are read |
| JSON, the old tabs | `#format`, `#query`, `#tree`, `#convert`, `#compare`, `#about` | Open the recipe with that step, or the sheet. The query's path style is read from the query itself |
| JSON, TypeScript | Named the type `Root` unless told | Takes the name from the query, unless told |
| JSON, compare | Both sides JSON | Either side may be YAML or CSV |
| JSON and Diff, "Remember" | Kept nothing, or the text from before, on the visit it was switched on | Kept as it is typed, and says when the browser has no room |
| JSON and Diff, samples | Longer | Shortened, so that the result is in the first screen |
| Diff, a removed line `-- x` or an added one `++ x` in a patch | Read as a file header | A line like any other |
| Diff, the signature `git format-patch` writes | Refused | Accepted |
| Diff, a large comparison | Past its limit it lined up on the first 40 shared lines only, and called the rest changed | Lines up on every line both sides hold once |
| Diff, a long result | Stopped at 5,000 rows | Drawn in parts, with "Show more" |
| Diff, a patch of several files | One list | One file at a time, chosen by name |
| Diff, thousands of long changed paragraphs | Froze while the words in each were marked | Marked up to a limit they share. The rest are shown as whole changed lines |
| Diff, a patch to a text of very many lines | Failed without a word | Applied |
| Diff, prose | Compared by character | By word, noticed by itself, and a switch in Options |
| Diff, files | Opened one at a time, unnamed in the patch | One or two at once, the older one as the original, and named in the patch |
| Diff, first visit | Two empty boxes, and an empty Patch tab | The example, compared, and an example patch |
| Diff, "Clear all" | Asked for a second press, and dropped the settings too | "Clear" on each side, with Undo. What was kept of the texts goes with it, the settings stay |
| JSON, "Clear" | Emptied every field and dropped all that was kept | "Clear" empties the document, and "Forget everything" drops what is kept. Both with Undo |
| Diff, line ends | Nothing | Says when the sides end their lines differently, or one lacks the last line break |

### Release 3: what differs from the old pages, and why
Found while the engines were ported and the pages built (2026-12-30). Everything else gives
the old result.

| Where | The old page | Now |
| :--- | :--- | :--- |
| World Cup, third places | Right after "Random Fill" they were taken in a shuffled order, until the page was loaded again | Always in the order of the groups, as after a reload |
| Both predictors, a code that cannot be right | A team twice, or more than eight third places, was let in | Refused |
| Both, a link that cannot be read | Dropped without a word | Says "That link does not hold a bracket, so this is your own." |
| Both, a shared link opened over a bracket nobody had touched | Put the untouched one aside as the visitor's own | Nothing is put aside |
| Both, changing a place that undoes later picks | Dropped them, and named it in a toast | Says how many, with Undo |
| Both, "Reset" | Asked for a second press | "Start over" is one press, with Undo |
| Both, keyboard | Arrows on a row | The same, and undo and redo have keys. Escape leaves a drag |
| Both, saving | On every render | Only when something changes |
| Champions League, flags | Pictures from another host | The country's name |
| World Cup, flags, fonts and icons | Three other hosts | This site's own files |
| World Cup, an open place | "TBD" | The flags of the teams that can still reach it, small, with "1 of 8" |
| World Cup, groups | Cards with rows | On a desktop, rows of flags that are pressed, dragged or moved by arrow keys; a switch in each group says whether its third place goes through |
| Arcade, opening it | A launcher, and a game started at once | The console on top and the cartridges under it. Every game waits for Start |
| Arcade, the starting press | A move in every game | It only starts Tetris and Stack; in the other four it is the first move, as before |
| Arcade, pausing | When the tab or the window lost the visitor, and it held the keyboard inside the game | Also when the keyboard leaves the console or a sheet opens; Tab moves on as on any page |
| Arcade, a run that is never finished | Its score was lost | Kept when the run pauses. "Personal best" compares with the best before the run |
| Arcade, "Clear my scores" | Shown once there was a score, behind a second press | Always there, one press, with Undo |
| Arcade, the rules of Breaker | Said that a lost ball ends the run | Says that the third one does, which is what it always did |
| Arcade, the rules of Flapper | Said that the ceiling ends the run | Does not name it: the ceiling has only ever stopped the orb |
| Arcade, the Back button | Left the game | Leaves the page: a chosen game changes the address without adding a step |
| Arcade, Stack | The camera moved by frame | By time, so it is the same on every screen |
| Arcade, the screen | Drawn as wide as the page | 4 by 3, and 4 by 5 on a phone. Level and lines stand above it |

### Behaviour that needs stating
- **Cron dial**: it draws the hours and minutes the engine returns, so any schedule can be
  shown. Dragging writes a plain range or a list to the hour field. Day of month and month
  stay as fields under it.
- **Diff on a phone**: the unified list with the same colours, and the change cards on top.
- **Circle on a phone**: the circle is a summary, and ties are picked in the list under it.
- **World Cup match view**: groups first (drag or arrows), then third places, then one match
  at a time from the last 32 to the final.
- **Arcade buttons**: each game names the ones it uses; the others are not drawn.

- **State**: React state and reducers in each page; storage through one guarded helper that
  survives blocked storage.
- **Accessibility**: every drawing (dial, ribbons, circle, pyramid lines) is decoration with a
  real control or list beside it. Reduced motion is respected.

---

## 5. Security & Rate Limiting Review
- [x] Rate limits: not applicable, no endpoint.
- [x] No secrets logged, stored or shared: HMAC and JWT keys live in memory only (R11).
- [x] Inline script: the theme script is a file, as in Admin; no hash is added.
- [x] `security-reviewer` runs on each release: the CSP moves file, and pasted text is shown.

---

## 6. Verification Map

| ID | Test / gate | Command (in `apps/shelf`) |
| :--- | :--- | :--- |
| R1, R7, R13–R16 | `e2e/*.spec.ts` | `npm run test:e2e` |
| R2, R3, R12 | `tests/carry-over/*`, fixtures recorded from the live pages before they move | `npm test` |
| R4, R5 | `tests/built/pages.test.ts`, ESLint, e2e request guard | `npm run test:dist`, `npm run lint` |
| R6 | Boundary script, ported engine tests | `npm run check:boundaries`, `npm test` |
| R8–R11 | Unit tests per engine and page, e2e | `npm test`, `npm run test:e2e` |
| R17 | Budget script | `npm run check:budget` |
| R18 | `e2e/offline.spec.ts` | `npm run test:e2e` |
| R19 | Root build tests, tooling tests, `impact-reviewer` | `npm test` at the root, `PYTHONPATH=. pytest tests/tooling` |
| R20 | Screenshots in the session | Review |

Root gates, once per release after the last edit: `npm run format:check`, `npm run lint`,
`npm test`, `python3 scripts/check_ui_standards.py`, `python3 scripts/check_agent_config.py`,
`python3 scripts/check_csp_hashes.py`, `python3 scripts/check_docs.py`.

---

## 7. Delivery Plan
Three releases. Each one ends with the verifier's PASS, the owner's look at the screenshots,
and a pull request whose merge is the cutover of its pages.

| Step | Files | Owner | Closes |
| :--- | :--- | :--- | :--- |
| 1.1 Record fixtures: saved states, share links and pairings from the live pages | `apps/shelf/tests/carry-over/` | orchestrator | R2, R3, R12 (inputs) |
| 1.2 App frame, shell, scripts, tests, CI job, guard rails, ADR-041 | `apps/shelf/`, `.github/`, `.claude/`, `docs/ADR.md` | orchestrator | R4–R6, R17 |
| 1.3 **Release 1**: Cron & Regex, Crypto | `src/engines/{cron,regex,crypto}`, `src/apps/{cron,crypto}` | orchestrator | R7, R10, R11 |
| 1.4 Tiles, cards, build, deploy; remove the two old pages | `frontend/`, `scripts/`, `deploy.yml` | orchestrator | R1, R18, R19 |
| 2.1 **Release 2**: JSON, Diff | `src/engines/{json,diff}`, `src/apps/{json,diff}` | `frontend-implementer` | R7–R9 |
| 2.2 As 1.4 for the two | as 1.4 | orchestrator | R1, R18, R19 |
| 3.1 **Release 3**: the bracket engine, then Champions League and World Cup | `src/engines/bracket`, `src/apps/{ucl,worldcup}` | `frontend-implementer` | R12, R13 |
| 3.2 Arcade | `src/games`, `src/apps/arcade` | `frontend-implementer` | R14 |
| 3.3 As 1.4 for the three; remove `app-shared` and the predictors' exceptions (`app-chrome.css` went with release 2) in the hooks and `AGENTS.md` | as 1.4, `.claude/`, `.agents/`, `AGENTS.md` | orchestrator | R1, R18, R19 |
| Every release | Changed files | `security-reviewer`, `impact-reviewer`, `performance-reviewer`, `frontend-reviewer` | — |
| Every release | `docs/`, `README.md` | `docs-implementer`, `readme-implementer` | — |

Release 1 comes first because its engines are the cleanest and its pages the smallest, so the
frame is proven on them.
