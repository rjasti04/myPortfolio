#!/usr/bin/env node
/**
 * Keeps the apps apart (ADR-039). An app may import its own files, `shared/`
 * and npm packages. `shared/` may import only itself: no React, no DOM library,
 * nothing from an app.
 *
 * Exits 1 and lists every import that breaks a rule. Pass a directory to check
 * that tree instead of the repository, which is how the tests run it.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import ts from "typescript";

const REPO = resolve(process.argv[2] ?? fileURLToPath(new URL("../../..", import.meta.url)));
const APP = "apps/portfolio";
/** Folders of the app that hold no source. One with such a name deeper down is checked. */
const SKIP = new Set(
  ["node_modules", "dist", "dist-ssr", "test-results", "playwright-report", "public"].map((name) => `${APP}/${name}`),
);
const CODE = /\.[cm]?[jt]sx?$/;
/** Until the cutover the app reads the live page's styles, fonts and images in place. */
const SITE_ASSET = /\.(css|woff2|webp|png|jpe?g|svg|ico)$/;
const ALIASES = { "@/": `${APP}/src/`, "@shared/": "shared/", "@site/": "frontend/", "@content/": "content/" };
const PACKAGE = /^(node:|@[\w-]+\/)?[\w-][\w.-]*(\/[\w.-]+)*$/;

const problems = [];

/** The source files under a folder, as repository paths. */
function* walk(folder) {
  if (!existsSync(join(REPO, folder))) return;
  for (const entry of readdirSync(join(REPO, folder), { withFileTypes: true })) {
    const path = `${folder}/${entry.name}`;
    if (SKIP.has(path)) continue;
    // A link would be judged by its own name and bundled as the file behind it.
    if (entry.isSymbolicLink()) problems.push(`${path}: a link among the source files`);
    else if (entry.isDirectory()) yield* walk(path);
    else if (CODE.test(entry.name) || entry.name === "index.html") yield path;
  }
}

const KINDS = {
  ".tsx": ts.ScriptKind.TSX,
  ".jsx": ts.ScriptKind.JSX,
  ".js": ts.ScriptKind.JS,
  ".cjs": ts.ScriptKind.JS,
};

/**
 * Every path the code imports, with TypeScript's own parser, so that a comment or
 * a string cannot hide one. An argument that is not plain text is given as null.
 */
function* importsIn(file, code, isShipped) {
  const isMeta = (node, name) =>
    ts.isPropertyAccessExpression(node) && ts.isMetaProperty(node.expression) && node.name.text === name;
  const text = (node) => (node && ts.isStringLiteralLike(node) ? node.text : null);

  const extension = extname(file);
  const kind = KINDS[extension] ?? (extension === ".mjs" ? ts.ScriptKind.JS : ts.ScriptKind.TS);
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, false, kind);
  if (source.parseDiagnostics.length) problems.push(`${file}: cannot be parsed, so its imports cannot be read`);

  const nodes = [source];
  while (nodes.length) {
    const node = nodes.pop();
    ts.forEachChild(node, (child) => void nodes.push(child));

    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      yield text(node.moduleSpecifier);
    } else if (ts.isExternalModuleReference(node)) {
      yield text(node.expression);
    } else if (ts.isImportTypeNode(node)) {
      yield text(node.argument.literal);
    } else if (ts.isCallExpression(node)) {
      const [first] = node.arguments;
      const isImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      if (isImport || (ts.isIdentifier(node.expression) && node.expression.text === "require")) {
        // A build script may load what it has just built.
        if (isShipped || text(first) !== null) yield text(first);
      } else if (isMeta(node.expression, "glob")) {
        const patterns = first && ts.isArrayLiteralExpression(first) ? first.elements : [first];
        for (const pattern of patterns) yield text(pattern)?.replace(/^!/, "") ?? null;
      }
    } else if (isShipped && ts.isNewExpression(node) && node.arguments?.[1] && isMeta(node.arguments[1], "url")) {
      yield text(node.arguments[0]);
    }
  }
}

/** What a page loads: the files its tags name, and the imports of its inline scripts. */
function* importsInPage(file, html) {
  const { document } = new JSDOM(html).window;
  for (const attribute of ["src", "href", "srcset", "imagesrcset"]) {
    for (const element of document.querySelectorAll(`[${attribute}]`)) {
      for (const candidate of element.getAttribute(attribute).split(",")) {
        const path = candidate.trim().split(/\s/)[0];
        if (!/^(https?:|#)/.test(path)) yield path;
      }
    }
  }
  for (const { textContent } of document.querySelectorAll("script:not([src])")) {
    yield* importsIn(`${file}.js`, textContent, true);
  }
}

/** The repository path an import points at, or null for an npm package. */
function target(specifier, from) {
  const path = specifier.split(/[?#]/)[0];
  for (const [alias, folder] of Object.entries(ALIASES)) {
    if (path.startsWith(alias)) return posix.normalize(folder + path.slice(alias.length));
  }
  if (path.startsWith("/")) return posix.normalize(APP + path);
  if (path.startsWith(".")) return posix.join(posix.dirname(from), path);
  return null;
}

function problem(from, specifier) {
  if (specifier === null) return "an import has to be plain text, or this check cannot read it";
  const to = target(specifier, from);
  if (to === null && (!PACKAGE.test(specifier) || specifier.split("/").includes(".."))) {
    return "this is neither a package nor a file of the app";
  }
  if (from.startsWith("shared/")) {
    if (to === null) {
      const allowed = from.startsWith("shared/tests/") && specifier.startsWith("node:");
      return allowed ? null : "shared/ may not depend on a package";
    }
    return to.startsWith("shared/") ? null : "shared/ may only import shared/";
  }
  if (to === null || to.startsWith(`${APP}/`) || to.startsWith("shared/") || to.startsWith("content/")) return null;
  if (to.startsWith("frontend/")) {
    return SITE_ASSET.test(to) ? null : "only styles, fonts and images may come from frontend/";
  }
  return "an app may only import its own files and shared/";
}

let files = 0;
for (const root of [APP, "shared"]) {
  for (const file of walk(root)) {
    files += 1;
    const code = readFileSync(join(REPO, file), "utf8");
    const isShipped = file.startsWith(`${APP}/src/`) || (root === "shared" && !file.startsWith("shared/tests/"));
    for (const specifier of file.endsWith(".html") ? importsInPage(file, code) : importsIn(file, code, isShipped)) {
      const why = problem(file, specifier);
      if (why) problems.push(`${file}: imports ${JSON.stringify(specifier)} - ${why}`);
    }
  }
}

if (problems.length) {
  console.error(`Boundary check failed:\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log(`Boundary check passed: ${files} files.`);
