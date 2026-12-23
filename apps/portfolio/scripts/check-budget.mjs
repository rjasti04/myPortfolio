#!/usr/bin/env node
/**
 * Holds the first load to a size: the scripts, stylesheets and HTML a visitor
 * needs before the page works. Sizes are minified bytes, as in scripts/build.mjs,
 * so they compare with the live page (226.5 KiB of JS and 227.6 KiB of CSS when
 * this was written). React is about 210 KiB of the JS. The HTML has every panel of
 * the account dialog, as the live page's 157 KiB has.
 *
 * Everything else loads after the page shows. Before raising a ceiling, see
 * whether the new code can do the same.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const DIST = fileURLToPath(new URL("../dist", import.meta.url));
const CEILING_KIB = { js: 240, css: 230, html: 110 };

const page = join(DIST, "index.html");
if (!existsSync(page)) {
  console.error("dist/index.html is missing. Run `npm run build` first.");
  process.exit(1);
}

const html = readFileSync(page, "utf8");
const files = { js: [], css: [], html: ["index.html"] };
for (const [tag] of html.matchAll(/<(?:script|link)\b[^>]*>/g)) {
  const url = tag.match(/\b(?:src|href)="(\/assets\/[^"]+\.(js|css))"/);
  if (url) files[url[2]].push(url[1].slice(1));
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
