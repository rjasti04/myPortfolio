#!/usr/bin/env node
/**
 * Holds the first load to a size: the scripts, stylesheets, HTML and self-hosted fonts that
 * the page serves. Sizes are minified bytes, as in scripts/build.mjs. React, its router and
 * its queries are about 290 KiB of the JS. A tab's own code loads when it is first opened
 * and is not counted in JS first load.
 *
 * Each tab has a ceiling of its own, read from Vite's manifest: what opening it downloads
 * that the first load has not, its file and those only tabs share. And the page must not
 * preload a tab, or the tab's code is on the first load after all.
 *
 * Before raising a ceiling, see whether the new code can load with its page.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const DIST = fileURLToPath(new URL("../dist", import.meta.url));
// JS stays at 360 KiB (the menu library loads on first use). CSS is 40 KiB (matching Hunter)
// to hold @font-face declarations, dark chassis tokens, elevation and chart/table utilities.
// Self-hosted latin-subset IBM Plex Sans + Mono .woff2 files are capped separately at 160 KiB.
const CEILING_KIB = { js: 360, css: 40, html: 2 };
const FONT_CEILING_KIB = 160;
const TAB_CEILING_KIB = 40;

const page = join(DIST, "index.html");
if (!existsSync(page)) {
  console.error("dist/index.html is missing. Run `npm run build` first.");
  process.exit(1);
}

const html = readFileSync(page, "utf8");
const files = { js: [], css: [], html: ["index.html"] };
for (const [tag] of html.matchAll(/<(?:script|link)\b[^>]*>/g)) {
  const url = tag.match(/\b(?:src|href)="\/admin\/([^"]+\.(js|css))"/);
  if (url) files[url[2]].push(url[1]);
}

let failed = false;
for (const [kind, ceiling] of Object.entries(CEILING_KIB)) {
  if (!files[kind].length) throw new Error(`dist/index.html loads no ${kind}`);
  const size = files[kind].reduce((sum, file) => sum + readFileSync(join(DIST, file)).length, 0) / 1024;
  failed ||= size > ceiling;
  console.log(`${kind.toUpperCase().padEnd(5)}${size.toFixed(1).padStart(6)} KiB of ${ceiling} KiB`);
}

const assetsDir = join(DIST, "assets");
const fonts = existsSync(assetsDir)
  ? readdirSync(assetsDir)
      .filter((name) => name.endsWith(".woff2"))
      .sort()
  : [];
if (!fonts.length) throw new Error("dist/assets has no self-hosted .woff2 fonts");
const fontSize = fonts.reduce((sum, file) => sum + readFileSync(join(assetsDir, file)).length, 0) / 1024;
failed ||= fontSize > FONT_CEILING_KIB;
console.log(
  `FONT ${fontSize.toFixed(1).padStart(6)} KiB of ${FONT_CEILING_KIB} KiB (${fonts.length} file${fonts.length === 1 ? "" : "s"})`,
);

const manifestPath = join(DIST, ".vite", "manifest.json");
if (!existsSync(manifestPath))
  throw new Error("dist/.vite/manifest.json is missing: vite.config.ts sets build.manifest");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const kib = (file) => readFileSync(join(DIST, file)).length / 1024;

/** The chunks a manifest entry loads with it, itself included. */
function withImports(key, into = new Set()) {
  const chunk = manifest[key];
  if (!chunk || into.has(chunk.file)) return into;
  into.add(chunk.file);
  for (const imported of chunk.imports ?? []) withImports(imported, into);
  return into;
}

const entry = Object.keys(manifest).find((key) => manifest[key].isEntry);
if (!entry) throw new Error("The manifest has no entry");
const firstLoad = withImports(entry);

// A built chunk, not a file of public/ such as theme.js.
const chunks = new Set(Object.values(manifest).map((chunk) => chunk.file));
for (const file of files.js) {
  if (chunks.has(file) && !firstLoad.has(file)) {
    failed = true;
    console.error(`dist/index.html preloads ${file}, which only a tab or a menu needs`);
  }
}

const tabs = Object.keys(manifest).filter(
  (key) => /^src\/tabs\/[^/]+\/[^/]+\.tsx$/.test(key) && manifest[key].isDynamicEntry,
);
if (!tabs.length) throw new Error("The manifest names no tab: are they still loaded with import()?");
for (const key of tabs.sort()) {
  const own = [...withImports(key)].filter((file) => !firstLoad.has(file));
  const size = own.reduce((sum, file) => sum + kib(file), 0);
  failed ||= size > TAB_CEILING_KIB;
  const name = key
    .split("/")
    .at(-1)
    .replace(/\.tsx$/, "");
  console.log(
    `${name.padEnd(10)}${size.toFixed(1).padStart(6)} KiB of ${TAB_CEILING_KIB} KiB (${own.length} file${own.length === 1 ? "" : "s"})`,
  );
}

// What else loads on demand, such as the header's menus on their first use: shown, not held.
for (const key of Object.keys(manifest).filter((name) => manifest[name].isDynamicEntry && !tabs.includes(name))) {
  const own = [...withImports(key)].filter((file) => !firstLoad.has(file));
  const size = own.reduce((sum, file) => sum + kib(file), 0);
  console.log(`${key.split("/").at(-1).padEnd(10)}${size.toFixed(1).padStart(6)} KiB, on first use`);
}

if (failed) {
  console.error("The first load, fonts, or a tab is over its size budget.");
  process.exit(1);
}
