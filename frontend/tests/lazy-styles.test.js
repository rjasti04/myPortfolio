// lazy-styles.js switches on the stylesheet links index.html ships `disabled`.
// jsdom fetches no stylesheet, so each test plays the browser's part by hand.
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

import { enableStylesheet, loadSectionStyles } from "../js/lazy-styles.js";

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

  it("switches off a slow sheet that fails after all, so a later call fetches it again", async () => {
    assert.equal(await enableStylesheet(link, { timeoutMs: 5 }), false);
    setSheet({ disabled: false }); // Chromium gives a failed link an empty sheet
    fire("error");
    assert.equal(link.hasAttribute("disabled"), true);
  });

  it("answers no for a page without the link", async () => {
    assert.equal(await enableStylesheet(null), false);
  });
});

/* styles.css keeps a section unseen until <html> has its class (R16 of
   .claude/specs/2026-12-29-critical-path-diet.md). */
describe("loadSectionStyles", () => {
  let dom;
  let stale;
  const link = (name) => document.getElementById(`${name}-css`);
  const styled = (name) => document.documentElement.classList.contains(`${name}-styled`);

  beforeEach(() => {
    dom = new JSDOM(
      '<!doctype html><link rel="stylesheet" href="a.css" id="activity-css" disabled />' +
        '<link rel="stylesheet" href="c.css" id="chat-css" disabled />',
    );
    global.document = dom.window.document;
    global.window = dom.window;
    global.Event = dom.window.Event;
    Object.defineProperty(global, "navigator", { value: { onLine: true }, configurable: true });
    stale = 0;
    dom.window.addEventListener("rj:stale-build", () => (stale += 1));
  });
  afterEach(() => {
    dom.window.close();
    for (const name of ["document", "window", "Event", "navigator"]) delete global[name];
  });

  it("shows the section once its rules are in, and fetches them once", async () => {
    const ready = loadSectionStyles("chat");
    assert.equal(link("chat").hasAttribute("disabled"), false);
    assert.equal(link("activity").hasAttribute("disabled"), true);
    assert.equal(styled("chat"), false, "unstyled until the rules are in");
    link("chat").dispatchEvent(new dom.window.Event("load"));
    assert.equal(await ready, true);
    assert.equal(styled("chat"), true);
    assert.equal(loadSectionStyles("chat"), ready);
  });

  it("shows the section when the file fails, and fetches it again the next time", async () => {
    const first = loadSectionStyles("activity");
    link("activity").dispatchEvent(new dom.window.Event("error"));
    assert.equal(await first, false);
    assert.equal(styled("activity"), true);
    assert.equal(link("activity").hasAttribute("disabled"), true);

    assert.equal(stale, 1, "a deploy may have removed it, so the update banner is offered");

    const second = loadSectionStyles("activity");
    assert.equal(link("activity").hasAttribute("disabled"), false);
    link("activity").dispatchEvent(new dom.window.Event("load"));
    assert.equal(await second, true);
  });

  it("offers the update banner once per file, and not offline", async () => {
    const fail = async () => {
      const asked = loadSectionStyles("activity");
      link("activity").dispatchEvent(new dom.window.Event("error"));
      await asked;
    };
    navigator.onLine = false;
    await fail();
    assert.equal(stale, 0, "offline is not a new version");
    navigator.onLine = true;
    await fail();
    await fail();
    assert.equal(stale, 1);
  });
});

describe("a section file that arrives late", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

  it("does not let the section glide from its unstyled look to its own", () => {
    const css = read("../styles.css");
    for (const part of ["", "::before", "::after"]) {
      assert.ok(css.includes(`.js-enabled:not(.activity-styled) #activity *${part}`), part);
      assert.ok(css.includes(`.js-enabled:not(.chat-styled) :is(#ai, #chat-dialog) *${part}`), part);
    }
    // The styles must be in effect before the class lets transitions go.
    for (const file of ["../js/lazy-styles.js", "../js/theme-bootstrap.js"]) {
      assert.match(read(file), /void document\.body\??\.offsetHeight;[\s\S]{0,120}-styled/, file);
    }
  });

  it("still shows the section after 4s with reduced motion", () => {
    assert.match(read("../styles.css"), /animation: section-unclip 0s linear 4s forwards !important;/);
  });
});

describe("printing", () => {
  it("leaves out a section that was never opened, instead of a blank space", () => {
    const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
    assert.match(
      css,
      /@media print \{\s*\.js-enabled:not\(\.activity-styled\) #activity,\s*\.js-enabled:not\(\.chat-styled\) #ai \{\s*display: none !important;/,
    );
  });
});

// main.js runs late on a slow line, so a visit that opens on one of these sections
// would wait for it before its stylesheet was even asked for.
describe("theme-bootstrap.js, before the first paint", () => {
  const SCRIPT = readFileSync(new URL("../js/theme-bootstrap.js", import.meta.url), "utf8");
  const boot = (hash) =>
    new JSDOM(
      '<!doctype html><link rel="stylesheet" href="a.css" id="activity-css" disabled />' +
        `<link rel="stylesheet" href="c.css" id="chat-css" disabled /><body><script>${SCRIPT}</script></body>`,
      { url: `https://rjasti.test/${hash}`, runScripts: "dangerously" },
    ).window;
  const requested = ({ document }) =>
    ["activity", "chat"].filter((name) => !document.getElementById(`${name}-css`).hasAttribute("disabled"));

  for (const [hash, names] of [
    ["", []],
    ["#resume", []],
    ["#activity", ["activity"]],
    ["#ai", ["chat"]],
  ]) {
    it(`asks for ${names.join() || "nothing"} on a visit to /${hash}`, () => {
      assert.deepEqual(requested(boot(hash)), names);
    });
  }

  it("shows the section once the rules are in", () => {
    const window = boot("#ai");
    const classes = window.document.documentElement.classList;
    assert.equal(classes.contains("chat-styled"), false);
    window.document.getElementById("chat-css").dispatchEvent(new window.Event("load"));
    assert.equal(classes.contains("chat-styled"), true);
  });

  it("leaves a failed file to main.js", () => {
    const window = boot("#activity");
    window.document.getElementById("activity-css").dispatchEvent(new window.Event("error"));
    assert.deepEqual(requested(window), []);
    assert.equal(window.document.documentElement.classList.contains("activity-styled"), false);
  });
});
