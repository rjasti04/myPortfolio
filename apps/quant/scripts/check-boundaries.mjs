#!/usr/bin/env node
/**
 * Enforces Quant product separation, strict CSP, XSS-sink, and ADR-016 egress
 * invariants across `apps/quant/` and `frontend/` (ADR-038, R5).
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const QUANT_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const REPO_ROOT = dirname(dirname(QUANT_ROOT));
const QUANT_SRC = join(QUANT_ROOT, "src");
const QUANT_PUBLIC = join(QUANT_ROOT, "public");
const QUANT_DIST = join(QUANT_ROOT, "dist");
const FRONTEND_DIR = join(REPO_ROOT, "frontend");
const EGRESS_POLICY = join(REPO_ROOT, ".claude", "hooks", "spa-egress.json");

// walk() returns nothing for a missing directory, so a wrong root would pass silently.
for (const required of [QUANT_SRC, FRONTEND_DIR, EGRESS_POLICY]) {
  if (!existsSync(required)) {
    console.error(`Quant boundary check misconfigured: ${required} does not exist.`);
    process.exit(1);
  }
}

const ALLOWED_ORIGINS = new Set(JSON.parse(readFileSync(EGRESS_POLICY, "utf8")).allowed_origins ?? []);

const ALLOWED_CONNECT_ORIGINS = new Set(["'self'", "https://rjasti.com", "https://staging-api.rjasti.com"]);

function walk(dir, filter) {
  if (!existsSync(dir)) return [];
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "test-results") {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walk(full, filter));
    } else if (!filter || filter(full)) {
      results.push(full);
    }
  }
  return results;
}

const problems = [];

// 1. Zero cross-product imports, portfolio styling tokens, unsafe HTML sinks, or unapproved external origins in apps/quant/src/ and apps/quant/public/
const PORTFOLIO_TOKENS = [
  "--glass-sheen",
  "--glass-rim",
  "--glass-dense",
  "--glass-solid",
  "--card-bg",
  "--accent-fill",
  "--on-accent-hover",
  "body.dark-theme",
  ".admin-",
  ".hunter-",
];

const UNSAFE_SINKS = [
  "dangerouslySetInnerHTML",
  ".innerHTML",
  ".outerHTML",
  "insertAdjacentHTML",
  "document.write",
  "createContextualFragment",
  /\beval\s*\(/,
];

const ORIGIN_REF =
  /(?:^|[^A-Za-z0-9_/:.])\/\/((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}|(?:[0-9]{1,3}\.){3}[0-9]{1,3})|[A-Za-z][A-Za-z0-9+.-]*:\/\/([A-Za-z0-9.-]+)/gm;

function scanFileOrigins(rel, text) {
  for (const match of text.matchAll(ORIGIN_REF)) {
    const host = match[1] || match[2];
    if (host && !ALLOWED_ORIGINS.has(host)) {
      problems.push(`${rel}: unapproved external origin '${host}' (ADR-016)`);
    }
  }
}

const quantFiles = [
  ...walk(QUANT_SRC, (f) => /\.(ts|tsx|css|js|jsx|mjs)$/.test(f)),
  ...walk(QUANT_PUBLIC, (f) => /\.(js|mjs|html|css|svg)$/.test(f)),
];

for (const file of quantFiles) {
  const rel = relative(REPO_ROOT, file);
  const isTest = rel.includes("/src/test/");
  const raw = readFileSync(file, "utf8");
  const stripped = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

  if (/from\s+["'][^"']*frontend\//.test(stripped) || /import\s*\([^)]*frontend\//.test(stripped)) {
    problems.push(`${rel}: imports from frontend/ (prohibited by ADR-038)`);
  }

  // Quant sits beside the other apps in apps/: a relative import that leaves
  // apps/quant/ (another app, shared/, the repo) is refused like frontend/ is.
  for (const [, spec] of stripped.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)["'](\.{1,2}\/[^"']*)["']/g)) {
    if (relative(QUANT_ROOT, resolve(dirname(file), spec)).startsWith("..")) {
      problems.push(`${rel}: imports '${spec}' from outside apps/quant/ (ADR-038)`);
    }
  }

  if (!isTest) {
    for (const token of PORTFOLIO_TOKENS) {
      if (stripped.includes(token)) {
        problems.push(`${rel}: references portfolio token/class '${token}'`);
      }
    }

    for (const sink of UNSAFE_SINKS) {
      const hit = typeof sink === "string" ? stripped.includes(sink) : sink.test(stripped);
      if (hit) {
        problems.push(`${rel}: contains forbidden unsafe sink '${sink}'`);
      }
    }

    if (extname(file) !== ".d.ts") {
      scanFileOrigins(rel, stripped);
    }
  }
}

// 2. Zero legacy Quant files, (apps/)quant/ imports, .quant- rules, or --q-* tokens inside frontend/
for (const legacyPath of ["quant.html", "quant.css", "js/quant"]) {
  if (existsSync(join(FRONTEND_DIR, legacyPath))) {
    problems.push(`frontend/${legacyPath}: legacy Quant artifact must not exist after PR 4 cutover (ADR-038)`);
  }
}
for (const file of walk(FRONTEND_DIR, (f) => /\.(js|mjs|css|html)$/.test(f))) {
  const rel = relative(REPO_ROOT, file);
  if (rel.startsWith("frontend/tests/")) continue;
  const text = readFileSync(file, "utf8");
  if (/from\s+["'][^"']*\.\.\/(?:apps\/)?quant\//.test(text) || /--q-[a-z0-9-]+/.test(text)) {
    problems.push(`${rel}: references apps/quant/ import or --q-* token`);
  }
  if (extname(file) === ".css" && /\.quant-[a-z0-9-]+/.test(text)) {
    problems.push(`${rel}: contains legacy .quant-* CSS selector`);
  }
}

// 3. Exact strict CSP parsing, no inline <script>, noindex, and zero external origins in apps/quant/index.html & apps/quant/dist/index.html
const EXACT_CSP_DIRECTIVES = {
  "default-src": ["'self'"],
  "base-uri": ["'self'"],
  "object-src": ["'none'"],
  "form-action": ["'none'"],
  "script-src": ["'self'"],
  "style-src": ["'self'"],
  "style-src-attr": ["'unsafe-inline'"],
  "font-src": ["'self'"],
  "img-src": ["'self'", "data:", "blob:"],
};

function parseCsp(csp) {
  const map = new Map();
  for (const rawPart of csp.split(";")) {
    const part = rawPart.trim();
    if (!part) continue;
    const tokens = part.split(/\s+/);
    const directive = tokens[0].toLowerCase();
    map.set(directive, tokens.slice(1));
  }
  return map;
}

const htmlChecks = [
  { path: join(QUANT_ROOT, "index.html"), isDist: false },
  ...(existsSync(join(QUANT_DIST, "index.html")) ? [{ path: join(QUANT_DIST, "index.html"), isDist: true }] : []),
];

for (const { path: htmlPath, isDist } of htmlChecks) {
  const rel = relative(REPO_ROOT, htmlPath);
  const html = readFileSync(htmlPath, "utf8");

  scanFileOrigins(rel, html);

  if (!html.includes('name="robots" content="noindex, nofollow"')) {
    problems.push(`${rel}: missing noindex, nofollow meta tag (ADR-035)`);
  }

  const cspMatch = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/);
  if (!cspMatch) {
    problems.push(`${rel}: missing Content-Security-Policy meta tag`);
  } else {
    const directives = parseCsp(cspMatch[1]);
    for (const [name, expected] of Object.entries(EXACT_CSP_DIRECTIVES)) {
      const actual = directives.get(name);
      if (!actual || actual.join(" ") !== expected.join(" ")) {
        problems.push(
          `${rel}: CSP directive '${name}' is '${actual ? actual.join(" ") : "<missing>"}', expected exact '${expected.join(" ")}'`,
        );
      }
    }

    for (const [name, tokens] of directives.entries()) {
      if (tokens.includes("'unsafe-eval'")) {
        problems.push(`${rel}: CSP directive '${name}' forbids 'unsafe-eval'`);
      }
      if (name !== "style-src-attr" && tokens.includes("'unsafe-inline'")) {
        problems.push(`${rel}: CSP directive '${name}' forbids 'unsafe-inline'`);
      }
    }

    const connectSrc = directives.get("connect-src");
    if (!connectSrc || connectSrc.length === 0) {
      problems.push(`${rel}: CSP missing 'connect-src'`);
    } else {
      for (const token of connectSrc) {
        if (isDist && /(localhost|127\.0\.0\.1)/.test(token)) {
          problems.push(`${rel}: built connect-src must not allow loopback origin '${token}'`);
        } else if (!ALLOWED_CONNECT_ORIGINS.has(token)) {
          problems.push(`${rel}: unapproved connect-src token '${token}'`);
        }
      }
    }
  }

  for (const tag of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = tag[1] ?? "";
    const body = (tag[2] ?? "").trim();
    if (!/\bsrc=/.test(attrs) && body.length > 0) {
      problems.push(`${rel}: contains executable inline <script> (violates script-src 'self')`);
    }
  }

  for (const link of html.matchAll(/href="([^"]+)"/g)) {
    if (/(styles|admin|hunter|fonts)\.css/.test(link[1])) {
      problems.push(`${rel}: links portfolio stylesheet '${link[1]}'`);
    }
  }
}

if (problems.length > 0) {
  console.error("Quant separation & security boundary check FAILED:");
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}

console.log("Quant separation & security boundary check PASSED.");
