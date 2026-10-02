// No tag in a shipped page may repeat an attribute.
//
// The HTML parser keeps the first of two `class` attributes and silently drops
// the second, so `class="btn auth-submit-btn" ... class="auth-btn-danger"`
// rendered the delete-account and revoke-others buttons without their warning
// and danger styling (20260928-U4). The scan reads the source rather than a
// parsed DOM because the parser is what hides the duplicate.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const frontendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pages = fs.readdirSync(frontendDir).filter((name) => name.endsWith(".html"));

// Strip comments, scripts and styles so their contents are never read as tags.
function tagsOf(source) {
  const markup = source
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
  return markup.match(/<[a-zA-Z][^>]*>/g) ?? [];
}

function repeatedAttributes(tag) {
  const names = [...tag.matchAll(/\s([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?=\s*=)/g)].map((m) => m[1].toLowerCase());
  return names.filter((name, i) => names.indexOf(name) !== i);
}

test("the scan sees a duplicate class split across lines", () => {
  assert.deepEqual(repeatedAttributes('<button class="btn"\n  id="x" class="danger">'), ["class"]);
});

for (const page of pages) {
  test(`${page} has no tag with a repeated attribute`, () => {
    const source = fs.readFileSync(path.join(frontendDir, page), "utf8");
    const offenders = tagsOf(source)
      .map((tag) => ({ tag, repeated: repeatedAttributes(tag.replace(/"[^"]*"|'[^']*'/g, '""')) }))
      .filter(({ repeated }) => repeated.length > 0)
      .map(({ tag, repeated }) => `${repeated.join(", ")} in ${tag.replace(/\s+/g, " ").slice(0, 120)}`);
    assert.deepEqual(offenders, []);
  });
}
