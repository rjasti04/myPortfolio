import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

// The landing portrait is a flip card, and almost all of it is CSS. What is
// worth asserting here is the part that is not: the contract between the
// markup, the module and the stylesheet.
//
// Four things can break silently and none of them would fail a build.
//
//   1. The button ships `disabled` so that a page without JS never offers a
//      control that cannot work. If a future edit drops that attribute the
//      page looks identical and quietly regresses for every no-JS visitor.
//   2. The CSS selector that rotates the card reads `aria-pressed` directly,
//      so the accessible state IS the visual state. Swap it for a class and
//      the card still turns while screen readers are told nothing.
//   3. The card rests on the studio (`--back`) face at every width, so that
//      face - and only that face - is the LCP: preloaded, eager and high
//      priority, while the outdoor face waits behind the turn. Preload the
//      wrong one and the connection's first bytes go on a photograph nobody
//      has asked to see - which is invisible in every test that only checks a
//      file is preloaded at all.
//   4. `aria-pressed` means "turned from rest", and rest is the studio face,
//      so pressed is the outdoor one. Get this backwards and the card looks
//      right while a screen reader is told the opposite of what is on screen -
//      the one failure mode nobody sighted will ever catch.
//
// The rotation itself, the perspective and the reduced-motion fallback are
// left to the browser; jsdom computes no transforms and asserting on the
// declarations would only restate the stylesheet.

const MARKUP = `<!DOCTYPE html><html><body>
  <div class="home-portrait">
    <button type="button" id="home-portrait-flip" class="home-portrait-flip" aria-pressed="false"
      aria-label="Show a different photo of Rajeev Jasti" disabled>
      <span class="home-portrait-card">
        <span class="home-portrait-face home-portrait-face--front"><picture><img alt=""
          src="profile-cutout-380.png" /></picture></span>
        <span class="home-portrait-face home-portrait-face--back"><picture><img alt=""
          src="profile-cutout-back-380.png" /></picture></span>
      </span>
    </button>
    <p class="sr-only" role="status" id="home-portrait-status"></p>
  </div>
</body></html>`;

describe("Home portrait flip", () => {
  let dom;
  let initHomePortrait;

  before(async () => {
    dom = new JSDOM(MARKUP, { url: "https://rjasti.com/" });
    global.document = dom.window.document;
    global.window = dom.window;
    ({ initHomePortrait } = await import("../js/home-portrait.js"));
  });

  after(() => {
    dom.window.close();
    delete global.document;
    delete global.window;
  });

  beforeEach(() => {
    dom.window.document.body.innerHTML = new JSDOM(MARKUP).window.document.body.innerHTML;
  });

  const button = () => dom.window.document.getElementById("home-portrait-flip");
  const status = () => dom.window.document.getElementById("home-portrait-status");

  it("ships disabled and is enabled only by the module", () => {
    assert.strictEqual(button().disabled, true, "markup must ship the button disabled");
    initHomePortrait();
    assert.strictEqual(button().disabled, false, "initHomePortrait must enable it");
  });

  it("toggles aria-pressed, which is what the stylesheet rotates on", () => {
    initHomePortrait();
    assert.strictEqual(button().getAttribute("aria-pressed"), "false");

    button().click();
    assert.strictEqual(button().getAttribute("aria-pressed"), "true");

    button().click();
    assert.strictEqual(button().getAttribute("aria-pressed"), "false");
  });

  it("announces which photo is showing after every flip", () => {
    initHomePortrait();
    assert.strictEqual(status().textContent, "", "says nothing before anything has happened");

    button().click();
    const turned = status().textContent;
    button().click();
    const rest = status().textContent;

    assert.ok(turned.length > 0 && rest.length > 0, "both faces announce something");
    assert.notStrictEqual(turned, rest, "the two faces must not announce the same thing");
  });

  it("names the outdoor photo on the first turn, since the card rests on the studio one", () => {
    initHomePortrait();
    button().click();
    assert.strictEqual(button().getAttribute("aria-pressed"), "true");
    assert.match(status().textContent, /outdoor/i);

    button().click();
    assert.strictEqual(button().getAttribute("aria-pressed"), "false");
    assert.match(status().textContent, /studio/i);
  });

  it("raises the hidden face priority on the first hover, once", () => {
    initHomePortrait();
    const hidden = dom.window.document.querySelector(".home-portrait-face--front img");
    // The fixture gives both faces a `src` on purpose: an <img> with no src is
    // "completely available" per spec, so jsdom reports `complete === true` and
    // the warm-up correctly declines to touch an image it thinks has arrived.
    // With a src and no loader configured it stays false - the state the
    // warm-up exists for, and the one a real slow connection produces.
    assert.strictEqual(hidden.complete, false);

    button().dispatchEvent(new dom.window.Event("pointerenter"));
    assert.strictEqual(hidden.fetchPriority, "high");

    // The listener is `once`, so a second hover must not re-register work.
    hidden.fetchPriority = "low";
    button().dispatchEvent(new dom.window.Event("pointerenter"));
    assert.strictEqual(hidden.fetchPriority, "low", "warm-up must not run twice");
  });

  it("does not blow up when the portrait is not on the page", () => {
    dom.window.document.body.innerHTML = "";
    assert.doesNotThrow(() => initHomePortrait());
  });
});

