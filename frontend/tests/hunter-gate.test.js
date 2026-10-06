import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { JSDOM } from 'jsdom';

/* R26 (.claude/specs/2026-10-03-hunter.md): /hunter.html admits only the admin
   and superusers from /auth/me, makes no /hunter request for anyone else,
   renders server text as text, and writes every API URL in the literal
   `${API_BASE}/hunter/...` form the backend contract test greps for. */

const ACCESS_TOKEN_KEY = 'rj_access_token';
const settle = async () => {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 2));
};

const APPLICATIONS = {
  items: [
    {
      id: 'a1', posting_id: 'p1', status: 'needs_input', status_changed_at: null, block_reason: 'jd_text_required',
      target: 'greenhouse', title: '<img src=x onerror=alert(1)>', company: 'Acme', apply_url: null,
      fit_score: 81, rewrite_level: 2, apply_mode_at_decision: null, submitted_at: null, ghosted: false, version: 1,
    },
    {
      id: 'a2', posting_id: 'p2', status: 'submitted', status_changed_at: null, block_reason: null,
      target: 'lever', title: 'Data Engineer', company: 'Globex', apply_url: null,
      fit_score: null, rewrite_level: 1, apply_mode_at_decision: 'copilot', submitted_at: null, ghosted: true, version: 4,
    },
  ],
  counts: { needs_input: 1, submitted: 7 },
};

