/** What the browser can download: every reference resolves, and nothing private is in it. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { persona } from "../../../../content/resume.json";
import { builtHtml, parse } from "./pages";

const dist = fileURLToPath(new URL("../../dist", import.meta.url));
const scripts = readdirSync(`${dist}/assets`).filter((name) => /\.(js|css)$/.test(name));
const texts = readdirSync(dist, { recursive: true, encoding: "utf8" }).filter((name) =>
  /\.(js|css|map|html|json|xml|txt|svg)$/.test(name),
);

describe("built files", () => {
  it("has every file the page refers to", () => {
    const page = parse(builtHtml);
    const urls = [...page.querySelectorAll("[href], [src], [srcset], [imagesrcset]")].flatMap((element) => [
      element.getAttribute("href"),
      element.getAttribute("src"),
      ...["srcset", "imagesrcset"].flatMap((name) =>
        (element.getAttribute(name) ?? "").split(",").map((candidate) => candidate.trim().split(" ")[0]),
      ),
    ]);
    // A path without an extension is a standalone page (/ucl), which the site's own build makes.
    const files = [...new Set(urls)].filter((url): url is string => /^\/.*\.\w+$/.test(url ?? ""));
    expect(files.length).toBeGreaterThan(20);
    expect(files.filter((file) => !existsSync(dist + file))).toEqual([]);
  });

  it("has every asset the scripts and stylesheets refer to", () => {
    const missing = scripts.flatMap((name) => {
      const code = readFileSync(`${dist}/assets/${name}`, "utf8");
      return [...code.matchAll(/\/assets\/[\w.-]+\.(?:js|css|webp|png|jpg|woff2)/g)]
        .map(([url]) => url)
        .filter((url) => !existsSync(dist + url));
    });
    expect(missing).toEqual([]);
  });

  it("keeps the chat persona on the server", () => {
    const secrets = Object.entries(persona)
      .filter(([key]) => key !== "$comment")
      .flatMap(([, value]) => value)
      .filter((value): value is string => typeof value === "string" && value.length > 40);
    expect(secrets.length).toBeGreaterThan(0);
    expect(texts).toEqual(expect.arrayContaining(["index.html", expect.stringMatching(/\.js\.map$/)]));
    for (const name of texts) {
      const text = readFileSync(`${dist}/${name}`, "utf8");
      for (const secret of secrets) expect(text.includes(secret.slice(0, 40)), `${name} has persona text`).toBe(false);
    }
  });
});
