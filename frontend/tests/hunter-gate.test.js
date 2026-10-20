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

const METRICS = {
  days: 30, response_rate: 0.25,
  funnel: { tailored: 4, submitted: 4, responded: 1, interviewing: 0, offer: 0, rejected: 0, ghosted: 1 },
  by_apply_mode: [], by_rewrite_level: [{ key: '2', submitted: 4, responded: 1, response_rate: 0.25 }],
  by_source: [], by_master_variant: [],
};

const TAB_ORDER = ['pipeline', 'resumes', 'profile', 'answers', 'mail', 'vault', 'searches', 'dashboard', 'network', 'prep'];

describe('Hunter page gate (R26)', () => {
  let dom;
  let initHunterPage;
  let TABS;
  let ctx;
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
    if (path === '/api/hunter/setup') return ok({ profile_ready: true, profile_missing: [], active_resume: { id: 'd1', name: 'Resume' }, resumes: 1, core_answers: { answered: 14, total: 14, missing: [] }, mail: { connected: true, state: 'active', provider: 'gmail_oauth' }, applications: 1, complete: true });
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
    ({ initHunterPage, TABS, ctx } = await import('../js/hunter/hunter.js'));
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
      assert.deepEqual([...hunterCalls()].sort(), ['/api/hunter/applications', '/api/hunter/follow-ups', '/api/hunter/setup', '/api/hunter/suggestions']);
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
    respond = staff('admin', { '/api/hunter/metrics': () => ok(METRICS) });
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

  /* R43: the shell. */
  const admit = async (overrides = {}) => {
    localStorage.setItem(ACCESS_TOKEN_KEY, 'token');
    respond = staff('admin', overrides);
    await initHunterPage();
    await settle();
  };
  /* Counts pushState and replaceState, then hands both back to History. */
  const spyHistory = () => {
    const history = dom.window.history;
    const counts = { push: 0, replace: 0 };
    const { pushState, replaceState } = history;
    history.pushState = function (...args) {
      counts.push += 1;
      return pushState.apply(this, args);
    };
    history.replaceState = function (...args) {
      counts.replace += 1;
      return replaceState.apply(this, args);
    };
    counts.restore = () => {
      delete history.pushState;
      delete history.replaceState;
    };
    return counts;
  };
  const metricsCalls = () => paths().filter((path) => path === '/api/hunter/metrics').length;

  it('orders the tabs Home, Resumes, Profile, Answers, Email, Vault, Searches, Insights, Network, Prep (R43, R122, R123)', () => {
    assert.deepEqual(TABS, TAB_ORDER);
    const tabs = [...document.querySelectorAll('#hunter-tabs [role=tab]')];
    assert.deepEqual(tabs.map((tab) => tab.dataset.tab), TAB_ORDER);
    assert.deepEqual(tabs.map((tab) => tab.textContent.trim()),
      ['Home', 'Resumes', 'Profile', 'Answers', 'Email', 'Vault', 'Searches', 'Insights', 'Network', 'Prep']);
    const panels = [...document.querySelectorAll('.hunter-shell [role=tabpanel]')];
    assert.deepEqual(panels.map((panel) => panel.id), TAB_ORDER.map((id) => `hunter-panel-${id}`));
    // The ids are unchanged: Home is still #pipeline, Insights still #dashboard.
    assert.ok($('hunter-tab-pipeline') && $('hunter-panel-dashboard'));
  });

  it('puts a labelled phone select outside the tab strip and the header, in tab order (R43)', () => {
    const select = $('hunter-tab-select');
    assert.equal(select.closest('#hunter-tabs'), null);
    assert.equal(select.closest('#header'), null);
    assert.ok(select.closest('.hunter-shell'));
    assert.equal(document.querySelector('label[for="hunter-tab-select"]').textContent.trim(), 'Choose section');
    assert.deepEqual([...select.options].map((option) => option.value), TAB_ORDER);
  });

  it('swaps the strip for the select at 768px or in portrait (R43)', () => {
    const css = readFileSync(new URL('../hunter.css', import.meta.url), 'utf8');
    assert.match(css, /@media \(width <= 768px\), \(orientation: portrait\) \{\s*\.hunter-tab-select-wrap \{\s*display: block;/);
    // Ten tabs: the select also takes over below 1,180px.
    assert.match(css, /@media \(width <= 1180px\) \{\s*\.hunter-tab-select-wrap \{\s*display: block;/);
  });

  it('opens Network filtered to a company and Prep with an application, pushing history (R122, R123)', async () => {
    await admit();
    const seen = [];
    const base = respond;
    respond = (url, init) => {
      seen.push(`${url.pathname}${url.search}`);
      if (url.pathname === '/api/hunter/contacts') return ok({ items: [] });
      if (url.pathname === '/api/hunter/prep/sessions' || url.pathname === '/api/hunter/prep/briefs') return ok({ items: [] });
      return base(url, init);
    };
    await ctx.openNetwork({ company_key: 'acme', company: 'Acme' });
    await settle();
    assert.equal(dom.window.location.hash, '#network');
    assert.equal(visible('hunter-panel-network'), true);
    assert.ok(seen.includes('/api/hunter/contacts?company_key=acme'));
    assert.match($('hunter-panel-network').textContent, /Showing contacts at Acme/);

    await ctx.openPrep('a1');
    await settle();
    assert.equal(dom.window.location.hash, '#prep');
    assert.equal(visible('hunter-panel-prep'), true);
    assert.equal($('hunter-prep-application').value, 'a1');
    assert.ok(seen.includes('/api/hunter/prep/sessions?application_id=a1'));
    assert.match($('hunter-panel-prep').textContent, /Practice sessions/);
  });

  it('pushes history for a click and the select, and replaces it for arrow keys (R43)', async () => {
    await admit();
    const history = spyHistory();
    try {
      $('hunter-tab-resumes').click();
      assert.deepEqual([history.push, history.replace], [1, 0]);
      assert.equal(dom.window.location.hash, '#resumes');

      $('hunter-tab-resumes').dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      assert.deepEqual([history.push, history.replace], [1, 1]);
      assert.equal($('hunter-tab-profile').getAttribute('aria-selected'), 'true');
      assert.equal(document.activeElement, $('hunter-tab-profile'));
      assert.equal(dom.window.location.hash, '#profile');

      const select = $('hunter-tab-select');
      select.value = 'vault';
      select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      assert.deepEqual([history.push, history.replace], [2, 1]);
      assert.equal($('hunter-tab-vault').getAttribute('aria-selected'), 'true');
      assert.notEqual(document.activeElement, $('hunter-tab-vault'), 'the select never moves focus');
    } finally {
      history.restore();
    }
    await settle();
  });

  it('selects a tab once for Back, through hashchange alone, and writes no history (R43)', async () => {
    await admit();
    const tab = $('hunter-tab-searches');
    const records = [];
    const observer = new dom.window.MutationObserver((list) => records.push(...list));
    observer.observe(tab, { attributes: true, attributeFilter: ['aria-selected'] });
    dom.window.history.replaceState(null, '', '/hunter.html#searches');
    const history = spyHistory();
    try {
      // A browser fires both on a fragment traversal.
      dom.window.dispatchEvent(new dom.window.Event('popstate'));
      dom.window.dispatchEvent(new dom.window.Event('hashchange'));
      await settle();
      records.push(...observer.takeRecords());
      assert.equal(records.length, 1);
      assert.equal(tab.getAttribute('aria-selected'), 'true');
      assert.equal(visible('hunter-panel-searches'), true);
      assert.deepEqual([history.push, history.replace], [0, 0]);
    } finally {
      observer.disconnect();
      history.restore();
    }
  });

  it('reloads a tab on its next selection after ctx.invalidate (R43)', async () => {
    await admit({ '/api/hunter/metrics': () => ok(METRICS) });
    $('hunter-tab-dashboard').click();
    await settle();
    $('hunter-tab-pipeline').click();
    $('hunter-tab-dashboard').click();
    await settle();
    assert.equal(metricsCalls(), 1, 'a second selection is served from the lazy-load cache');

    ctx.invalidate('dashboard');
    $('hunter-tab-pipeline').click();
    $('hunter-tab-dashboard').click();
    await settle();
    assert.equal(metricsCalls(), 2);
  });

  it('lets a tab cancel Refresh, and drops that hook on sign-out without calling it (R43)', async () => {
    await admit({ '/api/hunter/metrics': () => ok(METRICS) });
    $('hunter-tab-dashboard').click();
    await settle();
    const seen = [];
    ctx.setBeforeRefresh((tabId) => {
      seen.push(tabId);
      return false;
    });
    $('hunter-refresh').click();
    await settle();
    assert.deepEqual(seen, ['dashboard']);
    assert.equal(metricsCalls(), 1);

    await initHunterPage();
    await settle();
    assert.deepEqual(seen, ['dashboard'], 'clearPrivateContent never calls the hook');
    $('hunter-tab-dashboard').click();
    await settle();
    $('hunter-refresh').click();
    await settle();
    assert.deepEqual(seen, ['dashboard']);
    assert.equal(metricsCalls(), 3);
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
