/** What the browser gets: its security policy, and every file the page names. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

const path = (from: string) => fileURLToPath(new URL(from, import.meta.url));
const parse = (file: string) => new JSDOM(readFileSync(path(file), "utf8")).window.document;

const dist = path("../../dist");
const built = parse("../../dist/index.html");
const POLICY = 'meta[http-equiv="Content-Security-Policy"]';

const directives = (page: Document) =>
  Object.fromEntries(
    (page.querySelector(POLICY)?.getAttribute("content") ?? "")
      .split(";")
      .map((part) => part.trim().split(/\s+/))
      .filter(([name]) => name)
      .map(([name, ...sources]) => [name, sources]),
  ) as Record<string, string[]>;

describe("the security policy", () => {
  // Directive for directive the old page's (`frontend/hunter.html`), less its local API: only
  // a page served from the source folder talks to an API on this machine.
  it("is the expected policy, without the local API", () => {
    expect(directives(built)).toEqual({
      "default-src": ["'self'"],
      "base-uri": ["'self'"],
      "object-src": ["'none'"],
      "form-action": ["'none'"],
      "script-src": ["'self'"],
      "style-src": ["'self'"],
      "style-src-elem": ["'self'"],
      "style-src-attr": ["'unsafe-inline'"],
      "font-src": ["'self'"],
      "img-src": ["'self'", "data:"],
      "connect-src": ["'self'", "https://rjasti.com", "https://staging-api.rjasti.com"],
    });
  });

  it("comes before the first script, and leaves no script or style to refuse", () => {
    expect(built.querySelectorAll(POLICY)).toHaveLength(1);
    expect(built.querySelector(`${POLICY}, script, link, style`)?.tagName).toBe("META");
    for (const script of built.querySelectorAll("script")) {
      expect(script.getAttribute("src")).toMatch(/^\/hunter\//);
      expect(script.textContent).toBe("");
    }
    expect(built.querySelector("style, [style]")).toBeNull();
    const handlers = [...built.querySelectorAll("*")].flatMap((element) =>
      element.getAttributeNames().filter((name) => name.startsWith("on")),
    );
    expect(handlers).toEqual([]);
  });

  // The old page's words for both.
  it("keeps the page out of search results, and its address to itself", () => {
    const content = (name: string) => built.querySelector(`meta[name="${name}"]`)?.getAttribute("content");
    expect(content("robots")).toBe("noindex, nofollow");
    expect(content("referrer")).toBe("no-referrer");
  });
});

describe("the files", () => {
  const files = readdirSync(dist, { recursive: true, encoding: "utf8" });

  it("are all under /hunter/, and all there", () => {
    const urls = [...built.querySelectorAll("[href], [src]")].map(
      (element) => element.getAttribute("href") ?? element.getAttribute("src") ?? "",
    );
    expect(urls.length).toBeGreaterThan(4);
    for (const url of urls) {
      expect(url).toMatch(/^\/hunter\//);
      expect(existsSync(dist + url.slice("/hunter".length)), url).toBe(true);
    }
    expect(files).toEqual(expect.arrayContaining([".htaccess", "theme.js", "icon.svg"]));
  });

  it("have a hash in their name, so that .htaccess may let browsers keep them", () => {
    const assets = files.filter((name) => name.startsWith("assets/") && !name.endsWith(".map"));
    expect(assets.length).toBeGreaterThan(6);
    for (const name of assets) expect(name).toMatch(/-[\w-]{8}\.(css|js|woff2|svg)$/);
  });

  it("load nothing from another site", () => {
    for (const name of files.filter((file) => file.endsWith(".css"))) {
      const urls = [...readFileSync(`${dist}/${name}`, "utf8").matchAll(/url\(([^)]+)\)/g)].map(([, url]) => url);
      expect(urls.length).toBeGreaterThan(0);
      for (const url of urls) expect(url).toMatch(/^\/hunter\/assets\//);
    }
  });
});

describe("the address rules", () => {
  // The app's .htaccess replaces the document root's rules under /hunter/, so it must send
  // www to the apex itself, before the fallback serves the app on a second origin.
  it("send www to the apex before any address becomes the app", () => {
    const rules = readFileSync(`${dist}/.htaccess`, "utf8");
    const apex = rules.indexOf("RewriteRule ^ https://rjasti.com%{REQUEST_URI} [R=301,L]");
    expect(rules).toMatch(/RewriteCond %\{HTTP_HOST\} \^www\\\. \[NC\]\n\s*RewriteRule \^ https:\/\/rjasti\.com/);
    expect(apex).toBeGreaterThan(-1);
    expect(apex).toBeLessThan(rules.indexOf("RewriteRule ^ index.html [L]"));
  });
});
