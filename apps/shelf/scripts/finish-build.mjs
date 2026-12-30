#!/usr/bin/env node
/**
 * Writes each page's prerendered markup into its HTML, so that it shows before
 * any script runs, drops the comments that explain the source, and gives the
 * offline worker the files of each page.
 */
import { createHash } from "node:crypto";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const APP = fileURLToPath(new URL("..", import.meta.url));
const OUTLET = "<!--app-->";

const { render } = await import(pathToFileURL(`${APP}/dist-ssr/prerender.js`).href);
const pages = (await readdir(`${APP}/dist`)).filter((name) => name.endsWith(".html"));
if (!pages.length) throw new Error("dist/ holds no page");

const filesOf = {};
const digest = createHash("sha256");
for (const page of pages) {
  const html = await readFile(`${APP}/dist/${page}`, "utf8");
  const [head, foot, ...rest] = html.split(OUTLET);
  if (foot === undefined || rest.length) throw new Error(`${page}: expected one ${OUTLET}`);
  const clean = (part) => part.replace(/[ \t]*<!--[\s\S]*?-->\n?/g, "");
  const name = page.replace(/\.html$/, "");
  const ready = clean(head) + render(name) + clean(foot);
  await writeFile(`${APP}/dist/${page}`, ready);
  filesOf[`/${name}`] = await filesIn(ready);
  digest.update(ready);
}

/** What a page loads: the files its HTML names, the fonts its stylesheets name and the workers its scripts start. */
async function filesIn(html) {
  const named = [...html.matchAll(/\b(?:src|href)="(\/shelf\/[^"]+)"/g)].map(([, url]) => url);
  const sheets = await Promise.all(
    named.filter((url) => url.endsWith(".css")).map((url) => readFile(`${APP}/dist${url}`, "utf8")),
  );
  const fonts = sheets.flatMap((css) => [...css.matchAll(/url\("?(\/shelf\/[^")]+)"?\)/g)].map(([, url]) => url));
  const scripts = await Promise.all(
    named.filter((url) => url.endsWith(".js")).map((url) => readFile(`${APP}/dist${url}`, "utf8")),
  );
  const workers = scripts.flatMap((js) => [...js.matchAll(/"(\/[\w-]+\.worker-[\w-]{8}\.js)"/g)].map(([, url]) => url));
  return [...new Set([...named, ...fonts, ...workers])].sort();
}

const worker = await readFile(`${APP}/src/worker/shelf-sw.js`, "utf8");
const values = { __PAGES__: JSON.stringify(filesOf), __VERSION__: "" };
digest.update(worker);
// Not named after its content, so it is part of the version.
digest.update(await readFile(`${APP}/dist/shelf/theme.js`));
values.__VERSION__ = JSON.stringify(digest.digest("hex").slice(0, 12));
const filled = worker
  .replace(/\/\* global .*\*\/\n/, "")
  .replace(/= (__[A-Z]+__);/g, (_, name) => `= ${values[name]};`);
if (/= __[A-Z]+__/.test(filled)) throw new Error("shelf-sw.js was not filled in");
await writeFile(`${APP}/dist/shelf-sw.js`, filled);

await rm(`${APP}/dist-ssr`, { recursive: true });
console.log(`Prerendered ${pages.join(", ")}`);
