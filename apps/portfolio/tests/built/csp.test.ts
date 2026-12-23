/** The built page keeps the live security policy, and its pinned scripts still match it (spec R7). */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { builtHtml, liveHtml, parse } from "./pages";

const POLICY = 'meta[http-equiv="Content-Security-Policy"]';

const directives = (html: string) =>
  Object.fromEntries(
    (parse(html).querySelector(POLICY)?.getAttribute("content") ?? "")
      .split(";")
      .map((part) => part.trim().split(/\s+/))
      .filter(([name]) => name)
      .map(([name, ...sources]) => [name, sources]),
  ) as Record<string, string[]>;

/** Every script tag with its body exactly as written: a parser would normalise what the hash covers. */
const scripts = (html: string) =>
  [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].map(([, attributes = "", body = ""]) => ({
    isInline: !/\ssrc\s*=/i.test(attributes) && !attributes.includes('type="application/ld+json"'),
    body,
  }));

const inlineScripts = (html: string) =>
  scripts(html)
    .filter(({ isInline }) => isInline)
    .map(({ body }) => body);

const hash = (body: string) => `'sha256-${createHash("sha256").update(body).digest("base64")}'`;

describe("content security policy", () => {
  const live = directives(liveHtml);
  const built = directives(builtHtml);

  // As in the live page's own build (scripts/build.mjs): only a page served from
  // the source folder talks to an API on this machine.
  it("matches the live policy without the loopback API", () => {
    const loopback = ["http://localhost:8000", "http://127.0.0.1:8000"];
    expect(built).toEqual({ ...live, "connect-src": live["connect-src"]?.filter((url) => !loopback.includes(url)) });
    expect(live["connect-src"]).toEqual(expect.arrayContaining(loopback));
  });

  it("allows exactly the inline scripts the page has", () => {
    const pinned = built["script-src"]?.filter((source) => source.startsWith("'sha256-"));
    expect(inlineScripts(builtHtml).map(hash).sort()).toEqual([...(pinned ?? [])].sort());
  });

  it("has the live page's inline scripts, byte for byte", () => {
    expect(inlineScripts(builtHtml)).toEqual(inlineScripts(liveHtml));
  });

  it("states the policy before the first script, so that it covers them all", () => {
    const page = parse(builtHtml);
    expect(page.querySelectorAll(POLICY)).toHaveLength(1);
    expect(page.querySelectorAll("script")).toHaveLength(scripts(builtHtml).length);
    expect(page.querySelector(`${POLICY}, script`)?.tagName).toBe("META");
  });

  it("has no inline handler and no script from another origin", () => {
    const page = parse(builtHtml);
    const handlers = [...page.querySelectorAll("*")].flatMap((element) =>
      [...element.attributes].filter(({ name }) => name.startsWith("on")),
    );
    expect(handlers).toEqual([]);
    for (const script of page.querySelectorAll("script[src]"))
      expect(script.getAttribute("src")).toMatch(/^\/assets\//);
  });
});
