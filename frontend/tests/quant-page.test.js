import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import * as harness from './quant-test-helpers.js';
import { $, DEPLOYMENT, ID, NOW, OVERVIEW, admitAdmin, byText, fail, ok, route, settle, useQuantDom } from './quant-test-helpers.js';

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

  it('refuses a superuser without Quant before any /quant request (R24)', async () => {
    route('GET /api/auth/me', ok({
      username: 'staff', email: 'staff@example.com', role: 'superuser',
      permissions: ['owner_analytics', 'client_errors', 'visitor_ips', 'hunter'],
    }));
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

  it('shows the admin no research notice (R24: the admin\'s page is unchanged)', async () => {
    admitAdmin(OVERVIEW());
    await main.initQuantPage();
    await settle();
    assert.equal($('quant-research-note').hidden, true);
    assert.ok(byText($('quant-panel-overview'), 'button', 'Engage kill switch'));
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
    // R84: the staff nav's Quant link is this page, shown and current.
    const navQuant = $('nav-menu-quant');
    assert.equal(navQuant.hidden, false);
    assert.equal(navQuant.getAttribute('aria-current'), 'page');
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

  /* R24 (.claude/specs/2026-12-12-superuser-permissions.md): a superuser granted
   Quant gets research access - a notice, and no trading control on any tab. */
describe('Quant research access (R24)', () => {
  let main;
  let stepUp;

  const TRADING = /^(Activate on paper|Pause|Stop and hold|Stop and liquidate|Liquidate now|Engage kill switch|Release kill switch|Save account limits|Save portfolio limits|Save budgets|Acknowledge)$/;
  const tradingButtons = (root) => [...root.querySelectorAll('button')].filter((button) => TRADING.test(button.textContent.trim()));
  const admitResearcher = (overview = OVERVIEW()) => {
    route('GET /api/auth/me', ok({ username: 'staff', email: 'staff@example.com', role: 'superuser', permissions: ['quant'], is_totp_enabled: true }));
    route('GET /api/quant/overview', ok(overview));
  };

  before(async () => {
    main = await import('../js/quant/main.js');
    stepUp = await import('../js/quant/step-up.js');
  });

  it('admits a superuser holding Quant, with a Research access notice and no kill switch control', async () => {
    admitResearcher(OVERVIEW({ controls: { kill_switch_engaged: true, engaged_at: NOW, engaged_by: 'owner', engaged_reason: 'test', released_at: null, updated_at: NOW } }));
    assert.equal(await main.initQuantPage(), true);
    await settle();
    assert.equal($('quant-state-content').hidden, false);
    assert.equal($('quant-research-note').hidden, false);
    assert.match($('quant-research-note').textContent, /Research access/);
    assert.match($('quant-role-badge').textContent, /Superuser/);
    const overview = $('quant-panel-overview');
    assert.match(overview.textContent, /Engaged: no new orders/, 'the state is shown');
    assert.deepEqual(tradingButtons(overview), []);
    assert.equal($('nav-menu-hunter').hidden, true, 'no Hunter link without Hunter');
    assert.equal(document.getElementById('nav-admin-btn'), null);
    assert.equal(document.getElementById('nav-quant-btn').getAttribute('aria-current'), 'page');
  });

  it('offers shadow but no activate, pause or stop on a deployment', async () => {
    admitResearcher();
    route('GET /api/quant/deployments', ok({ deployments: [] }));
    route(`GET /api/quant/deployments/${ID}`, ok(DEPLOYMENT({ status: 'shadow', stage: 'shadow', active_version: 1 })));
    await main.initQuantPage();
    main.ctx.openDeployment(ID);
    await settle();
    const panel = $('quant-panel-deployments');
    assert.ok(byText(panel, 'button', 'Start in shadow'));
    assert.deepEqual(tradingButtons(panel), []);
    assert.match(panel.textContent, /stay with the site owner/);
  });

  it('offers no shadow on a paused deployment, because from there it resumes (security review)', async () => {
    admitResearcher();
    route('GET /api/quant/deployments', ok({ deployments: [] }));
    route(`GET /api/quant/deployments/${ID}`, ok(DEPLOYMENT({ status: 'paused', stage: 'paused', mode: 'shadow', active_version: 1 })));
    await main.initQuantPage();
    main.ctx.openDeployment(ID);
    await settle();
    const panel = $('quant-panel-deployments');
    assert.ok(!byText(panel, 'button', 'Start in shadow'), 'resuming stays with the owner');
    assert.deepEqual(tradingButtons(panel), []);
    assert.match(panel.textContent, /paused\. Resuming, activating and stopping stay with the site owner/);
  });

  it('shows limits and budgets as text, with no field or save, and alerts with no Acknowledge', async () => {
    admitResearcher();
    route('GET /api/quant/limits', ok({ limits: { total_capital_cap: 1000, max_order_notional: 100, max_daily_notional: 200, max_active_deployments: 2, account_vol_target: 0.1 }, allocated_total: 0, active_deployments: 0 }));
    route('GET /api/quant/portfolio-limits', ok({ limits: [{ limit_key: 'max_gross', direction: 'max', soft: null, hard: null, default_soft: 1, default_hard: 1.5, is_default: true }] }));
    route('GET /api/quant/budgets', ok({ account_vol_target: 0.1, budgets: [] }));
    route('GET /api/quant/alerts', ok({
      alerts: [{ id: '77777777-7777-4777-8777-777777777777', severity: 'P1', kind: 'heartbeat_stale', source: 'api', deployment_id: null,
        title: 'Worker heartbeat is stale', detail: null, first_seen_at: NOW, last_seen_at: NOW, occurrences: 1, acknowledged_at: null, note: null }],
      open_count: 1,
    }));
    await main.initQuantPage();
    main.ctx.openTab('limits');
    await settle();
    const limits = $('quant-panel-limits');
    assert.match(limits.textContent, /Account-wide limits/);
    assert.equal(limits.querySelector('input, textarea'), null, 'no edit control');
    assert.deepEqual(tradingButtons(limits), []);

    main.ctx.openTab('alerts');
    await settle();
    const alerts = $('quant-panel-alerts');
    assert.match(alerts.textContent, /Worker heartbeat is stale/);
    assert.deepEqual(tradingButtons(alerts), []);
    assert.equal(alerts.querySelector('textarea'), null);
  });

  it('never opens step-up for research access', async () => {
    const refusal = { ok: false, status: 403, code: 'step_up_required' };
    let asked = 0;
    const result = await stepUp.withStepUp({ role: 'superuser', permissions: ['quant'] }, async () => {
      asked += 1;
      return refusal;
    });
    assert.equal(result, refusal);
    assert.equal(asked, 1, 'no retry');
    assert.equal(document.getElementById('quant-stepup'), null, 'no dialog');
  });
});

  describe('Quant console P2: names, times and the Overview table (R147-R150)', () => {
    let main;
    let dom$;

    before(async () => {
      main = await import('../js/quant/main.js');
      dom$ = await import('../js/quant/dom.js');
    });

    it('R147: prints times in New York time with "ET", a session date unshifted, and "—" for nothing', () => {
      const plain = (text) => text.replace(/\s/g, ' ');
      assert.equal(plain(dom$.formatDate('2026-11-30T12:00:00Z')), 'Nov 30, 2026, 7:00 AM ET');
      assert.equal(plain(dom$.formatDate('2026-07-01T03:30:00')), 'Jun 30, 2026, 11:30 PM ET', 'naive UTC, in daylight time');
      assert.equal(dom$.formatDate('2026-11-30T12:00:00Z', { time: false }), 'Nov 30, 2026');
      assert.equal(dom$.formatDate('2026-03-01'), 'Mar 1, 2026', 'a session date is that calendar day, with no time');
      assert.equal(dom$.formatDate(null), '—');
      assert.equal(dom$.formatDate(''), '—');
    });

    it('R147: shows a version\'s config hash as 12 characters with the whole hash on hover', async () => {
      admitAdmin();
      route('GET /api/quant/deployments', ok({ deployments: [] }));
      route(`GET /api/quant/deployments/${ID}`, ok(DEPLOYMENT()));
      await main.initQuantPage();
      main.ctx.openDeployment(ID);
      await settle();
      const hash = $('quant-panel-deployments').querySelector('abbr.quant-hash');
      assert.equal(hash.textContent, 'abc123def456');
      assert.equal(hash.title, 'abc123def4567890');
      assert.match($('quant-panel-deployments').textContent, /ET/);
    });
  });
});

/* The tab strip and the wizard's steps scroll sideways on a phone. jsdom has
   no layout, so each test gives the strip and the node a geometry. */
describe('Quant strips: revealInStrip', () => {
  useQuantDom();
  let main;
  let dom;

  before(async () => {
    main = await import('../js/quant/main.js');
    dom = await import('../js/quant/dom.js');
  });

  /** A strip `width` wide showing scrollWidth `content`, and a child at [left, right). */
  function rig(strip, node, { width, content, left, right }) {
    Object.defineProperty(strip, 'clientWidth', { configurable: true, get: () => width });
    Object.defineProperty(strip, 'scrollWidth', { configurable: true, get: () => content });
    strip.getBoundingClientRect = () => ({ left: 0, right: width, top: 0, bottom: 40, width, height: 40 });
    node.getBoundingClientRect = () => ({ left, right, top: 0, bottom: 40, width: right - left, height: 40 });
  }

  function strip(className, count, current) {
    const list = document.createElement('ol');
    list.className = className;
    for (let i = 0; i < count; i += 1) {
      const item = document.createElement('li');
      item.className = i === current ? 'quant-step is-current' : 'quant-step';
      list.appendChild(item);
    }
    return list;
  }

  it('scrolls just far enough to show a node past either edge, and leaves a strip that fits alone', () => {
    const list = strip('quant-steps', 3, 2);
    document.body.appendChild(list);
    const node = list.children[2];

    rig(list, node, { width: 300, content: 900, left: 380, right: 480 });
    dom.revealInStrip(node);
    assert.equal(list.scrollLeft, 180, 'right overhang: 480 - 300');

    list.scrollLeft = 400;
    rig(list, node, { width: 300, content: 900, left: -50, right: 50 });
    dom.revealInStrip(node);
    assert.equal(list.scrollLeft, 350, 'left overhang: 50 back');

    list.scrollLeft = 0;
    rig(list, node, { width: 300, content: 300, left: 380, right: 480 });
    dom.revealInStrip(node);
    assert.equal(list.scrollLeft, 0, 'a strip that does not overflow is left alone');

    dom.revealInStrip(null);
    list.remove();
  });

  it('selectTab reveals the wizard step drawn while its panel was hidden', async () => {
    admitAdmin(OVERVIEW());
    await main.initQuantPage();
    await settle();
    const panel = $('quant-panel-new');
    assert.equal(panel.hidden, true);
    // A draft resumed while another tab was showing: its step strip was drawn hidden.
    const list = strip('quant-steps', 10, 4);
    panel.replaceChildren(list);
    rig(list, list.children[4], { width: 328, content: 1244, left: 456, right: 616 });

    main.selectTab('new', { history: 'none' });
    assert.equal(panel.hidden, false);
    assert.equal(list.scrollLeft, 288, 'step 5 scrolled into view once its panel shows');
    await settle();
  });
});
