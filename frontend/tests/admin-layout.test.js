import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/* The aggregate report's layout polish (spec 2026-11-03-admin-uiux-and-theme-presets),
   pinned as text in admin.css: the phone reporting window and controls band,
   the filter combobox, the table and the responsive order. The old Admin page
   left frontend/ for the React Admin (.claude/specs/2026-12-24-integration.md
   R8), and its tab strip, Theme editor and Users panel went with it; admin.css
   stays for the SPA's App activity tab, and these keep its rules from drifting. */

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
    for (const query of [PHONE, "(width <= 1280px)", "(width <= 640px)", "(width <= 480px)"]) {
      assert.ok(mediaBlocks(query).length, query);
    }
  });

  it("R2: the phone reporting window shrinks inside the gutter", () => {
    assert.equal(inMedia(PHONE, ".admin-window")["min-width"], "0");
    const button = inMedia(PHONE, ".admin-window-btn");
    assert.equal(button["min-width"], "0");
    assert.equal(button.padding, "0 var(--space-2xs)");
    assert.equal(inMedia("(width <= 480px)", ".admin-window-btn")["font-size"], "var(--text-xs)");
  });

  it("R3: a phone drops an empty controls row", () => {
    assert.equal(inMedia(PHONE, ".admin-controls:not(:has(> .admin-refresh))").display, "none");
  });

  it("R4: a filter value never wraps", () => {
    assert.deepEqual(rule(TOP, ".admin-combo-value"), {
      "min-width": "0",
      overflow: "hidden",
      "text-overflow": "ellipsis",
      "white-space": "nowrap",
    });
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

  // Moved from the old Logs tab's test (admin-logs.test.js) when the page left
  // frontend/: one definition, so a second copy cannot override the first.
  it("defines .admin-search-input once", () => {
    assert.equal((CSS_TEXT.match(/^\.admin-search-input\s*\{/gm) || []).length, 1);
  });
});
