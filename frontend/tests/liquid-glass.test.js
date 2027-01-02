// Cover for the material every surface names: its tokens, and the consistency
// audit of who names them (A1-A12). It began as Liquid Glass
// (.claude/specs/2026-10-02-liquid-glass.md) and went solid with the Instrument
// look (.claude/specs/2026-12-29-instrument-look.md), which kept the names.
//
// The material is a handful of tokens that surfaces name instead of restating,
// which is what let one edit change all of them. So the failure mode worth
// guarding is drift - a surface that goes back to a literal fill or filter
// keeps rendering fine and silently stops following. These tests read the stylesheet source the way the cascade does:
// rule by rule, inside the at-rule that holds it.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
// styles.css and the two sections cut from it, in the order the page links them.
const STYLES = ["styles.css", "activity.css", "chat.css"].map(read).join("\n");
const AUTH = read("auth-modal.css");
const ADMIN = read("admin.css");
const PRIVACY = read("privacy.css");

/** Split on `sep` outside parentheses and quotes. */
function splitTop(text, sep) {
  const out = [];
  let depth = 0;
  let quote = null;
  let cur = "";
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
    } else if (ch === sep && depth === 0) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out;
}

/** Every style rule, with its selector list, declarations and enclosing at-rules. */
function parse(css) {
  const rules = [];
  const stack = [];
  let i = 0;
  let start = 0;
  while (i < css.length) {
    const ch = css[i];
    if (ch === "{") {
      const prelude = css.slice(start, i).trim();
      if (prelude.startsWith("@")) {
        stack.push(prelude);
        start = ++i;
        continue;
      }
      let depth = 1;
      let j = i + 1;
      while (depth && j < css.length) {
        if (css[j] === "{") depth++;
        else if (css[j] === "}") depth--;
        j++;
      }
      const decls = new Map();
      for (const d of splitTop(css.slice(i + 1, j - 1), ";")) {
        const k = d.indexOf(":");
        if (k > 0)
          decls.set(
            d.slice(0, k).trim(),
            d
              .slice(k + 1)
              .trim()
              .replace(/\s+/g, " "),
          );
      }
      rules.push({
        selectors: splitTop(prelude, ",").map((s) => s.trim().replace(/\s+/g, " ")),
        decls,
        at: stack.join(" | "),
      });
      start = i = j;
      continue;
    }
    if (ch === "}") {
      stack.pop();
      start = ++i;
      continue;
    }
    if (ch === ";") start = i + 1;
    i++;
  }
  return rules;
}

const RULES = [...parse(STYLES), ...parse(AUTH), ...parse(ADMIN)];

/** Rules naming `selector` exactly, in an at-context matching `at` ("" = top level). */
function rulesFor(selector, at = "") {
  return RULES.filter((r) => r.selectors.includes(selector) && (at instanceof RegExp ? at.test(r.at) : r.at === at));
}

/** The last value `prop` is given for `selector` in that context. */
function value(selector, prop, at = "") {
  let found;
  for (const r of rulesFor(selector, at)) if (r.decls.has(prop)) found = r.decls.get(prop);
  return found;
}

const DARK = "body.dark-theme";
const MATERIAL = ["--glass-fill", "--glass-dense", "--glass-rim", "--glass-sheen"];

test("R1: the material is declared on :root and redeclared for the dark theme", () => {
  for (const token of ["--glass-filter", ...MATERIAL]) {
    assert.ok(value(":root", token), `:root is missing ${token}`);
  }
  for (const token of MATERIAL) {
    assert.ok(value(DARK, token), `${DARK} is missing ${token}`);
  }
  assert.equal(value(DARK, "--glass-filter"), undefined, "the filter does not change with the theme");
  assert.equal(value(":root", "--glass-filter"), "none", "panels are solid");
});

