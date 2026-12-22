#!/usr/bin/env node
/**
 * Turns Vite's output into the page that ships: writes the prerendered markup
 * into dist/index.html, and drops what is only there for local work.
 */
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "vite";

const APP = fileURLToPath(new URL("..", import.meta.url));
const PAGE = join(APP, "dist", "index.html");
const SERVER_BUNDLE = join(APP, "dist-ssr", "entry-server.js");
const OUTLET = "<!--app-->";
const THEME_SCRIPT = "<!--theme-bootstrap-->";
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

/** The palette's script is a plain one, so that it runs before the first paint. Vite builds only modules from a page. */
async function buildThemeScript() {
  const { output } = await build({
    root: APP,
    configFile: false,
    logLevel: "warn",
    resolve: { alias: { "@": join(APP, "src") } },
    build: {
      target: "es2022",
      copyPublicDir: false,
      emptyOutDir: false,
      rollupOptions: {
        input: join(APP, "src", "theme-bootstrap.ts"),
        output: { format: "iife", entryFileNames: "assets/[name]-[hash:8].js" },
        // It shares modules with the app, and must not bring React along.
        treeshake: { moduleSideEffects: (id) => id.endsWith("theme-bootstrap.ts") },
      },
    },
  });
  return `<script src="/${output[0].fileName}"></script>`;
}

process.env.NODE_ENV = "production"; // Selects React's production build.
const { render } = await import(pathToFileURL(SERVER_BUNDLE).href);

let page = await readFile(PAGE, "utf8");
page = replaceOnce(page, LOOPBACK_ORIGINS, "", "pair of loopback API origins in the CSP");
page = replaceOnce(page, THEME_SCRIPT, await buildThemeScript(), THEME_SCRIPT);
const [before, after, ...extra] = page.split(OUTLET);
if (after === undefined || extra.length) throw new Error(`dist/index.html: expected one ${OUTLET}`);
// React's own comment markers inside the rendered markup are part of hydration.
await writeFile(PAGE, stripComments(before) + (await render()) + stripComments(after));
await rm(join(APP, "dist-ssr"), { recursive: true });

console.log("Prerendered dist/index.html");
