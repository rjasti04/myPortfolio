# Intent: The Instrument look

**Date**: 2026-12-29
**Status**: Approved
**Companion spec**: `.claude/specs/2026-12-29-instrument-look.md`

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [x] 1. Visitor / Recruiter
  - [x] 2. Portfolio as a Work Sample
  - [ ] 3. Owner
- **Problem Statement**: The owner wants the portfolio to look new without a new
  structure. Three looks were mocked on the real pages; the owner chose "B", asked for its
  dark version, asked that colour palettes keep working, and approved the build with a
  light header on 2026-12-29.

## 2. Goal
The portfolio reads as a precise instrument: neutral greys, one signal colour, solid
panels, small radii and one typeface (Geist). It does so in both themes, and in any
palette a visitor or the owner picks the text stays readable.

## 3. Scope
- **In scope, first pull request**: colour, type, surfaces, radii and shadows of
  `index.html` and `privacy.html`; the palette derivation and the shipped palette; the
  same palette in `apps/portfolio` and `apps/admin`.
- **In scope, second pull request**: layout changes to Activity, Experience, About, Apps,
  Contact and the phone chat button. It has its own section in the spec (§7, step 6).
- **Explicit Non-Goals**: a new look for the standalone apps (`/json`, `/diff`, `/cron`,
  `/crypto`, `/ucl`, `/worldcup`, `/arcade`), Quant, Hunter or Admin; e-mails; the social
  preview images; new features; the hidden portrait flip, which stays without a cue.

## 4. Constraints
- **Standing decisions**:
  - ADR-001 (no framework): CSS and the existing modules only.
  - ADR-016 (no third-party origin): Geist is vendored like the current face.
  - ADR-024, ADR-025 (token layer): the look is made in the tokens, not per component.
  - ADR-033 (site default palette): the owner's saved default still wins over the shipped one.
- **Replaced by the owner's choice**: the circuit backdrop
  (`2026-09-17-circuit-backdrop-redesign`), the hero glass frame's glow
  (`2026-09-20-hero-glass-frame`), the translucency of Liquid Glass (`2026-10-02`) and the
  three-hue rule of `docs/DESIGN.md`.
- **Other constraints**: the inline scripts pinned by the CSP do not change; the CSS budget
  is not raised.

## 5. Decisions
| Decision | Alternative rejected | Reason |
| :--- | :--- | :--- |
| Keep the token names of the glass material and make its values solid | Delete the tokens | Some 60 surfaces and their tests name the material; solid values reach all of them, including the fallbacks |
| One signal colour, orange `#FF4F00`, and two neutrals | Three hues | The approved mock-up. The customiser still takes three colours |
| Derive text until it clears 4.5:1 on every surface it can sit on | A fixed 15% shift | The grey ground is darker than white: Nord fell to 2.2:1, Dracula to 3.5:1 |
| A neutral secondary or highlight colour swaps lightness in the dark theme | Use it as picked | Near-black on a dark card cannot be seen |
| The system monospace face stays | Geist Mono | About 30 KB more for a few chips |
| Leave the circuit image, its generator and its check in place | Delete them here | Removal edits CI and the agents' command guard; it is its own change |

## 6. Assumptions
- "Yes, build look B with the light header" is the go-ahead for this plan as the mock-ups
  showed it. Merging each pull request still needs the owner.
- The header was to stay a pill, as in every mock-up. Changed the same day at the owner's
  request: it has the corner radius of the cards.
- The standalone apps keep the old colours and typeface for now; the owner is told.

## 7. Impacted Layer Matrix & Quality Gates
- [x] Frontend SPA: lint, `npm test`, build and budgets, UI standards, CSP
- [x] `apps/portfolio`, `apps/admin`: their lint, unit, dist and end-to-end suites
- [x] Docs: `check_docs.py`
- [ ] Backend, database, Hunter worker, CI

## 8. Risks
- A surface with a hard-coded slate colour is missed: compared by eye on every section, in
  both themes, at two widths.
- A saved palette holds text shades from the old derivation: it is derived again from its
  three colours on the first load.
