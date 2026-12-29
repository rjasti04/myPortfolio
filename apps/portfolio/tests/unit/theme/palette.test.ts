import { beforeEach, describe, expect, it, vi } from "vitest";
import { hexToHsl, normalizeHex } from "@/lib/theme/color";
import { deleteTheme, LIBRARY_LIMIT, NAME_MAX, readLibrary, saveTheme } from "@/lib/theme/library";
import { derivePalette, type Palette, SITE_DEFAULT_KEY, tryColors } from "@/lib/theme/palette";
import { randomColors } from "@/lib/theme/shuffle";
import { setMedia } from "../browser";

const SITE = { primary: "#0ea5e9", secondary: "#a855f7", accent: "#f59e0b" };

const painted = (name: string) => document.body.style.getPropertyValue(name);
const barColor = () => document.querySelector('meta[name="theme-color"]')?.getAttribute("content");

describe("before the first paint", () => {
  /** Runs the script that index.html loads after the inline one. */
  async function runBootstrap() {
    vi.resetModules();
    await import("@/theme-bootstrap");
  }

  function storeSiteDefault(record: object) {
    localStorage.setItem(SITE_DEFAULT_KEY, JSON.stringify(record));
  }

  beforeEach(() => {
    document.head.innerHTML = '<meta name="theme-color" content="#FF4F00"><meta name="color-scheme" content="light">';
    document.body.removeAttribute("style");
  });

  it.each([null, "", "auto"])("uses the owner's default for a visitor whose stored mode is %j", async (stored) => {
    storeSiteDefault({ mode: "dark", raw: SITE });
    if (stored !== null) localStorage.setItem("theme", stored);
    await runBootstrap();
    const { dark } = derivePalette(SITE);
    expect(document.body).toHaveClass("dark-theme");
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(document.querySelector('meta[name="color-scheme"]')).toHaveAttribute("content", "dark");
    for (const [name, value] of Object.entries(dark)) expect(painted(name)).toBe(value);
    expect(barColor()).toBe(dark["--accent-fill"]);
  });

  it("leaves light or dark to the system when the owner's default does", async () => {
    storeSiteDefault({ mode: null, raw: SITE });
    await runBootstrap();
    expect(document.body).not.toHaveClass("dark-theme");
    setMedia("darkScheme", true);
    await runBootstrap();
    expect(document.body).toHaveClass("dark-theme");
  });

  it("prefers the visitor's own mode, and lends them the default colours", async () => {
    storeSiteDefault({ mode: "dark", raw: SITE });
    localStorage.setItem("theme", "light");
    await runBootstrap();
    expect(document.body).not.toHaveClass("dark-theme");
    expect(painted("--accent-fill")).toBe(derivePalette(SITE).light["--accent-fill"]);
  });

  it("prefers the visitor's own colours", async () => {
    storeSiteDefault({ mode: "light", raw: SITE });
    const own: Partial<Palette> = { light: { "--accent-fill": "hsl(263, 70%, 50%)" } };
    localStorage.setItem("rj_theme_palette", JSON.stringify(own));
    await runBootstrap();
    expect(painted("--accent-fill")).toBe("hsl(263, 70%, 50%)");
  });

  it("paints nothing but colours from a stored palette that was edited", async () => {
    const light = {
      "--accent-fill": "url(https://evil.example/x.png)",
      "--bg-gradient": "url(logout)",
      "--skill-bg": "var(--x)",
      "--text": "hsl(1, 2%, 3%)",
      "--data-text": "hsl(1, 2%, 3%)",
      "--secondary-text": "radial-gradient(ellipse at top, hsl(1, 2%, 3%) 0%, #ffffff 100%)",
      "--data-fill": 5,
    };
    localStorage.setItem("rj_theme_palette", JSON.stringify({ light }));
    await runBootstrap();
    expect(document.body.style).toHaveLength(1);
    expect(painted("--data-text")).toBe(light["--data-text"]);
    expect(barColor()).toBe("#FF4F00");
  });

  it.each(["not json", '"text"', "[]", "5", '{"light":"x"}'])("ignores broken storage: %s", async (stored) => {
    localStorage.setItem("rj_theme_palette", stored);
    localStorage.setItem(SITE_DEFAULT_KEY, stored);
    await runBootstrap();
    expect(document.body.style).toHaveLength(0);
  });

  it("ignores a default whose colours are not six-digit hex", async () => {
    storeSiteDefault({ mode: "dark", raw: { ...SITE, primary: "red" } });
    await runBootstrap();
    expect(document.body).not.toHaveClass("dark-theme");
    expect(document.body.style).toHaveLength(0);
  });

  it("keeps the stylesheet's stronger text colour for a visitor who asks for more contrast", async () => {
    setMedia("highContrast", true);
    storeSiteDefault({ mode: "light", raw: SITE });
    await runBootstrap();
    expect(painted("--accent-text")).toBe("");
    expect(painted("--accent-fill")).not.toBe("");
  });
});

