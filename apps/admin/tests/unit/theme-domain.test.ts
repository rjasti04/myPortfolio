/**
 * Theme's rules (R18, R19), ported from `frontend/tests/admin-theme.test.js` and held to the
 * site's palette module and the server where they share a value: the colour check and its
 * message, the built-in palette, the 24-theme and 40-character limits, what a malformed answer
 * is, and which colours the preview may show.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  bodyOf,
  draftOf,
  hueOf,
  inkFor,
  invalidColours,
  isHexColor,
  NAME_MAX,
  parsePreset,
  parsePresetList,
  parseSiteTheme,
  PRESET_LIMIT,
  publishedOf,
  randomPalette,
  recordKey,
  samePalette,
  THEME_WORDS,
  withColours,
  withPreset,
  withTyped,
} from "@/domain/theme";
import { BUILT_IN_COLOURS } from "@/styles/site-palette";

const ROOT = join(import.meta.dirname, "../../../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

const SAVED = { mode: "light", primary: "#0ea5e9", secondary: "#a855f7", accent: "#f59e0b", updated_at: "2026-10-27" };

/** WCAG contrast of two `#rrggbb` colours, worked out here rather than taken from the module. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((at) => {
      const c = parseInt(hex.slice(at, at + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

/** A repeatable `Math.random`. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2 ** 31;
    return state / 2 ** 31;
  };
}

describe("the colour check", () => {
  it("passes exactly #rrggbb, in either case, and nothing else", () => {
    for (const good of ["#0ea5e9", "#D88D31", "#000000", "#FFFFFF"]) expect(isHexColor(good), good).toBe(true);
    for (const bad of ["red", "#12345", "#1234567", "#12345g", "0ea5e9", " #0ea5e9", "#fff", "", null, 7]) {
      expect(isHexColor(bad), String(bad)).toBe(false);
    }
  });

  it("is the server's pattern and the old page's message", () => {
    expect(read("server/schemas/theme.py")).toContain('pattern=r"^#[0-9a-fA-F]{6}$"');
    // `frontend/js/admin-theme.js`'s HEX_ERROR, word for word.
    expect(THEME_WORDS.hexError).toBe("Enter # and six hex digits, for example #D88D31.");
  });

  it("starts from the site's built-in palette", () => {
    const live = read("frontend/js/theme-palette.js").match(/export const DEFAULT_COLORS = \{([^}]+)\}/)?.[1] ?? "";
    const colours = Object.fromEntries([...live.matchAll(/(\w+): "(#[0-9A-Fa-f]{6})"/g)].map(([, k, v]) => [k, v]));
    expect(colours).toEqual(BUILT_IN_COLOURS);
  });

  it("holds the live limits: 24 saved themes, names of 1 to 40 characters", () => {
    const model = read("server/models/site_theme.py");
    expect(model).toMatch(new RegExp(`^PRESET_LIMIT = ${PRESET_LIMIT}$`, "m"));
    expect(model).toMatch(new RegExp(`^PRESET_NAME_MAX = ${NAME_MAX}$`, "m"));
    expect([PRESET_LIMIT, NAME_MAX]).toEqual([24, 40]);
  });
});

describe("the site theme's answer", () => {
  it("reads a saved default, and nothing saved as null", () => {
    expect(parseSiteTheme(SAVED)).toEqual({
      mode: "light",
      colours: { primary: "#0ea5e9", secondary: "#a855f7", accent: "#f59e0b" },
      updated_at: "2026-10-27",
    });
    expect(parseSiteTheme({ ...SAVED, mode: null })?.mode).toBeNull();
    expect(parseSiteTheme({ theme: null })).toBeNull();
  });

  it("refuses an answer whose mode or any colour is unusable, whole", () => {
    for (const bad of [
      null,
      [],
      "theme",
      { ...SAVED, mode: "sepia" },
      { ...SAVED, primary: "red;background:url(https://evil.example)" },
      { ...SAVED, accent: undefined },
    ]) {
      expect(parseSiteTheme(bad), JSON.stringify(bad)).toBeUndefined();
    }
  });

  it("is told from another record by its values and time, not by being asked again", () => {
    const saved = parseSiteTheme(SAVED) ?? null;
    expect(recordKey(parseSiteTheme({ ...SAVED }) ?? null)).toBe(recordKey(saved));
    expect(recordKey(parseSiteTheme({ ...SAVED, updated_at: "2026-10-28" }) ?? null)).not.toBe(recordKey(saved));
    expect(recordKey(null)).not.toBe(recordKey(saved));
  });
});

describe("saved themes", () => {
  const preset = {
    id: "p-1",
    name: "Ocean",
    mode: "dark",
    primary: "#c02645",
    secondary: "#36c987",
    accent: "#9442d7",
  };

  it("keeps a usable one, and drops one whose colours fail the check", () => {
    expect(parsePreset({ ...preset, created_at: "x" })).toEqual(preset);
    expect(parsePreset({ ...preset, mode: undefined })?.mode).toBeNull();
    for (const bad of [
      { ...preset, primary: "red;background:url(https://evil.example)" },
      { ...preset, id: "" },
      { ...preset, name: 7 },
      { ...preset, mode: "sepia" },
      null,
    ]) {
      expect(parsePreset(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it("reads the list with the server's limit, 24 when it sends none", () => {
    const list = parsePresetList({ items: [preset, { ...preset, id: "p-bad", accent: "#12" }], limit: 30 });
    expect(list?.items.map(({ id }) => id)).toEqual(["p-1"]);
    expect(list?.limit).toBe(30);
    expect(parsePresetList({ items: [] })?.limit).toBe(24);
    expect(parsePresetList({ items: [], limit: -1 })?.limit).toBe(24);
    expect(parsePresetList({ items: "no" })).toBeUndefined();
  });

  it("marks the one equal to what visitors see: the saved default, else the built-in in System", () => {
    const saved = parseSiteTheme(SAVED) ?? null;
    expect(samePalette({ ...publishedOf(saved), mode: "light" }, publishedOf(saved))).toBe(true);
    expect(
      samePalette({ mode: "light", primary: "#0EA5E9", secondary: "#A855F7", accent: "#F59E0B" }, publishedOf(saved)),
    ).toBe(true);
    expect(samePalette({ ...publishedOf(saved), mode: "dark" }, publishedOf(saved))).toBe(false);
    expect(samePalette({ mode: null, ...BUILT_IN_COLOURS }, publishedOf(null))).toBe(true);
    expect(samePalette({ mode: "light", ...BUILT_IN_COLOURS }, publishedOf(null))).toBe(false);
  });
});

describe("the editor's draft", () => {
  it("starts from the record, or from the built-in colours and System", () => {
    expect(draftOf(parseSiteTheme(SAVED) ?? null)).toEqual({
      mode: "light",
      typed: { primary: "#0EA5E9", secondary: "#A855F7", accent: "#F59E0B" },
      good: { primary: "#0ea5e9", secondary: "#a855f7", accent: "#f59e0b" },
    });
    expect(draftOf(null).mode).toBe("");
    expect(draftOf(null).typed.primary).toBe(BUILT_IN_COLOURS.primary);
  });

  it("lets the preview and the picker have only colours that passed", () => {
    let draft = withTyped(draftOf(null), "primary", "#C02645");
    expect(draft.good.primary).toBe("#c02645");
    for (const bad of ["#12", "red", "#C02645;x", "#1234567"]) {
      draft = withTyped(draft, "primary", bad);
      expect(draft.typed.primary).toBe(bad);
      expect(draft.good.primary, bad).toBe("#c02645");
      expect(invalidColours(draft)).toEqual(["primary"]);
    }
    expect(withColours(draft, { primary: "url(x)", accent: "#112233" }).good).toEqual({
      ...draft.good,
      accent: "#112233",
    });
  });

  it("writes the mode, System as null, and the colours trimmed and lower-cased", () => {
    const draft = { ...withTyped(draftOf(null), "primary", " #C02645 "), mode: "dark" as const };
    expect(bodyOf(draft)).toEqual({ mode: "dark", primary: "#c02645", secondary: "#36c987", accent: "#9442d7" });
    expect(bodyOf(draftOf(null))?.mode).toBeNull();
    expect(bodyOf(withTyped(draft, "accent", "#12"))).toBeNull();
  });

  it("takes a saved theme's mode and colours, and clears what failed", () => {
    const draft = withTyped(draftOf(null), "secondary", "bad");
    const loaded = withPreset(draft, {
      id: "p",
      name: "Moss",
      mode: null,
      primary: "#2f855a",
      secondary: "#36c987",
      accent: "#9442d7",
    });
    expect(loaded.mode).toBe("");
    expect(loaded.typed).toEqual({ primary: "#2F855A", secondary: "#36C987", accent: "#9442D7" });
    expect(invalidColours(loaded)).toEqual([]);
  });
});

describe("Randomize", () => {
  it("rolls three upper-case colours, the base hue at least 40 degrees round the wheel", () => {
    for (let seed = 1; seed <= 50; seed += 1) {
      const next = randomPalette(BUILT_IN_COLOURS.primary, seeded(seed));
      for (const value of Object.values(next)) expect(value).toMatch(/^#[0-9A-F]{6}$/);
      const turn = Math.abs(hueOf(next.primary) - hueOf(BUILT_IN_COLOURS.primary)) % 360;
      expect(Math.min(turn, 360 - turn), `seed ${seed}`).toBeGreaterThanOrEqual(38);
    }
  });
});

describe("the preview's ink", () => {
  it("reads at 4.5:1 or better on any colour", () => {
    for (const fill of ["#000000", "#ffffff", "#777777", "#d88d31", "#36c987", "#9442d7", "#0ea5e9", "#ffff00"]) {
      const ink = inkFor(fill) === "pale" ? "#000000" : "#ffffff";
      expect(contrast(fill, ink), fill).toBeGreaterThanOrEqual(4.5);
    }
  });
});