describe('Hunter page gate (R26)', () => {
  let dom;
  let initHunterPage;
  let calls;
  let respond;

  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const status = (code, detail) => ({ ok: false, status: code, json: async () => (detail ? { detail } : {}) });
  const $ = (id) => document.getElementById(id);
  const visible = (id) => !$(id).hidden;
  const paths = () => calls.map((call) => call.url.pathname);
  const hunterCalls = () => paths().filter((path) => path.includes('/hunter'));

  const staff = (role, overrides = {}) => (url) => {
    const path = url.pathname;
    if (path.endsWith('/auth/me')) return ok({ username: 'owner', email: 'owner@example.com', role, is_totp_enabled: false });
    if (path.endsWith('/auth/logout')) return ok({});
    if (overrides[path]) return overrides[path](url);
    if (path === '/api/hunter/setup') return ok({ profile_ready: true, active_resume: { id: 'd1', label: 'Resume' }, resumes: 1, core_answers: { answered: 14, total: 14 }, mail: { connected: true, state: 'active' }, applications: 1 });
    if (path === '/api/hunter/applications') return ok(APPLICATIONS);
    if (path === '/api/hunter/suggestions') return ok({ items: [] });
    return status(404);
  };

  before(async () => {
    const html = readFileSync(new URL('../hunter.html', import.meta.url), 'utf8');
    dom = new JSDOM(html, { url: 'https://rjasti.com/hunter.html', pretendToBeVisual: true });
    global.window = dom.window;
    global.document = dom.window.document;
    global.localStorage = dom.window.localStorage;
    global.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    global.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
    global.MutationObserver = dom.window.MutationObserver;
    global.Element = dom.window.Element;
    global.AbortController = dom.window.AbortController;
    global.Event = dom.window.Event;
    dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    dom.window.scrollTo = () => {};
    calls = [];
    respond = () => status(404);
    global.fetch = async (url, init = {}) => {
      const parsed = new URL(String(url));
      calls.push({ url: parsed, method: init.method || 'GET', body: init.body });
      return respond(parsed, init);
    };
    ({ initHunterPage } = await import('../js/hunter/hunter.js'));
    document.dispatchEvent(new dom.window.Event('DOMContentLoaded'));
    await settle();
  });

  after(() => {
    dom.window.close();
    for (const name of ['window', 'document', 'localStorage', 'getComputedStyle', 'requestAnimationFrame',
      'MutationObserver', 'Element', 'AbortController', 'Event', 'fetch']) {
      delete global[name];
    }
  });

  beforeEach(() => {
    calls.length = 0;
    respond = () => status(404);
    localStorage.clear();
    dom.window.history.replaceState(null, '', '/hunter.html');
  });

  it('shows the sign-in state, and asks for nothing, when signed out', async () => {
    await initHunterPage();
    assert.equal(visible('hunter-state-signin'), true);
    assert.equal(visible('hunter-state-content'), false);
    assert.deepEqual(calls, []);
  });

  for (const role of ['user', 'viewer', undefined]) {
    it(`denies role ${role} and makes no /hunter request`, async () => {
      localStorage.setItem(ACCESS_TOKEN_KEY, 'token');
      respond = staff(role);

      const admitted = await initHunterPage();
      await settle();

      assert.equal(admitted, false);
      assert.equal(visible('hunter-state-denied'), true);
      assert.equal(visible('hunter-state-content'), false);
      assert.deepEqual(paths(), ['/api/auth/me']);
      assert.deepEqual(hunterCalls(), []);
      assert.equal($('hunter-panel-pipeline').textContent, '');
    });
  }

  it('shows the retry state, with no /hunter request, when /auth/me fails', async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, 'token');
    respond = (url) => (url.pathname.endsWith('/auth/me') ? status(503) : status(404));
    await initHunterPage();
    assert.equal(visible('hunter-state-error'), true);
    assert.deepEqual(hunterCalls(), []);
  });

  for (const role of ['admin', 'superuser']) {
    it(`admits ${role} and loads only the opening tab, after /auth/me`, async () => {
      localStorage.setItem(ACCESS_TOKEN_KEY, 'token');
      respond = staff(role);

      const admitted = await initHunterPage();
      await settle();

      assert.equal(admitted, true);
      assert.equal(visible('hunter-state-content'), true);
      assert.equal(paths()[0], '/api/auth/me');
      assert.deepEqual([...hunterCalls()].sort(), ['/api/hunter/applications', '/api/hunter/setup', '/api/hunter/suggestions']);
      assert.match($('hunter-role-badge').textContent, role === 'admin' ? /Admin/ : /Superuser/);
      assert.equal($('nav-hunter-btn').getAttribute('aria-current'), 'page');
    });
  }

  it('renders server-provided text as text, never as markup', async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, 'token');
    respond = staff('superuser');
    await initHunterPage();
    await settle();

    const panel = $('hunter-panel-pipeline');
    assert.equal(panel.querySelector('img'), null);
    assert.ok(panel.textContent.includes('<img src=x onerror=alert(1)>'));
    // The server's counts head the columns, not the length of the page.
    const submitted = panel.querySelector('.hunter-column[data-status="submitted"] .hunter-count');
    assert.equal(submitted.textContent, '7');
    assert.ok(panel.querySelector('#hunter-needs-input').textContent.includes('Paste the job description'));
  });

  it('loads a tab only when it is opened', async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, 'token');
    respond = staff('admin', { '/api/hunter/metrics': () => ok({
      days: 30, response_rate: 0.25,
      funnel: { tailored: 4, submitted: 4, responded: 1, interviewing: 0, offer: 0, rejected: 0, ghosted: 1 },
      by_apply_mode: [], by_rewrite_level: [{ key: '2', submitted: 4, responded: 1, response_rate: 0.25 }],
      by_source: [], by_master_variant: [],
    }) });
    await initHunterPage();
    await settle();
    assert.equal(hunterCalls().includes('/api/hunter/metrics'), false);

    $('hunter-tab-dashboard').click();
    await settle();
    assert.equal(visible('hunter-panel-dashboard'), true);
    assert.equal($('hunter-tab-dashboard').getAttribute('aria-selected'), 'true');
    const metrics = calls.find((call) => call.url.pathname === '/api/hunter/metrics');
    assert.equal(metrics.url.searchParams.get('days'), '30');
    assert.match($('hunter-panel-dashboard').textContent, /25\.0%/);
    assert.equal(dom.window.location.hash, '#dashboard');
  });

  it('shows the denied state, without looping, when a Hunter route refuses', async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, 'token');
    respond = staff('superuser', { '/api/hunter/applications': () => status(403) });
    await initHunterPage();
    await settle();
    assert.equal(visible('hunter-state-denied'), true);
    assert.equal(paths().filter((path) => path.endsWith('/auth/me')).length, 2);
    assert.equal($('hunter-panel-pipeline').textContent, '');
  });

  it('wears admin.html\'s header, control for control', () => {
    const parse = (name) => new JSDOM(readFileSync(new URL(`../${name}`, import.meta.url), 'utf8')).window.document;
    const squash = (node) => node.outerHTML.replace(/\s+/g, ' ').trim();
    assert.equal(squash(parse('hunter.html').getElementById('header')), squash(parse('admin.html').getElementById('header')));
  });

  describe('module source', () => {
    const dir = new URL('../js/hunter/', import.meta.url);
    const sources = readdirSync(dir).filter((name) => name.endsWith('.js'))
      .map((name) => [name, readFileSync(new URL(name, dir), 'utf8')]);
    const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

    it('never writes markup', () => {
      for (const [name, text] of sources) {
        assert.doesNotMatch(code(text), /innerHTML|outerHTML\s*=|insertAdjacentHTML|document\.write/, name);
      }
    });

    it('writes every /hunter URL as a literal ${API_BASE}/hunter/... template', () => {
      let count = 0;
      for (const [name, text] of sources) {
        for (const match of code(text).matchAll(/\/hunter\//g)) {
          const before = code(text).slice(Math.max(0, match.index - 11), match.index);
          assert.equal(before, '${API_BASE}', `${name}: a /hunter/ URL not in the \${API_BASE} form`);
          count += 1;
        }
      }
      assert.ok(count >= 30, `expected the full route set, found ${count} URLs`);
    });

    it('stores nothing in web storage', () => {
      for (const [name, text] of sources) {
        assert.doesNotMatch(code(text), /localStorage|sessionStorage|indexedDB/, name);
      }
    });
  });
});
