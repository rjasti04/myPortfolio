import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/* The admin page's layout polish (spec 2026-11-03-admin-uiux-and-theme-presets,
   R1-R8), pinned as text in admin.css: the tab hairline, the phone reporting
   window and controls band, the Users filters and table, the Theme editor's
   columns and phone actions, and the phone tab bar. The browser checks for
   R1, R2 and R5 are the orchestrator's; these keep the rules from drifting. */

const CSS_TEXT = readFileSync(new URL("../admin.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

const PHONE = "(width <= 768px), (orientation: portrait)";

/** Every block body for `@media <query> {`, brace-matched, in source order. */
function mediaBlocks(query) {
  const opener = `@media ${query} {`;
  const bodies = [];
  let from = 0;
  for (;;) {
    const start = CSS_TEXT.indexOf(opener, from);
    if (start < 0) break;
    let depth = 1;
    let index = start + opener.length;
    while (depth && index < CSS_TEXT.length) {
      if (CSS_TEXT[index] === "{") depth += 1;
      else if (CSS_TEXT[index] === "}") depth -= 1;
      index += 1;
    }
    bodies.push({ start, body: CSS_TEXT.slice(start + opener.length, index - 1) });
    from = index;
  }
  return bodies;
}

/** The stylesheet with every @media block cut out: the rules that always apply. */
function topLevel() {
  let text = CSS_TEXT;
  for (;;) {
    const start = text.indexOf("@media");
    if (start < 0) return text;
    let index = text.indexOf("{", start) + 1;
    let depth = 1;
    while (depth && index < text.length) {
      if (text[index] === "{") depth += 1;
      else if (text[index] === "}") depth -= 1;
      index += 1;
    }
    text = text.slice(0, start) + text.slice(index);
  }
}

const normalise = (selector) =>
  selector
    .split(",")
    .map((part) => part.trim().replace(/\s+/g, " "))
    .join(", ");

/** The declarations of every rule whose selector list is exactly `selector`, merged in order. */
function rule(text, selector) {
  const wanted = normalise(selector);
  const decls = {};
  let found = false;
  for (const [, sel, body] of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (normalise(sel) !== wanted) continue;
    found = true;
    for (const decl of body.split(";")) {
      const colon = decl.indexOf(":");
      if (colon < 0) continue;
      decls[decl.slice(0, colon).trim()] = decl
        .slice(colon + 1)
        .trim()
        .replace(/\s+/g, " ");
    }
  }
  return found ? decls : null;
}

const inMedia = (query, selector) => {
  const merged = mediaBlocks(query)
    .map(({ body }) => rule(body, selector))
    .filter(Boolean);
  return merged.length ? Object.assign({}, ...merged) : null;
};

const TOP = topLevel();

describe("Admin layout polish (admin.css)", () => {
  it("found the blocks it reads", () => {
    for (const query of [PHONE, "(width <= 1280px)", "(width <= 640px)", "(width <= 480px)", "(width >= 1024px)"]) {
      assert.ok(mediaBlocks(query).length, query);
    }
  });

  it("R1: the hairline belongs to the tab strip, which fills its line", () => {
    const nav = rule(TOP, ".admin-nav");
    assert.ok(nav);
    assert.equal(nav["border-bottom"], undefined, ".admin-nav draws no hairline");
    const tabs = rule(TOP, ".admin-tabs");
    assert.equal(tabs["border-bottom"], "1px solid var(--border)");
    assert.equal(tabs.flex, "1 1 auto");
    assert.equal(tabs["margin-bottom"], undefined, "no -1px pull onto a row border that is gone");

    // The phone block stacks the row; it must not bring the row border back
    // or take the strip's away.
    assert.equal(inMedia(PHONE, ".admin-nav")["border-bottom"], undefined);
    const phoneTabs = inMedia(PHONE, ".admin-tabs") || {};
    assert.ok(!phoneTabs["border-bottom"] || phoneTabs["border-bottom"] === "1px solid var(--border)");

    // The underline is the selected tab's own 3px bottom border.
    assert.equal(rule(TOP, ".admin-tab")["border-bottom"], "3px solid transparent");
    assert.equal(rule(TOP, '.admin-tab[aria-selected="true"]')["border-bottom-color"], "var(--accent-fill)");
  });

  it("R2: the phone reporting window shrinks inside the gutter", () => {
    assert.equal(inMedia(PHONE, ".admin-window")["min-width"], "0");
    const button = inMedia(PHONE, ".admin-window-btn");
    assert.equal(button["min-width"], "0");
    assert.equal(button.padding, "0 var(--space-2xs)");
    assert.equal(inMedia("(width <= 480px)", ".admin-window-btn")["font-size"], "var(--text-xs)");
  });

  it("R3: a phone drops the concealed window and an empty controls row; a desktop keeps its place", () => {
    assert.equal(inMedia(PHONE, ".admin-window--concealed").display, "none");
    assert.equal(inMedia(PHONE, ".admin-controls:not(:has(> .admin-refresh))").display, "none");
    const desktop = rule(TOP, ".admin-window--concealed");
    assert.equal(desktop.visibility, "hidden");
    assert.equal(desktop.display, undefined, "no row shift on a desktop");
  });

  it("R4: a filter value never wraps, and each filter takes its own line on a small phone", () => {
    assert.deepEqual(rule(TOP, ".admin-combo-value"), {
      "min-width": "0",
      overflow: "hidden",
      "text-overflow": "ellipsis",
      "white-space": "nowrap",
    });
    assert.equal(inMedia("(width <= 480px)", ".admin-toolbar > .admin-field")["flex-basis"], "100%");
  });

  it("R5: table heads wrap, and inner cells tighten at 1280px while the outer edges keep 16px", () => {
    assert.equal(rule(TOP, ".admin-table th")["white-space"], "normal");
    assert.equal(inMedia("(width <= 1280px)", ".admin-table th, .admin-table td")["padding-inline"], "var(--space-sm)");
    assert.equal(
      rule(TOP, ".admin-table th:first-child, .admin-table td:first-child")["padding-left"],
      "var(--space-lg)",
    );
    assert.equal(
      rule(TOP, ".admin-table th:last-child, .admin-table td:last-child")["padding-right"],
      "var(--space-lg)",
    );
    // Before the 640px reflow, so its `padding: 0` on cells still wins there.
    const [wide] = mediaBlocks("(width <= 1280px)");
    const [reflow] = mediaBlocks("(width <= 640px)");
    assert.ok(wide.start < reflow.start);
  });

  it("R6: the Theme editor is two columns from 1024px, with a sticky preview", () => {
    const base = rule(TOP, ".admin-theme-editor, .admin-theme-fields");
    assert.equal(base.display, "grid");
    assert.equal(base["grid-template-columns"], undefined, "one column below 1024px");
    const wide = inMedia("(width >= 1024px)", ".admin-theme-editor");
    assert.match(wide["grid-template-columns"], /^minmax\(0, \S+\) minmax\(0, \S+\)$/);
    const preview = inMedia("(width >= 1024px)", ".admin-theme-preview");
    assert.equal(preview.position, "sticky");
    assert.equal(preview.top, "calc(var(--header-height) + var(--space-lg))");
  });

  it("R7: phone Theme actions are a grid with Save first across both columns", () => {
    const actions = inMedia("(width <= 640px)", ".admin-theme-actions");
    assert.equal(actions.display, "grid");
    assert.equal(actions["grid-template-columns"], "repeat(2, minmax(0, 1fr))");
    const save = inMedia("(width <= 640px)", ".admin-theme-actions > .admin-btn--primary");
    assert.equal(save["grid-column"], "1 / -1");
    assert.equal(save.order, "-1");
    assert.equal(
      inMedia("(width <= 640px)", ".admin-theme-actions > .admin-btn")["min-height"],
      "var(--min-touch-target)",
    );
  });

  it("R8: the phone tab bar stacks icon over label and ellipsises the label", () => {
    const tab = inMedia(PHONE, ".admin-tab");
    assert.equal(tab.flex, "1 1 0");
    assert.equal(tab["flex-direction"], "column");
    assert.equal(tab["min-width"], "0");
    assert.equal(tab["min-height"], "var(--min-touch-target)");
    const label = inMedia(PHONE, ".admin-tab > span");
    assert.equal(label.overflow, "hidden");
    assert.equal(label["text-overflow"], "ellipsis");
  });

  it("keeps narrower max-width blocks after wider ones in the responsive section", () => {
    const order = [
      "(width <= 1280px)",
      "(width <= 1100px)",
      "(width <= 860px)",
      PHONE,
      "(width <= 640px)",
      "(width <= 480px)",
    ].map((query) => mediaBlocks(query)[0].start);
    assert.deepEqual(
      [...order].sort((a, b) => a - b),
      order,
    );
  });

  it("saved themes: an auto-fill grid of Tier A rows, with no backdrop-filter", () => {
    assert.equal(
      rule(TOP, ".admin-theme-presets")["grid-template-columns"],
      "repeat(auto-fill, minmax(min(100%, 240px), 1fr))",
    );
    const preset = rule(TOP, ".admin-theme-preset");
    assert.equal(preset.background, "var(--glass-sheen), var(--card-bg)");
    assert.equal(preset.border, "1px solid var(--border)");
    assert.match(preset["box-shadow"], /^var\(--glass-rim\), var\(--elev-1\)$/);
    for (const selector of [".admin-theme-preset", ".admin-theme-presets", ".admin-theme-saveas"]) {
      assert.equal(rule(TOP, selector)["backdrop-filter"], undefined, selector);
    }
    // The preset name shares the hex field's look and its 16px font floor, in the page's face.
    const field = rule(TOP, ".admin-theme-hex, .admin-theme-name");
    assert.equal(field["font-size"], "var(--text-base)");
    assert.equal(field["min-height"], "var(--min-touch-target)");
    assert.equal(rule(TOP, ".admin-theme-hex")["font-family"], "var(--admin-mono)");
  });
});
