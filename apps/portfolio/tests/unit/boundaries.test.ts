import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkFile, checkFolder } from "../../scripts/check-boundaries.mjs";

const isAllowed = (file: string, code: string) => checkFile(file, code).length === 0;

describe("check-boundaries", () => {
  it.each([
    ["its own files", 'import { a } from "@/lib/a"; import b from "./b";'],
    ["shared code", 'import { apiUrl } from "@shared/api-client/base.ts";'],
    ["npm packages", 'import { useState } from "react";'],
    ["the live page's stylesheet", 'import "@site/styles.css";'],
    ["the live page's images", 'const images = import.meta.glob("@site/*-tile-*.webp", { eager: true });'],
    ["the résumé", 'import { experience } from "@content/resume.json";'],
    ["a file named beside it", 'const worker = new URL("./worker.ts", import.meta.url);'],
  ])("lets the app import %s", (_what, code) => {
    expect(checkFile("apps/portfolio/src/x.ts", code)).toEqual([]);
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
  ])("refuses to let the app import %s", (_what, code) => {
    expect(checkFile("apps/portfolio/src/x.ts", code)).toEqual([
      expect.stringMatching(/^apps\/portfolio\/src\/x\.ts: /),
    ]);
  });

  it("reads every kind of script file, in every folder that ships", () => {
    const repo = mkdtempSync(join(tmpdir(), "boundaries-"));
    const src = "apps/portfolio/src";
    const names = ["a.ts", "b.tsx", "c.js", "d.jsx", "e.cjs", "f.mjs", "g.mts", "public/h.ts", "dist/i.ts"];
    for (const folder of ["public", "dist"]) mkdirSync(join(repo, src, folder), { recursive: true });
    for (const name of names) writeFileSync(join(repo, src, name), 'import "@site/js/chat.js";');
    writeFileSync(join(repo, src, "good.ts"), 'import "react";');
    // A link would hide the file behind it.
    symlinkSync("../../../frontend/js/chat.js", join(repo, src, "z.js"));
    const { files, problems } = checkFolder(repo, "apps/portfolio");
    rmSync(repo, { recursive: true });
    expect(files).toBe(names.length + 1);
    expect(problems.map((problem) => problem.split(":")[0]).sort()).toEqual(
      [...names, "z.js"].map((name) => `${src}/${name}`).sort(),
    );
  });

  it("fails as a command too, also when it is started through a link", () => {
    const repo = mkdtempSync(join(tmpdir(), "boundaries-"));
    const app = join(repo, "apps/portfolio");
    mkdirSync(join(app, "src"), { recursive: true });
    cpSync(join(import.meta.dirname, "../../scripts"), join(app, "scripts"), { recursive: true });
    symlinkSync(join(import.meta.dirname, "../../node_modules"), join(app, "node_modules"));
    writeFileSync(join(app, "src/x.ts"), 'import "@site/js/chat.js";');
    symlinkSync(app, join(repo, "linked"));
    const run = spawnSync(process.execPath, [join(repo, "linked/scripts/check-boundaries.mjs")], { encoding: "utf8" });
    rmSync(repo, { recursive: true });
    expect(run.stderr).toContain("apps/portfolio/src/x.ts");
    expect(run.status).toBe(1);
    // It starts Node and loads the TypeScript compiler.
  }, 30_000);

  it.each([
    ["a script tag", '<script type="module" src="../../frontend/js/main.js"></script>'],
    ["a tag in other quotes", "<script type='module' src='../../frontend/js/main.js'></script>"],
    ["a tag with no quotes", "<script type=module src=../../frontend/js/main.js></script>"],
    ["an address from the root", '<script type="module" src="/../../frontend/js/main.js"></script>'],
    ["an inline script", '<script type="module">import "../../frontend/js/main.js";</script>'],
  ])("refuses a script of the live page in the app's page: %s", (_what, html) => {
    const own = '<link rel="stylesheet" href="../../frontend/styles.css"><script src="/src/entry-client.tsx"></script>';
    expect(isAllowed("apps/portfolio/index.html", own)).toBe(true);
    expect(isAllowed("apps/portfolio/index.html", own + html)).toBe(false);
  });

  it.each([
    ["React", 'import { useState } from "react";'],
    ["any package", 'import DOMPurify from "dompurify";'],
    ["an app", 'import { App } from "../../apps/portfolio/src/app/App";'],
    ["an app by its alias", 'import { App } from "@/app/App";'],
    ["an app through its own alias", 'import { App } from "@shared/../apps/portfolio/src/app/App";'],
  ])("refuses to let shared/ import %s", (_what, code) => {
    expect(isAllowed("shared/auth/x.ts", code)).toBe(false);
  });

  it("ignores imports in comments", () => {
    const code = '// import { useState } from "react";\n/* from "react" */';
    expect(isAllowed("shared/auth/x.ts", code)).toBe(true);
  });
});
