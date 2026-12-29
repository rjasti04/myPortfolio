// One dialog element serves every question, so a second question used to rewrite
// the first one's text in place: a click aimed at "Delete" landed on "Sign in",
// and the first caller waited forever.
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const { confirmAction, dismissConfirm } = await import("../js/confirm-dialog.js");
const KEYS = ["HTMLElement", "Element", "Event", "Node", "getComputedStyle"];

describe("confirmAction: a second question while one is open", () => {
  let dom;

  beforeEach(() => {
    mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
    // The module keeps its dialog, so every test shares one page.
    if (dom) return;
    dom = new JSDOM("<!doctype html><body></body>", { url: "https://rjasti.test/" });
    global.window = dom.window;
    global.document = dom.window.document;
    for (const key of KEYS) global[key] = dom.window[key];
    dom.window.scrollTo = () => {};
    dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    global.matchMedia = dom.window.matchMedia;
  });
  afterEach(() => mock.timers.reset());

  const yes = () => document.querySelector(".confirm-modal-confirm").click();
  const no = () => document.querySelector(".confirm-modal-cancel").click();
  const isOpen = () => document.querySelector(".confirm-modal").classList.contains("active");

  it("answers the first with no, and does not take a click meant for it", async () => {
    const first = confirmAction({ title: "Delete this chat?" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    let answer = "none";
    const second = confirmAction({ title: "Sign in as this account?" }).then((value) => (answer = value));
    assert.equal(await first, false);

    yes();
    await Promise.resolve();
    assert.deepEqual([answer, isOpen()], ["none", true]);

    mock.timers.tick(700);
    yes();
    assert.equal(await second, true);
    assert.equal(isOpen(), false);
  });

  it("does not take a click meant for one that was dismissed to make room for it", async () => {
    const first = confirmAction({ title: "Sign in as ann?" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    dismissConfirm();
    assert.equal(await first, false);
    const second = confirmAction({ title: "Sign in as ben?" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    yes();
    assert.equal(isOpen(), true);
    mock.timers.tick(700);
    yes();
    assert.equal(await second, true);
  });

  it("can be declined at once", async () => {
    const first = confirmAction({ title: "Delete this chat?" });
    const second = confirmAction({ title: "Sign in as this account?" });
    no();
    assert.deepEqual(await Promise.all([first, second]), [false, false]);
  });

  it("takes a click at once when the first was never on screen", async () => {
    const first = confirmAction({ title: "Delete all chats?" });
    const second = confirmAction({ title: "Delete all chats?" });
    yes();
    assert.deepEqual(await Promise.all([first, second]), [false, true]);
  });

  it("takes a click at once when nothing was replaced", async () => {
    const only = confirmAction({ title: "Delete this chat?" });
    yes();
    assert.equal(await only, true);
  });
});
