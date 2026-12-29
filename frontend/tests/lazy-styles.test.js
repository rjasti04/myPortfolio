// lazy-styles.js switches on the stylesheet links index.html ships `disabled`.
// jsdom fetches no stylesheet, so each test plays the browser's part by hand.
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

import { enableStylesheet } from "../js/lazy-styles.js";

describe("enableStylesheet", () => {
  let dom;
  let link;

  beforeEach(() => {
    dom = new JSDOM('<!doctype html><link rel="stylesheet" href="x.css" id="x" disabled />');
    link = dom.window.document.getElementById("x");
  });
  afterEach(() => dom.window.close());

  const fire = (type) => link.dispatchEvent(new dom.window.Event(type));
  const setSheet = (sheet) => Object.defineProperty(link, "sheet", { value: sheet, configurable: true });

  it("starts the fetch at once and reports the rules once they are in", async () => {
    const ready = enableStylesheet(link);
    assert.equal(link.hasAttribute("disabled"), false);
    const sheet = { disabled: true };
    setSheet(sheet);
    fire("load");
    assert.equal(await ready, true);
    assert.equal(sheet.disabled, false);
  });

  it("answers at once for a sheet that is already here", async () => {
    setSheet({ disabled: true });
    assert.equal(await enableStylesheet(link), true);
    assert.equal(link.sheet.disabled, false);
  });

  it("switches a failed link off again, so the next call fetches it again", async () => {
    const first = enableStylesheet(link);
    fire("error");
    assert.equal(await first, false);
    assert.equal(link.hasAttribute("disabled"), true);

    const second = enableStylesheet(link);
    assert.equal(link.hasAttribute("disabled"), false);
    fire("load");
    assert.equal(await second, true);
  });

  it("gives up waiting for a slow sheet but leaves it on, and a later call waits for it", async () => {
    assert.equal(await enableStylesheet(link, { timeoutMs: 5 }), false);
    assert.equal(link.hasAttribute("disabled"), false, "the rules still apply when they arrive");

    const again = enableStylesheet(link);
    fire("load");
    assert.equal(await again, true);
  });

  it("answers no for a page without the link", async () => {
    assert.equal(await enableStylesheet(null), false);
  });
});