test("R2: no surface saturates what is behind it", () => {
  for (const [name, css] of [
    ["styles.css", STYLES],
    ["auth-modal.css", AUTH],
  ]) {
    assert.doesNotMatch(css, /saturate\(/, `${name} still writes a saturate()`);
  }
});

const FUNCTIONAL = [
  ["header", ""],
  [".header-dropdown-container", ""],
  ["#nav-menu", /width <=1150px/],
  [".nav-user-dropdown-container", ""],
  [".custom-color-popover", ""],
  [".chat-dialog", ""],
];

test("R3: every functional surface wears the material's filter and lit rim", () => {
  for (const [sel, at] of FUNCTIONAL) {
    assert.equal(value(sel, "backdrop-filter", at), "var(--glass-filter)", `${sel} backdrop-filter`);
    assert.equal(value(sel, "-webkit-backdrop-filter", at), "var(--glass-filter)", `${sel} -webkit-backdrop-filter`);
    assert.match(value(sel, "box-shadow", at) ?? "", /^var\(--glass-rim\), /, `${sel} box-shadow`);
  }
});

test("R4: the header goes dense under content, and no surface restates a slate fill", () => {
  assert.equal(value("header", "background"), "var(--glass-sheen), var(--glass-fill)");
  assert.equal(value("header.scrolled", "background"), "var(--glass-sheen), var(--glass-dense)");
  for (const sel of [`${DARK} header`, `${DARK} header.scrolled`]) {
    assert.equal(value(sel, "background"), undefined, `${sel} overrides the material's fill`);
  }
  for (const [sel, at] of FUNCTIONAL.slice(1, 5)) {
    assert.equal(value(sel, "background", at), "var(--glass-sheen), var(--glass-dense)", `${sel} background`);
  }
  // The dark-theme copies of the menus existed only to restate literals.
  assert.equal(rulesFor(`${DARK} .header-dropdown-container`).length, 0);
  assert.equal(rulesFor(`${DARK} #nav-menu`, /width <=1150px/).length, 0);
  for (const r of RULES) {
    if (
      r.selectors.some((s) =>
        /^(body\.dark-theme )?(header|\.header-dropdown-container|#nav-menu)(\.scrolled)?$/.test(s),
      )
    ) {
      for (const [prop, v] of r.decls) {
        assert.doesNotMatch(v, /rgba\(15, 23, 42/, `${r.selectors.join(", ")} ${prop} restates a slate literal`);
      }
    }
  }
});

test("R5: modal sheets take the glint and rim; every overlay blurs in Safari too", () => {
  for (const sel of [".auth-modal-content", ".confirm-modal-panel", ".pdf-modal-panel"]) {
    assert.match(value(sel, "background") ?? "", /^var\(--glass-sheen\), /, `${sel} background`);
    assert.match(value(sel, "box-shadow") ?? "", /^var\(--glass-rim\), /, `${sel} box-shadow`);
    // The overlay does the blurring; a second pass behind the sheet shows nothing.
    assert.equal(value(sel, "backdrop-filter"), undefined, `${sel} stacks glass on glass`);
  }
  for (const sel of [".confirm-modal", ".pdf-modal", ".auth-modal-overlay"]) {
    const std = value(sel, "backdrop-filter");
    assert.ok(std, `${sel} has no backdrop-filter`);
    assert.equal(value(sel, "-webkit-backdrop-filter"), std, `${sel} is unblurred before Safari 18`);
  }
});

test("R6: content cards borrow the rim and keep their measured fills", () => {
  for (const sel of [".item", ".item:hover", ".stats-grid", ".skill-group", ".skill-group:hover"]) {
    assert.match(value(sel, "box-shadow") ?? "", /^var\(--glass-rim\), /, `${sel} box-shadow`);
  }
  assert.equal(value(".item", "background"), "var(--glass-sheen), var(--card-bg)");
  // The stat and skill tiles take theirs from .glass-light (A8 retired the
  // translucent --glass-light-bg it used to name).
  assert.equal(value(".glass-light", "background"), "var(--glass-sheen), var(--card-bg)");
  // One hover height, in both themes.
  assert.equal(value(`${DARK} .skill-group:hover`, "box-shadow"), undefined, "dark restates a literal shadow");
});

test("the bottom bar is the header's card, at rest, over content and in the dark", () => {
  const SURFACE = ["background", "backdrop-filter", "border", "border-radius", "box-shadow", "z-index"];
  for (const [header, bar, properties] of [
    ["header", ".mobile-bottom-nav", SURFACE],
    ["header.scrolled", "header.scrolled + .mobile-bottom-nav", ["background", "border-color", "box-shadow"]],
    [`${DARK} header`, `${DARK} .mobile-bottom-nav`, ["box-shadow"]],
    [`${DARK} header.scrolled`, `${DARK} header.scrolled + .mobile-bottom-nav`, ["box-shadow"]],
  ]) {
    for (const property of properties) {
      assert.ok(value(header, property), `${header} has no ${property}`);
      assert.equal(value(bar, property), value(header, property), `${bar} ${property}`);
    }
  }
  assert.equal(value(".mobile-bottom-nav", "height"), "var(--header-height)");
});

test("R7: controls spring on --ease-press and compress under a press", () => {
  for (const sel of [".header-icon-btn", ".home-btn", ".btn", "#nav-menu a"]) {
    assert.match(
      value(sel, "transition") ?? "",
      /transform var\(--motion-[a-z]+\) var\(--ease-press\)/,
      `${sel} transform easing`,
    );
  }
  for (const sel of [".header-icon-btn:active", ".home-btn:active"]) {
    assert.match(value(sel, "transform") ?? "", /^scale\(0\.\d+\)$/, `${sel} press`);
  }
});

// Reduced transparency and "no backdrop-filter" need no rule of their own
// while the material is opaque; these hold it so (R10 of the Instrument spec).
test("R8 and R10: every fill of the material is opaque, in both themes", () => {
  const PANELS = ["--surface", "--surface-soft", "--glass-fill", "--glass-dense", "--glass-dark-bg", "--bg"];
  for (const sel of [":root", DARK]) {
    for (const token of PANELS) {
      let found = value(sel, token);
      while (found?.startsWith("var(")) found = value(sel, found.slice(4, -1));
      assert.match(found ?? "", /^#[0-9a-f]{6}$/, `${sel} ${token}`);
    }
  }
  for (const sel of ["--card-bg", "--skill-bg"]) {
    assert.ok(value(DARK, sel), `${sel} would keep the light value :root resolved it to`);
  }
  assert.match(value(".home-hero", "background", /width >=901px/) ?? "", /^var\(--card-bg\)$/);
});

test("R9: reduced motion flattens the spring transforms, not just their timing", () => {
  const rule = RULES.find(
    (r) => /prefers-reduced-motion: reduce/.test(r.at) && r.selectors.some((s) => s.startsWith(":where(")),
  );
  assert.ok(rule, "no reduced-motion rule for the glass controls");
  const sel = rule.selectors.join(", ");
  for (const part of [
    ".item",
    ".skill-group",
    ".header-icon-btn",
    "#nav-menu a",
    ".home-btn",
    ".home-social",
    ".btn",
    ".chat-toggle-btn",
  ]) {
    assert.ok(sel.includes(part), `${part} still moves under reduced motion`);
  }
  assert.match(sel, /:is\(:hover, :active/);
  assert.equal(rule.decls.get("transform"), "none !important");
  // :where() is what lets the phone skills carousel's own !important
  // translateX win - that transform is layout, not feedback.
  assert.match(sel, /^:where\(/);
});

// ---- The consistency audit (spec 2026-10-02-liquid-glass-audit) -----------

const RIM = /^var\(--glass-rim\)(, |$)/;
const THEME_MATERIAL = /var\(--glass-(rim|sheen)\)/;

test("A1: what is dark in both themes stays dark", () => {
  assert.equal(value(":root", "--glass-dark-bg"), "#17181a");
  assert.equal(value(DARK, "--glass-dark-bg"), "#0a0b0c");
  assert.equal(value("body", "--terminal-green"), "var(--accent-on-dark)", "the prompt follows the palette");
  for (const token of ["--card-bg", "--border", "--text", "--muted", "--accent-text"]) {
    assert.match(value(".admin-card--traffic", token) ?? "", /^var\(--(glass-dark|terminal|accent-on-dark)/, token);
  }
});

test("A2: always-dark surfaces wear the dark material and the terminal's own ink", () => {
  assert.ok(value(":root", "--glass-rim-dark"), ":root is missing --glass-rim-dark");
  assert.ok(value(":root", "--glass-sheen-dark"), ":root is missing --glass-sheen-dark");
  assert.equal(value(DARK, "--glass-rim"), "var(--glass-rim-dark)");
  assert.equal(value(DARK, "--glass-sheen"), "var(--glass-sheen-dark)");
  for (const sel of [".glass-dark", ".cmd-palette-box"]) {
    assert.equal(value(sel, "background"), "var(--glass-sheen-dark), var(--glass-dark-bg)", `${sel} background`);
  }
  for (const sel of [".glass-dark", ".cmd-palette-box", ".terminal-chip", ".terminal-chip:hover"]) {
    const shadow = value(sel, "box-shadow") ?? "";
    assert.match(shadow, /^var\(--glass-rim-dark\)/, `${sel} box-shadow`);
    assert.doesNotMatch(
      `${shadow} ${value(sel, "background") ?? ""}`,
      THEME_MATERIAL,
      `${sel} names the theme's material`,
    );
  }
  for (const sel of [".terminal-chip:hover", ".terminal-tags span:hover"]) {
    assert.equal(value(sel, "color"), "var(--terminal-green)", `${sel} ink`);
  }
});

test("A3: a hover layers its wash over the resting fill instead of replacing it", () => {
  const tile = ".skill-group:hover";
  assert.equal(value(tile, "background"), "linear-gradient(var(--sheen-wash) 0 0), var(--card-bg)");
  assert.equal(value(`${DARK} ${tile}`, "background"), undefined, "dark replaces the fill");
  assert.match(value(".admin-refresh:hover", "background") ?? "", /, var\(--surface-soft\)$/);
});

test("A4: no glass on glass - pills inside a blurred card take no blur of their own", () => {
  for (const sel of [".act-fam", ".act-session", ".act-chain"]) {
    assert.equal(value(sel, "backdrop-filter"), undefined, `${sel} backdrop-filter`);
    assert.equal(value(sel, "-webkit-backdrop-filter"), undefined, `${sel} -webkit-backdrop-filter`);
  }
  for (const sel of [".app-filter-chip", ".exp-toggle-all", ".admin-window", ".admin-refresh", ".ai-jump-btn"]) {
    assert.equal(value(sel, "backdrop-filter"), "var(--glass-filter)", `${sel} backdrop-filter`);
    assert.equal(value(sel, "-webkit-backdrop-filter"), "var(--glass-filter)", `${sel} -webkit-backdrop-filter`);
  }
});

const PILLS = {
  ".act-fam": "var(--wash-raise)",
  ".app-filter-chip": "var(--wash-raise)",
  ".exp-toggle-all": "var(--wash-raise)",
  ".app-tile-trait": "var(--wash-raise)",
  ".act-session": "var(--wash-raise)",
  ".act-chain": "var(--wash-raise)",
  ".admin-window": "var(--surface-soft)",
  ".admin-refresh": "var(--surface-soft)",
};

test("A5: no glint under a single-line label", () => {
  for (const sel of [
    ...Object.keys(PILLS),
    ".admin-badge",
    ".ai-jump-btn",
    ".admin-trend-tip",
    ".shortcut-switch",
    ".mobile-wayfinding-hint",
  ]) {
    assert.doesNotMatch(value(sel, "background") ?? "", /--glass-sheen/, `${sel} carries the glint`);
  }
});

test("A6: every pill is the recipe - fill, hairline, pill radius, lit rim", () => {
  for (const [sel, fill] of Object.entries(PILLS)) {
    assert.equal(value(sel, "background"), fill, `${sel} fill`);
    assert.equal(value(sel, "border"), "1px solid var(--border)", `${sel} border`);
    assert.equal(value(sel, "border-radius"), "var(--radius-pill)", `${sel} radius`);
    assert.match(value(sel, "box-shadow") ?? "", RIM, `${sel} rim`);
  }
  for (const sel of [".admin-btn", ".admin-field", ".admin-search-input", ".admin-badge"]) {
    assert.equal(value(sel, "border-radius"), "var(--radius-pill)", `${sel} radius`);
    assert.match(value(sel, "box-shadow") ?? "", RIM, `${sel} rim`);
  }
  assert.equal(value("#nav-menu a", "border-radius"), "var(--radius-pill)");
});

test("A7: toasts and the pull-to-refresh disc float on the material", () => {
  assert.equal(value(".toast", "background"), "var(--glass-sheen), var(--surface)");
  assert.equal(value(".toast", "box-shadow"), "var(--glass-rim), var(--elev-3)");
  assert.equal(value(".toast", "border-radius"), "var(--radius-md)");
  assert.equal(value(".ptr-spinner", "background"), "var(--glass-sheen), var(--card-bg)");
  assert.equal(value(".ptr-spinner", "box-shadow"), "var(--glass-rim), var(--elev-2)");
  for (const sel of [".toast", ".ptr-spinner"]) {
    assert.equal(value(sel, "backdrop-filter"), "var(--glass-filter)", `${sel} backdrop-filter`);
    assert.equal(value(sel, "-webkit-backdrop-filter"), "var(--glass-filter)", `${sel} -webkit-backdrop-filter`);
  }
});

test("A8: the tiles edge like every card, and the dead glass tokens are gone", () => {
  assert.equal(value(".glass-light", "border"), "1px solid var(--border)");
  const retired = ["--glass-light-bg", "--glass-light-border", "--glass-light-blur", "--glass-dark-blur"];
  for (const r of RULES) {
    for (const token of retired) {
      assert.ok(!r.decls.has(token), `${r.selectors.join(", ")} still declares ${token}`);
    }
  }
  assert.doesNotMatch(STYLES + AUTH + ADMIN, /var\(--glass-(light-bg|light-border|light-blur|dark-blur)\)/);
});

test("A9: every control state that paints a fill wears the rim; one without a fill does not", () => {
  const SHEET = /width <=1150px/;
  for (const [sel, at] of [
    ["#nav-menu a.active", ""],
    ["#nav-menu a.active", SHEET],
    ["#nav-menu a:not(.active):hover", ""],
    [".bottom-nav-sheet a.active", SHEET],
    [".mobile-bottom-nav .is-open > button", ""],
    [".header-icon-btn:hover", ""],
    [".nav-user-profile:hover", ""],
    [".dropdown-panel-close", ""],
    [".app-tile-cta", ""],
    [".act-refresh", ""],
  ]) {
    assert.match(value(sel, "box-shadow", at) ?? "", RIM, `${sel} ${at} rim`);
  }
  assert.equal(value("#nav-menu a:not(.active):hover", "background"), "var(--wash-raise)");
  assert.equal(
    rulesFor(`${DARK} #nav-menu a:not(.active):hover`).length,
    0,
    "a dark literal still overrides the nav hover",
  );
  assert.equal(value('.act-tab[aria-selected="true"]', "box-shadow"), undefined, "a fill-less tab wears a rim");
});

test("A10: token hygiene - radii are tokens, and no dead var() fallback is left", () => {
  assert.equal(value(".custom-color-popover", "border-radius"), "var(--radius-lg)");
  assert.equal(value(".terminal-tags span", "border-radius"), "var(--radius-pill)");
  // --header-action-size is declared only under a media query, so its
  // fallback is the live value everywhere else.
  const fallbacksIn = (css) => new Set([...css.matchAll(/var\((--[a-z0-9-]+),/g)].map((m) => m[1]));
  assert.deepEqual([...fallbacksIn(AUTH)], []);
  const header = STYLES.slice(STYLES.indexOf("\n.nav-auth-container {"), STYLES.indexOf("\n.nav-dropdown-sep {"));
  assert.deepEqual([...fallbacksIn(header)], ["--header-action-size"]);
});

// The chat window borrowed its entrance from auth-modal.css. That sheet is now
// fetched on demand, so the animation silently stopped (2026-12-29).
for (const [file, expected] of [
  ["styles.css", "section-enter"],
  ["activity.css", "actBeat"],
  ["chat.css", "messageFade"],
])
  test(`every animation ${file} runs has its keyframes there or in styles.css`, () => {
    const css = read(file);
    const defined = new Set([...(read("styles.css") + css).matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]));
    const words = [...css.matchAll(/[\s;{]animation(?:-name)?:\s*([^;}]+)/g)].flatMap((m) =>
      m[1]
        .replace(/\([^()]*(?:\([^()]*\)[^()]*)*\)/g, "")
        .split(/[\s,]+/)
        .filter((word) => /^[a-z]/i.test(word)),
    );
    const KEYWORDS =
      /^(var|calc|cubic-bezier|steps|none|inherit|initial|unset|linear|ease|ease-in|ease-out|ease-in-out|infinite|forwards|backwards|both|alternate|reverse|alternate-reverse|normal|running|paused|step-end|step-start)$/;
    const names = new Set(words.filter((word) => !KEYWORDS.test(word)));
    assert.ok(names.has(expected), "the scan finds animations");
    assert.deepEqual(
      [...names].filter((name) => !defined.has(name)),
      [],
    );
  });

test("A11: reduced motion flattens every spring and the icon nudges", () => {
  const motion = RULES.filter((r) => /prefers-reduced-motion: reduce/.test(r.at));
  const controls = motion.find((r) => r.selectors.some((s) => s.replace(/\s+/g, "").startsWith(":where(.item")));
  assert.ok(controls, "no reduced-motion rule for the glass controls");
  const list = controls.selectors.join(", ");
  for (const part of [
    ".item",
    ".skill-group",
    ".hobby-card",
    ".app-tile",
    ".header-icon-btn",
    "#nav-menu a",
    ".bottom-nav-sheet a",
    ".home-btn",
    ".home-social",
    ".btn",
    ".chat-toggle-btn",
    ".scroll-to-top",
    ".terminal-chip",
    ".contact-prompt",
    ".theme-save-confirm",
    ".theme-save-cancel",
  ]) {
    assert.ok(list.includes(part), `${part} still moves under reduced motion`);
  }
  const icons = motion.find((r) => r.selectors.some((s) => s.includes(":where(i, .hobby-watermark")));
  assert.ok(icons, "no reduced-motion rule for the icon nudges");
  const iconList = icons.selectors.join(", ");
  for (const part of [
    ".hobby-card",
    ".app-tile",
    ".btn",
    ".contact-submit-btn",
    "#nav-menu a:not(.active)",
    ".hobby-glyph",
    ".nav-icon",
    ".nav-arrow",
  ]) {
    assert.ok(iconList.includes(part), `${part} missing from the icon rule`);
  }
  assert.equal(icons.decls.get("transform"), "none !important");
  // One home for the hero buttons' reduced motion: the :where() rule.
  assert.equal(motion.filter((r) => r.selectors.includes(".home-btn:hover")).length, 0);
});

test("A12: no surface restates what its own class already paints", () => {
  assert.ok(
    !RULES.some((r) => r.selectors.join(",") === ".item,.skill-group,.act-card,.act-bar"),
    "the redundant shared blur list is back",
  );
  for (const prop of ["background", "backdrop-filter"]) {
    assert.equal(value("#resume .item", prop), undefined, `#resume .item restates ${prop}`);
  }
  for (const prop of ["background", "border", "border-radius", "box-shadow", "backdrop-filter"]) {
    assert.equal(value(".terminal-panel", prop), undefined, `.terminal-panel restates .glass-dark's ${prop}`);
  }
  assert.equal(rulesFor(".ai-jump-btn:hover").length, 1);
});

// Content, not chrome: these sit in the page, so they wear no blur. Behind a
// 0.92 fill it showed 8% of the backdrop, and with the backdrop fixed it was
// redone every scrolled frame under every card on screen. The pills inside
// them are A4's; the page-level chips keep theirs.
const CONTENT = [
  ".item",
  "#resume .item",
  ".glass-light",
  ".stats-grid",
  ".skill-group",
  ".hobby-card",
  ".app-tile",
  ".contact-section",
  ".act-card",
  ".act-bar",
  ".ai-container",
  ".admin-card",
  ".admin-kpis",
];

test("R15: content cards carry no backdrop-filter, and keep their stacking context", () => {
  for (const r of RULES) {
    const hit = r.selectors.find((s) => CONTENT.includes(s));
    if (!hit) continue;
    for (const prop of ["backdrop-filter", "-webkit-backdrop-filter"]) {
      assert.ok(!r.decls.has(prop), `${hit} (${r.at || "top level"}) sets ${prop}`);
    }
  }
  const privacyCard = parse(PRIVACY).filter((r) => r.selectors.includes(".privacy-card"));
  assert.ok(privacyCard.length, "no .privacy-card rule");
  for (const r of privacyCard) assert.ok(!r.decls.has("backdrop-filter"), ".privacy-card sets backdrop-filter");
  assert.ok(
    privacyCard.some((r) => r.decls.get("isolation") === "isolate"),
    ".privacy-card lost its stacking context",
  );
  // The blur was also their stacking context; isolation keeps that part.
  for (const sel of CONTENT.filter((s) => !["#resume .item", ".glass-light"].includes(s))) {
    assert.equal(value(sel, "isolation"), "isolate", `${sel} lost its stacking context`);
  }
});

test("R16: the rim is one lit line along the top edge", () => {
  // Offset 1px 1px, it drew a diagonal crescent on every capsule.
  for (const token of ["--glass-rim", "--glass-rim-dark"]) {
    assert.match(value(":root", token) ?? "", /^inset 0 1px 0 [^,]+$/, `:root ${token}`);
  }
});

test("R17: the privacy back link goes denser on hover, and the résumé action is a pill", () => {
  let hover;
  for (const r of parse(PRIVACY)) {
    if (r.at === "" && r.selectors.includes(".privacy-back:hover") && r.decls.has("background"))
      hover = r.decls.get("background");
  }
  // Its rest is the 4% wash, so the same wash on hover changed nothing but the
  // shadow. A3's pattern: the wash over a denser fill, and no glint under the label.
  assert.equal(hover, "linear-gradient(var(--wash-raise) 0 0), var(--surface-soft)");
  assert.equal(value(".section-actions .btn", "border-radius"), "var(--radius-pill)");
});

test("R18: token placement, code-copy pill, update-refresh contrast, and forced-colors focus rings", () => {
  for (const token of [
    "--accent",
    "--shadow-sm",
    "--shadow-md",
    "--shadow-xl",
    "--glass-light-shadow",
    "--glass-dark-shadow",
  ]) {
    assert.equal(value(":root", token), undefined, `${token} should not be declared on :root`);
    assert.ok(value("body", token), `${token} must be declared on body`);
  }

  // TOK-3: the <=640px --header-height: 52px must win over the <=1150px 56px rule.
  let cascadedHeaderHeight;
  for (const r of RULES) {
    if (
      r.selectors.includes(":root") &&
      r.decls.has("--header-height") &&
      (r.at === "" || r.at === "@media (width <=1150px)" || r.at === "@media (width <=640px)")
    ) {
      cascadedHeaderHeight = r.decls.get("--header-height");
    }
  }
  assert.equal(cascadedHeaderHeight, "52px", "phone --header-height: 52px is still shadowed");

  // .code-copy-btn must not be clobbered by a duplicate rule, and must use --on-accent on hover.
  assert.equal(rulesFor(".code-copy-btn").length, 1, ".code-copy-btn has duplicate declarations");
  assert.equal(value(".code-copy-btn", "backdrop-filter"), "blur(var(--blur-sm))");
  assert.equal(value(".code-copy-btn:hover", "color"), "var(--on-accent)");

  // COL-1: .update-refresh-btn uses --on-accent ground with --accent-fill ink.
  assert.equal(value(".update-refresh-btn", "background"), "var(--on-accent)");
  assert.equal(value(".update-refresh-btn", "color"), "var(--accent-fill)");

  // A11Y-3: custom focus-glow controls keep a 2px transparent outline for forced-colors.
  assert.equal(value(".act-search input:focus-visible", "outline"), "2px solid transparent");
  assert.equal(value(".ai-input-form:focus-within", "outline"), "2px solid transparent");
  assert.equal(value(".auth-form .floating-label-group input:focus", "outline"), "2px solid transparent");

  // Admin popovers use the material's own tokens.
  assert.equal(value(".admin-calendar-popover", "background"), "var(--glass-sheen), var(--glass-dense)");
  assert.equal(value(".admin-calendar-popover", "backdrop-filter"), "var(--glass-filter)");
  assert.equal(value(".admin-combo-menu", "background"), "var(--glass-sheen), var(--glass-dense)");
  assert.equal(value(".admin-combo-menu", "backdrop-filter"), "var(--glass-filter)");
});

test("the header is what its fixed menus are placed against", () => {
  assert.equal(value("header", "contain"), "layout");
});

test("the header has the corners of the cards, at every width", () => {
  const radii = RULES.filter((r) => r.selectors.includes("header") && r.decls.has("border-radius"));
  assert.ok(radii.length > 0);
  for (const { decls, at } of radii) assert.equal(decls.get("border-radius"), "var(--radius)", at || "top level");
  assert.equal(value(".app-tile", "border-radius"), "var(--radius)");
});
