import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

/* The Activity section's two tabs, on the real index.html markup: Session
   activity by default, and App activity - the admin page's Overview over the
   /analytics/app routes - for a signed-in account only. */

const ACCESS_TOKEN_KEY = 'rj_access_token';
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

const REPORTS = {
  overview: { sessions: 5, distinct_ips: 4, active_sessions: 1, event_types: [], devices: [], daily_events: [] },
  funnel: { total_hits: 0, steps: [], transitions: [] },
  commands: { commands: [] },
  llm: { turns: 0, input_tokens: 0, output_tokens: 0, cache_hit_rate: 0, mean_latency_ms: null, by_model: [] },
};

describe('Activity tabs', () => {
  let dom;
  let calls;
  let respond;

  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const status = (code) => ({ ok: false, status: code, json: async () => ({}) });
  const $ = (id) => document.getElementById(id);
  const visible = (id) => !$(id).hidden;
  const reports = (url) => {
    const key = Object.keys(REPORTS).find((name) => url.pathname.endsWith(`/analytics/app/${name}`));
    return key ? ok(REPORTS[key]) : status(404);
  };
  const appCalls = () => calls.filter((url) => url.pathname.includes('/analytics/app/'));
  const key = (name) => $('act-tabs').dispatchEvent(
    new dom.window.KeyboardEvent('keydown', { key: name, bubbles: true })
  );

  before(async () => {
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    dom = new JSDOM(html, { url: 'https://rjasti.com/', pretendToBeVisual: true });
    global.window = dom.window;
    global.document = dom.window.document;
    global.localStorage = dom.window.localStorage;
    global.sessionStorage = dom.window.sessionStorage;
    global.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    global.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
    global.MutationObserver = dom.window.MutationObserver;
    global.HTMLElement = dom.window.HTMLElement;
    global.Element = dom.window.Element;
    global.Event = dom.window.Event;
    dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    calls = [];
    respond = () => status(404);
    global.fetch = async (url) => {
      const parsed = new URL(String(url));
      calls.push(parsed);
      return respond(parsed);
    };
    const { initActivity } = await import('../js/activity.js');
    initActivity();
  });

  after(() => {
    dom.window.close();
    for (const name of ['window', 'document', 'localStorage', 'sessionStorage', 'getComputedStyle',
      'requestAnimationFrame', 'MutationObserver', 'HTMLElement', 'Element', 'Event', 'fetch']) {
      delete global[name];
    }
  });

  beforeEach(() => {
    calls.length = 0;
    respond = reports;
  });

  it('opens on Session activity, with App activity hidden', () => {
    assert.equal($('act-tab-session').getAttribute('aria-selected'), 'true');
    assert.equal(visible('act-panel-session'), true);
    assert.equal(visible('act-panel-app'), false);
    assert.equal($('act-tab-app').tabIndex, -1);
    assert.equal($('admin-css').hasAttribute('disabled'), true, 'the report styles wait for the tab');
  });

  it('asks a signed-out visitor to sign in, and requests nothing', async () => {
    let asked = 0;
    window.addEventListener('request-login-modal', () => { asked += 1; });

    $('act-tab-app').click();
    await settle();

    assert.equal(visible('act-panel-app'), true);
    assert.equal(visible('act-panel-session'), false);
    assert.equal($('act-tab-app').getAttribute('aria-selected'), 'true');
    assert.equal(visible('app-act-signin'), true);
    assert.equal(visible('app-act-controls'), false);
    assert.deepEqual(appCalls(), []);
    assert.equal($('admin-css').hasAttribute('disabled'), true, 'no account, no stylesheet');

    $('app-act-signin-btn').click();
    assert.equal(asked, 1);
  });

  it('loads the overview from the signed-in routes once someone signs in', async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, 'member-token');
    window.dispatchEvent(new Event('auth-changed'));
    await settle();
    // The report waits for its stylesheet, which this tab switches on.
    assert.equal($('admin-css').hasAttribute('disabled'), false);
    $('admin-css').dispatchEvent(new Event('load'));
    await settle();

    assert.equal(visible('app-act-signin'), false);
    assert.equal(visible('app-act-controls'), true);
    assert.deepEqual(
      appCalls().map((url) => `${url.pathname.split('/').at(-1)}?${url.searchParams}`).sort(),
      ['commands?days=30', 'funnel?days=30', 'llm?days=30', 'overview?days=30']
    );
    assert.equal(calls.some((url) => url.pathname.includes('/admin/')), false);
    assert.match($('app-act-overview').textContent, /Distinct IPs/);
    assert.match($('app-act-updated').textContent, /^Updated /);
  });

  it('reloads for a new window, and not for the same one', async () => {
    $('app-act-window').querySelector('[data-days="7"]').click();
    await settle();
    assert.equal(appCalls().length, 4);
    assert.ok(appCalls().every((url) => url.searchParams.get('days') === '7'));
    assert.equal($('app-act-window').querySelector('[data-days="7"]').getAttribute('aria-pressed'), 'true');

    calls.length = 0;
    key('ArrowLeft');
    assert.equal(document.activeElement, $('act-tab-session'));
    assert.equal(visible('act-panel-session'), true);
    key('End');
    await settle();
    assert.equal(document.activeElement, $('act-tab-app'));
    assert.deepEqual(appCalls(), [], 'figures already on screen are not refetched');
  });

  it('clears every figure on sign-out', async () => {
    localStorage.removeItem(ACCESS_TOKEN_KEY);
    window.dispatchEvent(new Event('auth-changed'));
    await settle();

    assert.equal(visible('app-act-signin'), true);
    assert.equal(visible('app-act-controls'), false);
    assert.equal($('app-act-overview').childElementCount, 0);
    assert.equal($('app-act-updated').textContent, '');
  });

  it('treats a refused token as signed out', async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, 'stale-token');
    // A 401 on the refresh too, so auth.js gives the token up.
    respond = () => status(401);
    window.dispatchEvent(new Event('auth-changed'));
    await settle();

    assert.equal(visible('app-act-signin'), true);
    assert.equal($('app-act-overview').childElementCount, 0);
  });
});
