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

  it("includes decorative ambient, beam, and shimmer elements marked aria-hidden", () => {
    const hero = doc.querySelector("#home .home-hero");
    const ambient = hero.querySelector(".home-hero-ambient");
    const beam = hero.querySelector(".home-hero-beam");
    const shimmer = hero.querySelector(".home-hero-shimmer");

    assert.ok(ambient, "expected .home-hero-ambient element");
    assert.ok(beam, "expected .home-hero-beam element");
    assert.ok(shimmer, "expected .home-hero-shimmer element");

    assert.strictEqual(ambient.getAttribute("aria-hidden"), "true");
    assert.strictEqual(beam.getAttribute("aria-hidden"), "true");
    assert.strictEqual(shimmer.getAttribute("aria-hidden"), "true");
  });

  it("defines the keyframe animations inspired by portfolio-intro.mp4 in styles.css", () => {
    assert.match(css, /@keyframes hero-card-entrance/);
    assert.match(css, /@keyframes hero-ambient-bloom/);
    assert.match(css, /@keyframes hero-beam-fade/);
    assert.match(css, /@keyframes hero-beam-spin/);
    assert.match(css, /@keyframes hero-shimmer-sweep/);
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

  it("suppresses hero animations and hides decorative elements under prefers-reduced-motion", () => {
    assert.match(
      css,
      /\.home-hero-ambient,\s*\.home-hero-beam,\s*\.home-hero-shimmer\s*\{[^}]*display:\s*none !important/,
    );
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

  it("keeps the kinetic title out of a shared 3D context (WebKit mispositions it in the glass frame)", () => {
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

  it("binds hero animation colors to theme custom properties rather than hardcoded hex/rgba", () => {
    assert.match(css, /\.home-hero-ambient\s*\{[^}]*var\(--accent-fill\)[^}]*var\(--secondary-fill\)/s);
    assert.match(css, /\.home-hero-beam::after\s*\{[^}]*var\(--secondary-fill\)[^}]*var\(--accent-fill\)/s);
    assert.match(css, /\.home-hero-shimmer::after\s*\{[^}]*var\(--accent-fill\)[^}]*var\(--secondary-fill\)/s);
  });
});
