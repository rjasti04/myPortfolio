import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert';
import { JSDOM } from 'jsdom';

/* The admin-only aggregate panel on its dedicated page. Activity remains
  scoped to the signed-in visitor's own session. */

const AUTH_TOKEN_KEY = 'rj_access_token';

describe('Owner analytics panel', () => {
  let dom;
  let initOwnerAnalytics;
  let respond;
  let calls;

  before(async () => {
    dom = new JSDOM('<!DOCTYPE html><html><body><div id="act-owner" hidden></div></body></html>', {
      url: 'http://localhost:8080/',
    });
    global.window = dom.window;
    global.document = dom.window.document;
    global.localStorage = dom.window.localStorage;
    global.HTMLElement = dom.window.HTMLElement;
    global.fetch = async (url) => {
      calls.push(String(url));
      return respond(String(url));
    };
    ({ initOwnerAnalytics } = await import('../js/owner-analytics.js'));
  });

  after(() => {
    delete global.window;
    delete global.document;
    delete global.localStorage;
    delete global.HTMLElement;
    delete global.fetch;
  });

  beforeEach(() => {
    calls = [];
    dom.window.localStorage.clear();
    const root = document.getElementById('act-owner');
    root.hidden = true;
    root.replaceChildren();
  });

  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const status = (code) => ({ ok: false, status: code, json: async () => ({}) });

  const FIXTURES = {
    overview: {
      window_days: 30, sessions: 12, distinct_ips: 9, active_sessions: 1,
      devices: [{ device: 'desktop', count: 8 }, { device: 'mobile', count: 4 }],
      event_types: [{ type: 'page_view', count: 40 }, { type: 'click', count: 12 }],
      daily_events: [{ day: '2026-09-01', count: 20 }],
    },
    funnel: {
      window_days: 30, total_hits: 40,
      steps: [{ path: '/#resume', hits: 25, sessions: 8, share: 0.62 }],
      transitions: [{ from: '/#resume', to: '/#contact', weight: 6 }],
    },
    commands: {
      window_days: 30,
      commands: [
        { command: 'skills', runs: 9, sessions: 5, recognised: 9 },
        { command: '__unknown__', runs: 3, sessions: 3, recognised: 0 },
      ],
    },
    llm: {
      window_days: 30, turns: 20, input_tokens: 5000, output_tokens: 1800,
      cache_read_tokens: 400, cache_creation_tokens: 100, cache_hits: 15,
      cache_hit_rate: 0.75, mean_latency_ms: 812.4,
      by_model: [{ model_id: 'test-model', turns: 20, input_tokens: 5000, output_tokens: 1800 }],
    },
  };

  const serveAll = () => (url) => {
    const key = Object.keys(FIXTURES).find((k) => url.includes(`/analytics/${k}`));
    return key ? ok(FIXTURES[key]) : status(404);
  };

  it('asks for nothing when signed out', async () => {
    respond = serveAll();
    await initOwnerAnalytics();
    assert.equal(calls.length, 0);
    assert.equal(document.getElementById('act-owner').hidden, true);
  });

  it('stays hidden for a signed-in visitor who is not the owner', async () => {
    dom.window.localStorage.setItem(AUTH_TOKEN_KEY, 'token');
    respond = () => status(403);
    await initOwnerAnalytics();
    const root = document.getElementById('act-owner');
    assert.equal(root.hidden, true, 'a 403 must leave the section as a visitor sees it');
    assert.equal(root.textContent, '', 'and must not ship an empty shell');
  });

  it('renders every aggregate panel for a superuser', async () => {
    dom.window.localStorage.setItem(AUTH_TOKEN_KEY, 'token');
    respond = serveAll();
    await initOwnerAnalytics();

    const root = document.getElementById('act-owner');
    assert.equal(root.hidden, false);
    const titles = [...root.querySelectorAll('.act-owner-card-title')].map((n) => n.textContent);
    assert.deepEqual(titles, [
      'Reach', 'Event mix', 'Where visitors go', 'Terminal commands', 'Devices', 'Bedrock usage',
    ]);
    assert.equal(root.querySelectorAll('.act-owner-metrics .act-owner-stat-label').length, 4);
    assert.equal(root.querySelector('.act-owner-body').children[1].className, 'act-owner-grid');
    assert.match(root.textContent, /12/);          // sessions
    assert.match(root.textContent, /\/#resume/);   // reused renderPaths output
    assert.match(root.textContent, /75%/);         // cache hit rate
  });

  it('requests and renders IP activity only for admins', async () => {
    dom.window.localStorage.setItem(AUTH_TOKEN_KEY, 'token');
    respond = (url) => {
      if (url.includes('/analytics/ip-activity')) {
        return ok({
          window_days: 30,
          total_events: 4,
          total_ips: 2,
          offset: 0,
          limit: 25,
          items: [{
            ip_address: '203.0.113.8',
            last_activity_at: '2026-09-27T10:00:00Z',
            activity_count: 3,
            share: 0.75,
          }],
        });
      }
      const key = Object.keys(FIXTURES).find((item) => url.includes(`/analytics/${item}`));
      return key ? ok(FIXTURES[key]) : status(404);
    };
    await initOwnerAnalytics({ isAdmin: true });

    assert.equal(calls.some((url) => url.includes('/analytics/ip-activity')), true);
    assert.match(document.getElementById('act-owner').textContent, /203\.0\.113\.8/);
    assert.match(document.getElementById('act-owner').textContent, /75\.0%/);
  });

  it('paginates IP activity through the API without reloading other panels', async () => {
    dom.window.localStorage.setItem(AUTH_TOKEN_KEY, 'token');
    const totalIps = 30;
    respond = (url) => {
      if (url.includes('/analytics/ip-activity')) {
        const { offset, limit } = Object.fromEntries(new URL(url).searchParams);
        const start = Number(offset);
        const pageSize = Number(limit);
        return ok({
          window_days: 30,
          total_events: totalIps,
          total_ips: totalIps,
          offset: start,
          limit: pageSize,
          items: Array.from({ length: Math.min(pageSize, totalIps - start) }, (_, index) => ({
            ip_address: `203.0.113.${start + index + 1}`,
            last_activity_at: '2026-09-27T10:00:00Z',
            activity_count: 1,
            share: 1 / totalIps,
          })),
        });
      }
      const key = Object.keys(FIXTURES).find((item) => url.includes(`/analytics/${item}`));
      return key ? ok(FIXTURES[key]) : status(404);
    };
    await initOwnerAnalytics({ isAdmin: true });

    assert.equal(
      document.querySelector('.act-owner-ip-table tbody tr:first-child .act-owner-ip-address').textContent,
      '203.0.113.1'
    );
    assert.equal(calls.filter((url) => url.includes('/analytics/')).length, 5);
    document.querySelector('.act-owner-page-btn:not(:disabled)').click();
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.ok(calls.some((url) => url.includes('offset=25&limit=25')));
    assert.equal(
      document.querySelector('.act-owner-ip-table tbody tr:first-child .act-owner-ip-address').textContent,
      '203.0.113.26'
    );
    assert.match(document.querySelector('.act-owner-page-status').textContent, /Page 2 of 2/);
    assert.equal(calls.filter((url) => url.includes('/analytics/')).length, 6);
  });

  it('flags commands that were typed but not recognised', async () => {
    dom.window.localStorage.setItem(AUTH_TOKEN_KEY, 'token');
    respond = serveAll();
    await initOwnerAnalytics();
    // A command typed but not recognised is a feature request in disguise.
    assert.match(document.getElementById('act-owner').textContent, /not recognised/);
  });

  it('reports a failed panel instead of rendering it as zeroes', async () => {
    dom.window.localStorage.setItem(AUTH_TOKEN_KEY, 'token');
    const all = serveAll();
    respond = (url) => (url.includes('/analytics/llm') ? status(500) : all(url));
    await initOwnerAnalytics();

    const failed = document.querySelector('.act-owner-card--error');
    assert.ok(failed, 'a 500 must not be painted as a measurement');
    assert.equal(failed.querySelector('.act-owner-empty').getAttribute('role'), 'alert');
    // The panels that did load are unaffected.
    assert.match(document.getElementById('act-owner').textContent, /Reach/);
  });

  it('requests every panel over the same window, and can change it', async () => {
    dom.window.localStorage.setItem(AUTH_TOKEN_KEY, 'token');
    respond = serveAll();
    await initOwnerAnalytics();
    assert.equal(calls.filter((u) => u.includes('days=30')).length, 4);

    calls.length = 0;
    document.querySelector('.act-owner-window-btn[data-days="90"]')
      .dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(calls.filter((u) => u.includes('days=90')).length, 4);
  });

  it('paints only the latest window when an earlier one answers last (C14)', async () => {
    dom.window.localStorage.setItem(AUTH_TOKEN_KEY, 'token');
    // Each window reports a different reach, so the painted figure says which
    // answer won. The 90-day query is held until after the 7-day one lands.
    let releaseSlow;
    const slow = new Promise((resolve) => { releaseSlow = resolve; });
    respond = async (url) => {
      const days = Number(new URL(url).searchParams.get('days'));
      if (days === 90) await slow;
      const key = Object.keys(FIXTURES).find((k) => url.includes(`/analytics/${k}`));
      if (!key) return status(404);
      const body = key === 'overview' ? { ...FIXTURES.overview, window_days: days, sessions: 1000 + days } : FIXTURES[key];
      return ok(body);
    };
    await initOwnerAnalytics();
    const click = (d) => document.querySelector(`.act-owner-window-btn[data-days="${d}"]`)
      .dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

    click(90);
    await tick();
    click(7);
    await tick();
    releaseSlow();
    await tick();

    const root = document.getElementById('act-owner');
    assert.match(root.textContent, /1,?007/, 'the 7-day figures are painted');
    assert.doesNotMatch(root.textContent, /1,?090/, 'the stale 90-day answer is discarded');
    assert.equal(
      document.querySelector('.act-owner-window-btn[aria-pressed="true"]').dataset.days, '7'
    );
    assert.equal(root.dataset.busy, 'false');
  });

  it('takes the panel down on sign-out', async () => {
    dom.window.localStorage.setItem(AUTH_TOKEN_KEY, 'token');
    respond = serveAll();
    await initOwnerAnalytics();
    assert.equal(document.getElementById('act-owner').hidden, false);

    // Whoever is at the browser next must not see the previous owner's figures.
    dom.window.localStorage.clear();
    await initOwnerAnalytics();
    const root = document.getElementById('act-owner');
    assert.equal(root.hidden, true);
    assert.equal(root.textContent, '');
  });
});
