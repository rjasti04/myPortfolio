// Every icon the page asks for is one the committed font carries.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");

test("every Font Awesome glyph referenced in the SPA is in the vendored subset", () => {
  // scripts/vendor_fonts.py subsets the faces to the icons actually used, and
  // frontend/fonts/ is COMMITTED - `npm run build` does not regenerate it. So
  // an icon picked from the full Font Awesome catalogue renders as a blank box
  // in production with nothing failing along the way. That is exactly what a
  // circle-half-stroke theme icon and an earth-americas header link did before
  // this test existed.
  const available = new Set([...read("../fonts.css").matchAll(/^\.(fa-[a-z0-9-]+)/gm)].map((m) => m[1]));

  // Only real usages, never prose: class attributes in the markup, and the
  // "fas fa-x" string literals theme.js swaps onto the button. Scanning raw
  // text would also pick up icon names mentioned in comments and the
  // fa-solid-900-subset font filename, neither of which is a glyph.
  const used = new Set();
  for (const m of read("../index.html").matchAll(/class="([^"]*\bfa-[^"]*)"/g)) {
    for (const cls of m[1].split(/\s+/)) if (cls.startsWith("fa-")) used.add(cls);
  }
  for (const m of read("../js/theme.js").matchAll(/"(?:fas|far|fab) (fa-[a-z0-9-]+)"/g)) {
    used.add(m[1]);
  }

  // fa-solid / fa-regular / fa-brands select a FACE, not a glyph.
  for (const face of ["fa-solid", "fa-regular", "fa-brands"]) used.delete(face);

  assert.ok(used.size > 20, `only ${used.size} icons found - the scan probably stopped matching`);

  const missing = [...used].filter((name) => !available.has(name)).sort();
  assert.deepEqual(
    missing,
    [],
    `these glyphs are not in the vendored subset and will render blank: ${missing.join(", ")}`,
  );
});
