// The palette's promises (spec .claude/specs/2026-12-29-instrument-look.md, R5-R8, R10):
// whatever three colours are picked, their text reads on every ground, and what
// the page paints when nobody picked is what the customiser says it is.
import { before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const read = (file) => fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", file), "utf8");
const css = read("styles.css").replace(/\/\*[\s\S]*?\*\//g, "");

/** A token as the first block for `selector` declares it, followed through var(). */
function token(selector, name) {
  const block = css.slice(css.indexOf(`\n${selector} {`)).split("\n}\n")[0];
  const value = block.match(new RegExp(`\\n\\s*${name}: ([^;]+);`))?.[1];
  return value?.startsWith("var(") ? token(selector, value.slice(4, -1)) : value;
}
const THEMES = { light: ":root", dark: "body.dark-theme" };

const hex = (hsl) => {
  const [h, s, l] = hsl.match(/[\d.]+/g).map(Number);
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const channel = (n) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return `#${[0, 8, 4].map((n) => channel(n).toString(16).padStart(2, "0")).join("")}`;
};

/** `color` at the --*-soft opacity on `ground`. */
const mix = (color, ground, alpha = 0.15) => {
  const at = (value, i) => parseInt(value.slice(1 + i * 2, 3 + i * 2), 16);
  const channel = (i) => Math.round(at(color, i) * alpha + at(ground, i) * (1 - alpha));
  return `#${[0, 1, 2].map((i) => channel(i).toString(16).padStart(2, "0")).join("")}`;
};

const PRESETS = {
  shipped: ["#FF4F00", "#111214", "#8B9098"],
  amber: ["#D88D31", "#36C987", "#9442D7"],
  matrix: ["#03A062", "#10B981", "#14B8A6"],
  nord: ["#88C0D0", "#81A1C1", "#A3BE8C"],
  dracula: ["#BD93F9", "#FF79C6", "#50FA7B"],
  white: ["#FFFFFF", "#FFFFFF", "#FFFFFF"],
  black: ["#000000", "#000000", "#000000"],
};

describe("palette contrast", () => {
  let mod;
  before(async () => {
    globalThis.window = new JSDOM("<body></body>", { url: "http://localhost" }).window;
    globalThis.document = window.document;
    globalThis.localStorage = window.localStorage;
    mod = await import("../js/theme-palette.js");
  });
  beforeEach(() => localStorage.clear());

  it("holds text at 4.5:1 on the page, cards and chips, for presets and shuffles", () => {
    const triples = Object.values(PRESETS);
    for (let i = 0; i < 300; i++) {
      const roll = mod.randomPalette("#FF4F00");
      triples.push([roll.primary, roll.secondary, roll.accent]);
    }
    for (const triple of triples) {
      const palette = mod.getDerivedPalette(...triple);
      for (const [mode, selector] of Object.entries(THEMES)) {
        for (const ground of ["--bg", "--card-bg", "--skill-bg"].map((name) => token(selector, name))) {
          for (const name of ["--accent-text", "--secondary-text", "--data-text"]) {
            const ratio = mod.getContrast(hex(palette[mode][name]), ground);
            assert.ok(ratio >= 4.5, `${triple} ${mode} ${name} on ${ground}: ${ratio.toFixed(2)}`);
          }
        }
        // The accent also sits on its own tint: the current menu item, a chosen filter.
        const tint = mix(
          hex(palette[mode]["--accent-fill"]),
          token(selector, mode === "light" ? "--bg" : "--skill-bg"),
        );
        const onTint = mod.getContrast(hex(palette[mode]["--accent-text"]), tint);
        assert.ok(onTint >= 4.5, `${triple} ${mode} accent text on its tint: ${onTint.toFixed(2)}`);
        const ink = mod.getContrast(palette[mode]["--on-accent"], hex(palette[mode]["--accent-fill"]));
        assert.ok(ink >= 4.5, `${triple} ${mode} ink on the fill: ${ink.toFixed(2)}`);
      }
    }
  });

  it("paints the colours that were picked, and mirrors only a grey nobody could see", () => {
    const picked = mod.getDerivedPalette("#2563EB", "#111214", "#9442D7");
    assert.equal(picked.light["--accent-fill"], picked.dark["--accent-fill"]);
    assert.equal(picked.light["--data-fill"], picked.dark["--data-fill"]);
    assert.equal(picked.light["--secondary-fill"], "hsl(220, 8%, 7%)");
    assert.match(picked.dark["--secondary-fill"], /^hsl\(2\d\d, \d+%, 90%\)$/);
    assert.ok(!("--bg-gradient" in picked.light) && !("--skill-bg" in picked.light), "grounds stay neutral");
  });

  it("derives a palette saved by the old rules again, once", () => {
    const [primary, secondary, accent] = PRESETS.nord;
    const old = { version: 1, raw: { primary, secondary, accent }, light: { "--accent-text": "hsl(193, 43%, 52%)" } };
    localStorage.setItem("rj_theme_palette", JSON.stringify(old));
    const now = mod.getDerivedPalette(primary, secondary, accent);
    assert.deepEqual(mod.readSavedPalette(), now);
    assert.deepEqual(JSON.parse(localStorage.getItem("rj_theme_palette")), now);
  });

  it("still derives where storage refuses the write", () => {
    const [primary, secondary, accent] = PRESETS.nord;
    localStorage.setItem("rj_theme_palette", JSON.stringify({ version: 1, raw: { primary, secondary, accent } }));
    const proto = Object.getPrototypeOf(localStorage);
    const { setItem } = proto;
    proto.setItem = () => {
      throw new Error("QuotaExceededError");
    };
    try {
      assert.deepEqual(mod.readSavedPalette(), mod.getDerivedPalette(primary, secondary, accent));
    } finally {
      proto.setItem = setItem;
    }
  });

  it("puts every relative colour behind @supports, with a plain value for the rest", () => {
    for (const file of ["styles.css", "admin.css"]) {
      const text = read(file).replace(/\/\*[\s\S]*?\*\//g, "");
      const guarded = text.replace(/@supports \(color: oklch\(from red l c h\)\) \{[\s\S]*?\n\}/g, "");
      assert.notEqual(guarded, text, file);
      assert.doesNotMatch(guarded, /oklch\(\s*from/, file);
    }
  });

  it("keeps a stored palette it cannot derive", () => {
    localStorage.setItem("rj_theme_palette", JSON.stringify({ version: 1, raw: { primary: "red" }, light: {} }));
    assert.equal(mod.readSavedPalette().version, 1);
  });

  it("ships in the customiser what the stylesheet paints", () => {
    const { primary, secondary, accent } = mod.DEFAULT_COLORS;
    assert.equal(token(":root", "--accent-fill").toUpperCase(), primary);
    assert.equal(token(":root", "--secondary-fill").toUpperCase(), secondary);
    assert.equal(token(":root", "--data-fill").toUpperCase(), accent);
    const html = read("index.html");
    for (const color of [primary, secondary, accent]) assert.ok(html.includes(`data-color-value="${color}"`), color);
  });

  it("keeps the shipped inks and control edges above their floors in both themes", () => {
    const INKS = "--text --muted --accent-text --secondary-text --data-text --fam-sys --color-success --color-error";
    for (const selector of Object.values(THEMES)) {
      for (const ground of ["--bg", "--card-bg", "--skill-bg"].map((name) => token(selector, name))) {
        for (const name of `${INKS} --color-warning`.split(" ")) {
          const ratio = mod.getContrast(token(selector, name), ground);
          assert.ok(ratio >= 4.5, `${selector} ${name} on ${ground}: ${ratio.toFixed(2)}`);
        }
        const [r, g, b, percent] = token(selector, "--accent-soft").match(/\d+/g).map(Number);
        const tint = mix(`#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`, ground, percent / 100);
        const onTint = mod.getContrast(token(selector, "--accent-text"), tint);
        assert.ok(onTint >= 4.5, `${selector} accent text on its tint over ${ground}: ${onTint.toFixed(2)}`);
        const edge = mod.getContrast(token(selector, "--control-border"), ground);
        assert.ok(edge >= 3, `${selector} control edge on ${ground}: ${edge.toFixed(2)}`);
      }
      for (const name of ["--terminal-text", "--terminal-muted", "--terminal-error"]) {
        const ratio = mod.getContrast(token(":root", name), token(selector, "--glass-dark-bg"));
        assert.ok(ratio >= 4.5, `${name} on the ${selector} terminal: ${ratio.toFixed(2)}`);
      }
    }
  });
});
