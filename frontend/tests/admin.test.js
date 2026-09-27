import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const ACCESS_TOKEN_KEY = 'rj_access_token';

describe('Admin page access', () => {
  let dom;
  let initAdminPage;
  let calls;
  let respond;

  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const status = (code) => ({ ok: false, status: code, json: async () => ({}) });

  before(async () => {
    const html = readFileSync(new URL('../admin.html', import.meta.url), 'utf8');
    dom = new JSDOM(html, { url: 'https://rjasti.com/admin' });
    global.window = dom.window;
    global.document = dom.window.document;
    global.localStorage = dom.window.localStorage;
    calls = [];
    respond = () => status(404);
    global.fetch = async (url) => {
      const path = new URL(String(url)).pathname;
      calls.push(path);
      return respond(path);
    };
    ({ initAdminPage } = await import('../js/admin.js'));
    document.dispatchEvent(new dom.window.Event('DOMContentLoaded'));
  });

  after(() => {
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.localStorage;
    delete global.fetch;
  });

  beforeEach(() => {
    calls.length = 0;
    respond = () => status(404);
    localStorage.clear();
    document.getElementById('admin-nav-auth').hidden = true;
    const panel = document.getElementById('act-owner');
    panel.hidden = true;
    panel.replaceChildren();
  });

  it('shows sign-in state without requesting protected data when signed out', async () => {
    await initAdminPage();

    assert.equal(document.getElementById('admin-state-signin').hidden, false);
    assert.equal(document.getElementById('admin-nav-auth').hidden, true);
    assert.deepEqual(calls, []);
  });

  it('shows a retry state when role verification is unavailable', async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, 'saved-token');
    respond = (path) => path.endsWith('/auth/me') ? status(503) : status(404);

    await initAdminPage();

    assert.equal(document.getElementById('admin-state-error').hidden, false);
    assert.deepEqual(calls.map((path) => path.split('/').at(-1)), ['me']);
  });

  it('denies non-admin roles before requesting analytics', async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, 'user-token');
    respond = (path) => path.endsWith('/auth/me')
      ? ok({ username: 'visitor', email: 'visitor@example.com', role: 'user' })
      : status(403);

    await initAdminPage();

    assert.equal(document.getElementById('admin-state-denied').hidden, false);
    assert.equal(document.getElementById('admin-nav-auth').hidden, true);
    assert.deepEqual(calls.map((path) => path.split('/').at(-1)), ['me']);
  });

  it('shows analytics only after admin role confirmation', async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, 'admin-token');
    const reports = {
      overview: { sessions: 5, distinct_ips: 4, active_sessions: 1, event_types: [], devices: [] },
      funnel: { steps: [], transitions: [] },
      commands: { commands: [] },
      llm: { turns: 0, input_tokens: 0, output_tokens: 0, cache_hit_rate: 0, mean_latency_ms: null },
    };
    respond = (path) => {
      if (path.endsWith('/auth/me')) {
        return ok({ username: 'owner', email: 'owner@example.com', role: 'admin' });
      }
      const endpoint = Object.keys(reports).find((key) => path.endsWith(`/analytics/${key}`));
      return endpoint ? ok(reports[endpoint]) : status(404);
    };

    await initAdminPage();

    assert.equal(document.getElementById('admin-state-content').hidden, false);
    assert.equal(document.getElementById('admin-nav-auth').hidden, false);
    assert.equal(document.getElementById('act-owner').hidden, false);
    assert.equal(calls[0].endsWith('/auth/me'), true);
    assert.equal(calls.filter((path) => path.includes('/admin/analytics/')).length, 4);
  });

  it('keeps owner analytics off Activity and mounts it on the private page', () => {
    const activityHtml = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    const activityJs = readFileSync(new URL('../js/activity.js', import.meta.url), 'utf8');
    const adminHtml = readFileSync(new URL('../admin.html', import.meta.url), 'utf8');

    assert.doesNotMatch(activityHtml, /id="act-owner"/);
    assert.doesNotMatch(activityJs, /owner-analytics|initOwnerAnalytics/);
    assert.match(adminHtml, /id="act-owner"/);
  });
});