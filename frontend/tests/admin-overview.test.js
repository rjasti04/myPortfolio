import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert';
import { JSDOM } from 'jsdom';

/* The admin page's Overview tab: the four aggregate panels, open to the admin
   and to superusers. admin.js owns the role gate; this module owns the
   figures, their failure states and the stale-window guard. */

describe('Admin overview tab', () => {
  let dom;
  let createOverview;
  let respond;
  let calls;
  let root;
  let denied;
  let overview;

  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const status = (code) => ({ ok: false, status: code, json: async () => ({}) });
  const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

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
        { command: '<b>sudo</b>', runs: 3, sessions: 3, recognised: 0 },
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

  before(async () => {
    dom = new JSDOM('<!DOCTYPE html><html><body><div id="panel"></div></body></html>', {
      url: 'http://localhost:8080/admin',
    });
    global.window = dom.window;
    global.document = dom.window.document;
    global.localStorage = dom.window.localStorage;
    global.fetch = async (url) => {
      calls.push(String(url));
      return respond(String(url));
    };
    ({ createOverview } = await import('../js/admin-overview.js'));
  });

  after(() => {
    delete global.window;
    delete global.document;
    delete global.localStorage;
    delete global.fetch;
  });

  beforeEach(() => {
    calls = [];
    denied = 0;
    root = document.getElementById('panel');
    root.replaceChildren();
    dom.window.localStorage.setItem('rj_access_token', 'token');
    overview = createOverview(root, { onDenied: () => { denied += 1; } });
  });

  it('paints every panel, headline figures first', async () => {
    respond = serveAll();
    await overview.load(30);

    const titles = [...root.querySelectorAll('.admin-card-title')].map((n) => n.textContent);
    assert.deepEqual(titles, ['Event mix', 'Where visitors go', 'Terminal commands', 'Devices', 'AI usage']);
    const kpis = Object.fromEntries(
      [...root.querySelectorAll('.admin-kpis .admin-kpi')].map((tile) => [
        tile.querySelector('.admin-kpi-label').textContent,
        tile.querySelector('.admin-kpi-value').textContent,
      ])
    );
    assert.deepEqual(kpis, {
      Sessions: '12', 'Distinct IPs': '9', 'Live now': '1', Events: '52', 'AI turns': '20',
    });
    assert.match(root.textContent, /\/#resume/);
    assert.match(root.textContent, /then \/#contact/);
    assert.match(root.textContent, /75%/);
    assert.match(root.textContent, /812 ms/);
    assert.equal(denied, 0);
  });

  it('renders visitor-typed text as text', async () => {
    respond = serveAll();
    await overview.load(30);
    assert.equal(root.querySelector('b'), null);
    assert.match(root.textContent, /<b>sudo<\/b>/);
  });

  it('flags commands that were typed but not recognised', async () => {
    respond = serveAll();
    await overview.load(30);
    // A command typed but not recognised is a feature request in disguise.
    assert.match(root.textContent, /1 command was typed but not recognised/);
  });

  it('reports a failed panel instead of painting zeroes, and can retry it', async () => {
    const all = serveAll();
    respond = (url) => (url.includes('/analytics/llm') ? status(500) : all(url));
    await overview.load(30);

    const failed = root.querySelector('.admin-card--error');
    assert.ok(failed, 'a 500 must not be painted as a measurement');
    assert.equal(failed.querySelector('[role="alert"]').textContent, 'Could not load this panel.');
    const aiTile = [...root.querySelectorAll('.admin-kpis .admin-kpi')].at(-1);
    assert.equal(aiTile.querySelector('.admin-kpi-value').textContent, '—');
    assert.match(root.textContent, /Event mix/);

    respond = serveAll();
    calls = [];
    failed.querySelector('button').click();
    await tick();
    assert.equal(root.querySelector('.admin-card--error'), null);
    assert.equal(calls.filter((url) => url.includes('days=30')).length, 4);
  });

  it('asks every panel for the same window', async () => {
    respond = serveAll();
    await overview.load(90);
    assert.equal(calls.length, 4);
    assert.ok(calls.every((url) => url.includes('days=90')));
  });

  it('paints only the latest window when an earlier one answers last (C14)', async () => {
    let releaseSlow;
    const slow = new Promise((resolve) => { releaseSlow = resolve; });
    respond = async (url) => {
      const days = Number(new URL(url).searchParams.get('days'));
      if (days === 90) await slow;
      const key = Object.keys(FIXTURES).find((k) => url.includes(`/analytics/${k}`));
      const body = key === 'overview' ? { ...FIXTURES.overview, sessions: 1000 + days } : FIXTURES[key];
      return ok(body);
    };

    const stale = overview.load(90);
    await tick();
    await overview.load(7);
    releaseSlow();
    assert.equal(await stale, false, 'the stale answer reports that it was dropped');

    assert.match(root.textContent, /1,?007/, 'the 7-day figures are painted');
    assert.doesNotMatch(root.textContent, /1,?090/, 'the stale 90-day answer is discarded');
    assert.equal(root.dataset.busy, 'false');
  });

  it('clears itself and hands back when the API refuses', async () => {
    respond = serveAll();
    await overview.load(30);
    assert.notEqual(root.textContent, '');

    respond = (url) => (url.includes('/analytics/funnel') ? status(403) : serveAll()(url));
    await overview.load(30);
    assert.equal(root.textContent, '', 'no partial aggregate may stay on screen');
    assert.equal(denied, 1);
  });

  it('clear() empties the tab and drops an answer still in flight', async () => {
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    respond = async (url) => {
      await held;
      return serveAll()(url);
    };
    const pending = overview.load(30);
    overview.clear();
    release();
    assert.equal(await pending, false);
    assert.equal(root.textContent, '');
  });

  it('does not paginate cards when items fit within the page size', async () => {
    respond = serveAll();
    await overview.load(30);
    const pagers = root.querySelectorAll('.admin-grid--3 .admin-pager');
    assert.equal(pagers.length, 0, 'cards with <= 5 items should not show pagers');
  });

  it('paginates cards in admin-grid--3 when items exceed page size', async () => {
    const manyEvents = Array.from({ length: 7 }, (_, i) => ({
      type: `event_${i + 1}`,
      count: (7 - i) * 10,
    }));
    respond = (url) => {
      if (url.includes('/analytics/overview')) {
        return ok({ ...FIXTURES.overview, event_types: manyEvents });
      }
      return serveAll()(url);
    };
    await overview.load(30);

    const eventCard = root.querySelectorAll('.admin-grid--3 .admin-card')[0];
    const pager = eventCard.querySelector('.admin-pager');
    assert.ok(pager, 'card with > 5 items must render a pager');

    const range = pager.querySelector('.admin-pager-range');
    assert.match(range.textContent, /1–5 of 7/);

    const prevBtn = pager.querySelectorAll('button')[0];
    const nextBtn = pager.querySelectorAll('button')[1];
    assert.equal(prevBtn.disabled, true);
    assert.equal(nextBtn.disabled, false);

    let labels = [...eventCard.querySelectorAll('.admin-bar-label')].map((el) => el.textContent);
    assert.deepEqual(labels, ['event_1', 'event_2', 'event_3', 'event_4', 'event_5']);

    // Advance to page 2
    nextBtn.click();
    const pagerPage2 = eventCard.querySelector('.admin-pager');
    assert.match(pagerPage2.querySelector('.admin-pager-range').textContent, /6–7 of 7/);
    const prevBtn2 = pagerPage2.querySelectorAll('button')[0];
    const nextBtn2 = pagerPage2.querySelectorAll('button')[1];
    assert.equal(prevBtn2.disabled, false);
    assert.equal(nextBtn2.disabled, true);

    labels = [...eventCard.querySelectorAll('.admin-bar-label')].map((el) => el.textContent);
    assert.deepEqual(labels, ['event_6', 'event_7']);

    // Return to page 1
    prevBtn2.click();
    const pagerPage1 = eventCard.querySelector('.admin-pager');
    assert.match(pagerPage1.querySelector('.admin-pager-range').textContent, /1–5 of 7/);
    assert.equal(pagerPage1.querySelectorAll('button')[0].disabled, true);
    assert.equal(pagerPage1.querySelectorAll('button')[1].disabled, false);
    labels = [...eventCard.querySelectorAll('.admin-bar-label')].map((el) => el.textContent);
    assert.deepEqual(labels, ['event_1', 'event_2', 'event_3', 'event_4', 'event_5']);
  });
});
