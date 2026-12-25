import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";

describe("Quant standalone frontend migration", () => {
  it("contains the React wizard implementation outside frontend", () => {
    assert.equal(existsSync(new URL("../../apps/quant/src", import.meta.url)), true);
    const files = readdirSync(new URL("../../apps/quant/src", import.meta.url), { recursive: true });
    assert.ok(
      files.some((file) => String(file).endsWith(".tsx")),
      "Quant has TSX components",
    );
  });

  it("does not leave a legacy wizard module tree", () => {
    assert.equal(existsSync(new URL("../js/quant", import.meta.url)), false);
  });
});
