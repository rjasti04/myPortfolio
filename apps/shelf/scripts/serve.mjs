#!/usr/bin/env node
/**
 * Serves dist/ the way the site does: `/cron` from `cron.html`, the short
 * addresses as redirects, and the portfolio's icon. For `npm run preview` and the
 * e2e tests.
 */
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const DIST = fileURLToPath(new URL("../dist", import.meta.url));
const SITE = fileURLToPath(new URL("../../../frontend", import.meta.url));
const PORT = Number(process.env.PORT ?? 4177);
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".txt": "text/plain; charset=utf-8",
};
/** As in frontend/.htaccess. */
const ALIASES = {
  "/regex": "/cron#regex",
  "/encode": "/crypto#encoders",
  "/yaml": "/json#convert",
  "/jsonpath": "/json#query",
  "/patch": "/diff#patch",
};
const FROM_SITE = new Set(["/favicon.ico"]);
/** As in frontend/.htaccess: a worker goes by its own response's policy, not by its page's. */
const headersFor = (file) =>
  /\.worker-[\w-]+\.js$/.test(file) ? { "Content-Security-Policy": "default-src 'none'" } : {};

function fileFor(path) {
  if (FROM_SITE.has(path)) return join(SITE, path);
  const file = join(DIST, normalize(path));
  if (!file.startsWith(DIST)) return null;
  if (existsSync(file) && statSync(file).isFile()) return file;
  return existsSync(`${file}.html`) ? `${file}.html` : null;
}

function pathOf(request) {
  try {
    return decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
  } catch {
    return null;
  }
}

createServer((request, response) => {
  const path = pathOf(request);
  if (path === null) return void response.writeHead(400, { "Content-Type": "text/plain" }).end("Bad request");
  if (ALIASES[path]) return void response.writeHead(301, { Location: ALIASES[path] }).end();
  const file = fileFor(path);
  if (!file) return void response.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
  response.writeHead(200, {
    "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
    ...headersFor(file),
  });
  createReadStream(file).pipe(response);
}).listen(PORT, "localhost", () => console.log(`http://localhost:${PORT}/cron`));
