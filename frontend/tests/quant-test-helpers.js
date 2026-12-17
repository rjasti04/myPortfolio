import { before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

/* Shared setup for the quant-*.test.js files: quant.html in jsdom, a routed
   fetch stub, and fixtures in the shapes of server/schemas/quant.py. Not
   named *.test.js, so `npm test` never runs it on its own. Each test file
   runs in its own process, so the state below is per file. */

export const settle = async (rounds = 40) => {
  for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

export let dom;
export let calls;
let routes;

export const ok = (body, status = 200) => ({ ok: true, status, json: async () => body });
export const fail = (status, detail) => ({ ok: false, status, json: async () => (detail === undefined ? {} : { detail }) });
export const bodyOf = (call) => (typeof call.init.body === 'string' ? JSON.parse(call.init.body) : call.init.body);
export const find = (method, path) => calls.filter((call) => call.method === method && call.url.pathname === path);

/** routes: { 'GET /api/quant/overview': response | (call) => response | [responses...] } */
export function route(key, handler) {
  routes[key] = handler;
}

/** `click()` runs jsdom's activation behaviour: a radio checks, a submit submits. */
export function click(node) {
  if (typeof node.click === 'function') node.click();
  else node.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
}

export function type(node, value) {
  node.value = value;
  node.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  node.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
}

export function key(node, name, init = {}) {
  node.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init }));
}

export const byText = (root, selector, text) =>
  [...root.querySelectorAll(selector)].find((node) => node.textContent.replace(/\s+/g, ' ').trim().includes(text));

const GLOBALS = ['window', 'document', 'localStorage', 'sessionStorage', 'getComputedStyle', 'requestAnimationFrame',
  'MutationObserver', 'Element', 'AbortController', 'Event', 'fetch'];

/** Loads quant.html into jsdom and routes fetch. Call once, at the top of a file. */
export function useQuantDom() {
  before(() => {
    const html = readFileSync(new URL('../quant.html', import.meta.url), 'utf8');
    dom = new JSDOM(html, { url: 'https://rjasti.com/quant.html', pretendToBeVisual: true });
    global.window = dom.window;
    global.document = dom.window.document;
    global.localStorage = dom.window.localStorage;
    global.sessionStorage = dom.window.sessionStorage;
    global.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    global.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
    global.MutationObserver = dom.window.MutationObserver;
    global.Element = dom.window.Element;
    global.AbortController = dom.window.AbortController;
    global.Event = dom.window.Event;
    dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    dom.window.scrollTo = () => {};
    calls = [];
    routes = {};
    global.fetch = async (url, init = {}) => {
      const parsed = new URL(String(url));
      const call = { url: parsed, method: init.method || 'GET', init };
      calls.push(call);
      const handler = routes[`${call.method} ${parsed.pathname}`];
      if (!handler) return fail(404);
      const answer = typeof handler === 'function' ? handler(call) : handler;
      return Array.isArray(answer) ? answer.shift() : answer;
    };
  });

  after(async () => {
    // List polls and the relative-time ticker outlive a test (R135): stop them before the
    // window goes, or a timer fires into a closed document.
    (await import('../js/quant/api.js')).stopPolls();
    (await import('../js/quant/dom.js')).stopLiveAges();
    dom.window.close();
    for (const name of GLOBALS) delete global[name];
  });

  beforeEach(() => {
    calls.length = 0;
    // The wizard checks a list preset at the Universe step (R136): unless a test says
    // otherwise, every preset passes as frozen.
    routes = { 'POST /api/quant/universe/check': (call) => ok(UNIVERSE_CHECK({ preset: bodyOf(call).universe?.preset ?? null })) };
    localStorage.clear();
    localStorage.setItem('rj_access_token', 'admin-token');
    dom.window.history.replaceState(null, '', '/quant.html');
  });
}

export const $ = (id) => dom.window.document.getElementById(id);

/** Routes /auth/me and /quant/overview for an admin. */
export function admitAdmin(overview = OVERVIEW()) {
  route('GET /api/auth/me', ok({ username: 'owner', email: 'owner@example.com', role: 'admin', is_totp_enabled: true }));
  route('GET /api/quant/overview', ok(overview));
}

// --- fixtures (server/schemas/quant.py) ------------------------------------------------

export const ID = '11111111-1111-4111-8111-111111111111';
export const VERSION_ID = '22222222-2222-4222-8222-222222222222';
export const RUN_ID = '33333333-3333-4333-8333-333333333333';
export const JOB_ID = '44444444-4444-4444-8444-444444444444';
export const SNAPSHOT_ID = '55555555-5555-4555-8555-555555555555';
export const NOW = '2026-11-30T12:00:00Z';

