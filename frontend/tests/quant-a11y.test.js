import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";

describe("Quant standalone accessibility coverage", () => {
  it("has a dedicated Quant test tree", () => {
    assert.equal(existsSync(new URL("../../apps/quant/src/test", import.meta.url)), true);
  });

  it("does not rely on the retired frontend accessibility implementation", () => {
    assert.equal(existsSync(new URL("../js/quant", import.meta.url)), false);
  });
});
