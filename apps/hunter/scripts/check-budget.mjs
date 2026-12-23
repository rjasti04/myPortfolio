#!/usr/bin/env node
/**
 * Holds the first load to a size: the scripts, stylesheets and HTML that every page
 * needs before it can show anything. Sizes are minified bytes, as in scripts/build.mjs.
 * React, its router and its queries are about 290 KiB of the JS. A page's own code
 * loads when it is first opened and is not counted.
 *
 * Before raising a ceiling, see whether the new code can load with its page.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const DIST = fileURLToPath(new URL("../dist", import.meta.url));
const CEILING_KIB = { js: 480, css: 40, html: 4 };

const page = join(DIST, "index.html");
if (!existsSync(page)) {
  console.error("dist/index.html is missing. Run `npm run build` first.");
  process.exit(1);
}

const html = readFileSync(page, "utf8");
const files = { js: [], css: [], html: ["index.html"] };
for (const [tag] of html.matchAll(/<(?:script|link)\b[^>]*>/g)) {
  const url = tag.match(/\b(?:src|href)="\/hunter\/([^"]+\.(js|css))"/);
  if (url) files[url[2]].push(url[1]);
}

let failed = false;
for (const [kind, ceiling] of Object.entries(CEILING_KIB)) {
  if (!files[kind].length) throw new Error(`dist/index.html loads no ${kind}`);
  const size = files[kind].reduce((sum, file) => sum + readFileSync(join(DIST, file)).length, 0) / 1024;
  failed ||= size > ceiling;
  console.log(`${kind.toUpperCase().padEnd(5)}${size.toFixed(1).padStart(6)} KiB of ${ceiling} KiB`);
}

if (failed) {
  console.error("The first load is over its size budget.");
  process.exit(1);
}
