import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { fmtAxis } from "@/lib/format";

const ROOT = resolve(__dirname, "../..");
const SRC = join(ROOT, "src");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

function sourceFiles(dir = SRC): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "test" ? [] : sourceFiles(path);
    return /\.(tsx?|css)$/.test(entry.name) ? [path] : [];
  });
}

const SOURCES = sourceFiles().map((path) => ({ path: path.slice(ROOT.length + 1), text: readFileSync(path, "utf8") }));
const TOKENS_CSS = read("src/styles/tokens.css");

type Tokens = Record<string, string>;

/** Custom properties of every rule whose selector list holds `selector`, later rules winning. */
function tokensOf(selector: string): Tokens {
  const out: Tokens = {};
  const css = TOKENS_CSS.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const [, selectors = "", body = ""] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!selectors.split(",").some((part) => part.trim() === selector)) continue;
    for (const [, name = "", value = ""] of body.matchAll(/(--q-[\w-]+)\s*:\s*([^;]+);/g)) out[name] = value.trim();
  }
  return out;
}

const DARK = tokensOf(":root");
const LIGHT = { ...DARK, ...tokensOf(':root[data-quant-theme="light"]') };
/** The masthead: the dark tokens on a background that follows the theme. */
const LIGHT_MASTHEAD = { ...LIGHT, ...tokensOf('[data-quant-theme="dark"]') };

