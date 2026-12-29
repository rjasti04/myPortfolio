import { describe, it, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { JSDOM } from "jsdom";

// The carousel's dots are a tablist. A tablist is one Tab stop - the selected
// tab carries tabindex 0, the rest -1 - and the arrow keys, Home and End move
// within it, selecting and focusing as they go. Without that, the dots were
// three-to-six separate Tab stops and the keys a screen-reader user expects on
// a tablist did nothing.

const FIXTURE = `<!DOCTYPE html><html><body>
  <div class="skills-carousel" data-skills-carousel>
    <div class="skills-grid">
      <div class="skill-group"><div class="skill-group-label">A</div><div class="skill-tags"></div></div>
      <div class="skill-group"><div class="skill-group-label">B</div><div class="skill-tags"></div></div>
      <div class="skill-group"><div class="skill-group-label">C</div><div class="skill-tags"></div></div>
      <div class="skill-group"><div class="skill-group-label">D</div><div class="skill-tags"></div></div>
    </div>
    <div class="skills-carousel-controls">
      <button type="button" class="skills-carousel-pause" id="skills-carousel-pause">
        <i class="fas fa-pause"></i><span class="sr-only">Pause the skill carousel</span>
      </button>
      <div class="skills-carousel-dots" role="tablist" aria-label="Skill group navigation"></div>
    </div>
  </div>
</body></html>`;

describe("Skills carousel dots", () => {
  let dom;
  let initSkillsCarousel;

  const dots = () => Array.from(document.querySelectorAll(".skills-carousel-dot"));
  const activeSlide = () =>
    Array.from(document.querySelectorAll(".skill-group")).findIndex((s) => s.classList.contains("is-active"));
  const press = (key) => {
    const event = new dom.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    document.activeElement.dispatchEvent(event);
    return event;
  };

  function assertSelected(i) {
    dots().forEach((dot, j) => {
      assert.equal(dot.tabIndex, j === i ? 0 : -1, `dot ${j} tabindex with ${i} selected`);
      assert.equal(dot.getAttribute("aria-selected"), j === i ? "true" : "false");
    });
    assert.equal(activeSlide(), i, "the slide follows the selection");
    assert.equal(document.activeElement, dots()[i], "focus follows the selection");
  }

  before(async () => {
    dom = new JSDOM(FIXTURE, { url: "https://rjasti.com/" });
    global.window = dom.window;
    global.document = dom.window.document;
    // The phone layout (where the dots show) with reduced motion, so no
    // autoplay interval is left running behind the test.
    dom.window.matchMedia = () => ({
      matches: true,
      addEventListener() {},
      removeEventListener() {},
    });
    global.requestAnimationFrame = (cb) => cb();
    ({ initSkillsCarousel } = await import("../js/skills-carousel.js"));
    initSkillsCarousel();
  });

  after(() => {
    delete global.window;
    delete global.document;
    delete global.requestAnimationFrame;
    dom.window.close();
  });

  beforeEach(() => {
    dots()[0].click();
    dots()[0].focus();
  });

  // Weekly audit 20261122-U3: one state channel, not two.
  it("the pause button keeps its name and toggles only aria-pressed", () => {
    const button = document.getElementById("skills-carousel-pause");
    const name = () => button.querySelector(".sr-only").textContent;
    assert.equal(button.getAttribute("aria-pressed"), "false");
    button.click();
    assert.equal(button.getAttribute("aria-pressed"), "true");
    assert.equal(name(), "Pause the skill carousel");
    button.click();
    assert.equal(button.getAttribute("aria-pressed"), "false");
    assert.equal(name(), "Pause the skill carousel");
  });

  // `.js-only` is display: none, and nothing brought this one back.
  it("the stylesheet shows the pause button unless the module hides it", () => {
    const css = fs.readFileSync(new URL("../styles.css", import.meta.url), "utf8");
    assert.match(css, /\.js-enabled \.skills-carousel-pause\.js-only:not\(\[hidden\]\) \{\s*display: inline-flex;/);
  });

  it("is one Tab stop: only the selected dot is tabbable", () => {
    assert.equal(dots().length, 4);
    assertSelected(0);
  });

  it("keeps the tabindex in sync when a dot is clicked", () => {
    dots()[2].click();
    dots()[2].focus();
    assertSelected(2);
  });

  it("ArrowRight steps forward and wraps from the last dot to the first", () => {
    assert.ok(press("ArrowRight").defaultPrevented, "the key is consumed");
    assertSelected(1);
    press("ArrowRight");
    press("ArrowRight");
    assertSelected(3);
    press("ArrowRight");
    assertSelected(0);
  });

  it("ArrowLeft steps back and wraps from the first dot to the last", () => {
    press("ArrowLeft");
    assertSelected(3);
    press("ArrowLeft");
    assertSelected(2);
  });

  it("Home and End jump to the first and last dot", () => {
    press("End");
    assertSelected(3);
    press("Home");
    assertSelected(0);
  });

  it("leaves every other key alone", () => {
    const event = press("Tab");
    assert.equal(event.defaultPrevented, false);
    assertSelected(0);
  });
});
