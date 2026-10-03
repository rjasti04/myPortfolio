// Cover for the Liquid Glass material (spec .claude/specs/2026-10-02-liquid-glass.md).
//
// The material is a handful of tokens that every floating surface names
// instead of restating, and that is the whole reason the fallbacks work: the
// reduced-transparency, increased-contrast and no-backdrop-filter answers
// redefine the tokens once rather than overriding each surface. So the
// failure mode worth guarding is drift - a surface that goes back to a
// literal fill or filter keeps rendering fine and silently stops obeying all
// three. These tests read the stylesheet source the way the cascade does:
// rule by rule, inside the at-rule that holds it.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (file) =>
  fs.readFileSync(path.join(__dirname, "..", file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const STYLES = read("styles.css");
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
        if (k > 0) decls.set(d.slice(0, k).trim(), d.slice(k + 1).trim().replace(/\s+/g, " "));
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

const RULES = [...parse(STYLES), ...parse(AUTH)];

/** Rules naming `selector` exactly, in an at-context matching `at` ("" = top level). */
function rulesFor(selector, at = "") {
  return RULES.filter(
    (r) =>
      r.selectors.includes(selector) &&
      (at instanceof RegExp ? at.test(r.at) : r.at === at),
  );
}

/** The last value `prop` is given for `selector` in that context. */
function value(selector, prop, at = "") {
  let found;
  for (const r of rulesFor(selector, at)) if (r.decls.has(prop)) found = r.decls.get(prop);
  return found;
}

const DARK = "body.dark-theme";
const MATERIAL = ["--glass-fill", "--glass-dense", "--glass-solid", "--glass-rim", "--glass-sheen"];

test("R1: the material is declared on :root and redeclared for the dark theme", () => {
  for (const token of ["--glass-filter", ...MATERIAL]) {
    assert.ok(value(":root", token), `:root is missing ${token}`);
  }
  for (const token of MATERIAL) {
    assert.ok(value(DARK, token), `${DARK} is missing ${token}`);
  }
  assert.equal(value(DARK, "--glass-filter"), undefined, "the filter does not change with the theme");
  assert.equal(
    value(":root", "--glass-filter"),
    "blur(var(--blur-lg)) saturate(var(--glass-saturate))",
  );
});

test("R2: one saturation, as a token - no literal saturate(N%) left", () => {
  assert.equal(value(":root", "--glass-saturate"), "180%");
  for (const [name, css] of [["styles.css", STYLES], ["auth-modal.css", AUTH]]) {
    assert.doesNotMatch(css, /saturate\(\d+(\.\d+)?%\)/, `${name} still writes a literal saturate()`);
  }
});

const FUNCTIONAL = [
  ["header", ""],
  [".header-dropdown-container", ""],
  ["#nav-menu", /width <=1150px/],
  [".nav-user-dropdown", ""],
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
    if (r.selectors.some((s) => /^(body\.dark-theme )?(header|\.header-dropdown-container|#nav-menu)(\.scrolled)?$/.test(s))) {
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
  for (const sel of [".item", ".item:hover", ".stat-card", ".stat-card:hover", ".skill-group", ".skill-group:hover"]) {
    assert.match(value(sel, "box-shadow") ?? "", /^var\(--glass-rim\), /, `${sel} box-shadow`);
  }
  // Assert on what the surfaces paint, not on a token: R6 once pinned
  // --glass-light-bg and kept passing after .glass-light stopped using it.
  assert.equal(value(".item", "background"), "var(--glass-sheen), var(--card-bg)");
  assert.equal(value(".glass-light", "background"), "var(--glass-sheen), var(--card-bg)");
  // Hover tints the fill and keeps the glint: a `background` shorthand here
  // replaces both, which once left the tile see-through mid-lift.
  for (const sel of [".stat-card:hover", ".skill-group:hover", `${DARK} .stat-card:hover`, `${DARK} .skill-group:hover`]) {
    assert.equal(value(sel, "background"), undefined, `${sel} replaces the fill and glint`);
    assert.match(value(sel, "background-color") ?? "", /^color-mix\(in srgb, .+ \d+%, var\(--card-bg\)\)$/, `${sel} background-color`);
  }
  // One hover height for both tiles, in both themes.
  for (const sel of [`${DARK} .stat-card:hover`, `${DARK} .skill-group:hover`]) {
    assert.equal(value(sel, "box-shadow"), undefined, `${sel} restates a literal shadow`);
  }
  // Tokens nothing paints with are not kept alive by the fallbacks.
  for (const token of ["--glass-light-bg", "--glass-light-blur", "--glass-dark-blur"]) {
    assert.ok(!RULES.some((r) => r.decls.has(token)), `${token} is declared but unused`);
    assert.doesNotMatch(STYLES, new RegExp(`var\\(${token}\\)`), `${token} is still read`);
  }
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

const LESS_GLASS = /prefers-reduced-transparency: reduce.*prefers-contrast: more/;

test("R8: reduced transparency and increased contrast turn the material solid", () => {
  for (const sel of [":root", DARK]) {
    assert.equal(value(sel, "--glass-filter", LESS_GLASS), "none", `${sel} keeps its blur`);
    for (const token of ["--surface", "--glass-fill", "--glass-dense"]) {
      assert.equal(value(sel, token, LESS_GLASS), "var(--glass-solid)", `${sel} ${token}`);
    }
  }
  assert.equal(value(".home-hero", "background", LESS_GLASS), "var(--surface)");
  assert.equal(value(".home-hero", "backdrop-filter", LESS_GLASS), "none");
});

test("R9: reduced motion flattens the spring transforms, not just their timing", () => {
  const rule = RULES.find(
    (r) => /prefers-reduced-motion: reduce/.test(r.at) && r.selectors.some((s) => s.startsWith(":where(")),
  );
  assert.ok(rule, "no reduced-motion rule for the glass controls");
  const sel = rule.selectors.join(", ");
  for (const part of [".item", ".stat-card", ".skill-group", ".header-icon-btn", "#nav-menu a", ".home-btn", ".home-social", ".btn", ".chat-toggle-btn"]) {
    assert.ok(sel.includes(part), `${part} still moves under reduced motion`);
  }
  assert.match(sel, /:is\(:hover, :active/);
  assert.equal(rule.decls.get("transform"), "none !important");
  // :where() is what lets the phone skills carousel's own !important
  // translateX win - that transform is layout, not feedback.
  assert.match(sel, /^:where\(/);
});

test("R10: no backdrop-filter is answered by the tokens, not per surface", () => {
  const NO_BLUR = /^@supports not/;
  for (const sel of [":root", DARK]) {
    assert.equal(value(sel, "--glass-fill", NO_BLUR), "var(--glass-solid)", `${sel} --glass-fill`);
  }
  for (const sel of ["header", "header.scrolled", `${DARK} header`, ".mobile-bottom-nav"]) {
    assert.equal(rulesFor(sel, NO_BLUR).length, 0, `${sel} still has its own fallback`);
  }
});

// Content, not chrome: these sit in the page, so they wear no blur. Behind a
// 0.92 fill it showed 8% of the backdrop, and with the backdrop fixed it was
// redone every scrolled frame under every card on screen.
const CONTENT = [
  ".item",
  "#resume .item",
  ".glass-light",
  ".stat-card",
  ".skill-group",
  ".hobby-card",
  ".app-tile",
  ".contact-section",
  ".act-card",
  ".act-bar",
  ".act-fam",
  ".app-filter-chip",
  ".exp-toggle-all",
  // Inside .act-bar: glass on glass, sampling only the bar's own fill.
  ".act-session",
  ".act-chain",
  // The AI page's shell is the page, not chrome over it.
  ".ai-container",
];

test("R15: content cards and the controls inside them carry no backdrop-filter", () => {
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
  const admin = parse(ADMIN);
  const ADMIN_CARDS = [".admin-state-card", ".admin-card", ".admin-kpi"];
  for (const r of admin) {
    const hit = r.selectors.find((s) => ADMIN_CARDS.includes(s));
    if (hit) assert.ok(!r.decls.has("backdrop-filter"), `${hit} sets backdrop-filter`);
  }
  // The blur was also their stacking context; isolation keeps that part.
  for (const sel of [".item", ".stat-card", ".skill-group", ".hobby-card", ".app-tile", ".contact-section", ".act-card", ".act-bar", ".ai-container"]) {
    assert.equal(value(sel, "isolation"), "isolate", `${sel} lost its stacking context`);
  }
  for (const sel of ADMIN_CARDS) {
    assert.ok(admin.some((r) => r.selectors.includes(sel) && r.decls.get("isolation") === "isolate"), `${sel} lost its stacking context`);
  }
});

test("R16: the rim lights the top edge, and slate surfaces wear slate's rim in both themes", () => {
  for (const [sel, token] of [[":root", "--glass-rim"], [":root", "--glass-dark-rim"]]) {
    assert.match(value(sel, token) ?? "", /^inset 0 1px 0 .+, inset 0 -1px 0 .+$/, `${sel} ${token}`);
  }
  assert.equal(value(DARK, "--glass-rim"), "var(--glass-dark-rim)");
  assert.equal(value(DARK, "--glass-sheen"), "var(--glass-dark-sheen)");
  for (const sel of [".glass-dark", ".terminal-panel", ".cmd-palette-box"]) {
    assert.equal(value(sel, "--glass-rim"), "var(--glass-dark-rim)", `${sel} takes the white-glass rim in light`);
    assert.equal(value(sel, "--glass-sheen"), "var(--glass-dark-sheen)", `${sel} takes the white-glass glint in light`);
  }
  // Less glass still reaches them: they read --glass-dark-sheen, not --glass-sheen.
  assert.equal(value(":root", "--glass-dark-sheen", LESS_GLASS), "none");
});

test("R17: the rim marks what floats or presses - not tabs, badges or readouts", () => {
  for (const sel of [".act-tab:hover", '.act-tab[aria-selected="true"]', ".app-tile-trait", ".act-chain"]) {
    assert.doesNotMatch(value(sel, "box-shadow") ?? "", /--glass-rim/, `${sel} wears the rim`);
  }
  const admin = parse(ADMIN);
  for (const sel of [".admin-kpi-icon", ".admin-chip", ".admin-badge"]) {
    for (const r of admin.filter((x) => x.selectors.includes(sel))) {
      assert.doesNotMatch(r.decls.get("box-shadow") ?? "", /--glass-rim/, `${sel} wears the rim`);
    }
  }
  // Hover goes denser, never emptier.
  const hover = (rules, sel) => {
    let found;
    for (const r of rules) if (r.at === "" && r.selectors.includes(sel) && r.decls.has("background")) found = r.decls.get("background");
    return found;
  };
  assert.equal(hover(admin, ".admin-refresh:hover"), "var(--glass-sheen), var(--surface)");
  assert.equal(hover(parse(PRIVACY), ".privacy-back:hover"), "var(--glass-sheen), var(--surface)");
});
