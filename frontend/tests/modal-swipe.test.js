// Swipe-down to dismiss a modal (ModalSwipeDismiss): which element moves.
//
// The content lookup named `.modal-inner` and `.modal-content`, which no page
// has, so for the résumé viewer it fell back to the whole overlay. It now names
// the two panels that exist (20260928-D4).
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

describe("ModalSwipeDismiss", () => {
  let dom;
  let ModalSwipeDismiss;

  before(async () => {
    dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://rjasti.com/" });
    global.window = dom.window;
    global.document = dom.window.document;
    ({ ModalSwipeDismiss } = await import("../js/swipe-handler.js"));
  });

  after(() => {
    delete global.window;
    delete global.document;
    dom.window.close();
  });

  function touch(target, type, pageY) {
    const event = new dom.window.Event(type, { bubbles: true });
    Object.defineProperty(event, "touches", { value: type === "touchend" ? [] : [{ pageY }] });
    target.dispatchEvent(event);
  }

  function dragDown(modal) {
    new ModalSwipeDismiss(modal, () => {});
    touch(modal, "touchstart", 100);
    touch(modal, "touchmove", 150);
  }

  function mount(innerClass) {
    document.body.innerHTML = `<div class="overlay">${innerClass ? `<div class="${innerClass}">x</div>` : "x"}</div>`;
    return document.querySelector(".overlay");
  }

  it("moves the sign-in dialog's card, not its overlay", () => {
    const modal = mount("auth-modal-content");
    dragDown(modal);
    assert.equal(modal.querySelector(".auth-modal-content").style.transform, "translateY(50px)");
    assert.equal(modal.style.transform, "");
  });

  it("moves the résumé viewer's panel, not its overlay", () => {
    const modal = mount("pdf-modal-panel");
    dragDown(modal);
    assert.equal(modal.querySelector(".pdf-modal-panel").style.transform, "translateY(50px)");
    assert.equal(modal.style.transform, "");
  });

  it("moves a modal with neither panel as a whole", () => {
    const modal = mount(null);
    dragDown(modal);
    assert.equal(modal.style.transform, "translateY(50px)");
  });
});