describe("the browser's own bar without a stylesheet to read", () => {
  it.each([
    ["light", "#FF4F00"],
    ["dark", "#141517"],
  ])("goes back to the %s page's own colour once a trial ends", (mode, color) => {
    document.head.innerHTML = '<meta name="theme-color" content="#123456">';
    document.body.classList.toggle("dark-theme", mode === "dark");
    tryColors(SITE);
    expect(barColor()).toBe(painted("--accent-fill"));
    tryColors(null);
    expect(barColor()).toBe(color);
  });
});

describe("derived colours", () => {
  it("are the ones the live page derives", () => {
    const { light, dark } = derivePalette({ primary: "#0D5BFD", secondary: "#04751C", accent: "#7E341E" });
    expect({ light, dark }).toMatchInlineSnapshot(`
      {
        "dark": {
          "--accent-fill": "hsl(220, 98%, 52%)",
          "--accent-hover": "hsl(220, 98%, 42%)",
          "--accent-mild": "hsla(220, 98%, 52%, 0.58)",
          "--accent-soft": "hsla(220, 98%, 52%, 0.15)",
          "--accent-text": "hsl(220, 98%, 70%)",
          "--data-fill": "hsl(14, 62%, 31%)",
          "--data-text": "hsl(14, 62%, 62%)",
          "--on-accent": "#ffffff",
          "--on-accent-hover": "#ffffff",
          "--secondary-fill": "hsl(133, 93%, 24%)",
          "--secondary-text": "hsl(133, 93%, 37%)",
        },
        "light": {
          "--accent-fill": "hsl(220, 98%, 52%)",
          "--accent-hover": "hsl(220, 98%, 42%)",
          "--accent-mild": "hsla(220, 98%, 52%, 0.58)",
          "--accent-soft": "hsla(220, 98%, 52%, 0.15)",
          "--accent-text": "hsl(220, 98%, 37%)",
          "--data-fill": "hsl(14, 62%, 31%)",
          "--data-text": "hsl(14, 62%, 16%)",
          "--on-accent": "#ffffff",
          "--on-accent-hover": "#ffffff",
          "--secondary-fill": "hsl(133, 93%, 24%)",
          "--secondary-text": "hsl(133, 93%, 10%)",
        },
      }
    `);
  });

  const luminous = { primary: "#88C0D0", secondary: "#111214", accent: "#50FA7B" };

  it("move text in lightness until it reads on the page and on its own tint", () => {
    const { light, dark } = derivePalette(luminous);
    expect(light["--accent-text"]).toMatch(/^hsl\(193, 4\d%, [23]\d%\)$/);
    expect(light["--accent-fill"]).toBe(dark["--accent-fill"]);
    // Black ink is mirrored where it would vanish, and only there.
    expect(light["--secondary-fill"]).toBe("hsl(220, 8%, 7%)");
    expect(dark["--secondary-fill"]).toMatch(/^hsl\(2\d\d, \d+%, 90%\)$/);
  });

  it("replace a palette saved by an older derivation", () => {
    const old = { version: 1, raw: luminous, light: { "--accent-text": "hsl(193, 43%, 52%)" } };
    localStorage.setItem("rj_theme_palette", JSON.stringify(old));
    tryColors(null);
    expect(JSON.parse(localStorage.getItem("rj_theme_palette") ?? "")).toEqual(derivePalette(luminous));
    expect(painted("--accent-text")).toBe(derivePalette(luminous).light["--accent-text"]);
  });

  it.each([
    ["#abc", "#AABBCC"],
    [" d88d31 ", "#D88D31"],
    ["#12", null],
    ["#12345g", null],
    ["", null],
  ])("reads %j as %j", (text, hex) => {
    expect(normalizeHex(text)).toBe(hex);
  });
});

