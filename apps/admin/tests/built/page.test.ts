/** What the browser gets: its security policy, and every file the page names. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { PERMISSION_INFO } from "@/domain/labels/permissions";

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
  // Directive for directive the old page's (`frontend/admin.html`), less its local API: only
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
      expect(script.getAttribute("src")).toMatch(/^\/admin\//);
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

  it("are all under /admin/, and all there", () => {
    const urls = [...built.querySelectorAll("[href], [src]")].map(
      (element) => element.getAttribute("href") ?? element.getAttribute("src") ?? "",
    );
    expect(urls.length).toBeGreaterThan(4);
    for (const url of urls) {
      expect(url).toMatch(/^\/admin\//);
      expect(existsSync(dist + url.slice("/admin".length)), url).toBe(true);
    }
    expect(files).toEqual(expect.arrayContaining([".htaccess", "theme.js", "icon.svg"]));
  });

  it("have a hash in their name, so that .htaccess may let browsers keep them", () => {
    const assets = files.filter((name) => name.startsWith("assets/") && !name.endsWith(".map"));
    expect(assets.length).toBeGreaterThan(6);
    for (const name of assets) expect(name).toMatch(/-[\w-]{8}\.(css|js|woff2)$/);
  });

  // Self-hosted latin-subset IBM Plex fonts only: every url() points inside /admin/assets/.
  it("load nothing from another site, and only self-hosted woff2 fonts", () => {
    const sheets = files.filter((file) => file.endsWith(".css"));
    expect(sheets).toHaveLength(1);
    for (const name of sheets) {
      const css = readFileSync(`${dist}/${name}`, "utf8");
      const urls = [...css.matchAll(/url\(([^)]+)\)/g)].map(([, url]) => (url ?? "").replace(/^["']|["']$/g, ""));
      expect(urls.length).toBeGreaterThan(0);
      for (const url of urls) expect(url).toMatch(/^\/admin\/assets\/[\w-]+-[\w-]{8}\.woff2$/);
      expect(css).not.toMatch(/@import/);
    }
    const fonts = files.filter((file) => /\.(woff2?|ttf|otf)$/.test(file));
    expect(fonts.length).toBeGreaterThan(0);
    for (const font of fonts) expect(font).toMatch(/^assets\/[\w-]+-[\w-]{8}\.woff2$/);
  });

  it("are the app's own: Hunter's and the old page's are not among them", () => {
    const scripts = files
      .filter((file) => file.endsWith(".js") && file !== "theme.js")
      .map((file) => `${dist}/${file}`);
    const code = scripts.map((file) => readFileSync(file, "utf8")).join("\n");
    expect(code).not.toMatch(/hunter-api|admin-ui\.js|Plus Jakarta/);
  });
});

// What every visit downloads before it can show anything: the entry and what it imports, by
// Vite's manifest. The menu library waits for a menu's first use, and the account form's
// words (what each permission grants) wait for the Users tab.
describe("the first load", () => {
  const manifest = JSON.parse(readFileSync(`${dist}/.vite/manifest.json`, "utf8")) as Record<
    string,
    { file: string; isEntry?: boolean; imports?: string[] }
  >;
  const firstLoad = new Set<string>();
  const add = (key: string) => {
    const chunk = manifest[key];
    if (!chunk || firstLoad.has(chunk.file)) return;
    firstLoad.add(chunk.file);
    for (const imported of chunk.imports ?? []) add(imported);
  };
  const entry = Object.keys(manifest).find((key) => manifest[key]?.isEntry);
  if (entry) add(entry);
  const code = [...firstLoad].map((file) => readFileSync(`${dist}/${file}`, "utf8")).join("\n");

  it("is the entry and React, and holds neither the menu library nor a tab's words", () => {
    expect(firstLoad.size).toBe(2);
    expect(code).toMatch(/Account menu for/);
    expect(code).not.toMatch(/data-radix/);
    for (const { description } of Object.values(PERMISSION_INFO)) expect(code).not.toContain(description);
  });

  it("leaves the menu library to its own file, which the page does not preload", () => {
    const menu = manifest["src/ui/Menu.tsx"]?.file ?? "";
    expect(readFileSync(`${dist}/${menu}`, "utf8")).toMatch(/data-radix/);
    expect(built.querySelector(`[href="/admin/${menu}"], [src="/admin/${menu}"]`)).toBeNull();
  });
});

describe("the address rules", () => {
  // The app's .htaccess replaces the document root's rules under /admin/, so it must send
  // www to the apex itself, before the fallback serves the app on a second origin.
  it("send www to the apex before any address becomes the app", () => {
    const rules = readFileSync(`${dist}/.htaccess`, "utf8");
    const apex = rules.indexOf("RewriteRule ^ https://rjasti.com%{REQUEST_URI} [R=301,L]");
    expect(rules).toMatch(/RewriteCond %\{HTTP_HOST\} \^www\\\. \[NC\]\n\s*RewriteRule \^ https:\/\/rjasti\.com/);
    expect(apex).toBeGreaterThan(-1);
    expect(apex).toBeLessThan(rules.indexOf("RewriteRule ^ index.html [L]"));
  });
});