export const CATALOG = () => ({
  templates: [
    {
      key: 'momentum_rotation',
      label: 'T3',
      name: 'Momentum rotation',
      family: 'trend',
      universe_kind: 'list',
      min_tickers: 6,
      max_tickers: 40,
      schedule: 'monthly',
      warmup_sessions: 252,
      defaults: { top_k: 3, window_multiplier: 1, weighting: 'equal', tranches: 1, x1_slot_crash: false, q1_consistency: false },
      params_schema: {
        title: 'MomentumRotationParams',
        type: 'object',
        properties: {
          top_k: { type: 'integer', minimum: 1, maximum: 15, default: 3, title: 'Top K' },
          window_multiplier: { type: 'number', minimum: 0.5, maximum: 1.5, default: 1, title: 'Window Multiplier' },
          weighting: { enum: ['equal', 'invvol'], type: 'string', default: 'equal', title: 'Weighting' },
          tranches: { enum: [1, 2, 4], type: 'integer', default: 1, title: 'Tranches' },
          x1_slot_crash: { type: 'boolean', default: false, title: 'X1 Slot Crash' },
          q1_consistency: { type: 'boolean', default: false, title: 'Q1 Consistency' },
        },
      },
      optional_rules: [
        { id: 'X1', param: 'x1_slot_crash', name: 'Slot crash exit', summary: 'Exit a slot after a crash.' },
        { id: 'Q1', param: 'q1_consistency', name: 'Consistency filter', summary: 'Require consistent momentum.' },
      ],
      edge_source: 'Cross-sectional momentum across asset classes.',
      persists_because: 'Investors under-react to slow news.',
      fails_when: 'Sharp reversals after crashes.',
      refuses_cash_like: true,
      backtest_only_short: false,
    },
  ],
  preregistration: {
    gate_defaults: { dsr_min: 0.95, pbo_max: 0.2, heatmap_cell_r_min: 0.5 },
    gate_directions: { dsr_min: 'min', pbo_max: 'max', heatmap_cell_r_min: 'min' },
    hypothesis_min: 20,
    hypothesis_max: 4000,
    max_metrics: 40,
    metric_name_max: 100,
    source_max: 500,
  },
  asset_classes: ['equity', 'bond', 'commodity', 'real_estate', 'currency', 'cash', 'other'],
});

/* `UniverseCheckOut` (R136) for a preset that passes; `derivable` is the R137 offer. */
export const UNIVERSE_CHECK = (overrides = {}) => ({
  valid: true,
  kind: 'preset',
  preset: 'multi_asset_20',
  hindsight_selected: false,
  tickers: PRESETS().presets[0].tickers,
  asset_classes: {},
  refusals: [],
  warnings: [],
  derivable: null,
  reference_as_of: '2026-11-27',
  ...overrides,
});

export const PRESETS = () => ({
  presets: [
    {
      key: 'multi_asset_20',
      name: 'Multi-asset 20',
      kind: 'list',
      created: '2026-11-30',
      description: 'Twenty liquid funds across asset classes.',
      tickers: ['SPY', 'IWM', 'EFA', 'EEM', 'EWJ', 'VNQ', 'RWX', 'TLT', 'IEF', 'SHY', 'LQD', 'HYG', 'TIP', 'EMB', 'BWX', 'GLD', 'SLV', 'DBC', 'USO', 'UUP'],
      asset_classes: { SPY: 'equity' },
      templates: ['momentum_rotation'],
    },
  ],
});

const RISK = {
  stop_loss_pct: null,
  trailing_stop_kind: null,
  trailing_stop_value: null,
  reentry_cooldown_sessions: 5,
  losing_stop_cooldown_sessions: 31,
  stop_check: 'close',
  drawdown_ladder: true,
  active_breakdown: true,
  breakdown_multiple: 1.25,
  daily_loss_pct: 0.05,
  vol_breach_multiple: 1.5,
  is_default: true,
  updated_at: null,
};

export const SUMMARY = (overrides = {}) => ({
  id: RUN_ID,
  deployment_id: ID,
  deployment_name: 'Momentum test',
  deployment_version_id: VERSION_ID,
  version: 1,
  config_hash: 'abc123def4567890',
  matches_version: true,
  status: 'succeeded',
  verdict: 'unvalidated',
  sensitivity_status: 'done',
  snapshot_id: SNAPSHOT_ID,
  snapshot_session_date: '2026-11-27',
  start_date: '2006-01-03',
  end_date: '2021-12-31',
  metrics: { sharpe: 0.71, cagr: 0.068, max_dd: -0.21, dsr: 0.91, psr_zero: 0.97, n_trials: 4 },
  hindsight_selected: false,
  created_at: NOW,
  finished_at: NOW,
  ...overrides,
});

