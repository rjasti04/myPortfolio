// The Contact family's hue (paintContactHue in activity.js): drawn clear of
// the three theme colours as they resolve under body, kept while they hold,
// and redrawn when the palette changes. getComputedStyle is stubbed because
// jsdom does not resolve custom properties.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

describe('Contact family hue', () => {
  let dom;
  let paintContactHue;
  let oklchHue;
  let palette;
  let probeParent;

  const hue = () => Number(document.documentElement.style.getPropertyValue('--fam-reach-hue'));
  const gap = (a, b) => {
    const d = Math.abs(a - b) % 360;
    return Math.min(d, 360 - d);
  };
  const rgb = (color) => color.match(/\d+/g).map(Number);
  const assertClear = () => {
    for (const color of Object.values(palette)) {
      assert.ok(gap(hue(), oklchHue(...rgb(color))) >= 45 - 1e-6, `${hue()} vs ${color}`);
    }
  };

  before(async () => {
    dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://rjasti.com/' });
    global.window = dom.window;
    global.document = dom.window.document;
    global.localStorage = dom.window.localStorage;
    global.sessionStorage = dom.window.sessionStorage;
    dom.window.getComputedStyle = (el) => {
      probeParent = el.parentElement;
      const token = el.style.color.match(/var\((--[\w-]+)\)/)?.[1];
      return { color: palette[token] ?? '' };
    };
    ({ paintContactHue } = await import('../js/activity.js'));
    ({ oklchHue } = await import('../js/activity-charts.js'));
  });

  after(() => {
    for (const key of ['window', 'document', 'localStorage', 'sessionStorage']) delete global[key];
    dom.window.close();
  });

  it('reads the theme colours under body and draws clear of them', () => {
    palette = {
      '--accent-text': 'rgb(129, 82, 25)',
      '--secondary-text': 'rgb(30, 113, 75)',
      '--data-text': 'rgb(108, 37, 177)',
    };
    paintContactHue();
    assert.equal(probeParent, document.body);
    assert.ok(Number.isFinite(hue()));
    assertClear();
  });

  it('keeps the hue while the theme colours hold', () => {
    const first = hue();
    const realRandom = Math.random;
    Math.random = () => 0.999;
    try {
      paintContactHue();
    } finally {
      Math.random = realRandom;
    }
    assert.equal(hue(), first);
  });

  it('redraws clear of a changed palette', () => {
    palette = {
      '--accent-text': 'rgb(37, 99, 235)',
      '--secondary-text': 'rgb(220, 38, 38)',
      '--data-text': 'rgb(22, 163, 74)',
    };
    paintContactHue();
    assertClear();
  });

  it('stays clear when the pick lands on the very edge of a free arc', () => {
    // At either end of a free arc the pick is exactly 45 degrees from a theme
    // colour, so any rounding of the stored hue can cross into the gap. With
    // this palette, rounding to one decimal put the upper edge at 44.99.
    const realRandom = Math.random;
    try {
      for (const edge of [0, 1 - 1e-12]) {
        Math.random = () => edge;
        palette = {
          '--accent-text': 'rgb(129, 82, 25)',
          '--secondary-text': 'rgb(30, 113, 75)',
          '--data-text': edge ? 'rgb(108, 37, 177)' : 'rgb(108, 37, 176)',
        };
        paintContactHue();
        assertClear();
      }
    } finally {
      Math.random = realRandom;
    }
  });
});
