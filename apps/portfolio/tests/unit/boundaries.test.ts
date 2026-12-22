/** The boundary check refuses what ADR-039 rules out, on a throwaway tree. */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const SCRIPT = join(import.meta.dirname, "../../scripts/check-boundaries.mjs");

async function check(file: string, code: string, linkTo?: string): Promise<{ ok: boolean; stderr: string }> {
  const repo = await mkdtemp(join(tmpdir(), "boundaries-"));
  const path = join(repo, file);
  await mkdir(dirname(path), { recursive: true });
  await (linkTo ? symlink(linkTo, path) : writeFile(path, code));
  const result = await new Promise<{ ok: boolean; stderr: string }>((resolve) => {
    execFile(process.execPath, [SCRIPT, repo], (error, _stdout, stderr) => resolve({ ok: error === null, stderr }));
  });
  await rm(repo, { recursive: true });
  return result;
}

describe.concurrent("check-boundaries", () => {
  it.each([
    ["its own files", 'import { a } from "@/lib/a"; import b from "./b";'],
    ["shared code", 'import { apiUrl } from "@shared/api-client/base.ts";'],
    ["npm packages", 'import { useState } from "react";'],
    ["the live page's stylesheet", 'import "@site/styles.css";'],
    ["the live page's images", 'const images = import.meta.glob("@site/*-tile-*.webp", { eager: true });'],
    ["the résumé", 'import { experience } from "@content/resume.json";'],
    ["a file named beside it", 'const worker = new URL("./worker.ts", import.meta.url);'],
  ])("lets the app import %s", async (_what, code) => {
    expect(await check("apps/portfolio/src/x.ts", code)).toEqual({ ok: true, stderr: "" });
  });

  it.each([
    ["a script of the live page", 'import { initChat } from "@site/js/chat.js";'],
    ["the same script by its path", 'import { initChat } from "../../../frontend/js/chat.js";'],
    ["the same script on demand", 'const chat = await import("../../../frontend/js/chat.js");'],
    ["another app", 'import { api } from "../../../quant/src/lib/api";'],
    ["another app under apps/", 'import { Inbox } from "../../hunter/src/Inbox";'],
    ["the backend", 'import settings from "../../../server/config/settings.json";'],
    ["a script reached through shared/", 'import "@shared/../frontend/js/chat.js";'],
    ["a script reached through its own folder", 'import "@/../../../frontend/js/chat.js";'],
    ["a script reached through the styles' folder", 'import "@site/fonts/../js/chat.js";'],
    ["a script reached through a package", 'import "react/../../../../frontend/js/chat.js";'],
    ["a script by its file address", 'import "file:///repo/frontend/js/chat.js";'],
    ["scripts by a pattern", 'import.meta.glob("@site/js/*.js");\n/** A comment after it. */'],
    ["scripts by a list of patterns", 'import.meta.glob(["@site/*.webp", "@site/js/*.js"]);'],
    ["a script by its address", 'new Worker(new URL("../../../frontend/js/chat.js", import.meta.url));'],
    ["a script in a template string", "await import(`../../../frontend/js/chat.js`);"],
    ["a script it re-exports", 'export { initChat } from "@site/js/chat.js";'],
    ["something it works out while running", "await import(name);"],
    ["a script after a type assertion", 'const a = <unknown>b;\nimport "@site/js/chat.js";'],
    ["a script named as an image", 'import "@site/js/chat.js#.webp";'],
    ["a file it cannot read", "const = ;"],
  ])("refuses to let the app import %s", async (_what, code) => {
    const result = await check("apps/portfolio/src/x.ts", code);
    expect(result.ok).toBe(false);
    expect(result.stderr).toContain("apps/portfolio/src/x.ts");
  });

  it("refuses a link among the source files", async () => {
    expect((await check("apps/portfolio/src/chat.js", "", "../../../frontend/js/chat.js")).ok).toBe(false);
  });

  it.each(["x.jsx", "x.cjs", "x.mts", "public/x.ts", "dist/x.ts"])("reads %s", async (name) => {
    expect((await check(`apps/portfolio/src/${name}`, 'import "@site/js/chat.js";')).ok).toBe(false);
  });

  it.each([
    ["a script tag", '<script type="module" src="../../frontend/js/main.js"></script>'],
    ["a tag in other quotes", "<script type='module' src='../../frontend/js/main.js'></script>"],
    ["a tag with no quotes", "<script type=module src=../../frontend/js/main.js></script>"],
    ["an address from the root", '<script type="module" src="/../../frontend/js/main.js"></script>'],
    ["an inline script", '<script type="module">import "../../frontend/js/main.js";</script>'],
  ])("refuses a script of the live page in the app's page: %s", async (_what, html) => {
    const own = '<link rel="stylesheet" href="../../frontend/styles.css"><script src="/src/entry-client.tsx"></script>';
    expect((await check("apps/portfolio/index.html", own)).ok).toBe(true);
    expect((await check("apps/portfolio/index.html", own + html)).ok).toBe(false);
  });

  it.each([
    ["React", 'import { useState } from "react";'],
    ["any package", 'import DOMPurify from "dompurify";'],
    ["an app", 'import { App } from "../../apps/portfolio/src/app/App";'],
    ["an app by its alias", 'import { App } from "@/app/App";'],
    ["an app through its own alias", 'import { App } from "@shared/../apps/portfolio/src/app/App";'],
  ])("refuses to let shared/ import %s", async (_what, code) => {
    expect((await check("shared/auth/x.ts", code)).ok).toBe(false);
  });

  it("ignores imports in comments", async () => {
    const code = '// import { useState } from "react";\n/* from "react" */';
    expect((await check("shared/auth/x.ts", code)).ok).toBe(true);
  });
});