describe("random colours", () => {
  // Many rolls: one that holds says little about a random function.
  const from = "#F59E0B";
  const rolls = Array.from({ length: 400 }, () => randomColors(from));
  const hueGap = (one: string, other: string) => {
    const gap = Math.abs(hexToHsl(one)[0] - hexToHsl(other)[0]);
    return Math.min(gap, 360 - gap);
  };

  it("stay where the light and dark variants are readable", () => {
    for (const hex of rolls.flatMap((colors) => Object.values(colors))) {
      const [, saturation, lightness] = hexToHsl(hex);
      expect(hex).toMatch(/^#[0-9A-F]{6}$/);
      expect(saturation).toBeGreaterThanOrEqual(57);
      expect(saturation).toBeLessThanOrEqual(89);
      expect(lightness).toBeGreaterThanOrEqual(41);
      expect(lightness).toBeLessThanOrEqual(59);
    }
  });

  it("always differ visibly from the ones on screen", () => {
    for (const { primary } of rolls) expect(hueGap(primary, from)).toBeGreaterThanOrEqual(35);
  });

  it("are related to each other", () => {
    const gaps = rolls.flatMap(({ primary, secondary, accent }) => [
      hueGap(primary, secondary),
      hueGap(primary, accent),
    ]);
    for (const gap of gaps) {
      expect(Math.min(...[28, 35, 120, 150, 180].map((nominal) => Math.abs(nominal - gap)))).toBeLessThanOrEqual(3);
    }
  });
});

describe("saved themes", () => {
  const raw = { primary: "#111111", secondary: "#222222", accent: "#333333" };

  it("are kept, updated under the same name, and deleted", () => {
    expect(saveTheme("  Sunset ", raw)).toMatchObject({ theme: { name: "Sunset", raw }, isUpdate: false });
    const [first] = readLibrary();
    const next = { ...raw, primary: "#444444" };
    expect(saveTheme("SUNSET", next)).toMatchObject({ theme: { id: first?.id, name: "SUNSET" }, isUpdate: true });
    expect(readLibrary()).toEqual([{ id: first?.id, name: "SUNSET", raw: next }]);
    deleteTheme(first?.id ?? "");
    expect(readLibrary()).toEqual([]);
  });

  it("need a name, and have a limit that still allows an update", () => {
    expect(saveTheme("   ", raw)).toEqual({ refused: "empty" });
    for (let i = 0; i < LIBRARY_LIMIT; i++) saveTheme(`Theme ${i}`, raw);
    expect(new Set(readLibrary().map(({ id }) => id)).size).toBe(LIBRARY_LIMIT);
    expect(saveTheme("One more", raw)).toEqual({ refused: "full" });
    expect(saveTheme("theme 3", raw)).toMatchObject({ isUpdate: true });
  });

  it("shorten a long name", () => {
    expect(saveTheme("x".repeat(40), raw)).toMatchObject({ theme: { name: "x".repeat(NAME_MAX) } });
  });

  it("leave out what is not a theme", () => {
    const good = { id: "a", name: "Good", raw };
    const entries = [good, null, 5, { ...good, name: 7 }, { ...good, raw: { ...raw, accent: "red" } }, { id: "b" }];
    localStorage.setItem("rj_theme_library", JSON.stringify(entries));
    expect(readLibrary()).toEqual([good]);
    localStorage.setItem("rj_theme_library", "{broken");
    expect(readLibrary()).toEqual([]);
  });

  it("say so when the browser stores nothing", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    expect(saveTheme("Sunset", raw)).toEqual({ refused: "storage" });
    vi.restoreAllMocks();
  });
});
