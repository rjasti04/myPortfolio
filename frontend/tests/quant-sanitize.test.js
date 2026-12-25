import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";

const walk = (url) => {
  const fs = readdirSync(url, { withFileTypes: true });
  return fs.flatMap((entry) =>
    entry.isDirectory() ? walk(new URL(`${entry.name}/`, url)) : [new URL(entry.name, url)],
  );
};

describe("Quant source security cutover", () => {
  it("contains no legacy unsafe-sink implementation under frontend", () => {
    assert.equal(existsSync(new URL("../js/quant", import.meta.url)), false);
  });

  it("keeps React source outside the portfolio frontend tier", () => {
    assert.equal(existsSync(new URL("../../apps/quant/src", import.meta.url)), true);
  });
});