export const DEPLOYMENT = (overrides = {}) => ({
  id: ID,
  name: 'Momentum test',
  template: 'momentum_rotation',
  template_label: 'T3',
  family: 'trend',
  status: 'draft',
  stage: 'draft',
  mode: 'shadow',
  universe_kind: 'preset',
  universe_preset: 'multi_asset_20',
  schedule: 'monthly',
  current_version: {
    id: VERSION_ID,
    version: 1,
    params: { top_k: 4, window_multiplier: 1, weighting: 'equal', tranches: 1, x1_slot_crash: true, q1_consistency: false },
    changed_from_default: ['top_k', 'x1_slot_crash'],
    enabled_optional_rules: ['X1'],
    tickers: ['SPY', 'IWM'],
    universe: { preset: 'multi_asset_20', preset_created: '2026-11-30', asset_classes: {} },
    config_hash: 'abc123def4567890',
    offline_trials: 0,
    hindsight_selected: false,
    preregistration: null,
    preregistered_at: null,
    created_at: NOW,
  },
  active_version: null,
  limits: null,
  risk: { ...RISK },
  budget: { budget_vol: null, cluster_override: null, is_default: true },
  paused_at: null,
  paused_by: null,
  pause_reason: null,
  activated_at: null,
  activation_label: null,
  activation_backtest_run_id: null,
  stopped_at: null,
  stop_mode: null,
  latest_backtest: null,
  holdout: null,
  readiness: {
    shadow: ['preregistration_missing', 'backtest_missing'],
    activate: ['preregistration_missing', 'backtest_missing', 'limits_missing', 'global_limits_missing'],
  },
  ramp: null,
  warnings: [],
  created_at: NOW,
  updated_at: NOW,
  ...overrides,
});

export const PLATEAU = (overrides = {}) => ({
  plateau: false,
  plateau_oat: true,
  plateau_heatmaps: false,
  plateau_joint: true,
  joint_positive_share: 0.94,
  joint_median_r: 0.81,
  tornado: [
    { param: 'top_k', metric: 'sharpe', values: [2, 3, 4], r: [0.8, 1, 0.9], passed: true },
    { param: 'window_multiplier', metric: 'sharpe', values: [0.8, 1, 1.2], r: [0.4, 1, 1.1], passed: false },
  ],
  heatmaps: [
    { name: 'costs_by_window', x: 'window_multiplier', y: 'cost_multiple', x_values: [0.8, 1, 1.2], y_values: [1, 2], r: [[0.9, 0.4], [1, 0.7], [1.1, 0.6]], share: 0.67, passed: true },
  ],
  ...overrides,
});

export const BACKTEST = (overrides = {}) => ({
  ...SUMMARY(),
  template: 'momentum_rotation',
  weekly_series: {
    dates: ['2020-01-03', '2020-01-10', '2020-01-17', '2020-01-24'],
    nav: [1, 1.02, 0.99, 1.04],
    frictionless_nav: [1, 1.021, 0.995, 1.046],
    drawdown: [0, 0, -0.029, 0],
  },
  diagnostics: { return_risk: { sharpe: 0.71, sortino: 0.95 }, costs: { cost_drag_bp: 41 } },
  // The worker's stored shape (protocol.finish_sensitivity): the reading sits under `plateau` (R134).
  sensitivity: {
    status: 'complete',
    template: 'momentum_rotation',
    n_points: 40,
    n_configs: 40,
    n_run: 40,
    default_key: 'top_k=3',
    plateau: PLATEAU(),
  },
  gate_results: [
    { name: 'dsr_min', value: 0.91, threshold: 0.95, passed: false, applicable: true, keys: ['dsr'], note: 'Deflated by 4 trials.' },
    { name: 'factor_alpha_t_min', value: null, threshold: 2, passed: null, applicable: false, keys: [], note: 'Trend template.' },
  ],
  error: null,
  preregistration: null,
  holdout: null,
  ...overrides,
});

export const JOB = (overrides = {}) => ({
  id: JOB_ID,
  kind: 'backtest',
  status: 'queued',
  priority: 5,
  progress: null,
  deployment_id: ID,
  error: null,
  result: null,
  created_at: NOW,
  started_at: null,
  finished_at: null,
  ...overrides,
});

export const OVERVIEW = (overrides = {}) => ({
  controls: { kill_switch_engaged: false, engaged_at: null, engaged_by: null, engaged_reason: null, released_at: null, updated_at: null },
  paper_trading_enabled: false,
  global_limits: null,
  allocated_total: 0,
  active_deployments: 0,
  deployments: [],
  equity: null,
  equity_date: null,
  traded_today: 0,
  open_alerts: 0,
  open_p1_alerts: 0,
  recent_risk_events: [],
  heartbeat: null,
  latest_snapshot: null,
  ...overrides,
});
