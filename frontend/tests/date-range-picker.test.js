import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { toIsoDate, parseIsoDate, formatRangeLabel, createDateRangePicker } from "../js/date-range-picker.js";

describe("date-range-picker helpers", () => {
  it("formats dates to ISO YYYY-MM-DD", () => {
    assert.equal(toIsoDate(null), "");
    assert.equal(toIsoDate(new Date(Date.UTC(2026, 9, 15))), "2026-10-15");
    assert.equal(toIsoDate(new Date(Date.UTC(2026, 0, 5))), "2026-01-05");
  });

  it("parses valid ISO dates and rejects invalid ones", () => {
    assert.equal(parseIsoDate(""), null);
    assert.equal(parseIsoDate("invalid"), null);
    assert.equal(parseIsoDate("2026-13-45"), null);
    const parsed = parseIsoDate("2026-10-19");
    assert.ok(parsed instanceof Date);
    assert.equal(parsed.getUTCFullYear(), 2026);
    assert.equal(parsed.getUTCMonth(), 9);
    assert.equal(parsed.getUTCDate(), 19);
  });

  it("formats range labels gracefully", () => {
    assert.equal(formatRangeLabel(null, null), "Custom");
    assert.equal(formatRangeLabel("2026-10-01", "2026-10-01"), "Oct 1");
    const label = formatRangeLabel("2026-10-01", "2026-10-15");
    assert.ok(label.includes("Oct 1") && label.includes("Oct 15"));
  });
});

describe("date-range-picker popover component", () => {
  let dom;
  let anchor;

  beforeEach(() => {
    dom = new JSDOM('<!doctype html><html><body><button id="test-anchor"><span>Custom</span></button></body></html>', {
      url: "https://rjasti.com/",
    });
    global.window = dom.window;
    global.document = dom.window.document;
    global.HTMLElement = dom.window.HTMLElement;
    global.Element = dom.window.Element;
    global.Event = dom.window.Event;
    global.KeyboardEvent = dom.window.KeyboardEvent;
    global.MouseEvent = dom.window.MouseEvent;
    anchor = dom.window.document.getElementById("test-anchor");
  });

  afterEach(() => {
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.HTMLElement;
    delete global.Element;
    delete global.Event;
    delete global.KeyboardEvent;
    delete global.MouseEvent;
  });

  it("toggles popover and backdrop visibility when clicking anchor", () => {
    const picker = createDateRangePicker({ anchor });
    const popover = dom.window.document.querySelector(".admin-calendar-popover");
    const backdrop = dom.window.document.querySelector(".admin-calendar-backdrop");
    assert.ok(popover, "popover exists in DOM");
    assert.ok(backdrop, "backdrop exists in DOM");
    assert.equal(popover.hidden, true);
    assert.equal(backdrop.hidden, true);

    anchor.click();
    assert.equal(popover.hidden, false);
    assert.equal(backdrop.hidden, false);
    assert.equal(anchor.getAttribute("aria-expanded"), "true");

    anchor.click();
    assert.equal(popover.hidden, true);
    assert.equal(backdrop.hidden, true);
    assert.equal(anchor.getAttribute("aria-expanded"), "false");
    picker.destroy();
  });

  it("closes popover and hides backdrop on Escape key", () => {
    const picker = createDateRangePicker({ anchor });
    const popover = dom.window.document.querySelector(".admin-calendar-popover");
    const backdrop = dom.window.document.querySelector(".admin-calendar-backdrop");

    picker.open();
    assert.equal(popover.hidden, false);
    assert.equal(backdrop.hidden, false);

    dom.window.document.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape" }));
    assert.equal(popover.hidden, true);
    assert.equal(backdrop.hidden, true);
    picker.destroy();
  });

  it("closes popover and hides backdrop when clicking backdrop", () => {
    const picker = createDateRangePicker({ anchor });
    const popover = dom.window.document.querySelector(".admin-calendar-popover");
    const backdrop = dom.window.document.querySelector(".admin-calendar-backdrop");

    picker.open();
    assert.equal(popover.hidden, false);
    assert.equal(backdrop.hidden, false);

    backdrop.click();
    assert.equal(popover.hidden, true);
    assert.equal(backdrop.hidden, true);
    picker.destroy();
  });

  it("removes popover and backdrop on destroy", () => {
    const picker = createDateRangePicker({ anchor });
    assert.ok(dom.window.document.querySelector(".admin-calendar-popover"));
    assert.ok(dom.window.document.querySelector(".admin-calendar-backdrop"));
    picker.destroy();
    assert.equal(dom.window.document.querySelector(".admin-calendar-popover"), null);
    assert.equal(dom.window.document.querySelector(".admin-calendar-backdrop"), null);
  });

  it("selects start and end date and enables Apply button", () => {
    let applied = null;
    const picker = createDateRangePicker({
      anchor,
      onApply: (range) => {
        applied = range;
      },
    });
    picker.open();

    const popover = dom.window.document.querySelector(".admin-calendar-popover");
    const applyBtn = popover.querySelector(".admin-calendar-btn--apply");
    assert.equal(applyBtn.disabled, true);

    let days1 = Array.from(popover.querySelectorAll(".admin-calendar-day:not([disabled])"));
    if (days1.length < 2) {
      popover.querySelector(".admin-calendar-nav--prev").click();
      days1 = Array.from(popover.querySelectorAll(".admin-calendar-day:not([disabled])"));
    }
    assert.ok(days1.length >= 2, "at least two active days available");

    // Click first day as start
    days1[0].click();
    assert.equal(applyBtn.disabled, true);

    // Click second day as end from freshly rendered DOM
    const days2 = Array.from(popover.querySelectorAll(".admin-calendar-day:not([disabled])"));
    days2[1].click();
    assert.equal(applyBtn.disabled, false);

    applyBtn.click();
    assert.ok(applied);
    assert.equal(applied.startDate, days1[0].dataset.date);
    assert.equal(applied.endDate, days2[1].dataset.date);
    assert.equal(popover.hidden, true);
    picker.destroy();
  });

  it("resets selection when Reset button is clicked", () => {
    let resetCalled = false;
    const picker = createDateRangePicker({
      anchor,
      onReset: () => {
        resetCalled = true;
      },
    });
    picker.open();

    const popover = dom.window.document.querySelector(".admin-calendar-popover");
    const resetBtn = popover.querySelector(".admin-calendar-btn--reset");
    resetBtn.click();

    assert.equal(resetCalled, true);
    assert.equal(popover.hidden, true);
    picker.destroy();
  });

  it("positions popover anchored below the button and clamped to viewport", () => {
    anchor.getBoundingClientRect = () => ({
      top: 100,
      bottom: 132,
      left: 150,
      right: 250,
      width: 100,
      height: 32,
    });
    const picker = createDateRangePicker({ anchor });
    picker.open();

    const popover = dom.window.document.querySelector(".admin-calendar-popover");
    assert.equal(popover.style.top, "140px");
    assert.ok(popover.style.left);
    assert.ok(popover.style.width);
    picker.destroy();
  });
});
