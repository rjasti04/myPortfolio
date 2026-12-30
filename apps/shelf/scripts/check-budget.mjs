#!/usr/bin/env node
/**
 * Holds each page's first load to a size, gzipped as the server sends it: the
 * scripts, stylesheets, fonts and pictures its HTML and its stylesheets name, and the
 * workers its scripts start (R17).
 *
 * Before raising a ceiling, see whether the new code can load when it is first used.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const DIST = fileURLToPath(new URL("../dist", import.meta.url));
const CEILING_KIB = { js: 110, css: 14, woff2: 60, html: 16, svg: 110 };

const pages = existsSync(DIST) ? readdirSync(DIST).filter((name) => name.endsWith(".html")) : [];
if (!pages.length) {
  console.error("dist/ holds no page. Run `npm run build` first.");
  process.exit(1);
}

let failed = false;
for (const page of pages) {
  const html = readFileSync(join(DIST, page), "utf8");
  const files = { js: new Set(), css: new Set(), woff2: new Set(), html: new Set([page]), svg: new Set() };
  for (const [, url, kind] of html.matchAll(/\b(?:src|href)="\/(shelf\/[^"]+\.(js|css|woff2|svg))"/g))
    files[kind].add(url);
  for (const script of [...files.js]) {
    for (const [, url] of readFileSync(join(DIST, script), "utf8").matchAll(/"\/([\w-]+\.worker-[\w-]{8}\.js)"/g))
      files.js.add(url);
  }
  for (const sheet of files.css) {
    for (const [, url] of readFileSync(join(DIST, sheet), "utf8").matchAll(/url\("?\/(shelf\/[^")]+\.woff2)"?\)/g)) {
      files.woff2.add(url);
    }
  }
  for (const [kind, ceiling] of Object.entries(CEILING_KIB)) {
    // Only the World Cup has pictures.
    if (!files[kind].size && kind === "svg") continue;
    if (!files[kind].size) throw new Error(`${page} loads no ${kind}`);
    // A font is already compressed.
    const weigh = (file) => {
      const bytes = readFileSync(join(DIST, file));
      return kind === "woff2" ? bytes.length : gzipSync(bytes).length;
    };
    const size = [...files[kind]].reduce((sum, file) => sum + weigh(file), 0) / 1024;
    failed ||= size > ceiling;
    console.log(`${page.padEnd(16)}${kind.padEnd(6)}${size.toFixed(1).padStart(6)} KiB of ${ceiling}`);
  }
}
if (failed) {
  console.error("A page's first load is over its size budget.");
  process.exit(1);
}
