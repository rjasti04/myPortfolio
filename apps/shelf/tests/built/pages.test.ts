/** What the browser gets: each page's policy, its markup before any script, and the files it names (R4, R5). */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { APPS } from "@/shell/apps.ts";

const files = readdirSync("dist", { recursive: true, encoding: "utf8" });
const pages = files.filter((name) => name.endsWith(".html"));
const POLICY = 'meta[http-equiv="Content-Security-Policy"]';

const directives = (page: Document) =>
  Object.fromEntries(
    (page.querySelector(POLICY)?.getAttribute("content") ?? "")
      .split(";")
      .map((part) => part.trim().split(/\s+/))
      .filter(([name]) => name)
      .map(([name, ...sources]) => [name, sources]),
  ) as Record<string, string[]>;

it("holds pages of the shelf alone", () => {
  expect(pages.length).toBeGreaterThan(0);
  for (const page of pages) expect(APPS.map(({ id }) => `${id}.html`)).toContain(page);
});

describe.each(pages)("%s", (name) => {
  const html = readFileSync(`dist/${name}`, "utf8");
  const page = new JSDOM(html).window.document;
  const urls = [...page.querySelectorAll("link[href], script[src]")]
    .filter((element) => element.getAttribute("rel") !== "canonical")
    .map((element) => element.getAttribute("href") ?? element.getAttribute("src") ?? "");

  // The live pages' policy, less the inline styles and the style attributes that they needed.
  it("may load its own files, and may ask nothing of any server", () => {
    expect(directives(page)).toEqual({
      "default-src": ["'self'"],
      "base-uri": ["'self'"],
      "object-src": ["'none'"],
      "form-action": ["'none'"],
      "script-src": ["'self'"],
      "style-src": ["'self'"],
      "img-src": ["'self'", "data:"],
      "font-src": ["'self'"],
      "connect-src": ["'none'"],
    });
  });

  it("sets its policy before anything loads, and holds nothing for it to refuse", () => {
    expect(page.querySelectorAll(POLICY)).toHaveLength(1);
    expect(page.querySelector(`${POLICY}, script, link, style`)?.tagName).toBe("META");
    expect(page.querySelector("style, [style]")).toBeNull();
    for (const script of page.querySelectorAll("script")) expect(script.textContent).toBe("");
    const handlers = [...page.querySelectorAll("*")].flatMap((element) =>
      element.getAttributeNames().filter((attribute) => /^on/i.test(attribute)),
    );
    expect(handlers).toEqual([]);
  });

  it("shows its content before any script runs", () => {
    expect(page.querySelector("h1")?.textContent).toBeTruthy();
    expect(page.querySelector("main h2, main h3")?.textContent).toBeTruthy();
    expect(page.querySelector("[data-main-input], [data-result]")).not.toBeNull();
    expect(html).not.toContain("<!--app-->");
  });

  it("names its address, its preview and its colours", () => {
    const address = `https://rjasti.com/${name.replace(".html", "")}`;
    const meta = (key: string) =>
      page.querySelector(`meta[property="${key}"], meta[name="${key}"]`)?.getAttribute("content");
    expect(page.querySelector('link[rel="canonical"]')?.getAttribute("href")).toBe(address);
    expect(meta("og:url")).toBe(address);
    expect(meta("og:image")).toBe(`${address}-preview.png`);
    expect(meta("description")).toBeTruthy();
    const bar = page.querySelector<HTMLElement>('meta[name="theme-color"]')!;
    expect(bar.getAttribute("content")).toBe(bar.dataset.light);
    expect(bar.dataset.dark).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("loads files that are there, all its own", () => {
    expect(urls.length).toBeGreaterThan(3);
    for (const url of urls.filter((url) => url !== "/favicon.ico")) {
      expect(url).toMatch(/^\/shelf\//);
      expect(existsSync(`dist${url}`), url).toBe(true);
    }
  });

  it("is kept whole for a visit without a network", () => {
    const worker = readFileSync("dist/shelf-sw.js", "utf8");
    const kept = (JSON.parse(/PAGES = (\{.*?\});/.exec(worker)![1]!) as Record<string, string[]>)[
      `/${name.replace(".html", "")}`
    ]!;
    expect(kept).toEqual(expect.arrayContaining(urls.filter((url) => url !== "/favicon.ico")));
    expect(kept.some((url) => url.endsWith(".woff2"))).toBe(true);
    for (const url of kept) expect(existsSync(`dist${url}`), url).toBe(true);
    // The browser asks the offline worker for these only when their address begins with the page's own.
    const started = files.filter((file) => new RegExp(`^${name.replace(".html", "")}-.*\\.worker-.*\\.js$`).test(file));
    expect(kept.filter((url) => !url.startsWith("/shelf/"))).toEqual(started.map((file) => `/${file}`));
    expect(worker).toMatch(/VERSION = "[0-9a-f]{12}";/);
  });
});

describe("the files", () => {
  it("have a hash in their name, so that browsers may keep them", () => {
    const assets = files.filter(
      (name) =>
        /\.\w+$/.test(name) &&
        !pages.includes(name) &&
        !["shelf-sw.js", "shelf/theme.js", "shelf/flag-icons-LICENSE.txt"].includes(name) &&
        !name.endsWith(".map"),
    );
    expect(assets.length).toBeGreaterThan(4);
    for (const name of assets) expect(name).toMatch(/-[\w-]{8}\.(css|js|svg|woff2)$/);
  });

  it("load only fonts from their stylesheets, and only this site's", () => {
    for (const name of files.filter((name) => name.endsWith(".css"))) {
      const css = readFileSync(`dist/${name}`, "utf8");
      expect(css).not.toMatch(/@import/);
      for (const [, url] of css.matchAll(/url\(["']?([^"')]+)/g)) expect(url).toMatch(/^\/shelf\/.+\.woff2$/);
    }
  });
});
