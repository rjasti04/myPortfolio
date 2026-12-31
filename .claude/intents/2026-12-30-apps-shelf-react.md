# Intent: The seven shelf apps, redesigned in React

**Date**: 2026-12-30
**Status**: Approved (owner, 2026-12-30: "Proceed with the redesign plan"); releases 1 (#453) and 2 (#468) live; release 3 built, being reviewed
**Companion spec**: `.claude/specs/2026-12-30-apps-shelf-react.md`

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [x] 1. Visitor / Recruiter: each app opens from the shelf and has seconds to show what it does
  - [x] 2. Portfolio as a Work Sample: seven pages with one engine-and-screen split
  - [ ] 3. Owner
- **Problem Statement**: `/json`, `/diff`, `/cron`, `/crypto`, `/ucl`, `/worldcup` and
  `/arcade` put their inputs, headers and tabs before the result a visitor came for.
  - On `/json` and `/diff` the result starts below the first screen.
  - `/crypto` asks which of five tabs you need before it shows anything.
  - Over 90% of the predictors' controls are under 32px tall, and their icons, fonts and
    flags come from three other hosts, so buttons go blank when those are blocked.
  - `/ucl` and `/worldcup` are two 3,600-line files that share most of their logic by copy.
  - The arcade's launcher never shows a game.

## 2. Goal
Each app opens on its result, works on a phone as well as on a desktop, and looks the way
the owner chose. Addresses, saved data and share links from today keep working. Everything
still runs in the browser with no network call.

## 3. Scope
- **In scope**: a new `apps/shelf/` holding all seven pages; the chosen directions:

  | App | Direction |
  | :--- | :--- |
  | JSON | C · Recipe |
  | Diff | C · Threads |
  | Cron & Regex | B · Dial |
  | Crypto | A · Bench |
  | Champions League | B · Centre circle |
  | World Cup | E · Flag pyramid, with F · Big match on phones |
  | Arcade | C · Cartridges |

  The features added and removed in spec section 4; light and dark for every app; the
  shelf's tiles and social cards; a CI job and guard rails; the cutover of each page;
  removal of the replaced files; the docs and an ADR.
- **Explicit Non-Goals**:
  - Any server, database or account feature. Nothing an app holds is sent anywhere.
  - Analytics in the apps. They have none today.
  - Real results in the predictors. They stay "what would you pick" tools.
  - New arcade games, or new rules or scoring for the six there are.
  - The Portfolio, Quant, Hunter or Admin, beyond the links and tiles that name the apps.

## 4. Constraints
- **Standing decisions**:
  - **ADR-001** (vanilla `frontend/`): this argues against it for these seven pages, at the
    owner's request on 2026-12-30. The Portfolio itself stays vanilla. ADR-041 records it.
  - **ADR-039**: the app lives in `apps/`, imports nothing from another app or from
    `frontend/`, and replaces a page only on a cutover the owner approves.
  - **ADR-016**: no third-party asset. The predictors stop being its exception.
  - **ADR-040**: it left the standalone apps' colours for a separate decision. This is it.
    Crypto takes the Instrument look; the other six have looks of their own.
- **Other constraints**:
  - Five pages forbid every connection (`connect-src 'none'`). All seven will. That policy is
    what makes "stays in this browser" true, so it is never loosened.
  - `style-src 'self'` stays, so served HTML carries no `style` attribute.
  - The service worker keeps serving the pages offline.

## 5. Decisions
| Decision | Alternative rejected | Reason / ADR weighed |
| :--- | :--- | :--- |
| Hybrid: React for screens, framework-free TypeScript for engines, canvas for the games | React throughout | The parsers, diff, cron and hash code hardly touches the page and has tests. A 60 fps loop gains nothing from React |
| One app with seven HTML entries | Seven apps | One install, one CI job, and React is downloaded once for all seven |
| One predictor engine with two tournament configs | Port both files | Ordering, picks, undo, sharing and saving are the same rules with different tables |
| `react` and `react-dom` are the only runtime packages | Router, query, menu or drag libraries, as in Admin | No routes and no server data. Native `<dialog>`, `<select>` and pointer events cover the rest |
| CSS Modules and tokens per app | Tailwind, as in Admin and Quant | Seven looks that share almost no utilities; and the engine of each page's CSS stays with it |
| Prerender each page, then hydrate | An empty root, as in Admin | First paint and search text matter to visitors, and today's pages have both |
| Three releases, each a pull request and a cutover | All seven at once | A fault is found in two or three pages, not seven, and each release can be reverted alone |
| World Cup flags bundled from `flag-icons` (MIT) | FlagCDN, as today | ADR-016, and flags still show offline |

## 6. Assumptions
- "Add or remove functionality if needed" covers spec section 4. Anything removed is listed
  there by name, so the owner can strike a line before saying "Proceed".
- The mocks fix the look and layout. Sample picks, scores and texts in them are not content.
- Dark versions of the five directions drawn only in one theme are derived from the mock and
  shown to the owner as screenshots before that page's cutover.
- The verifier's hook cannot run an app's npm scripts. As for Hunter and Admin, their output
  goes in its brief and CI's app job is the evidence.

## 7. Impacted Layer Matrix & Quality Gates
- [x] **`apps/shelf/`** (new): `typecheck`, `lint`, `test`, `build`, `test:dist`, `check:budget`, `check:boundaries`, `test:e2e`
- [x] **Frontend SPA** (`frontend/`): `npm run format:check` && `npm run lint` && `npm test`
- [ ] **Backend API**: one line of `server/config/resume_context.py`, if it calls the World Cup predictor retired: `ruff check server tests` && `PYTHONPATH=. pytest`
- [ ] **Database**: None
- [ ] **Hunter worker / extension**: None
- [x] **CI/CD** (`ci.yml`, `deploy.yml`, `dependabot.yml`, `pr-autopilot.json`): the orchestrator's own
- [x] **Agent config** (`.claude/`, `.agents/`, `AGENTS.md`): `python3 scripts/check_agent_config.py`
- [x] **Docs / Hashes**: `python3 scripts/check_csp_hashes.py` && `python3 scripts/check_docs.py`

## 8. Risks & Mitigations
- **Performance / Asset Size Impact**: React adds about 60 KiB gzipped to a first visit, about
  three times a small tool's script today. It is one shared file, cached across the seven
  pages; each page has its own budget (R17).
- **API Cost / Rate Limits**: None.
- **Security / Authentication**: no auth. Pasted text reaches the page only as React text
  nodes; R4 and R5 hold the policy and forbid raw HTML. `security-reviewer` reads each release.
- **Data / Rollback**: storage keys and link formats are read as they are today (R2, R3).
  Reverting a release brings the old page back with the visitor's data intact.
- **A look that is hard to use**: the dial, the ribbons and the circle each have a plain
  control that does the same job (fields, a unified list, a tie list), tested by keyboard.
