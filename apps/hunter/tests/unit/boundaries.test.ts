import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkFile, checkFolder } from "../../scripts/check-boundaries.mjs";

const FILE = "apps/hunter/src/x.ts";

describe("check-boundaries", () => {
  it.each([
    ["its own files", 'import { a } from "@/lib/a"; import b from "./b";'],
    ["shared code", 'import { apiUrl } from "@shared/api-client/base.ts";'],
    ["npm packages", 'import { useState } from "react"; import "@fontsource-variable/public-sans/wght.css";'],
  ])("lets the app import %s", (_, code) => {
    expect(checkFile(FILE, code)).toEqual([]);
  });

  it.each([
    ["the live page's modules", 'import { labelFor } from "../../../frontend/js/hunter/hunter-labels.js";'],
    ["its styles", 'import "../../../frontend/hunter.css";'],
    ["another app", 'import { api } from "../../../quant/src/lib/api";'],
    ["another app under apps/", 'import { Panel } from "../../portfolio/src/Panel";'],
    ["the backend", 'import settings from "../../../server/config/settings.json";'],
    ["a file reached through shared/", 'import "@shared/../frontend/js/chat.js";'],
    ["a file reached through its own folder", 'import "@/../../../frontend/js/chat.js";'],
    ["a file reached through a package", 'import "react/../../../../frontend/js/chat.js";'],
    ["a file by its address", 'new Worker(new URL("../../../frontend/js/chat.js", import.meta.url));'],
    ["files by a pattern", 'import.meta.glob("../../../frontend/js/*.js");'],
    ["a file on demand", "await import(`../../../frontend/js/chat.js`);"],
    ["something it works out while running", "await import(name);"],
    ["a file it cannot read", "const = ;"],
  ])("refuses to let the app import %s", (_, code) => {
    expect(checkFile(FILE, code)).toEqual([expect.stringMatching(/^apps\/hunter\/src\/x\.ts: /)]);
  });

  it("keeps shared/ to itself", () => {
    expect(checkFile("shared/a.ts", 'import "./b.ts";')).toEqual([]);
    expect(checkFile("shared/a.ts", 'import "react";')).toHaveLength(1);
    expect(checkFile("shared/a.ts", 'import "../apps/hunter/src/x.ts";')).toHaveLength(1);
  });

  it("reads every kind of script file, in every folder that ships", () => {
    const repo = mkdtempSync(join(tmpdir(), "boundaries-"));
    const src = "apps/hunter/src";
    const names = ["a.ts", "b.tsx", "c.js", "d.jsx", "e.cjs", "f.mjs", "g.mts", "public/h.ts", "dist/i.ts"];
    for (const folder of ["public", "dist"]) mkdirSync(join(repo, src, folder), { recursive: true });
    for (const name of names) writeFileSync(join(repo, src, name), 'import "../../../frontend/js/chat.js";');
    writeFileSync(join(repo, src, "good.ts"), 'import "react";');
    // A link would hide the file behind it.
    symlinkSync("../../../frontend/js/chat.js", join(repo, src, "z.js"));
    const { files, problems } = checkFolder(repo, "apps/hunter");
    rmSync(repo, { recursive: true });
    expect(files).toBe(names.length + 1);
    expect(problems.map((problem) => problem.split(":")[0]).sort()).toEqual(
      [...names, "z.js"].map((name) => `${src}/${name}`).sort(),
    );
  });

  it("fails as a command too, also when it is started through a link", () => {
    const repo = mkdtempSync(join(tmpdir(), "boundaries-"));
    const app = join(repo, "apps/hunter");
    mkdirSync(join(app, "src"), { recursive: true });
    cpSync(join(import.meta.dirname, "../../scripts"), join(app, "scripts"), { recursive: true });
    symlinkSync(join(import.meta.dirname, "../../node_modules"), join(app, "node_modules"));
    writeFileSync(join(app, "src/x.ts"), 'import "../../../frontend/js/chat.js";');
    symlinkSync(app, join(repo, "linked"));
    const run = spawnSync(process.execPath, [join(repo, "linked/scripts/check-boundaries.mjs")], { encoding: "utf8" });
    rmSync(repo, { recursive: true });
    expect(run.stderr).toContain(FILE);
    expect(run.status).toBe(1);
    // It starts Node and loads the TypeScript compiler.
  }, 30_000);
});
