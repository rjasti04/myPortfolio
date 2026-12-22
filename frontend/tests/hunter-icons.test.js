import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

/* R44 (.claude/specs/2026-10-03-hunter.md, Revision 2): every glyph Hunter
   names ships in the self-hosted Font Awesome subset. fonts.css declares one
   `.fa-<name>` rule per glyph; a name missing from it renders as an empty
   box. */

const fontsCss = readFileSync(new URL("../fonts.css", import.meta.url), "utf8");
const SHIPPED = new Set([...fontsCss.matchAll(/\.fa-([a-z0-9-]+)/g)].map((match) => match[1]));
for (const style of ["solid", "regular", "brands"]) SHIPPED.delete(style);

const dir = new URL("../js/hunter/", import.meta.url);
const sources = readdirSync(dir)
  .filter((name) => name.endsWith(".js"))
  .map((name) => [
    name,
    readFileSync(new URL(name, dir), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, ""),
  ]);

/* The string literals an expression can evaluate to. In a ternary only the
   branches count, not the condition (`role === "admin" ? "crown" : ...`). */
const literals = (text) => {
  const branches = text.includes("?") ? text.slice(text.indexOf("?") + 1) : text;
  return [...branches.matchAll(/"([a-z0-9-]+)"|'([a-z0-9-]+)'/g)].map((match) => match[1] || match[2]);
};

/* The source text of one argument list, from just after "(" to its ")",
   split on top-level commas. Quotes and template literals are skipped over
   so a comma or bracket inside a string never splits it. */
function argumentsAt(text, open) {
  const args = [];
  let depth = 0;
  let start = open;
  for (let i = open; i < text.length; i += 1) {
    const char = text[i];
    if (char === '"' || char === "'" || char === "`") {
      const end = text.indexOf(char, i + 1);
      i = end < 0 ? text.length : end;
    } else if ("([{".includes(char)) depth += 1;
    else if (")]}".includes(char)) {
      if (depth === 0) {
        args.push(text.slice(start, i));
        return args;
      }
      depth -= 1;
    } else if (char === "," && depth === 0) {
      args.push(text.slice(start, i));
      start = i + 1;
    }
  }
  return args;
}

/* The expression after `iconName:`, up to the next top-level "," or "}". */
function propertyAt(text, from) {
  let depth = 0;
  for (let i = from; i < text.length; i += 1) {
    const char = text[i];
    if (char === '"' || char === "'" || char === "`") {
      const end = text.indexOf(char, i + 1);
      i = end < 0 ? text.length : end;
    } else if ("([{".includes(char)) depth += 1;
    else if (")]}".includes(char) && depth > 0) depth -= 1;
    else if ((char === "," || char === "}" || char === ")") && depth === 0) return text.slice(from, i);
  }
  return text.slice(from);
}

/* Which argument of each admin-ui.js helper is a glyph name. */
const ICON_ARGUMENT = { icon: 0, emptyState: 1, failureCard: 1, badge: 2 };

function glyphsIn(text) {
  const found = [];
  for (const match of text.matchAll(/\b(icon|emptyState|failureCard|badge)\(/g)) {
    const arg = argumentsAt(text, match.index + match[0].length)[ICON_ARGUMENT[match[1]]];
    if (arg) found.push(...literals(arg));
  }
  for (const match of text.matchAll(/\biconName:\s*/g)) {
    found.push(...literals(propertyAt(text, match.index + match[0].length)));
  }
  return found;
}

describe("Hunter icons (R44)", () => {
  it("reads the shipped glyph list from fonts.css", () => {
    assert.ok(SHIPPED.size > 50, `expected the Font Awesome subset, found ${SHIPPED.size} names`);
  });

  it("names only shipped glyphs in js/hunter/*.js", () => {
    let count = 0;
    for (const [name, text] of sources) {
      for (const glyph of glyphsIn(text)) {
        count += 1;
        assert.ok(SHIPPED.has(glyph), `${name}: fa-${glyph} is not in fonts.css`);
      }
    }
    assert.ok(count >= 60, `expected every icon call, found ${count}`);
  });

  it("names only shipped glyphs in hunter.html", () => {
    const html = readFileSync(new URL("../hunter.html", import.meta.url), "utf8");
    const glyphs = [...html.matchAll(/class="[^"]*\bfa-([a-z0-9-]+)/g)]
      .map((match) => match[1])
      .filter((glyph) => !["solid", "regular", "brands"].includes(glyph));
    assert.ok(glyphs.length >= 10);
    for (const glyph of glyphs) assert.ok(SHIPPED.has(glyph), `hunter.html: fa-${glyph} is not in fonts.css`);
  });

  it("catches an unshipped glyph in each call form", () => {
    const sample = [
      'icon("list-check")',
      'button("Go", { iconName: cond ? "arrow-right" : "check" })',
      'badge(humanize(x), "ok", "not-a-glyph")',
      'emptyState("Nothing, yet.", "nope-glyph")',
    ].join("\n");
    const missing = glyphsIn(sample).filter((glyph) => !SHIPPED.has(glyph));
    assert.deepEqual(missing.sort(), ["arrow-right", "list-check", "nope-glyph", "not-a-glyph"]);
  });
});
