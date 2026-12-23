#!/usr/bin/env node
/**
 * Turns Vite's output into the page that ships: writes the prerendered markup
 * into dist/index.html, drops what is only there for local work, and builds the
 * service worker for exactly these files.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "vite";

const APP = fileURLToPath(new URL("..", import.meta.url));
const DIST = join(APP, "dist");
const PAGE = join(DIST, "index.html");
const MANIFEST_DIR = join(DIST, ".vite");
const SERVER_BUNDLE = join(APP, "dist-ssr", "entry-server.js");
const WORKER = "service-worker/sw.ts";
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

/** Builds one plain script and returns its URL. Vite makes only modules from a page, and these two cannot be modules. */
async function buildScript(entry, fileName, define = {}) {
  const { output } = await build({
    root: APP,
    configFile: false,
    logLevel: "warn",
    resolve: { alias: { "@": join(APP, "src") } },
    define,
    build: {
      target: "es2022",
      copyPublicDir: false,
      emptyOutDir: false,
      rollupOptions: {
        input: join(APP, entry),
        output: { format: "iife", entryFileNames: fileName },
        // The palette's shares modules with the app, and must not bring React along.
        treeshake: { moduleSideEffects: (id) => id.endsWith(entry) },
      },
    },
  });
  return `/${output[0].fileName}`;
}

/** What every visit asks for: the page's own files, and the parts it loads right after it shows. */
async function shellFiles(html) {
  const manifest = JSON.parse(await readFile(join(MANIFEST_DIR, "manifest.json"), "utf8"));
  const chunks = new Set();
  const add = (key) => {
    if (chunks.has(key)) return;
    chunks.add(key);
    manifest[key].imports?.forEach(add);
  };
  add("index.html");
  manifest["index.html"].dynamicImports.forEach(add);
  const built = [...chunks].flatMap((key) => [manifest[key].file, ...(manifest[key].css ?? [])]);

  const themeScript = html.match(/\/assets\/theme-bootstrap-[\w-]+\.js/)[0];
  const portrait = html.match(/<link[^>]*\bas="image"[^>]*>/)[0].match(/\bhref="([^"]+)"/)[1];
  const files = new Set(["/index.html", "/manifest.json", themeScript, portrait, ...built.map((file) => `/${file}`)]);
  // The worker skips a file it cannot get, so a wrong name would go unnoticed.
  for (const file of files) if (!existsSync(DIST + file)) throw new Error(`Service worker: ${file} is not in dist/`);
  return ["/", ...files];
}

/** Named after the worker and every byte that ships, so that any change replaces the cache of the build before. */
async function cacheName() {
  const entries = await readdir(DIST, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
  const hash = createHash("sha256").update(await readFile(join(APP, WORKER)));
  for (const file of files.sort()) hash.update(relative(DIST, file)).update(await readFile(file));
  return `rj-portfolio-${hash.digest("hex").slice(0, 8)}`;
}

process.env.NODE_ENV = "production"; // Selects React's production build.
const { render } = await import(pathToFileURL(SERVER_BUNDLE).href);

let page = await readFile(PAGE, "utf8");
page = replaceOnce(page, LOOPBACK_ORIGINS, "", "pair of loopback API origins in the CSP");
const themeScript = await buildScript("src/theme-bootstrap.ts", "assets/[name]-[hash:8].js");
page = replaceOnce(page, THEME_SCRIPT, `<script src="${themeScript}"></script>`, THEME_SCRIPT);
const [before, after, ...extra] = page.split(OUTLET);
if (after === undefined || extra.length) throw new Error(`dist/index.html: expected one ${OUTLET}`);
// React's own comment markers inside the rendered markup are part of hydration.
page = stripComments(before) + (await render()) + stripComments(after);
await writeFile(PAGE, page);

const shell = await shellFiles(page);
await rm(MANIFEST_DIR, { recursive: true });
await rm(join(APP, "dist-ssr"), { recursive: true });
const name = await cacheName();
await buildScript(WORKER, "sw.js", { CACHE_NAME: JSON.stringify(name), SHELL: JSON.stringify(shell) });

console.log(`Prerendered dist/index.html. The service worker keeps ${shell.length} files as ${name}.`);
