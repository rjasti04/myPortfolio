import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import * as harness from './quant-test-helpers.js';
import { $, OVERVIEW, admitAdmin, fail, ok, route, settle, useQuantDom } from './quant-test-helpers.js';

/* R51 (.claude/specs/2026-11-28-quant.md): /quant.html is standalone - its
   own CSP (connect-src 'self', no third-party origin), noindex, external
   modules only, its own build entry and budget - and is treated by
   robots.txt, the sitemap and the service worker exactly as hunter.html is.
   Plus the gate: only the admin gets past it, and a 403 or a 404 from the
   API shows "Quant is not available" with no data. */

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const html = read('quant.html');
const doc = new JSDOM(html).window.document;
const build = readFileSync(new URL('../../scripts/build.mjs', import.meta.url), 'utf8');

const cspOf = (page) => page.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)[1];
const directive = (csp, name) => csp.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name} `));

describe('Quant page (R51)', () => {
  it('ships its own CSP: connect-src self, no third-party origin, no inline script allowance', () => {
    const csp = cspOf(html);
    const firstParty = /^(https:\/\/([a-z0-9-]+\.)*rjasti\.com|http:\/\/localhost:8000|http:\/\/127\.0\.0\.1:8000)$/;
    for (const part of csp.split(';').map((item) => item.trim()).filter(Boolean)) {
      const [, ...sources] = part.split(/\s+/);
      for (const source of sources) {
        if (/^'[^']+'$/.test(source) || source === 'data:') continue;
        assert.match(source, firstParty, `${part.split(' ')[0]} allows ${source}`);
      }
    }
    assert.match(directive(csp, 'connect-src'), /^connect-src 'self'/);
    assert.equal(directive(csp, 'script-src'), "script-src 'self'");
    assert.equal(directive(csp, 'object-src'), "object-src 'none'");
    assert.equal(directive(csp, 'form-action'), "form-action 'none'");
    assert.doesNotMatch(csp, /unsafe-eval|sha256-/, 'no eval and no pinned inline hash');
    // The same policy Hunter ships: one review covers both staff pages.
    assert.equal(csp, cspOf(read('hunter.html')));
  });

  it('runs no inline script: every <script> is external, the entry a module', () => {
    const scripts = [...doc.querySelectorAll('script')];
    assert.ok(scripts.length > 0);
    for (const script of scripts) {
      assert.ok(script.getAttribute('src'), `inline script: ${script.outerHTML.slice(0, 60)}`);
      assert.equal(script.textContent.trim(), '');
      assert.doesNotMatch(script.getAttribute('src'), /^(https?:)?\/\//, 'no third-party script');
    }
    const entry = doc.querySelector('script[type="module"]');
    assert.equal(entry.getAttribute('src'), 'js/quant/main.js');
    assert.ok(existsSync(new URL('../js/quant/main.js', import.meta.url)));
    for (const link of doc.querySelectorAll('link[href]')) {
      assert.doesNotMatch(link.getAttribute('href'), /^(https?:)?\/\//, `third-party asset: ${link.getAttribute('href')}`);
    }
    assert.ok(doc.querySelector('link[rel="stylesheet"][href="quant.css"]'));
    assert.match(html, /<link rel="stylesheet" href="admin.css" \/>/);
    for (const tag of html.matchAll(/\son[a-z]+\s*=/gi)) assert.fail(`inline handler: ${tag[0]}`);
  });

  it('is noindex, and treated by robots.txt, the sitemap and the service worker as hunter.html is', () => {
    assert.equal(doc.querySelector('meta[name="robots"]').getAttribute('content'), 'noindex, nofollow');
    // Hunter is in none of these three, so neither is Quant: noindex does the work.
    for (const file of ['sitemap.xml', 'robots.txt', 'sw.js']) {
      assert.doesNotMatch(read(file), /hunter/i, `${file} names Hunter; Quant must follow suit`);
      assert.doesNotMatch(read(file), /quant/i, `${file} names Quant`);
    }
    assert.doesNotMatch(read('manifest.json'), /quant/i, 'Quant is no share target or shortcut');
    assert.doesNotMatch(read('index.html'), /quant\.html|href="\/quant"/, 'the SPA does not link it');
  });

  it('has its own build entry, matcher and size budget, out of the SPA and Hunter lines', () => {
    assert.match(build, /entryPoints: \{ quant: join\(SRC, "js\/quant\/main\.js"\) \}/);
    assert.match(build, /const isQuantAsset = \(rel\) => \/\^quant-\/\.test\(rel\);/);
    const budget = build.match(/const QUANT_BUDGETS_KIB = \{ js: (\d+), css: (\d+) \};/);
    assert.ok(budget, 'QUANT_BUDGETS_KIB is declared');
    assert.ok(Number(budget[1]) > 0 && Number(budget[1]) < 400, 'a real JS ceiling');
    assert.ok(Number(budget[2]) > 0 && Number(budget[2]) < 60, 'a real CSS ceiling');
    assert.match(build, /\["quant ", QUANT_BUDGETS_KIB, isQuantAsset\]/);
    assert.match(build, /\["", BUDGETS_KIB, \(rel\) => !isHunterAsset\(rel\) && !isQuantAsset\(rel\)\]/, 'the SPA line never counts quant-*');
    assert.match(build, /"hunter\.css", "quant\.css"\]/, 'quant.css is built');
    assert.match(build, /rel === "quant\.html" && \(text\.includes\("js\/quant\/main\.js"\)/, 'an unrewritten entry fails the build');
  });

  it('names only glyphs the self-hosted Font Awesome subset ships', () => {
    const shipped = new Set([...read('fonts.css').matchAll(/\.fa-([a-z0-9-]+)/g)].map((match) => match[1]));
    const dir = new URL('../js/quant/', import.meta.url);
    const used = new Set();
    for (const name of readdirSync(dir).filter((file) => file.endsWith('.js'))) {
      const code = readFileSync(new URL(name, dir), 'utf8');
      for (const match of code.matchAll(/(?:iconName|icon)\s*[:(]\s*"([a-z0-9-]+)"/g)) used.add(match[1]);
      // A badge's glyph: its third argument, or a [text, tone, glyph] / [tone, glyph] table entry.
      for (const match of code.matchAll(/,\s*"(?:ok|warn|danger|muted|new|live)",\s*"([a-z0-9-]+)"\s*[\])]/g)) used.add(match[1]);
      for (const match of code.matchAll(/\["(?:ok|warn|danger|muted)", "([a-z0-9-]+)"\]/g)) used.add(match[1]);
      for (const match of code.matchAll(/(?:error|warn|ok): "([a-z0-9-]+)"/g)) used.add(match[1]);
    }
    for (const match of html.matchAll(/fa-([a-z0-9-]+)/g)) if (!['solid', 'regular', 'brands'].includes(match[1])) used.add(match[1]);
    assert.ok(used.size > 10);
    for (const glyph of used) assert.ok(shipped.has(glyph), `fa-${glyph} is not in the vendored subset`);
  });
});

describe('Quant gate (R51, R42-R43)', () => {
  useQuantDom();
  let main;

  before(async () => {
    main = await import('../js/quant/main.js');
  });

  const quantCalls = () => harness.calls.filter((call) => call.url.pathname.startsWith('/api/quant/'));
  const shown = () => [...document.querySelectorAll('.admin-state, .admin-shell')].filter((node) => !node.hidden).map((node) => node.id);

  it('shows sign-in, and asks nothing, when signed out', async () => {
    localStorage.clear();
    await main.initQuantPage();
    assert.deepEqual(shown(), ['quant-state-signin']);
    assert.deepEqual(harness.calls.filter((call) => call.url.pathname !== '/api/theme'), []);
    assert.equal($('nav-login-btn').getAttribute('href'), '/');
  });

  it('refuses a superuser before any /quant request: admin only', async () => {
    route('GET /api/auth/me', ok({ username: 'staff', email: 'staff@example.com', role: 'superuser' }));
    await main.initQuantPage();
    assert.deepEqual(shown(), ['quant-state-unavailable']);
    assert.deepEqual(quantCalls(), []);
    assert.equal($('quant-panel-overview').childElementCount, 0, 'no control is drawn');
    assert.equal(document.getElementById('nav-quant-btn'), null, 'the account menu offers no Quant link');
  });

  it('shows "Quant is not available" on a 404 (feature off) or a 403 "Not permitted."', async () => {
    route('GET /api/auth/me', ok({ username: 'owner', email: 'owner@example.com', role: 'admin' }));
    route('GET /api/quant/overview', fail(404, 'Not Found'));
    await main.initQuantPage();
    assert.deepEqual(shown(), ['quant-state-unavailable']);
    assert.match($('quant-state-unavailable').textContent, /Quant is not available/);
    assert.equal($('quant-panel-overview').childElementCount, 0);

    route('GET /api/quant/overview', fail(403, 'Not permitted.'));
    await main.initQuantPage();
    assert.deepEqual(shown(), ['quant-state-unavailable']);
    assert.equal($('quant-panel-overview').childElementCount, 0);
  });

  it('admits the admin and draws the overview with honest empty states', async () => {
    admitAdmin(OVERVIEW());
    await main.initQuantPage();
    await settle();
    assert.deepEqual(shown(), ['quant-state-content']);
    const panel = $('quant-panel-overview');
    assert.match(panel.textContent, /Kill switch/);
    assert.match(panel.textContent, /Released: trading allowed/);
    assert.match(panel.textContent, /Paper trading disabled on the server/);
    assert.match(panel.textContent, /No paper ledger yet/);
    assert.match(panel.textContent, /No risk events/);
    assert.match(panel.textContent, /No heartbeat yet/);
    assert.match(panel.textContent, /No deployments yet/);
    assert.equal(document.getElementById('nav-quant-btn').getAttribute('aria-current'), 'page');
    assert.equal(harness.calls.filter((call) => call.url.pathname === '/api/quant/overview').length, 1, 'the gate probe is the overview');
  });

  it('drops a superseded admission and shows the unavailable state when a data route refuses', async () => {
    admitAdmin(OVERVIEW());
    route('GET /api/quant/data/health', fail(403, 'Not permitted.'));
    await main.initQuantPage();
    $('quant-tab-data').click();
    await settle();
    // The refusal re-runs the gate, which now refuses too.
    assert.deepEqual(shown(), ['quant-state-unavailable']);
    assert.equal($('quant-panel-data').childElementCount, 0, 'the refused tab holds nothing');
  });
});
