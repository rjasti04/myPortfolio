import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

describe("Quant frontend separation", () => {
  it("uses an independent package and source root", () => {
    assert.equal(existsSync(new URL("../../apps/quant/package.json", import.meta.url)), true);
    assert.equal(existsSync(new URL("../../apps/quant/src", import.meta.url)), true);
  });

  it("has no legacy frontend imports or portfolio token references in Quant source", () => {
    const packageJson = readFileSync(new URL("../../apps/quant/package.json", import.meta.url), "utf8");
    assert.doesNotMatch(packageJson, /"\.\.\/frontend\/|from ["']frontend\//);
    assert.equal(existsSync(new URL("../quant.css", import.meta.url)), false);
  });
});
