/**
 * A design of its own (R24): the colours are written only in `src/styles/`, and both themes
 * define every token. `public/icon.svg` is a file the browser draws by itself, and is left out.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const APP = join(import.meta.dirname, "../..");
const read = (path: string) => readFileSync(join(APP, path), "utf8");

const NAMED =
  "black|white|red|green|blue|yellow|orange|purple|pink|gray|grey|silver|maroon|navy|teal|olive|lime|aqua|fuchsia|brown";
const PALETTE =
  "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|black|white";

/** Every colour written in a piece of code or markup, by what gives it away. */
function colourLiterals(code: string): string[] {
  const found = [
    // #fff, #ffffff, #ffffff80: not a fragment such as #content, which has letters past f.
    ...code.matchAll(/#[0-9a-fA-F]{3,8}(?![\w-])/g),
    ...code.matchAll(/\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\(/g),
    // A named colour in a style: `color: "red"`, `background: 'white'`, `fill="navy"`.
    ...code.matchAll(
      new RegExp(
        `\\b(?:color|background(?:Color)?|border(?:Color)?|fill|stroke|outline(?:Color)?)\\s*[:=]\\s*["'\`](?:${NAMED})\\b`,
        "gi",
      ),
    ),
    // Tailwind's own palette, which the app switches off, and an arbitrary colour.
    ...code.matchAll(new RegExp(`\\b[a-z-]+-(?:${PALETTE})(?:-\\d{2,3})?(?![\\w-])`, "g")),
    ...code.matchAll(/\b[a-z-]+-\[(?:#|rgb|hsl|oklch|color)/g),
  ];
  return found.map(([match]) => match);
}

function* filesIn(folder: string): Generator<string> {
  for (const entry of readdirSync(join(APP, folder), { withFileTypes: true })) {
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) yield* filesIn(path);
    else yield path;
  }
}

describe("colours", () => {
  it("are told by the check, so that a pass means something", () => {
    for (const code of [
      'style={{ color: "#fff" }}',
      'className="text-[#1d3b2a]"',
      "background: rgb(0 0 0 / 0.5)",
      "oklch(0.7 0.1 250)",
      'style={{ background: "white" }}',
      'fill="navy"',
      'className="bg-red-500"',
      'className="text-white"',
    ]) {
      expect(colourLiterals(code), code).not.toEqual([]);
    }
    for (const code of [
      'href="#content"',
      "`#logs?level=ERROR`",
      'className="bg-accent text-fg-soft"',
      "border-line",
    ]) {
      expect(colourLiterals(code), code).toEqual([]);
    }
  });

  it("are written nowhere in src/ outside src/styles/, nor in the page", () => {
    const files = [...filesIn("src")].filter((path) => !path.startsWith("src/styles/"));
    expect(files.length).toBeGreaterThan(20);
    const found = [...files, "index.html"].flatMap((path) =>
      colourLiterals(read(path)).map((literal) => `${relative(".", path)}: ${literal}`),
    );
    expect(found).toEqual([]);
  });
});

describe("the tokens", () => {
  const tokens = read("src/styles/tokens.css");
  const block = (selector: string) => {
    const start = tokens.indexOf(`${selector} {`);
    expect(start, selector).toBeGreaterThanOrEqual(0);
    return tokens.slice(start, tokens.indexOf("\n}", start));
  };
  const names = (css: string) => [...css.matchAll(/^\s*(--[\w-]+):/gm)].map(([, name]) => name).sort();

  it("are all defined in light and in dark", () => {
    const light = names(block(":root"));
    const dark = names(block('[data-theme="dark"]'));
    expect(light.length).toBeGreaterThan(25);
    expect(dark).toEqual(light);
  });

  it("are what every Tailwind colour names, and nothing else is", () => {
    const light = new Set(names(block(":root")));
    const app = read("src/styles/app.css");
    const theme = app.slice(app.indexOf("@theme inline {"), app.indexOf("\n}", app.indexOf("@theme inline {")));
    expect(theme).toContain("--color-*: initial;");
    const colours = [...theme.matchAll(/^\s*--color-([\w-]+):\s*([^;]+);/gm)].filter(([, name]) => name !== "*");
    expect(colours.length).toBeGreaterThan(25);
    for (const [, name, value] of colours) {
      if (name === "transparent" || name === "current") continue;
      expect(value, name).toBe(`var(--${name})`);
      expect(light.has(`--${name}`), name).toBe(true);
    }
  });

  it("set a colour scheme for each theme, for the browser's own controls", () => {
    expect(block(":root")).toContain("color-scheme: light;");
    expect(block('[data-theme="dark"]')).toContain("color-scheme: dark;");
  });
});
