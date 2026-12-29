import { describe, it } from "node:test";
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const HTML_PATH = join(ROOT, "frontend", "index.html");
const CSS_PATH = join(ROOT, "frontend", "styles.css");

describe("Home Hero Cinematic Entrance Animation", () => {
  const html = readFileSync(HTML_PATH, "utf8");
  const css = readFileSync(CSS_PATH, "utf8");
  const dom = new JSDOM(html);
  const doc = dom.window.document;

  it("preserves all core home hero elements and content structure", () => {
    const hero = doc.querySelector("#home .home-hero");
    assert.ok(hero, "expected #home .home-hero to exist");

    assert.ok(hero.querySelector(".home-portrait"), "expected .home-portrait");
    assert.ok(hero.querySelector(".home-intro"), "expected .home-intro");
    assert.ok(hero.querySelector(".home-greeting"), "expected .home-greeting");
    assert.ok(hero.querySelector("h1.home-name"), "expected h1.home-name");
    assert.ok(hero.querySelector(".home-role"), "expected .home-role");
    assert.ok(hero.querySelector(".hero-kicker.home-kicker"), "expected .hero-kicker.home-kicker");
    assert.ok(hero.querySelector(".home-actions"), "expected .home-actions");
    assert.ok(hero.querySelector(".home-socials"), "expected .home-socials");
  });

  it("carries no decorative glow layers", () => {
    assert.deepEqual(
      [...doc.querySelector("#home .home-hero").children].map((child) => child.className),
      ["home-portrait", "home-intro"],
    );
  });

  it("defines the keyframes of the entrance in styles.css", () => {
    assert.match(css, /@keyframes hero-card-entrance/);
    assert.match(css, /@keyframes hero-portrait-enter/);
    assert.match(css, /@keyframes hero-greeting-enter/);
    assert.match(css, /@keyframes hero-item-rise/);
  });

  it("moves the card and the portrait in without hiding them, so the portrait counts as painted", () => {
    for (const name of ["hero-card-entrance", "hero-portrait-enter"]) {
      const keyframes = css.match(new RegExp(`@keyframes ${name} \\{[\\s\\S]*?\\n\\}`))?.[0];
      assert.match(keyframes, /transform:/, `${name} still moves`);
      assert.doesNotMatch(keyframes, /opacity/, `${name} must not fade`);
    }
  });

  it("suppresses the hero's entrance under prefers-reduced-motion", () => {
    const list = css.match(/\.hero-char,\s*\.home-hero,[^{]*\{[^}]*animation:\s*none !important/)?.[0] ?? "";
    for (const part of [".home-portrait", ".home-greeting", ".home-role", ".home-actions", ".home-socials"])
      assert.ok(list.includes(part), `${part} still animates`);
  });

  it("holds the plain home name until hero-title.js has split it, with a CSS deadline", () => {
    assert.match(
      css,
      /\.js-enabled \.home-name:not\(\.is-split\)\s*\{[^}]*opacity:\s*0[^}]*animation:\s*hero-char-failsafe/s,
    );
    const js = readFileSync(join(ROOT, "frontend", "js", "hero-title.js"), "utf8");
    // Three exits (empty text, reduced motion, tokenised) must all lift the hold.
    assert.strictEqual((js.match(/classList\.add\("is-split"\)/g) || []).length, 3);
  });

  it("keeps the kinetic title out of a shared 3D context (WebKit mispositions it in the animating frame)", () => {
    for (const selector of ["\\.home-name", "\\.hero-word", "\\.hero-char"]) {
      const rule = css.match(new RegExp(`\\n${selector} \\{([^}]*)\\}`));
      assert.ok(rule, `expected a base rule for ${selector}`);
      const body = rule[1].replace(/\/\*[\s\S]*?\*\//g, "");
      assert.doesNotMatch(body, /preserve-3d/, `${selector} must not declare preserve-3d`);
      assert.doesNotMatch(body, /(^|[^-])perspective\s*:/, `${selector} must not declare perspective`);
      assert.doesNotMatch(body, /will-change/, `${selector} must not promote layers at rest`);
    }
    assert.match(css, /\.hero-char\.kinetic-entering\s*\{[^}]*will-change:\s*transform/);
    assert.match(css, /\.hero-char\.kinetic-settled\s*\{[^}]*transform:\s*none/);
    // Each letter's 3D look comes from the perspective() inside its own transform.
    assert.match(css, /@keyframes kinetic-optical-rollup[\s\S]*?perspective\(800px\)/);
  });
});