describe("Home portrait markup contract", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const doc = new JSDOM(html).window.document;

  const front = doc.querySelector(".home-portrait-face--front img");
  const back = doc.querySelector(".home-portrait-face--back img");

  it("renders both faces of the card", () => {
    assert.ok(front, "front face image");
    assert.ok(back, "back face image");
  });

  // The studio face is the rest face at every width, so it is the LCP and
  // carries the eager, high-priority attributes; the outdoor face is behind a
  // click and waits.
  it("loads the rest face first and the turned face lazily", () => {
    assert.strictEqual(back.getAttribute("fetchpriority"), "high");
    assert.strictEqual(back.getAttribute("loading"), "eager");
    assert.strictEqual(front.getAttribute("fetchpriority"), "low");
    assert.strictEqual(front.getAttribute("loading"), "lazy");
  });

  it("hides the turned-away face at rest, for as long as the card is not turning", () => {
    const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
    const rule = (selector) => css.slice(css.indexOf(`\n${selector} {`)).match(/\{[\s\S]*?\n\}/)[0];
    const turned = '.home-portrait-flip[aria-pressed="true"] ';
    const turn = rule(".home-portrait-card").match(/transition: transform (\d+ms)/)[1];

    assert.match(rule(".home-portrait-face--front"), /visibility: hidden;/, "LCP counts it otherwise");
    assert.ok(rule(".home-portrait-face--front").includes(`transition: visibility ${turn} linear;`));
    assert.match(rule(`${turned}.home-portrait-face--front`), /visibility: visible;/);
  });

  const imagePreloads = () => [...doc.querySelectorAll('link[rel="preload"][as="image"]')];

  it("preloads the studio face, at every width, and nothing else", () => {
    const preloads = imagePreloads();
    assert.strictEqual(preloads.length, 1, "exactly one image preload");

    const [preload] = preloads;
    assert.match(preload.getAttribute("imagesrcset") || "", /^profile-cutout-back-380\.webp/);
    // No `media`: the studio face leads on a phone as on a desktop, so a
    // width-scoped preload would leave one of them fetching the LCP cold.
    assert.strictEqual(preload.hasAttribute("media"), false);
  });

  it("preloads exactly the srcset the studio <picture> will pick from", () => {
    const normalise = (value) => value.replace(/\s+/g, " ").trim();
    const [preload] = imagePreloads();
    const source = doc.querySelector('.home-portrait-face--back source[type="image/webp"]');

    assert.strictEqual(
      normalise(preload.getAttribute("imagesrcset")),
      normalise(source.getAttribute("srcset")),
      "the preload does not match its <picture>, which costs a round trip instead of saving one",
    );
    assert.strictEqual(
      normalise(preload.getAttribute("imagesizes")),
      normalise(source.getAttribute("sizes")),
      "the preload and its <picture> disagree on sizes",
    );
  });

  it("ships the flip button disabled, for the no-JS page", () => {
    const flip = doc.getElementById("home-portrait-flip");
    assert.ok(flip.hasAttribute("disabled"));
    assert.strictEqual(flip.getAttribute("aria-pressed"), "false");
    assert.ok(flip.getAttribute("aria-label"), "the button carries its own accessible name");
    assert.strictEqual(front.getAttribute("alt"), "", "faces stay decorative inside the button");
    assert.strictEqual(back.getAttribute("alt"), "");
  });
});
