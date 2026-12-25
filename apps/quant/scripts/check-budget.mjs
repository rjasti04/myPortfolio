#!/usr/bin/env node
/**
 * Enforces Quant's independent bundle size budget on `apps/quant/dist/` (ADR-038, R6).
 *
 * Measures gzipped critical-path bytes actually fetched by `dist/index.html`
 * (entry script + static modulepreload chunks + linked stylesheets). Heavy
 * visualization code (`charts-echarts`) must stay out of the initial load.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const QUANT_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DIST = join(QUANT_ROOT, "dist");
const INDEX_HTML = join(DIST, "index.html");

const BUDGET_GZIP_KIB = {
  js: 120,
  css: 25,
};

if (!existsSync(INDEX_HTML)) {
  console.error("apps/quant/dist/index.html not found. Run `npm --prefix apps/quant run build` first.");
  process.exit(1);
}

const html = readFileSync(INDEX_HTML, "utf8");

function collectAssets(regex) {
  const paths = new Set();
  for (const match of html.matchAll(regex)) {
    const raw = match[1];
    if (!raw) continue;
    const rel = raw.replace(/^\/quant\//, "").replace(/^\.\//, "");
    paths.add(rel);
  }
  return [...paths];
}

const jsRefs = [
  ...collectAssets(/<script[^>]+src="([^"]+\.js)"/g),
  ...collectAssets(/<link[^>]+rel="modulepreload"[^>]+href="([^"]+\.js)"/g),
];
const cssRefs = collectAssets(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+\.css)"/g);

const problems = [];

for (const ref of jsRefs) {
  if (/echarts/i.test(ref)) {
    problems.push(`Initial load references ECharts chunk '${ref}'; charts must stay lazy-loaded.`);
  }
}

function measureGzipKiB(refs) {
  let bytes = 0;
  for (const rel of refs) {
    const full = join(DIST, rel);
    if (!existsSync(full)) {
      problems.push(`Referenced asset missing from dist/: ${rel}`);
      continue;
    }
    const content = readFileSync(full);
    bytes += gzipSync(content, { level: 9 }).length;
  }
  return bytes / 1024;
}

const jsKiB = measureGzipKiB(jsRefs);
const cssKiB = measureGzipKiB(cssRefs);

console.log(
  `Quant initial JS  (gzip): ${jsKiB.toFixed(1).padStart(6)} KiB / ${BUDGET_GZIP_KIB.js} KiB (${jsRefs.length} files)`,
);
console.log(
  `Quant initial CSS (gzip): ${cssKiB.toFixed(1).padStart(6)} KiB / ${BUDGET_GZIP_KIB.css} KiB (${cssRefs.length} files)`,
);

if (jsKiB > BUDGET_GZIP_KIB.js) {
  problems.push(`Initial JS gzip ${jsKiB.toFixed(1)} KiB exceeds ${BUDGET_GZIP_KIB.js} KiB budget.`);
}
if (cssKiB > BUDGET_GZIP_KIB.css) {
  problems.push(`Initial CSS gzip ${cssKiB.toFixed(1)} KiB exceeds ${BUDGET_GZIP_KIB.css} KiB budget.`);
}

if (problems.length > 0) {
  console.error("Quant bundle budget check FAILED:");
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}

console.log("Quant bundle budget check PASSED.");