function luminance(hex: string): number {
  const channel = (start: number) => {
    const c = parseInt(hex.slice(start, start + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(tokens: Tokens, a: string, b: string): number {
  const [hexA, hexB] = [tokens[`--q-${a}`], tokens[`--q-${b}`]];
  expect(hexA, `--q-${a}`).toMatch(/^#[0-9a-f]{6}$/i);
  expect(hexB, `--q-${b}`).toMatch(/^#[0-9a-f]{6}$/i);
  const [l1 = 0, l2 = 0] = [luminance(hexA!), luminance(hexB!)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

const GROUNDS = ["bg-canvas", "bg-surface", "bg-plate", "bg-hover"];
const TEXT_PAIRS: [string, string][] = [
  ...["text-primary", "text-secondary", "accent", "accent-strong", "positive", "negative", "warning"].flatMap((ink) =>
    GROUNDS.map((ground): [string, string] => [ink, ground]),
  ),
  ...["accent", "positive", "negative", "warning"].map((tone): [string, string] => ["text-primary", `${tone}-soft`]),
  ...["accent", "positive", "negative", "warning"].map((tone): [string, string] => [tone, `${tone}-soft`]),
  ["on-accent", "accent"],
  ["on-accent", "accent-strong"],
  ["on-negative", "negative"],
  ["on-negative", "negative-strong"],
  ["on-plate-paper", "plate-paper"],
  ...[0, 1, 2, 3, 4].map((step): [string, string] => ["text-primary", `heat-${step}`]),
];
/** Marks that carry meaning. The waiting signal is outlined in the track ink, so its outline is what has to show. */
const MARK_PAIRS: [string, string][] = ["bg-canvas", "bg-surface", "bg-plate"].flatMap((ground) =>
  [
    "control",
    "focus-ring",
    "signal-clear",
    "signal-stop",
    "signal-idle",
    "track",
    "track-ahead",
    "chart-1",
    "chart-2",
    "chart-3",
    "chart-4",
  ].map((mark): [string, string] => [mark, ground]),
);

describe("Signal Box design system", () => {
  it.each([
    ["dark", DARK],
    ["light", LIGHT],
  ] as const)("holds every colour pair to WCAG 2.2 AA in the %s theme (R1)", (_name, tokens) => {
    const failures = [
      ...TEXT_PAIRS.map(([a, b]) => ({ pair: `${a} on ${b}`, ratio: contrast(tokens, a, b), floor: 4.5 })),
      ...MARK_PAIRS.map(([a, b]) => ({ pair: `${a} on ${b}`, ratio: contrast(tokens, a, b), floor: 3 })),
    ].filter(({ ratio, floor }) => ratio < floor);
    expect(failures).toEqual([]);
  });

  it.each([
    ["dark", DARK],
    ["light", LIGHT_MASTHEAD],
  ] as const)("keeps the masthead readable in the %s theme (R1)", (_name, tokens) => {
    for (const ink of ["text-primary", "text-secondary", "accent"]) {
      expect(contrast(tokens, ink, "bg-masthead"), ink).toBeGreaterThanOrEqual(4.5);
    }
    // "track" is the logo's ring; its tail is the accent, which passes as text above.
    for (const mark of ["signal-wait", "signal-clear", "signal-stop", "focus-ring", "track"]) {
      expect(contrast(tokens, mark, "bg-masthead"), mark).toBeGreaterThanOrEqual(3);
    }
  });

  it("gives every colour a light value, and defines every token the app uses (R1)", () => {
    const colours = Object.keys(DARK).filter((name) => /^#|^rgba/.test(DARK[name] ?? ""));
    const lightOnly = tokensOf(':root[data-quant-theme="light"]');
    // The ink on the yellow paper plate is the same in both themes, because the plate is yellow in both.
    expect(colours.filter((name) => !(name in lightOnly))).toEqual(["--q-on-plate-paper"]);

    const undefinedTokens = SOURCES.flatMap(({ path, text }) =>
      [...text.matchAll(/--q-[a-z0-9-]*[a-z0-9]/g)]
        .map(([name]) => name)
        .filter((name) => !(name in DARK) && !text.includes(`${name}:`))
        .map((name) => `${path}: ${name}`),
    );
    expect([...new Set(undefinedTokens)]).toEqual([]);
  });

  it("has no colour outside tokens.css but the browser bar's copy of the masthead (R1)", () => {
    const strays = SOURCES.filter(({ path }) => !path.endsWith("tokens.css")).flatMap(({ path, text }) =>
      [...text.matchAll(/#[0-9a-f]{6}\b|\brgba?\(/gi)].map(([hit]) => `${path}: ${hit}`),
    );
    expect(strays.map((stray) => stray.toLowerCase())).toEqual([
      `src/lib/theme.tsx: ${DARK["--q-bg-masthead"]}`,
      `src/lib/theme.tsx: ${LIGHT["--q-bg-masthead"]}`,
    ]);
  });

  it("sets no text below 13px and bundles only the two Barlow faces (R2)", () => {
    const px = SOURCES.flatMap(({ path, text }) =>
      [
        ...text.matchAll(
          /text-\[(\d+(?:\.\d+)?)(px|rem)\]|font-size:\s*(\d+(?:\.\d+)?)(px|rem)|--text-[\w]+:\s*([\d.]+)(px|rem)/g,
        ),
      ]
        .map((m) => {
          const [size, unit] = [m[1] ?? m[3] ?? m[5], m[2] ?? m[4] ?? m[6]];
          return { path, size: Number(size) * (unit === "rem" ? 16 : 1) };
        })
        .filter(({ size }) => size < 13),
    );
    expect(px).toEqual([]);

    const { dependencies } = JSON.parse(read("package.json")) as { dependencies: Record<string, string> };
    expect(Object.keys(dependencies).filter((name) => name.startsWith("@fontsource"))).toEqual([
      "@fontsource/barlow",
      "@fontsource/barlow-semi-condensed",
    ]);
  });

  it("never repeats an axis label, whatever the range (R11)", () => {
    for (const [top, ticks] of [
      [1, 5],
      [0.1, 5],
      [0.02, 5],
      [0.002, 4],
      [0.0002, 4],
    ] as const) {
      const values = Array.from({ length: ticks + 1 }, (_, i) => -top + (top * i) / ticks);
      const labels = values.map((value) => fmtAxis(value, "pct"));
      expect(new Set(labels).size, labels.join(" ")).toBe(labels.length);
    }
    expect(fmtAxis(-0.02, "pct")).toBe("−2%");
    expect(fmtAxis(-0.005, "pct")).toBe("−0.5%");
    expect(fmtAxis(0, "pct")).toBe("0%");
    expect(fmtAxis(102500, "money")).toBe("$102,500");
  });
});
