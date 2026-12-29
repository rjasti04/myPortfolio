// analytics' page_path and the error report both record the fragment, and both
// are stored. A mailed link's fragment is a credential.
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { recordableHash } from "../js/utils.js";

const source = (name) => readFileSync(new URL(`../js/${name}`, import.meta.url), "utf8");

describe("recordableHash", () => {
  afterEach(() => delete global.window);

  for (const [hash, recorded] of [
    ["#reset_token=aaa.bbb.ccc", ""],
    ["#verify_token=aaa.bbb.ccc", ""],
    ["#magic_token=aaa.bbb.ccc", ""],
    // As a mail program might rewrite one.
    ["#RESET_TOKEN=aaa.bbb.ccc", ""],
    ["#reset_token%3Daaa.bbb.ccc", ""],
    ["#%72eset_token=aaa.bbb.ccc", ""],
    ["#/reset_token=aaa.bbb.ccc", ""],
    ["#apps/dev-tools", "#apps/dev-tools"],
    ["", ""],
  ]) {
    it(`records ${JSON.stringify(recorded)} for "${hash}"`, () => {
      global.window = { location: { hash } };
      assert.equal(recordableHash(), recorded);
    });
  }

  it("is what analytics and the error reporter use", () => {
    for (const file of ["analytics.js", "error-handler.js"]) {
      assert.match(source(file), /recordableHash\(\)/, file);
      assert.doesNotMatch(source(file), /location\.hash/, `${file} records the raw fragment`);
    }
  });

  it("knows the same links as the pre-boot script", () => {
    const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
    const pattern = source("utils.js").match(/MAILED_LINK_HASH = (\/.+\/);/)[1];
    assert.ok(html.includes(`var link = ${pattern}.exec(`), "index.html takes other tokens than utils.js knows");
  });
});
