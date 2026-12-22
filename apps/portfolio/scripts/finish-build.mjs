#!/usr/bin/env node
/**
 * Turns Vite's output into the page that ships: writes the prerendered markup
 * into dist/index.html, and drops what is only there for local work.
 */
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const APP = fileURLToPath(new URL("..", import.meta.url));
const PAGE = join(APP, "dist", "index.html");
const SERVER_BUNDLE = join(APP, "dist-ssr", "entry-server.js");
const OUTLET = "<!--app-->";
const LOOPBACK_ORIGINS = /\s+http:\/\/localhost:8000\s+http:\/\/127\.0\.0\.1:8000/;

/** Replaces exactly one occurrence, or fails: a silent miss ships a broken page. */
function replaceOnce(text, pattern, replacement, what) {
  const parts = text.split(pattern);
  if (parts.length !== 2) throw new Error(`dist/index.html: expected one ${what}, found ${parts.length - 1}`);
  return parts.join(replacement);
}

/** Comments explain the source. Script bodies are left alone: the CSP pins them by hash. */
function stripComments(html) {
  return html
    .split(/(<script\b[^>]*>[\s\S]*?<\/script>)/)
    .map((part, index) => (index % 2 ? part : part.replace(/[ \t]*<!--[\s\S]*?-->\n?/g, "")))
    .join("");
}

process.env.NODE_ENV = "production"; // Selects React's production build.
const { render } = await import(pathToFileURL(SERVER_BUNDLE).href);

let page = await readFile(PAGE, "utf8");
page = replaceOnce(page, LOOPBACK_ORIGINS, "", "pair of loopback API origins in the CSP");
const [before, after, ...extra] = page.split(OUTLET);
if (after === undefined || extra.length) throw new Error(`dist/index.html: expected one ${OUTLET}`);
// React's own comment markers inside the rendered markup are part of hydration.
await writeFile(PAGE, stripComments(before) + (await render()) + stripComments(after));
await rm(join(APP, "dist-ssr"), { recursive: true });

console.log("Prerendered dist/index.html");
