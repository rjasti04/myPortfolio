import { describe, it, before, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  $,
  BACKTEST,
  CATALOG,
  DEPLOYMENT,
  ID,
  JOB,
  JOB_ID,
  NOW,
  OVERVIEW,
  PLATEAU,
  PRESETS,
  RUN_ID,
  SUMMARY,
  admitAdmin,
  bodyOf,
  byText,
  click,
  dom,
  fail,
  find,
  ok,
  route,
  settle,
  type,
  useQuantDom,
} from './quant-test-helpers.js';

/* R88-R91 (.claude/specs/2026-11-28-quant.md, follow-up 2026-12-05): the
   fixes from the review of the Quant console - runs that never get a grid,
   polls that outlive a redraw, controls that could only end in a refusal,
   numbers printed in the wrong unit, and charts that clipped at phone width. */

useQuantDom();

const OLD_RUN = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const ALERT = {
  id: '77777777-7777-4777-8777-777777777777', severity: 'P1', kind: 'heartbeat_stale', source: 'api', deployment_id: null,
  title: 'Worker heartbeat is stale', detail: { age_seconds: 4000 }, first_seen_at: NOW, last_seen_at: NOW, occurrences: 3,
  acknowledged_at: null, note: null,
};
const LIST_ROW = {
  id: ID, name: 'Momentum test', template: 'momentum_rotation', template_label: 'T3', family: 'trend', stage: 'draft', mode: 'shadow',
  current_version: 1, active_version: null, activation_label: null, latest_verdict: null, allocated_capital: null,
  hindsight_selected: false, updated_at: NOW,
};
const WALK = { mode: 'walk_forward', verdict: null, sensitivity_status: 'none' };
let main;
let dom$;
let charts;
let limits;
let validation;
let api;

before(async () => {
  main = await import('../js/quant/main.js');
  validation = await import('../js/quant/validation.js');
  dom$ = await import('../js/quant/dom.js');
  charts = await import('../js/quant/charts.js');
  limits = await import('../js/quant/limits.js');
  api = await import('../js/quant/api.js');
  api.setPollTiming({ initial: 0, max: 0, factor: 1 });
});

const reads = (id) => find('GET', `/api/quant/backtests/${id}`).length;

describe('Quant review fixes: runs without a grid, and polls (R88)', () => {
  it('reports a walk-forward run as not judged, says why it has no grid, and does not poll it', async () => {
    admitAdmin();
    route('GET /api/quant/catalog', ok(CATALOG()));
    route('GET /api/quant/backtests', ok({ runs: [SUMMARY(WALK)] }));
    route(`GET /api/quant/backtests/${RUN_ID}`, ok(BACKTEST({ ...WALK, sensitivity: null })));
    await main.initQuantPage();
    click($('quant-tab-validation'));
    await settle(80);
    const host = $('quant-panel-validation');
    const head = host.querySelector('.quant-report-head').textContent;
    assert.match(head, /Verdict: not judged/);
    assert.doesNotMatch(head, /Pending/, 'a run no grid follows never reads as pending');
    assert.match(head, /Walk-forward run/);
    assert.match(host.textContent, /a walk-forward run is a stability check, so it gets no grid and no verdict/);
    assert.equal(host.querySelector('.quant-progress'), null, 'no progress bar for a grid that never comes');
    assert.equal(reads(RUN_ID), 1, 'read once, never polled');
    assert.match(host.querySelector('select').textContent, /Walk-forward run/, 'the picker names the mode');
  });

  it('labels a walk-forward run in the Backtests table: "Not judged", sensitivity "Not run"', async () => {
    admitAdmin();
    route('GET /api/quant/deployments', ok({ deployments: [] }));
    route('GET /api/quant/backtests', ok({ runs: [SUMMARY(WALK)] }));
    await main.initQuantPage();
    click($('quant-tab-backtests'));
    await settle();
    const row = $('quant-panel-backtests').querySelector('tbody tr');
    assert.match(row.textContent, /Walk-forward run/);
    assert.match(row.textContent, /Not judged/);
    assert.match(row.textContent, /Not run/);
    assert.doesNotMatch(row.textContent, /Pending|None/);
  });

  it('keeps polling a running run and redraws the report when it finishes', async () => {
    admitAdmin();
    route('GET /api/quant/catalog', ok(CATALOG()));
    const running = { status: 'running', verdict: null, sensitivity_status: 'pending', finished_at: null };
    route('GET /api/quant/backtests', ok({ runs: [SUMMARY(running)] }));
    route(`GET /api/quant/backtests/${RUN_ID}`, [ok(BACKTEST(running)), ok(BACKTEST(running)), ok(BACKTEST())]);
    await main.initQuantPage();
    click($('quant-tab-validation'));
    await settle(80);
    const host = $('quant-panel-validation');
    assert.equal(reads(RUN_ID), 3, 'polled until it settled, then stopped');
    assert.match(host.querySelector('.quant-report-head').textContent, /Verdict: Unvalidated/);
    assert.ok(host.querySelector('.quant-heat'), 'the finished report is drawn');
  });

  it('opens a run older than the newest 50 by id instead of showing another one', async () => {
    admitAdmin();
    route('GET /api/quant/catalog', ok(CATALOG()));
    route('GET /api/quant/backtests', ok({ runs: [SUMMARY()] }));
    route(`GET /api/quant/backtests/${OLD_RUN}`, ok(BACKTEST({ id: OLD_RUN, deployment_name: 'Old test' })));
    route(`GET /api/quant/backtests/${RUN_ID}`, ok(BACKTEST()));
    await main.initQuantPage();
    main.ctx.openRun(OLD_RUN);
    await settle(80);
    const host = $('quant-panel-validation');
    assert.equal(host.querySelector('.quant-report').dataset.runId, OLD_RUN);
    assert.match(host.querySelector('.quant-report-title').textContent, /Old test/);
    const options = [...host.querySelectorAll('select option')].map((option) => option.value);
    assert.deepEqual(options, [OLD_RUN, RUN_ID], 'listed first, the newest 50 after it');
    assert.equal(host.querySelector('select').value, OLD_RUN);
  });

  it('keeps a queued job on the Backtests tab across a Refresh and still offers its report', async () => {
    admitAdmin();
    route('GET /api/quant/deployments', ok({ deployments: [LIST_ROW] }));
    route('GET /api/quant/backtests', ok({ runs: [] }));
    route('POST /api/quant/backtests', ok({ jobs: [JOB()] }, 202));
    let finished = false;
    const RESULT = { mode: 'single', backtest_run_ids: [RUN_ID], snapshot_id: null, config_hash: 'abc', n_trials: 1, sensitivity_job_id: null };
    route(`GET /api/quant/jobs/${JOB_ID}`, () =>
      finished ? ok(JOB({ status: 'succeeded', progress: 1, result: RESULT })) : ok(JOB({ status: 'running', progress: 0.5 }))
    );
    await main.initQuantPage();
    click($('quant-tab-backtests'));
    await settle();
    const tab = $('quant-panel-backtests');
    click(tab.querySelector('.quant-options input[type="checkbox"]'));
    click(byText(tab, 'button', 'Queue'));
    await settle(10);
    assert.match(tab.querySelector('.quant-job-list').textContent, /Job 44444444: Running 50%/);

    click($('quant-refresh'));
    await settle(10);
    const list = tab.querySelector('.quant-job-list');
    assert.ok(list, 'the job list is drawn again after the refresh');
    assert.match(list.textContent, /Job 44444444/, 'the job is still listed');
    finished = true;
    await settle(40);
    assert.ok(byText(tab, '.quant-job-list button', 'Open the report'), 'the finished job still offers its report');
  });
});

describe('Quant review fixes: deployment detail, alerts, overview, step-up (R89)', () => {
  it('offers Pause only to a running deployment and prints a percentage trailing stop as one', async () => {
    admitAdmin();
    route('GET /api/quant/deployments', ok({ deployments: [LIST_ROW] }));
    route(`GET /api/quant/deployments/${ID}`, ok(DEPLOYMENT()));
    await main.initQuantPage();
    main.ctx.openDeployment(ID);
    await settle();
    const detail = $('quant-panel-deployments');
    assert.equal(byText(detail, 'button', 'Pause'), undefined, 'a draft has nothing to pause');

    const risk = { ...DEPLOYMENT().risk, trailing_stop_kind: 'pct', trailing_stop_value: 0.1 };
    route(`GET /api/quant/deployments/${ID}`, ok(DEPLOYMENT({ status: 'shadow', stage: 'shadow', active_version: 1, risk })));
    click($('quant-refresh'));
    await settle();
    assert.ok(byText(detail, 'button', 'Pause'), 'a shadow deployment can be paused');
    assert.match(detail.textContent, /Percentage, 10\.0%/);
    assert.doesNotMatch(detail.textContent, /Pct 0\.1/);

    route(`GET /api/quant/deployments/${ID}`, ok(DEPLOYMENT({ risk: { ...risk, trailing_stop_kind: 'atr', trailing_stop_value: 3 } })));
    click($('quant-refresh'));
    await settle();
    assert.match(detail.textContent, /ATR multiple, 3 × ATR\(20\)/);
  });

  it('moves focus to the redrawn detail\'s title after an action, not to <body>', async () => {
    admitAdmin();
    route('GET /api/quant/deployments', ok({ deployments: [LIST_ROW] }));
    route(`GET /api/quant/deployments/${ID}`, ok(DEPLOYMENT({ latest_backtest: SUMMARY(), readiness: { shadow: [], activate: [] } })));
    route(`POST /api/quant/deployments/${ID}/shadow`, ok(DEPLOYMENT({ status: 'shadow', stage: 'shadow', active_version: 1 })));
    await main.initQuantPage();
    main.ctx.openDeployment(ID);
    await settle();
    const detail = $('quant-panel-deployments');
    click(byText(detail, 'button', 'Start in shadow'));
    await settle();
    const active = document.activeElement;
    assert.ok(active.classList.contains('quant-report-title'), `focus is on ${active.tagName}.${active.className}`);
    assert.equal(active.textContent, 'Momentum test');
    assert.ok(byText(detail, 'button', 'Pause'), 'the redrawn detail is the shadow one');
  });

  it('drops the open-alert count on the badge and the toggle as soon as one is acknowledged', async () => {
    admitAdmin();
    route('GET /api/quant/alerts', ok({ alerts: [ALERT], open_count: 1 }));
    route(`POST /api/quant/alerts/${ALERT.id}/ack`, ok({ ...ALERT, acknowledged_at: NOW, note: null }));
    await main.initQuantPage();
    click($('quant-tab-alerts'));
    await settle();
    const panel = $('quant-panel-alerts');
    assert.equal($('quant-tab-alerts').dataset.badge, '1');
    assert.ok(byText(panel, 'button', 'Open (1)'));
    click(byText(panel, 'button', 'Acknowledge'));
    await settle();
    assert.equal(find('POST', `/api/quant/alerts/${ALERT.id}/ack`).length, 1);
    assert.ok(byText(panel, 'button', 'Open (0)'), 'the toggle counts down without a reload');
    assert.equal($('quant-tab-alerts').dataset.badge, undefined, 'and the tab badge goes');
  });

  it('wears a danger tone on the Open alerts tile while a P1 is open', async () => {
    admitAdmin(OVERVIEW({ open_alerts: 2, open_p1_alerts: 1 }));
    await main.initQuantPage();
    await settle();
    const tile = byText($('quant-panel-overview'), '.admin-kpi', 'Open alerts');
    assert.ok(tile.classList.contains('admin-kpi--danger'));
    assert.equal(tile.classList.contains('admin-kpi--live'), false);

    admitAdmin(OVERVIEW({ open_alerts: 2, open_p1_alerts: 0 }));
    click($('quant-refresh'));
    await settle();
    const calm = byText($('quant-panel-overview'), '.admin-kpi', 'Open alerts');
    assert.equal(calm.classList.contains('admin-kpi--danger'), false);
  });

  it('tells a step-up whose session ended to sign in again, not that the password was wrong', async () => {
    admitAdmin();
    await main.initQuantPage();
    // A refresh token whose refresh fails for a transient reason leaves the 401 to the dialog.
    localStorage.setItem('rj_refresh_token', 'refresh-token');
    route('POST /api/auth/refresh', fail(503));
    route('POST /api/quant/step-up', fail(401));
    const { stepUp } = await import('../js/quant/step-up.js');
    const asked = stepUp({ is_totp_enabled: true }).catch((error) => error);
    const dialog = document.getElementById('quant-stepup');
    type(document.getElementById('quant-stepup-password'), 'correct horse');
    type(document.getElementById('quant-stepup-code'), '123456');
    dialog.querySelector('form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    const text = dialog.querySelector('.quant-msg-slot').textContent;
    assert.match(text, /Your session has ended/);
    assert.doesNotMatch(text, /not accepted/);
    click(byText(dialog, 'button', 'Cancel'));
    assert.equal((await asked).name, 'StepUpCancelled');
  });
});

describe('Quant review fixes: inputs that match the server (R90)', () => {
  it('refuses zero for a limit the way the server does', () => {
    const control = { value: '0' };
    assert.match(dom$.readNumber(control, { label: 'Gross exposure', ...limits.limitRule('max', 2) }).error, /must be above 0/);
    assert.match(dom$.readNumber(control, { label: 'Daily loss', ...limits.limitRule('loss', -0.2) }).error, /must be below 0/);
    assert.equal(dom$.readNumber({ value: '1.5' }, { label: 'x', ...limits.limitRule('max', 2) }).value, 1.5);
    assert.equal(dom$.readNumber({ value: '-0.1' }, { label: 'x', ...limits.limitRule('loss', -0.2) }).value, -0.1);
  });

  it('prints the account volatility target as a yearly percentage', async () => {
    admitAdmin();
    route('GET /api/quant/limits', ok({ limits: null, allocated_total: 0, active_deployments: 0 }));
    route('GET /api/quant/portfolio-limits', ok({ limits: [] }));
    route('GET /api/quant/budgets', ok({ account_vol_target: 0.1, budgets: [] }));
    await main.initQuantPage();
    click($('quant-tab-limits'));
    await settle();
    const panel = $('quant-panel-limits');
    assert.match(panel.textContent, /Account volatility target\s*10\.0% a year/);
    assert.doesNotMatch(panel.textContent, /Account volatility target\s*0\.100/);
  });

  it('disables the trailing stop value while the trailing stop is off', async () => {
    admitAdmin();
    route('GET /api/quant/catalog', ok(CATALOG()));
    route('GET /api/quant/presets', ok(PRESETS()));
    // Pre-registered, backtested and held out: it resumes at the launch step, whose
    // "Risk thresholds" button opens the risk sub-view (R142).
    const prereg = { hypothesis: 'Momentum persists.', metrics: ['return_risk.sharpe'], gates: {}, max_drawdown_limit: 0.25, published_sharpe: null, published_source: null };
    const holdout = {
      id: '77777777-7777-4777-8777-777777777777', deployment_version_id: DEPLOYMENT().current_version.id, backtest_run_id: RUN_ID, snapshot_id: null,
      holdout_start: '2022-01-03', holdout_end: '2026-11-27', metrics: { sharpe: 0.52 }, passed: true, created_at: NOW,
    };
    route(`GET /api/quant/deployments/${ID}`, ok(DEPLOYMENT({
      limits: { allocated_capital: 10000, max_order_notional: 1000, max_daily_notional: 2000, max_position_notional: 3000, updated_at: NOW },
      current_version: { ...DEPLOYMENT().current_version, preregistration: prereg, preregistered_at: NOW },
      latest_backtest: SUMMARY(),
      holdout,
      readiness: { shadow: [], activate: ['global_limits_missing'] },
    })));
    await main.initQuantPage();
    await main.ctx.resumeWizard(ID);
    await settle();
    const panel = $('quant-panel-new');
    assert.match($('quant-wizard-title').textContent, /Step 8 of 8: Shadow or activate/);
    click(byText(panel, 'button', 'Risk thresholds'));
    assert.match($('quant-wizard-title').textContent, /Step 8 of 8: Shadow or activate - Risk thresholds/);
    const value = panel.querySelector('input[name="trailing_stop_value"]') || byText(panel, '.admin-field, .quant-field', 'Trailing stop value').querySelector('input');
    assert.equal(value.disabled, true, 'off by default, so no value applies');
    const menu = byText(panel, '.admin-field', 'Trailing stop').querySelector('[role="listbox"]');
    click(menu.querySelector('[role="option"][data-value="pct"]'));
    assert.equal(value.disabled, false, 'a percentage stop takes a value');
    click(menu.querySelector('[role="option"][data-value="off"]'));
    assert.equal(value.disabled, true);
  });

  it('sends asset-class overrides only for tickers the custom list still holds', async () => {
    admitAdmin();
    route('GET /api/quant/catalog', ok(CATALOG()));
    route('GET /api/quant/presets', ok(PRESETS()));
    route('GET /api/quant/limits', ok({ limits: null, allocated_total: 0, active_deployments: 0 }));
    await main.initQuantPage();
    click($('quant-tab-new'));
    await settle();
    const panel = $('quant-panel-new');
    const next = () => click(byText(panel, 'button', 'Next'));
    click(panel.querySelector('input[name="quant-template"][value="momentum_rotation"]'));
    next();
    type(panel.querySelector('input[name="name"]'), 'Momentum test');
    next();
    assert.match($('quant-wizard-title').textContent, /Step 3 of 8: Universe/);
    click(panel.querySelector('input[name="quant-universe"][value="custom"]'));
    const list = panel.querySelector('textarea[name="tickers"]');

    type(list, 'SPY, XYZ');
    route(
      'POST /api/quant/tickers/validate',
      ok({
        valid: true,
        tickers: ['SPY', 'XYZ'],
        asset_classes: { SPY: 'equity', XYZ: 'other' },
        issues: [{ code: 'asset_class_assumed', level: 'warn', ticker: 'XYZ', message: 'assumed' }],
      })
    );
    click(byText(panel, 'button', 'Validate list'));
    await settle();
    const xyz = byText(panel, '.admin-field', 'Asset class of XYZ').querySelector('[role="listbox"]');
    click(xyz.querySelector('[role="option"][data-value="bond"]'));

    // XYZ leaves the list: its override must not travel with it.
    type(list, 'SPY');
    route('POST /api/quant/tickers/validate', ok({ valid: true, tickers: ['SPY'], asset_classes: { SPY: 'equity' }, issues: [] }));
    next();
    await settle();
    assert.equal(bodyOf(find('POST', '/api/quant/tickers/validate')[1]).asset_classes.XYZ, undefined);
    assert.match($('quant-wizard-title').textContent, /Step 4 of 8: Create/);
    route('POST /api/quant/deployments', ok(DEPLOYMENT(), 201));
    click(byText(panel, 'button', 'Create deployment'));
    await settle();
    assert.deepEqual(bodyOf(find('POST', '/api/quant/deployments')[0]).universe, { kind: 'custom', tickers: ['SPY'], asset_classes: {} });
  });
});

describe('Quant review fixes: charts and labels at phone width (R91)', () => {
  it('draws each tornado label above its bar, not over it', () => {
    const figure = charts.tornado({
      title: 'Sensitivity tornado',
      rows: [
        { param: 'window_multiplier', metric: 'sharpe', values: [0.8, 1, 1.2], r: [0.4, 1, 1.1], passed: false },
        { param: 'top_k', metric: 'sharpe', values: [2, 3, 4], r: [0.8, 1, 0.9], passed: true },
      ],
    });
    const labels = [...figure.querySelectorAll('svg text.quant-axis')].filter((node) => node.textContent !== '1.0 = default');
    const bars = [...figure.querySelectorAll('rect.quant-tornado-bar')];
    assert.equal(labels.length, 2);
    labels.forEach((label, index) => {
      const baseline = Number(label.getAttribute('y'));
      const barTop = Number(bars[index].getAttribute('y'));
      assert.ok(baseline <= barTop, `label ${index} (y ${baseline}) sits above its bar (y ${barTop})`);
      assert.equal(label.getAttribute('x'), '8', 'labels start at the left edge, clear of the bars');
    });
  });

  it('widens a line chart\'s left pad to fit its longest axis label', () => {
    const figure = charts.lineChart({
      title: 'Paper account equity',
      dates: ['2026-09-01', '2026-09-02', '2026-09-03'],
      series: [{ name: 'Equity', values: [99580, 101190, 102800] }],
      format: (v) => dom$.fmtMoney(v),
    });
    const guide = figure.querySelector('svg line.quant-gridline');
    const left = Number(guide.getAttribute('x1'));
    const longest = Math.max(...[...figure.querySelectorAll('svg text.quant-axis[text-anchor="end"]')].slice(0, 3).map((node) => node.textContent.length));
    assert.equal(longest, '$102,800'.length);
    assert.ok(left - 6 >= longest * 11, `the pad (${left}) holds ${longest} characters at the phone axis size`);
    const path = figure.querySelector('svg path.quant-line').getAttribute('d');
    assert.ok(Number(path.slice(1).split(' ')[0]) >= left, 'the line starts inside the pad');
  });

  it('prints a deployment\'s NAV in dollars on the Paper tab', async () => {
    admitAdmin();
    const dates = ['2026-11-25', '2026-11-26', '2026-11-27'];
    route(
      'GET /api/quant/nav',
      ok({
        account: [],
        deployments: [
          {
            deployment_id: ID,
            deployment_name: 'Momentum test',
            points: dates.map((session_date, i) => ({ session_date, nav: 25000 + i * 100, gross_exposure: 0.5, daily_return: 0.001, drawdown: 0, risk_scale: 1, risk_budget_use: 0.5 })),
          },
        ],
      })
    );
    route('GET /api/quant/exposure', ok({ positions: [], by_ticker: [] }));
    route('GET /api/quant/orders', ok({ orders: [] }));
    route('GET /api/quant/fills', ok({ fills: [] }));
    await main.initQuantPage();
    click($('quant-tab-paper'));
    await settle();
    const chart = byText($('quant-panel-paper'), '.quant-chart', 'Momentum test: NAV');
    assert.ok(chart, 'the deployment NAV chart is drawn');
    assert.match(chart.textContent, /NAV ends at \$25,200/);
    assert.match(chart.querySelector('table').textContent, /\$25,000/);
  });

  it('upper-cases the acronyms in server keys', () => {
    assert.equal(dom$.humanize('dsr_min'), 'DSR min');
    assert.equal(dom$.humanize('ticker_broad_etf'), 'Ticker broad ETF');
    assert.equal(dom$.humanize('order_adv'), 'Order ADV');
    assert.equal(dom$.humanize('return_risk.cagr'), 'Return risk CAGR');
    assert.equal(dom$.humanize('psr_zero'), 'PSR zero');
    assert.equal(dom$.humanize('max_drawdown'), 'Max drawdown', 'ordinary words are left alone');
    assert.equal(dom$.humanize('advance'), 'Advance', 'only whole words');
  });
});

/* R122 (.claude/specs/2026-11-28-quant.md, follow-up 2026-12-15): the API reads a run its job
   left behind as failed with the job's reason, and a grid whose job failed as `failed`. */
describe('Quant console fixes: runs a job left behind, and failed grids (R122)', () => {
  const ABANDONED = 'abandoned: the worker stopped while this job was running';
  const CAP = "MemoryCapExceeded: the job's process passed its 1536 MB memory cap (peak 1602 MB); the worker kept running";
  const GRID_FAILED = { verdict: null, sensitivity_status: 'failed', sensitivity: { status: 'failed', job_id: JOB_ID, error: CAP } };

  it('reports an abandoned run as failed with its job\'s reason and does not poll it', async () => {
    admitAdmin();
    route('GET /api/quant/catalog', ok(CATALOG()));
    const failed = { status: 'failed', verdict: null, sensitivity_status: 'none', metrics: null, finished_at: NOW };
    route('GET /api/quant/backtests', ok({ runs: [SUMMARY(failed)] }));
    route(
      `GET /api/quant/backtests/${RUN_ID}`,
      ok(BACKTEST({ ...failed, error: ABANDONED, weekly_series: null, diagnostics: null, sensitivity: null, gate_results: null }))
    );
    await main.initQuantPage();
    click($('quant-tab-validation'));
    await settle(80);
    const host = $('quant-panel-validation');
    assert.equal(host.querySelector('[role="alert"]').textContent.trim(), ABANDONED);
    assert.equal(reads(RUN_ID), 1, 'read once, never polled');
  });

  it('reports a failed grid with its error and the verdict as not judged, and stops polling there', async () => {
    admitAdmin();
    route('GET /api/quant/catalog', ok(CATALOG()));
    const gridRunning = { verdict: null, sensitivity_status: 'in_progress', sensitivity: { status: 'in_progress', done: 3, total: 12 } };
    route('GET /api/quant/backtests', ok({ runs: [SUMMARY(gridRunning)] }));
    route(`GET /api/quant/backtests/${RUN_ID}`, [ok(BACKTEST(gridRunning)), ok(BACKTEST(GRID_FAILED)), ok(BACKTEST(GRID_FAILED))]);
    await main.initQuantPage();
    click($('quant-tab-validation'));
    await settle(80);
    const host = $('quant-panel-validation');
    assert.equal(reads(RUN_ID), 2, 'polled while the grid ran, then stopped when it failed');
    const head = host.querySelector('.quant-report-head').textContent;
    assert.match(head, /Verdict: not judged/);
    assert.doesNotMatch(head, /Pending/, 'a run whose grid failed never reads as pending');
    const alert = [...host.querySelectorAll('[role="alert"]')].map((node) => node.textContent).join(' ');
    assert.match(alert, /The sensitivity grid failed: MemoryCapExceeded: the job's process passed its 1536 MB memory cap/);
    assert.match(alert, /a new single backtest of the version queues a new grid/);
    assert.equal(host.querySelector('.quant-progress'), null, 'no progress bar for a grid that stopped');
  });

  it('labels a run whose grid failed "Not judged" in the Backtests table', async () => {
    admitAdmin();
    route('GET /api/quant/deployments', ok({ deployments: [] }));
    route('GET /api/quant/backtests', ok({ runs: [SUMMARY(GRID_FAILED)] }));
    await main.initQuantPage();
    click($('quant-tab-backtests'));
    await settle();
    const row = $('quant-panel-backtests').querySelector('tbody tr');
    assert.match(row.textContent, /Not judged/);
    assert.match(row.textContent, /Failed/);
    assert.doesNotMatch(row.textContent, /Pending/);
  });

  it('notJudged: no verdict, and no grid coming - none follows it, or it failed', () => {
    assert.equal(dom$.notJudged({ verdict: null, sensitivity_status: 'failed' }), true);
    assert.equal(dom$.notJudged({ verdict: null, sensitivity_status: 'none' }), true);
    assert.equal(dom$.notJudged({ verdict: null, sensitivity_status: 'pending' }), false);
    assert.equal(dom$.notJudged({ verdict: null, sensitivity_status: 'in_progress' }), false);
    assert.equal(dom$.notJudged({ verdict: 'rejected', sensitivity_status: 'failed' }), false);
    assert.equal(dom$.notJudged(null), false);
  });
});

describe('Quant console fixes: how the DSR was deflated (R124)', () => {
  let validation;
  before(async () => {
    validation = await import('../js/quant/validation.js');
  });
  const shown = (metrics, significance) =>
    Object.fromEntries(
      [...validation.metricFacts(metrics, significance).querySelectorAll('.quant-fact')].map((item) => [
        item.querySelector('dt').textContent,
        item.querySelector('dd').textContent,
      ])
    );
  const METHOD = (variance_source, n_variance) => ({ version: 2, variance_source, n_variance });

  it('prints SR0, the variance of trial Sharpes and the method beside the DSR', () => {
    const facts = shown({
      dsr: 0.6123, psr_zero: 0.97, n_trials: 3, sr0: 1.2345, trial_sharpe_variance: 0.2, dsr_method: METHOD('trials', 3),
    });
    assert.equal(facts['Deflated Sharpe (DSR)'], '0.612');
    assert.equal(facts['Benchmark Sharpe SR0'], '1.23');
    assert.equal(facts['Variance of trial Sharpes'], '0.200');
    assert.equal(facts['DSR method'], "Version 2: variance from the family's trials (3 Sharpes)");
    const grid = shown({ dsr: 0.5, psr_zero: 0.9, n_trials: 5, dsr_method: METHOD('grid', 12) });
    assert.equal(grid['DSR method'], "Version 2: variance from the sensitivity grid's default points (12 Sharpes)");
    const declared = shown({ dsr: 0.5, psr_zero: 0.9, n_trials: 5, dsr_method: METHOD('declared', null) });
    assert.equal(declared['DSR method'], 'Version 2: variance from a declared variance');
  });

  it('says why a DSR is missing, and that one trial deflates nothing', () => {
    const unknown = shown({
      dsr: null, psr_zero: 0.97, n_trials: 3, sr0: null, trial_sharpe_variance: null, dsr_method: METHOD(null, 1),
    });
    assert.equal(unknown['DSR method'], 'Version 2: no trial-Sharpe variance yet, so no DSR');
    assert.equal(unknown['Deflated Sharpe (DSR)'], '—');
    assert.equal(unknown['Benchmark Sharpe SR0'], '—');
    const one = shown({ dsr: 0.97, psr_zero: 0.97, n_trials: 1, sr0: 0, trial_sharpe_variance: null, dsr_method: METHOD(null, 1) });
    assert.equal(one['DSR method'], 'Version 2: one trial, nothing to deflate');
    assert.equal(one['Deflated Sharpe (DSR)'], '0.970', 'one trial: equal to its PSR, and nothing to label');
    assert.equal(one['Benchmark Sharpe SR0'], '0');
  });

  it('labels a run from before the fix whose DSR equals its PSR over N > 1 trials as not deflated', () => {
    const legacy = shown({ dsr: 0.9876, psr_zero: 0.9876, n_trials: 805 });
    assert.equal(legacy['Deflated Sharpe (DSR)'], '0.988: DSR not deflated (pre-fix method)');
    assert.equal(legacy['DSR method'], 'Version 1, before 2026-12-14: a missing trial-Sharpe variance was read as 0');
    // Deflated before the fix (its family had a variance): no label, and no method row made up for it.
    const deflated = shown({ dsr: 0.61, psr_zero: 0.97, n_trials: 7 });
    assert.equal(deflated['Deflated Sharpe (DSR)'], '0.610');
    assert.equal('DSR method' in deflated, false);
    // One trial before the fix: nothing was there to deflate.
    assert.equal(shown({ dsr: 0.97, psr_zero: 0.97, n_trials: 1 })['Deflated Sharpe (DSR)'], '0.970');
  });

  it('decides from the stored SR0 where the diagnostics are at hand, not from a DSR and PSR that both round to 1', () => {
    const saturated = { dsr: 1, psr_zero: 1, n_trials: 59 };
    const deflated = shown(saturated, { expected_max_sharpe: 1.79 });
    assert.equal(deflated['Deflated Sharpe (DSR)'], '1', 'SR0 above 0: it was deflated');
    assert.equal('DSR method' in deflated, false);
    const notDeflated = shown(saturated, { expected_max_sharpe: 0 });
    assert.equal(notDeflated['Deflated Sharpe (DSR)'], '1: DSR not deflated (pre-fix method)');
    // A stored SR0 of 0 with the DSR below the PSR cannot happen; the SR0 still decides.
    assert.equal(shown({ dsr: 0.5, psr_zero: 0.9, n_trials: 7 }, { expected_max_sharpe: 0 })['DSR method'],
      'Version 1, before 2026-12-14: a missing trial-Sharpe variance was read as 0');
    // A current run carries its method, whatever its SR0.
    const current = shown({ ...saturated, dsr_method: METHOD('trials', 3) }, { expected_max_sharpe: 0 });
    assert.equal(current['Deflated Sharpe (DSR)'], '1');
  });

  it('shows the label in the report of such a run', async () => {
    admitAdmin();
    route('GET /api/quant/catalog', ok(CATALOG()));
    const legacy = {
      metrics: { sharpe: 0.71, dsr: 0.9123, psr_zero: 0.9123, n_trials: 805 },
      diagnostics: { return_risk: { sharpe: 0.71 }, significance: { expected_max_sharpe: 0, dsr: 0.9123, n_trials: 805 } },
    };
    route('GET /api/quant/backtests', ok({ runs: [SUMMARY(legacy)] }));
    route(`GET /api/quant/backtests/${RUN_ID}`, ok(BACKTEST(legacy)));
    await main.initQuantPage();
    click($('quant-tab-validation'));
    await settle(80);
    const metrics = $('quant-panel-validation').querySelector('.quant-metrics').textContent;
    assert.match(metrics, /0\.912: DSR not deflated \(pre-fix method\)/);
    assert.match(metrics, /Trials counted\s*805/);
  });
});

describe('Quant console fixes: gates the grid has not run yet (R133)', () => {
  const GRID_RUNNING = { verdict: null, sensitivity_status: 'in_progress', sensitivity: { status: 'in_progress', done: 3, total: 12 } };
  const PROVISIONAL = [
    { name: 'dsr', value: 0.97, threshold: 0.95, passed: true, applicable: true, keys: [], note: null, status: 'passed' },
    { name: 'pbo', value: null, threshold: 0.2, passed: null, applicable: true, keys: [], note: 'waits for the sensitivity grid', status: 'pending' },
    { name: 'max_drawdown', value: 0.31, threshold: 0.25, passed: false, applicable: true, keys: [], note: null, status: 'failed' },
    {
      name: 'plateau_joint', value: null, threshold: { positive_share: 0.9, median_r: 0.8 }, passed: null, applicable: true, keys: [],
      note: 'waits for the sensitivity grid', status: 'pending',
    },
  ];
  const rowOf = (host, label) => byText(host.querySelector('.quant-gates'), 'tbody tr', label);

  it('shows a gate the grid has not computed as Pending, not Failed, while the grid runs', async () => {
    admitAdmin();
    route('GET /api/quant/catalog', ok(CATALOG()));
    route('GET /api/quant/backtests', ok({ runs: [SUMMARY(GRID_RUNNING)] }));
    route(`GET /api/quant/backtests/${RUN_ID}`, ok(BACKTEST({ ...GRID_RUNNING, gate_results: PROVISIONAL })));
    await main.initQuantPage();
    click($('quant-tab-validation'));
    await settle(80);
    const host = $('quant-panel-validation');
    for (const label of ['PBO', 'Plateau joint']) {
      const row = rowOf(host, label);
      assert.equal(row.dataset.state, 'pending', label);
      assert.match(row.querySelector('[data-label="Result"]').textContent, /Pending/, label);
      assert.doesNotMatch(row.textContent, /Failed/, label);
      assert.match(row.querySelector('[data-label="Note"]').textContent, /waits for the sensitivity grid/);
    }
    assert.match(rowOf(host, 'Max drawdown').querySelector('[data-label="Result"]').textContent, /Failed/, 'a computed failure still fails');
    assert.match(rowOf(host, 'DSR').querySelector('[data-label="Result"]').textContent, /Passed/);
  });

  it('reads a row stored before the status field as pending only while the run awaits its grid', () => {
    const legacy = (name, value = null) => ({ name, value, threshold: 0.2, passed: false, applicable: true, keys: [], note: null });
    const waiting = { verdict: null, sensitivity_status: 'pending', mode: 'single' };
    assert.equal(validation.gateState(legacy('pbo'), waiting), 'pending');
    assert.equal(validation.gateState(legacy('dsr'), waiting), 'pending');
    const blankOat = legacy('plateau_one_at_a_time', { r10: null, r20: null, max_step: null, sign_change: null });
    assert.equal(validation.gateState(blankOat, waiting), 'pending', 'an object of nulls is no value');
    assert.equal(validation.gateState(legacy('max_drawdown', 0.31), waiting), 'failed', 'a computed gate keeps its failure');
    assert.equal(validation.gateState(legacy('max_drawdown'), waiting), 'failed', 'only gates the grid fills wait for it');
    assert.equal(validation.gateState(legacy('pbo', 0.4), waiting), 'failed', 'a value is a result');
    // A judged run's table is its final one: a missing input there fails, as it always has.
    assert.equal(validation.gateState(legacy('pbo'), { ...waiting, verdict: 'rejected', sensitivity_status: 'done' }), 'failed');
    assert.equal(validation.gateState({ ...legacy('pbo'), applicable: false }, waiting), 'not_applicable');
    assert.equal(validation.gateState({ ...legacy('pbo'), passed: true }, waiting), 'passed');
  });

  it('says "Not run" for a gate no grid will ever fill, and why', () => {
    const walk = { verdict: null, sensitivity_status: 'none', mode: 'walk_forward' };
    const lag = { name: 'execution_lag', value: null, threshold: 0.7, passed: null, applicable: true, keys: [], note: 'not computed by a walk-forward run', status: 'pending' };
    assert.equal(validation.gateState(lag, walk), 'not_run');
    assert.equal(validation.gateState({ ...lag, status: undefined, passed: false }, walk), 'not_run', 'a legacy walk-forward row too');
    const failedGrid = { verdict: null, sensitivity_status: 'failed', mode: 'single' };
    const pbo = { name: 'pbo', value: null, threshold: 0.2, passed: null, applicable: true, keys: [], note: 'waits for the sensitivity grid', status: 'pending' };
    assert.equal(validation.gateState(pbo, failedGrid), 'not_run');
    assert.equal(validation.gateState(pbo, { ...failedGrid, sensitivity_status: 'in_progress' }), 'pending');

    const table = validation.gateTable([pbo, lag], walk);
    const notes = [...table.querySelectorAll('[data-label="Note"]')].map((node) => node.textContent);
    assert.deepEqual(notes, ['No sensitivity grid follows this run, so this gate is not computed.', 'Not computed by a walk-forward run.']);
    assert.ok([...table.querySelectorAll('[data-label="Result"]')].every((node) => /Not run/.test(node.textContent)));
    const gridGone = validation.gateTable([pbo], failedGrid).querySelector('[data-label="Note"]').textContent;
    assert.equal(gridGone, 'The sensitivity grid failed, so this gate was never computed.');
  });

  it('gives every gate state its word and glyph, never colour alone', () => {
    const words = { passed: 'Passed', failed: 'Failed', pending: 'Pending', not_run: 'Not run', not_applicable: 'Not applicable' };
    for (const [state, word] of Object.entries(words)) {
      const node = dom$.gateBadge(state);
      assert.equal(node.textContent.trim(), word);
      assert.ok(node.querySelector('svg, i, .fa, [class*="icon"]'), `${state} carries a glyph`);
    }
    assert.equal(dom$.gateBadge('nonsense').textContent.trim(), 'Pending');
  });
});

describe('Quant console fixes: the B3 panel reads the grid it was given (R134)', () => {
  const b3 = (host) => byText(host, '.admin-card', 'Sensitivity (B3)');

  it('shows the plateau reading, tornado and heatmap once the grid is done', async () => {
    admitAdmin();
    route('GET /api/quant/catalog', ok(CATALOG()));
    route('GET /api/quant/backtests', ok({ runs: [SUMMARY()] }));
    route(`GET /api/quant/backtests/${RUN_ID}`, ok(BACKTEST()));
    await main.initQuantPage();
    click($('quant-tab-validation'));
    await settle(80);
    const card = b3($('quant-panel-validation'));
    const text = card.textContent.replace(/\s+/g, ' ');
    assert.match(text, /Plateau overall\s*Failed/);
    assert.match(text, /One at a time\s*Passed/);
    assert.match(text, /Heatmaps\s*Failed/);
    assert.match(text, /Joint draws\s*Passed/);
    assert.match(text, /Joint positive share\s*94%/);
    assert.match(text, /Joint median ratio\s*0\.81/);
    assert.doesNotMatch(text, /Pending/, 'a finished grid has nothing pending');
    assert.equal(card.querySelectorAll('figure').length, 2, 'the tornado and one heatmap');
  });

  it('falls back to the diagnostics copy of the reading, and never reads the grid\'s own top level', () => {
    const reading = PLATEAU();
    assert.equal(validation.plateauOf({ sensitivity: { status: 'complete', plateau: reading } }), reading);
    assert.equal(validation.plateauOf({ sensitivity: { status: 'complete' }, diagnostics: { sensitivity: reading } }), reading);
    assert.equal(validation.plateauOf({ sensitivity: { status: 'complete', plateau_oat: true } }), null);
    assert.equal(validation.plateauOf({}), null);
  });
});

describe('Quant console fixes: lists that keep up, and ages that count (R135)', () => {
  const RUNNING = SUMMARY({ verdict: null, sensitivity_status: 'in_progress' });
  const JUDGED = SUMMARY({ verdict: 'rejected', sensitivity_status: 'done' });
  const panelOf = (name) => $(`quant-panel-${name}`);
  const HEALTH = (heartbeat) => ({
    latest: null,
    snapshots: [],
    heartbeat: { worker_id: 'quant-1', beat_at: NOW, age_seconds: 1, current_job_id: JOB_ID, code_version: '0.2.0', ...heartbeat },
    instruments: { count: 0, as_of: null },
  });

  beforeEach(() => api.setListPollTiming({ initial: 0, max: 0, factor: 1 }));
  afterEach(() => {
    api.stopPolls();
    api.setListPollTiming({ initial: 5000, max: 30000, factor: 1.5 });
  });

  it('re-reads the Backtests list while a run is unfinished, and stops once every run is done', async () => {
    admitAdmin();
    route('GET /api/quant/deployments', ok({ deployments: [] }));
    route('GET /api/quant/backtests', [ok({ runs: [RUNNING] }), ok({ runs: [RUNNING] }), ok({ runs: [JUDGED] })]);
    await main.initQuantPage();
    click($('quant-tab-backtests'));
    await settle(80);
    const row = panelOf('backtests').querySelector('tbody tr');
    assert.match(row.textContent, /Rejected/, 'the verdict the Validation tab shows, without a Refresh');
    assert.doesNotMatch(row.textContent, /Pending|In progress/);
    assert.equal(find('GET', '/api/quant/backtests').length, 3, 'read until no run was unfinished, then left alone');
  });

  it('reads a list of finished runs once', async () => {
    admitAdmin();
    route('GET /api/quant/deployments', ok({ deployments: [] }));
    route('GET /api/quant/backtests', ok({ runs: [JUDGED, SUMMARY({ id: OLD_RUN, status: 'failed', verdict: null, sensitivity_status: 'none' })] }));
    await main.initQuantPage();
    click($('quant-tab-backtests'));
    await settle(40);
    assert.equal(find('GET', '/api/quant/backtests').length, 1);
  });

  it('redraws the runs table only when it changed, and keeps focus on the same row\'s button', async () => {
    admitAdmin();
    route('GET /api/quant/deployments', ok({ deployments: [] }));
    // Two rows of one version: only the row key tells their Open buttons apart.
    let answer = ok({ runs: [RUNNING, SUMMARY({ id: OLD_RUN, verdict: 'rejected' })] });
    route('GET /api/quant/backtests', () => answer);
    await main.initQuantPage();
    click($('quant-tab-backtests'));
    await settle(10);
    const table = panelOf('backtests').querySelector('table');
    const open = [...table.querySelectorAll('tbody tr')].find((tr) => tr.dataset.key === RUN_ID).querySelector('button');
    open.focus();
    await settle(20);
    assert.equal(panelOf('backtests').querySelector('table'), table, 'an unchanged answer redraws nothing');
    answer = ok({ runs: [JUDGED, SUMMARY({ id: OLD_RUN, verdict: 'rejected' })] });
    await settle(20);
    const redrawn = panelOf('backtests').querySelector('table');
    assert.notEqual(redrawn, table);
    const focused = document.activeElement;
    assert.equal(focused.tagName, 'BUTTON');
    assert.ok(redrawn.contains(focused), 'focus moved to the redrawn table, not <body>');
    assert.equal(focused.closest('tr').dataset.key, RUN_ID, 'the same row');
  });

  it('refreshes the Overview\'s deployment cards and tiles but leaves a reason being typed alone', async () => {
    admitAdmin();
    let overview = OVERVIEW({ deployments: [LIST_ROW] });
    route('GET /api/quant/overview', () => ok(overview));
    await main.initQuantPage();
    await settle(5);
    const panel = panelOf('overview');
    const kill = panel.querySelector('.quant-kill');
    const reason = panel.querySelector('input[name="reason"]');
    reason.focus();
    reason.value = 'checking a fill';
    overview = OVERVIEW({ deployments: [{ ...LIST_ROW, latest_verdict: 'rejected' }], open_alerts: 2 });
    await settle(20);
    assert.match(byText(panel, '.quant-dep-table tr', 'Momentum test').textContent, /Latest verdict: Rejected/);
    assert.match(byText(panel, '.admin-kpis > *', 'Open alerts').textContent, /2/);
    assert.equal(panel.querySelector('.quant-kill'), kill, 'the kill switch was not redrawn');
    assert.equal(document.activeElement, reason);
    assert.equal(reason.value, 'checking a fill');

    // A kill switch engaged elsewhere is redrawn, and focus stays in it, not on <body>.
    const controls = { ...OVERVIEW().controls, kill_switch_engaged: true, engaged_at: NOW, engaged_by: 'risk_engine', engaged_reason: 'drawdown' };
    overview = OVERVIEW({ deployments: [{ ...LIST_ROW, latest_verdict: 'rejected' }], open_alerts: 2, controls });
    await settle(20);
    const engaged = panel.querySelector('.quant-kill');
    assert.notEqual(engaged, kill);
    assert.match(engaged.textContent, /Engaged: no new orders/);
    assert.ok(engaged.contains(document.activeElement));
  });

  it('keeps the Data tab\'s heartbeat age counting between reads, and re-reads the tab', async () => {
    dom$.stopLiveAges();
    mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.parse(NOW) });
    try {
      admitAdmin();
      let health = HEALTH({});
      route('GET /api/quant/data/health', () => ok(health));
      await main.initQuantPage();
      click($('quant-tab-data'));
      await settle(5);
      const panel = panelOf('data');
      const age = () => panel.querySelector('.quant-age').textContent;
      assert.equal(age(), '1 s ago');
      mock.timers.tick(1000);
      assert.equal(age(), '2 s ago', 'a second later, without a read');
      mock.timers.tick(60000);
      assert.equal(age(), '62 s ago');
      health = HEALTH({ current_job_id: null, age_seconds: 3 });
      await settle(20);
      assert.match(panel.textContent, /Running\s*Idle/, 'the next read shows the job finished');
      assert.equal(age(), '3 s ago');
    } finally {
      dom$.stopLiveAges(); // its interval was a mocked one
      mock.timers.reset();
    }
  });

  it('stops the age ticker once no age is on the page', () => {
    dom$.stopLiveAges();
    mock.timers.enable({ apis: ['setInterval', 'Date'], now: 0 });
    try {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const node = dom$.liveAge(5);
      host.appendChild(node);
      mock.timers.tick(1000);
      assert.equal(node.textContent, '6 s ago');
      host.remove();
      mock.timers.tick(1000);
      const again = dom$.liveAge(5);
      document.body.appendChild(again);
      mock.timers.tick(1000);
      assert.equal(again.textContent, '6 s ago', 'a new age restarts the ticker it stopped');
      again.remove();
      assert.equal(dom$.liveAge(null).textContent, '—');
      assert.equal(dom$.liveAge(null).dataset.since, undefined, 'no moment, nothing to count');
    } finally {
      dom$.stopLiveAges();
      mock.timers.reset();
    }
  });

  it('reads the tab again when the page comes back from the back/forward cache', async () => {
    admitAdmin();
    route('GET /api/quant/overview', () => ok(OVERVIEW({ deployments: [LIST_ROW] })));
    await main.initQuantPage();
    click($('quant-tab-overview')); // the URL's hash may name another tab after earlier tests
    await settle();
    const reads = () => find('GET', '/api/quant/overview').length;
    const before = reads();
    const pageshow = (persisted) => {
      const event = new dom.window.Event('pageshow');
      Object.defineProperty(event, 'persisted', { value: persisted });
      return event;
    };
    window.dispatchEvent(new dom.window.Event('pagehide'));
    window.dispatchEvent(pageshow(false));
    await settle();
    assert.equal(reads(), before, 'stopped by pagehide, and a fresh load is no restore');
    window.dispatchEvent(pageshow(true));
    await settle();
    // This block's list clock has no delay, so the restored tab's poll is reading again too.
    assert.ok(reads() > before + 1, 'the restored page reads its tab and its poll starts again');
    api.stopPolls();
  });
});

describe('Quant console fixes: one stage, one running version, verdicts that resolve (R139)', () => {
  const OTHER = '66666666-6666-4666-8666-666666666666';
  const NO_GRID = 'no sensitivity grid was queued for it';
  const STOPPED = {
    ...LIST_ROW, id: OTHER, name: 'Trend - multi-asset', stage: 'stopped', current_version: 1, active_version: 1,
    latest_verdict: null, verdict_state: 'not_judged', verdict_note: NO_GRID,
  };

  it('says what each stage runs, never "running" beside Stopped', () => {
    assert.equal(dom$.runningLabel('shadow', 2), 'running v2');
    assert.equal(dom$.runningLabel('paper', 3), 'running v3');
    assert.equal(dom$.runningLabel('paused', 1), 'paused (v1)');
    assert.equal(dom$.runningLabel('stopped', 1), 'stopped (last ran v1)');
    assert.equal(dom$.runningLabel('draft', null), 'not running');
    assert.equal(dom$.runningLabel('backtested', null), 'not running');
  });

  it('labels a stopped deployment on the Overview by what it last ran, and its verdict as not judged with why', async () => {
    admitAdmin(OVERVIEW({ deployments: [STOPPED] }));
    await main.initQuantPage();
    await settle(5);
    const row = byText($('quant-panel-overview'), '.quant-dep-table tr', 'Trend - multi-asset');
    assert.equal(row.hidden, true, 'Stopped is hidden by default (R150)');
    const text = row.textContent.replace(/\s+/g, ' ');
    assert.match(text, /Stopped/);
    assert.match(text, /1 · stopped \(last ran v1\)/);
    assert.doesNotMatch(text, /running/);
    assert.match(text, /Latest verdict: not judged/);
    assert.match(text, /Not judged: no sensitivity grid was queued for it\./);
    assert.doesNotMatch(text, /Pending/, 'no badge that waits forever');
  });

  it('marks the Deployments list the same way, and re-reads it while a verdict is coming', async () => {
    api.setListPollTiming({ initial: 0, max: 0, factor: 1 });
    try {
      admitAdmin();
      const pending = { ...LIST_ROW, verdict_state: 'pending', latest_verdict: null };
      const judged = { ...LIST_ROW, verdict_state: 'judged', latest_verdict: 'rejected' };
      route('GET /api/quant/deployments', [ok({ deployments: [pending, STOPPED] }), ok({ deployments: [judged, STOPPED] })]);
      await main.initQuantPage();
      click($('quant-tab-deployments'));
      await settle(40);
      const rows = [...$('quant-panel-deployments').querySelectorAll('tbody tr')];
      assert.match(rows[0].textContent, /Rejected/, 'the verdict arrived without a Refresh');
      assert.match(rows[1].textContent, /Not judged/);
      assert.match(rows[1].textContent, /no sensitivity grid was queued for it/);
      assert.doesNotMatch(rows[1].textContent, /Pending/);
      assert.equal(find('GET', '/api/quant/deployments').length, 2, 'read until no verdict was coming');
    } finally {
      api.stopPolls();
      api.setListPollTiming({ initial: 5000, max: 30000, factor: 1.5 });
    }
  });

  it('keeps focus on the same row\'s Open button when a poll redraws the Deployments list (R135)', async () => {
    admitAdmin();
    const pending = { ...LIST_ROW, verdict_state: 'pending', latest_verdict: null };
    let answer = ok({ deployments: [pending, STOPPED] });
    route('GET /api/quant/deployments', () => answer);
    api.setListPollTiming({ initial: 0, max: 0, factor: 1 });
    try {
      await main.initQuantPage();
      click($('quant-tab-deployments'));
      await settle(10);
      const table = $('quant-panel-deployments').querySelector('table');
      const open = [...table.querySelectorAll('tbody tr')].find((tr) => tr.dataset.key === OTHER).querySelector('button');
      open.focus();
      await settle(10);
      assert.ok(find('GET', '/api/quant/deployments').length > 1, 'the list is being re-read');
      assert.equal($('quant-panel-deployments').querySelector('table'), table, 'an unchanged answer redraws nothing');
      // The verdict arrives on the next poll: the list is redrawn under the focused button.
      answer = ok({ deployments: [{ ...LIST_ROW, verdict_state: 'judged', latest_verdict: 'rejected' }, STOPPED] });
      await settle(20);
      const redrawn = $('quant-panel-deployments').querySelector('table');
      assert.notEqual(redrawn, table);
      const focused = document.activeElement;
      assert.equal(focused.tagName, 'BUTTON', `focus is on ${focused.tagName}.${focused.className}`);
      assert.ok(redrawn.contains(focused), 'focus moved into the redrawn table, not onto its card or <body>');
      assert.equal(focused.closest('tr').dataset.key, OTHER, 'the same row');
    } finally {
      api.stopPolls();
      api.setListPollTiming({ initial: 5000, max: 30000, factor: 1.5 });
    }
  });

  it('shows no "At activation" badge before activation, and the version card says what was last run', async () => {
    admitAdmin();
    const latest = SUMMARY({ verdict: null, sensitivity_status: 'none', verdict_state: 'not_judged', verdict_note: NO_GRID });
    route('GET /api/quant/deployments', ok({ deployments: [{ ...STOPPED, id: ID }] }));
    route(`GET /api/quant/deployments/${ID}`, ok(DEPLOYMENT({ status: 'stopped', stage: 'stopped', active_version: 1, latest_backtest: latest })));
    await main.initQuantPage();
    main.ctx.openDeployment(ID);
    await settle();
    const text = $('quant-panel-deployments').textContent.replace(/\s+/g, ' ');
    assert.doesNotMatch(text, /At activation/, 'never activated: no label to wait for');
    assert.match(text, /stopped \(last ran v1\)/);
    assert.doesNotMatch(text, /running v1/);
    assert.match(text, /Verdict: not judged/);
    assert.match(text, /Not judged: no sensitivity grid was queued for it\./);

    route(`GET /api/quant/deployments/${ID}`, ok(DEPLOYMENT({ status: 'stopped', stage: 'stopped', active_version: 1, activation_label: 'unvalidated', latest_backtest: latest })));
    click($('quant-refresh'));
    await settle();
    assert.match($('quant-panel-deployments').textContent, /At activation: Unvalidated/);
  });

  it('reads a summary from an older API by its verdict alone', () => {
    const text = (node) => node.textContent.trim();
    assert.equal(text(dom$.stateVerdictBadge(undefined, 'validated')), 'Validated');
    assert.equal(text(dom$.stateVerdictBadge(undefined, null)), 'Pending');
    assert.equal(text(dom$.stateVerdictBadge('pending', null, 'Latest verdict')), 'Latest verdict: Pending');
    assert.equal(text(dom$.stateVerdictBadge('none', null, 'Latest verdict')), 'Latest verdict: no backtest yet');
    assert.equal(text(dom$.stateVerdictBadge('judged', 'rejected', 'Latest verdict')), 'Latest verdict: Rejected');
    assert.equal(dom$.notJudgedNote('pending', 'anything'), null);
  });
});

describe('Quant console fixes: the Universe step checks a preset, and offers it without its refused tickers (R136, R137)', () => {
  const NINETEEN = ['SPY', 'IWM', 'EFA', 'EEM', 'EWJ', 'VNQ', 'TLT', 'IEF', 'SHY', 'LQD', 'HYG', 'TIP', 'EMB', 'BWX', 'GLD', 'SLV', 'DBC', 'USO', 'UUP'];
  const RWX = { code: 'etf_illiquid', level: 'refuse', ticker: 'RWX', message: 'illiquid', rule: 'liquidity' };
  const SHY = { code: 'alpaca_unchecked', level: 'warn', ticker: 'SHY', message: 'unchecked', rule: 'broker' };
  const DROPPED = { ticker: 'RWX', code: 'etf_illiquid', rule: 'liquidity', message: 'illiquid', median_dollar_volume: 1000000, sessions: 2000 };
  const REFUSED = (overrides = {}) => ({
    valid: false, kind: 'preset', preset: 'multi_asset_20', hindsight_selected: false, tickers: PRESETS().presets[0].tickers,
    asset_classes: {}, refusals: [RWX], warnings: [SHY], reference_as_of: '2026-11-27',
    derivable: {
      preset: 'multi_asset_20', preset_created: '2026-11-30', drop: ['RWX'], tickers: NINETEEN,
      asset_classes: Object.fromEntries(NINETEEN.map((t) => [t, 'equity'])), dropped: [DROPPED], warnings: [SHY],
    },
    ...overrides,
  });
  const panel = () => $('quant-panel-new');
  const next = () => click(byText(panel(), 'button', 'Next'));
  const title = () => $('quant-wizard-title').textContent;

  const toUniverse = async () => {
    admitAdmin();
    route('GET /api/quant/catalog', ok(CATALOG()));
    route('GET /api/quant/presets', ok(PRESETS()));
    route('GET /api/quant/limits', ok({ limits: null, allocated_total: 0, active_deployments: 0 }));
    await main.initQuantPage();
    click($('quant-tab-new'));
    await settle();
    click(panel().querySelector('input[name="quant-template"][value="momentum_rotation"]'));
    next();
    type(panel().querySelector('input[name="name"]'), 'Trend - multi-asset');
    next();
    assert.match(title(), /Step 3 of 8: Universe/);
  };

  it('checks the preset when picked, lists refusals first and warnings apart, and will not go on', async () => {
    await toUniverse();
    route('POST /api/quant/universe/check', ok(REFUSED()));
    click(panel().querySelector('input[name="quant-universe"][value="preset:multi_asset_20"]'));
    await settle();
    assert.deepEqual(bodyOf(find('POST', '/api/quant/universe/check')[0]), {
      template: 'momentum_rotation', universe: { kind: 'preset', preset: 'multi_asset_20' },
    });
    const check = panel().querySelector('.quant-preset-check');
    assert.match(check.textContent, /as of 2026-11-27/);
    assert.match(check.textContent, /Multi-asset 20 cannot be used as frozen/);
    assert.match(check.querySelector('.quant-issues-refuse').textContent, /RWX is a fund trading under \$5M a day/);
    assert.match(check.querySelector('.quant-issues-warn').textContent, /SHY has not been checked against the broker yet/);
    const labels = [...check.querySelectorAll('.quant-issues .quant-label')].map((node) => node.textContent);
    assert.deepEqual(labels, ['Refused (1)', 'Warnings (1)'], 'blocking refusals first, warnings apart');

    next();
    await settle();
    assert.match(title(), /Step 3 of 8/, 'a refused preset does not advance');
    assert.match(panel().querySelector('.quant-msg-slot').textContent, /Use it without the refused tickers, or choose another universe/);
    assert.equal(dom.window.document.activeElement, check.querySelector('.quant-derive button'));
    assert.equal(find('POST', '/api/quant/universe/check').length, 1, 'one check per visit');
  });

  it('uses the preset without RWX: the dropped ticker, its rule and figures, the label, and the body Create sends', async () => {
    await toUniverse();
    route('POST /api/quant/universe/check', ok(REFUSED()));
    click(panel().querySelector('input[name="quant-universe"][value="preset:multi_asset_20"]'));
    await settle();
    const offer = panel().querySelector('.quant-derive');
    assert.match(offer.textContent, /Hindsight-selected/);
    assert.match(offer.textContent, /came from Multi-asset 20 \(frozen 2026-11-30\)/);
    assert.match(offer.textContent, /RWX: dropped by the liquidity rule - it is a fund trading under \$5M a day/);
    assert.match(offer.textContent, /\$1,000,000 a day \(63-day median\), 2,000 sessions of history/);
    assert.match(offer.querySelector('.quant-tickers').textContent, /^SPY IWM .* UUP$/);
    const use = offer.querySelector('button');
    assert.equal(use.getAttribute('aria-label'), 'Use Multi-asset 20 without RWX');
    click(use);
    await settle();

    assert.match(title(), /Step 4 of 8: Create/);
    const text = panel().textContent;
    assert.match(text, /Multi-asset 20 without RWX: a custom list of 19/);
    assert.match(text, /Hindsight-selected/);
    assert.match(text, /Dropped from the preset by its rules/);
    const expected = { kind: 'derived', preset: 'multi_asset_20', drop: ['RWX'] };
    assert.deepEqual(bodyOf(find('POST', '/api/quant/deployments/preview')[0]).universe, expected);
    route('POST /api/quant/deployments', fail(422, 'universe_drop_stale'));
    click(byText(panel(), 'button', 'Create deployment'));
    await settle();
    assert.deepEqual(bodyOf(find('POST', '/api/quant/deployments')[0]).universe, expected);
    assert.match(panel().querySelector('.quant-msg-slot').textContent, /The refused tickers have changed since the preset was checked/);

    // Back keeps the derived list while the same tickers are refused.
    click(byText(panel(), 'button', 'Back'));
    await settle();
    assert.equal(panel().querySelector('input[name="quant-universe"][value="preset:multi_asset_20"]').checked, true);
    next();
    await settle();
    assert.match(title(), /Step 4 of 8: Create/);
    assert.match(panel().textContent, /without RWX/);
  });

  it('offers nothing when dropping would not be enough, and a failed check blocks with its sentence', async () => {
    await toUniverse();
    route('POST /api/quant/universe/check', [fail(500), ok(REFUSED({ derivable: null }))]);
    click(panel().querySelector('input[name="quant-universe"][value="preset:multi_asset_20"]'));
    await settle();
    assert.match(panel().querySelector('.quant-msg-slot').textContent, /Something went wrong/);
    next();
    await settle();
    assert.match(title(), /Step 3 of 8/);
    const check = panel().querySelector('.quant-preset-check');
    assert.match(check.textContent, /would not leave a list this template accepts/);
    assert.equal(check.querySelector('.quant-derive'), null);
    assert.match(panel().querySelector('.quant-msg-slot').textContent, /This preset is refused as frozen\. Choose another universe\./);
  });

  it('goes on at once with a preset that passes', async () => {
    await toUniverse();
    click(panel().querySelector('input[name="quant-universe"][value="preset:multi_asset_20"]'));
    await settle();
    assert.match(panel().querySelector('.quant-preset-check').textContent, /All 20 tickers in Multi-asset 20 pass/);
    next();
    await settle();
    assert.match(title(), /Step 4 of 8: Create/);
    assert.doesNotMatch(panel().textContent, /Hindsight-selected/, 'a frozen preset is not hindsight-selected');
  });

  it('shows a derived version\'s provenance on its deployment, as text', async () => {
    admitAdmin();
    const hostile = { ...DROPPED, ticker: '<img src=x onerror=alert(1)>', message: '<b>x</b>', code: 'not_a_code', rule: 'liquidity' };
    const provenance = {
      source: 'preset_without_refused_tickers', preset: 'multi_asset_20', preset_created: '2026-11-30',
      dropped: [DROPPED, hostile], reference_as_of: '2026-11-27',
    };
    route('GET /api/quant/deployments', ok({ deployments: [{ ...LIST_ROW, hindsight_selected: true }] }));
    route(`GET /api/quant/deployments/${ID}`, ok(DEPLOYMENT({
      current_version: { ...DEPLOYMENT().current_version, hindsight_selected: true, universe_provenance: provenance },
    })));
    await main.initQuantPage();
    main.ctx.openDeployment(ID);
    await settle();
    const block = $('quant-panel-deployments').querySelector('.quant-provenance');
    assert.match(block.textContent, /Derived from the preset multi_asset_20 \(frozen 2026-11-30\) without the tickers its rules refused, judged on the instrument reference as of 2026-11-27\. Dropped by a rule, not for performance\./);
    assert.match(block.textContent, /RWX: dropped by the liquidity rule/);
    assert.equal(block.querySelector('img'), null, 'a ticker is text, never markup');
    assert.equal(block.querySelector('b'), null);
    assert.equal(dom$.provenanceBlock(null), null, 'nothing for a preset or a typed list');
  });
});

describe('Quant console fixes: the Universe step asks the broker about broker-rule tickers (R138)', () => {
  const SHY = { code: 'alpaca_unchecked', level: 'warn', ticker: 'SHY', message: 'unchecked', rule: 'broker' };
  const UUP = { code: 'alpaca_not_fractionable', level: 'warn', ticker: 'UUP', message: 'whole shares', rule: 'broker' };
  const RWX = { code: 'etf_illiquid', level: 'refuse', ticker: 'RWX', message: 'illiquid', rule: 'liquidity' };
  const CHECK = (warnings) => ({
    valid: true, kind: 'preset', preset: 'multi_asset_20', hindsight_selected: false, tickers: PRESETS().presets[0].tickers,
    asset_classes: {}, refusals: [], warnings, reference_as_of: '2026-11-27', derivable: null,
  });
  const BROKER_JOB = (overrides = {}) => JOB({ kind: 'broker_check', priority: 70, deployment_id: null, ...overrides });
  const COUNTS = { symbols: ['SHY', 'UUP'], checked: 2, tradable: 2, fractionable: 1, unknown: 0, rows: 2 };
  const panel = () => $('quant-panel-new');
  const next = () => click(byText(panel(), 'button', 'Next'));

  const toUniverse = async () => {
    admitAdmin();
    route('GET /api/quant/catalog', ok(CATALOG()));
    route('GET /api/quant/presets', ok(PRESETS()));
    route('GET /api/quant/limits', ok({ limits: null, allocated_total: 0, active_deployments: 0 }));
    await main.initQuantPage();
    click($('quant-tab-new'));
    await settle();
    click(panel().querySelector('input[name="quant-template"][value="momentum_rotation"]'));
    next();
    type(panel().querySelector('input[name="name"]'), 'Trend - multi-asset');
    next();
  };
  const pickPreset = async () => {
    click(panel().querySelector('input[name="quant-universe"][value="preset:multi_asset_20"]'));
    await settle();
    return panel().querySelector('.quant-preset-check');
  };

  it('asks about the broker-rule tickers only, follows the job, and checks the preset again when it is done', async () => {
    await toUniverse();
    let checks = 0;
    route('POST /api/quant/universe/check', () => ok(CHECK(checks++ === 0 ? [SHY, UUP, { ...SHY }] : [UUP])));
    const states = [BROKER_JOB({ status: 'running' }), BROKER_JOB({ status: 'succeeded', result: COUNTS })];
    route(`GET /api/quant/jobs/${JOB_ID}`, () => ok(states.length > 1 ? states.shift() : states[0]));
    route('POST /api/quant/tickers/broker-check', ok(BROKER_JOB(), 202));
    const check = await pickPreset();
    const box = check.querySelector('.quant-broker-check');
    assert.ok(box, 'offered beside the broker warnings');
    assert.match(box.textContent, /Ask the broker whether SHY, UUP can be traded and bought in fractions\. A read-only lookup: it places no order\./);
    const ask = byText(box, 'button', 'Check at the broker');
    assert.equal(ask.getAttribute('aria-label'), 'Check SHY, UUP at the broker');

    click(ask);
    await settle(80);
    assert.deepEqual(bodyOf(find('POST', '/api/quant/tickers/broker-check')[0]), { tickers: ['SHY', 'UUP'] }, 'each ticker once, only the broker rule\'s');
    assert.ok(find('GET', `/api/quant/jobs/${JOB_ID}`).length >= 2, 'the job is followed to its end');
    assert.equal(find('POST', '/api/quant/universe/check').length, 2, 'the preset is checked again once the broker answered');
    const after = panel().querySelector('.quant-preset-check');
    assert.match(after.textContent, /The broker answered for 2 tickers: 2 tradable, 1 fractionable, 0 it does not list\./, 'the counts outlive the redraw');
    assert.match(after.querySelector('.quant-issues-warn').textContent, /UUP is not fractionable at the broker/);
    assert.doesNotMatch(after.querySelector('.quant-issues-warn').textContent, /SHY/);
    assert.match($('quant-status').textContent, /The broker answered for 2 tickers/);
  });

  it('shows a failed job\'s error and a refused request\'s sentence, and does not check again', async () => {
    await toUniverse();
    route('POST /api/quant/universe/check', ok(CHECK([SHY])));
    const error = 'BrokerCheckFailed: the broker did not answer (timeout); nothing was recorded';
    route(`GET /api/quant/jobs/${JOB_ID}`, ok(BROKER_JOB({ status: 'failed', error })));
    route('POST /api/quant/tickers/broker-check', [
      fail(422, 'broker_check_nothing_to_check'),
      ok(BROKER_JOB({ status: 'running' })),
      fail(429, 'broker_check_rate_limited'),
    ]);
    const check = await pickPreset();
    click(byText(check, 'button', 'Check at the broker'));
    await settle(40);
    assert.match(panel().querySelector('.quant-msg-slot').textContent, /None of these tickers is in the instrument reference, so there is nothing to ask the broker\./);
    assert.equal(find('GET', `/api/quant/jobs/${JOB_ID}`).length, 0);

    click(byText(check, 'button', 'Check at the broker'));
    await settle(80);
    assert.match(check.querySelector('.quant-broker-check').textContent, /The broker check failed: BrokerCheckFailed: the broker did not answer \(timeout\); nothing was recorded/);
    assert.equal(find('POST', '/api/quant/universe/check').length, 1, 'a failed lookup changes nothing, so nothing is checked again');
    assert.equal(byText(check, 'button', 'Check at the broker').disabled, false, 'it can be asked again');

    click(byText(check, 'button', 'Check at the broker'));
    await settle(40);
    assert.match(panel().querySelector('.quant-msg-slot').textContent, /asked as often as an hour allows/, 'the hourly cap says when to come back');
  });

  it('offers nothing without a broker-rule issue, and re-validates a custom list after the lookup', async () => {
    await toUniverse();
    route('POST /api/quant/universe/check', ok(CHECK([])));
    const check = await pickPreset();
    assert.equal(check.querySelector('.quant-broker-check'), null, 'no broker issue, no lookup');

    click(panel().querySelector('input[name="quant-universe"][value="custom"]'));
    await settle();
    type(panel().querySelector('textarea[name="tickers"]'), 'SPY TLT GLD IEF SHY RWX');
    let validations = 0;
    route('POST /api/quant/tickers/validate', () =>
      ok({ valid: false, tickers: ['SPY', 'TLT', 'GLD', 'IEF', 'SHY', 'RWX'], asset_classes: {}, issues: validations++ === 0 ? [SHY, RWX] : [RWX] })
    );
    route('POST /api/quant/tickers/broker-check', ok(BROKER_JOB(), 202));
    route(`GET /api/quant/jobs/${JOB_ID}`, ok(BROKER_JOB({ status: 'succeeded', result: { ...COUNTS, symbols: ['SHY'], checked: 1, tradable: 1, fractionable: 1 } })));
    click(byText(panel(), 'button', 'Validate list'));
    await settle();
    click(byText(panel().querySelector('.quant-validation:not(.quant-preset-check)'), 'button', 'Check at the broker'));
    await settle(80);
    assert.deepEqual(bodyOf(find('POST', '/api/quant/tickers/broker-check')[0]), { tickers: ['SHY'] }, 'the refused RWX is no broker question');
    assert.equal(find('POST', '/api/quant/tickers/validate').length, 2, 'the list is validated again');
    assert.match(panel().textContent, /The broker answered for 1 ticker: 1 tradable, 1 fractionable, 0 it does not list\./);
  });
});

describe('Quant console fixes: a report names its data, and a family names its spent holdout (R140, R141)', () => {
  const SNAP = 'abcdef12-3456-4789-8abc-def012345678';
  const USED = { used_at: '2026-12-01T15:30:00Z', deployment_id: ID, deployment_name: 'Trend <i>A</i>', version: 2, count: 1, own: false };

  it('shows the snapshot a run read: session, kind, status and a short id with the whole one on hover', () => {
    const run = BACKTEST({
      snapshot: {
        id: SNAP, kind: 'daily', status: 'passed', session_date: '2026-11-27',
        warnings: [{ code: 'held_missing', dataset: 'SFP', count: 4 }, { code: '<b>odd</b>', dataset: null, count: 1 }],
      },
    });
    const report = validation.renderReport(run);
    const fact = byText(report, '.quant-fact', 'Data snapshot');
    assert.match(fact.textContent.replace(/\s+/g, ' '), /2026-11-27 · Daily · Passed · abcdef12/);
    const id = fact.querySelector('abbr');
    assert.equal(id.textContent, 'abcdef12');
    assert.equal(id.title, SNAP);
    const warnings = report.querySelector('.quant-snapshot-warnings');
    assert.match(warnings.querySelector('summary').textContent, /Data snapshot warnings \(2\)/);
    assert.match(warnings.textContent, /held_missing in SFP: 4/);
    assert.equal(warnings.querySelector('b'), null, 'a stored code is text, never markup');
    // An older API sends the session alone.
    const older = validation.renderReport(BACKTEST({ snapshot: undefined, snapshot_session_date: '2026-11-20' }));
    assert.match(byText(older, '.quant-fact', 'Data snapshot').textContent, /2026-11-20/);
    assert.equal(older.querySelector('.quant-snapshot-warnings'), null);
  });

  it('says on a report when its family used the holdout, and by whom, as text', () => {
    const report = validation.renderReport(BACKTEST({ family_holdout: USED }));
    const notice = report.querySelector('.quant-family-holdout');
    assert.match(notice.textContent, /Holdout used on .*2026.* by Trend <i>A<\/i> \(version 2\)\./);
    assert.match(notice.textContent, /no longer out-of-sample for any version in this trial family/);
    // The message's own icon is an <i>; the name's "<i>" must stay text inside it.
    assert.ok([...notice.querySelectorAll('i')].every((node) => node.textContent === ''), 'a name is text, never markup');
    const own = validation.renderReport(BACKTEST({ family_holdout: { ...USED, own: true, count: 2 } }));
    assert.match(own.querySelector('.quant-family-holdout').textContent, /by this version\..*The family has 2 holdout runs\./);
    assert.equal(validation.renderReport(BACKTEST()).querySelector('.quant-family-holdout'), null, 'nothing when none was used');
  });

  it('says the same on the deployment\'s version card', async () => {
    admitAdmin();
    route('GET /api/quant/deployments', ok({ deployments: [LIST_ROW] }));
    route(`GET /api/quant/deployments/${ID}`, ok(DEPLOYMENT({ family_holdout: USED })));
    await main.initQuantPage();
    main.ctx.openDeployment(ID);
    await settle();
    assert.match($('quant-panel-deployments').querySelector('.quant-family-holdout').textContent, /by Trend <i>A<\/i> \(version 2\)/);
  });

  it('flags a stock verdict whose snapshot is noisier than the thresholds, beside the verdict, as text (D3)', () => {
    const quality = {
      flagged: true,
      reasons: [
        { code: 'unexplained_moves', dataset: 'sep', count: 501, rows: 100000, share: 0.00501, threshold: 0.005 },
        { code: '<b>odd</b>', dataset: '<i>x</i>', count: 21, rows: 2000, share: 0.0105, threshold: 0.01 },
      ],
    };
    const report = validation.renderReport(BACKTEST({ verdict: 'validated', data_quality: quality }));
    const labels = [...report.querySelectorAll('.quant-report-head .quant-badges .admin-badge')].map((node) => node.textContent);
    assert.ok(labels.some((text) => /Validated/.test(text)), 'the verdict stands');
    assert.ok(labels.some((text) => /Data-quality flag/.test(text)));
    const note = report.querySelector('.quant-data-quality');
    assert.match(note.textContent, /The verdict is unchanged/);
    assert.match(note.textContent, /SEP: 501 price moves over 50% with no split or spin-off in 100,000 rows \(0\.50%\), over the 0\.5% threshold\./);
    assert.equal(note.querySelector('b'), null, 'a stored code is text, never markup');
    for (const data_quality of [null, { flagged: false, reasons: [] }, undefined]) {
      const plain = validation.renderReport(BACKTEST({ data_quality }));
      assert.equal(plain.querySelector('.quant-data-quality'), null);
      assert.doesNotMatch(plain.querySelector('.quant-report-head').textContent, /Data-quality flag/);
    }
  });

  it('names the source preset\'s spent holdout on a derived version\'s card and report, display only (D10)', async () => {
    const SOURCE = { ...USED, preset: 'multi_asset_20', deployment_name: 'Multi <i>B</i>', version: 3 };
    const report = validation.renderReport(BACKTEST({ source_holdout: SOURCE }));
    const notice = report.querySelector('.quant-source-holdout');
    assert.match(notice.textContent, /multi_asset_20's family used its holdout on .*2026.* by Multi <i>B<\/i> \(version 3\)\./);
    assert.match(notice.textContent, /This list keeps its own trial family and its own holdout/);
    assert.ok([...notice.querySelectorAll('i')].every((node) => node.textContent === ''), 'a name is text, never markup');
    assert.equal(report.querySelector('.quant-family-holdout'), null, 'its own family has used nothing');
    assert.equal(validation.renderReport(BACKTEST()).querySelector('.quant-source-holdout'), null);

    admitAdmin();
    route('GET /api/quant/deployments', ok({ deployments: [LIST_ROW] }));
    route(`GET /api/quant/deployments/${ID}`, ok(DEPLOYMENT({ source_holdout: SOURCE })));
    await main.initQuantPage();
    main.ctx.openDeployment(ID);
    await settle();
    assert.match($('quant-panel-deployments').querySelector('.quant-source-holdout').textContent, /by Multi <i>B<\/i> \(version 3\)/);
  });

  it('asks for a written reason before activating a Rejected version, and shows it after (D4)', async () => {
    admitAdmin();
    const ready = { shadow: [], activate: [] };
    const reason = 'Paper-only check of the execution path; the grid rejection is understood.';
    route('GET /api/quant/deployments', ok({ deployments: [LIST_ROW] }));
    route(`GET /api/quant/deployments/${ID}`, ok(DEPLOYMENT({ readiness: ready, activation_override_required: true })));
    route(`POST /api/quant/deployments/${ID}/activate`, ok(DEPLOYMENT({
      status: 'paper', stage: 'paper', readiness: { shadow: ['invalid_status'], activate: ['invalid_status'] },
      activated_at: NOW, activation_label: 'rejected', activation_reason: `${reason} <img src=x onerror=alert(1)>`,
    })));
    await main.initQuantPage();
    main.ctx.openDeployment(ID);
    await settle();
    const detail = $('quant-panel-deployments');
    assert.match(detail.textContent, /Its backtest's verdict is Rejected: activating needs a written reason/);
    const box = detail.querySelector('textarea[name="override_reason"]');
    assert.ok(box, 'the reason is asked for on the Lifecycle card');
    assert.equal(box.maxLength, 500);
    assert.match(document.getElementById(box.getAttribute('aria-describedby')).textContent, /Required, 20 to 500 characters/);

    // Too short: refused here, before any step-up is spent.
    type(box, '  too short  ');
    click(byText(detail, 'button', 'Activate on paper'));
    await settle();
    assert.equal(find('POST', `/api/quant/deployments/${ID}/activate`).length, 0);
    assert.equal(box.getAttribute('aria-invalid'), 'true');
    assert.match(detail.querySelector('.quant-msg-slot').textContent, /Write at least 20 characters/);

    type(box, `  ${reason}  `);
    click(byText(detail, 'button', 'Activate on paper'));
    await settle();
    const dialog = document.querySelector('.confirm-modal');
    assert.match(dialog.textContent, /although it was Rejected/);
    click(dialog.querySelector('.confirm-modal-confirm'));
    await settle(40);
    assert.deepEqual(bodyOf(find('POST', `/api/quant/deployments/${ID}/activate`)[0]), { override_reason: reason });
    const fact = byText(detail, '.quant-fact', 'At activation');
    assert.match(fact.textContent, /Rejected - override: Paper-only check/);
    assert.equal(fact.querySelector('img'), null, 'a reason is text, never markup');
  });

  it('needs no reason for any other verdict, and says when an older Rejected activation recorded none', async () => {
    admitAdmin();
    route('GET /api/quant/deployments', ok({ deployments: [LIST_ROW] }));
    route(`GET /api/quant/deployments/${ID}`, ok(DEPLOYMENT({ readiness: { shadow: [], activate: [] } })));
    route(`POST /api/quant/deployments/${ID}/activate`, ok(DEPLOYMENT({ status: 'paper', stage: 'paper', activation_label: 'validated' })));
    await main.initQuantPage();
    main.ctx.openDeployment(ID);
    await settle();
    const detail = $('quant-panel-deployments');
    assert.equal(detail.querySelector('textarea[name="override_reason"]'), null);
    click(byText(detail, 'button', 'Activate on paper'));
    await settle(40);
    assert.equal(bodyOf(find('POST', `/api/quant/deployments/${ID}/activate`)[0]), undefined, 'no body, as before');
    assert.equal(byText(detail, '.quant-fact', 'At activation'), undefined, 'only a Rejected activation names an override');

    route(`GET /api/quant/deployments/${ID}`, ok(DEPLOYMENT({ activated_at: NOW, activation_label: 'rejected', activation_reason: null })));
    main.ctx.openDeployment(ID);
    await settle();
    assert.match(byText(detail, '.quant-fact', 'At activation').textContent, /Rejected - no override reason recorded/);
  });
});

describe('Quant console P2: readable reports (R145, R146, R147)', () => {
  const row = (table, name) => [...table.querySelectorAll('tbody tr')].find((tr) => tr.querySelector('.quant-tip-btn')?.textContent === name);
  const cells = (tr) => [tr.querySelector('[data-label="Value"]').textContent, tr.querySelector('[data-label="Threshold"]').textContent];
  const GATES = [
    { name: 'plateau_one_at_a_time', value: { r10: 0.9168112359132874, r20: 0.8021, max_step: 0.12, sign_change: false }, threshold: { r10: 0.7, r20: 0.5, max_step: 0.3 }, passed: true, applicable: true, status: 'passed' },
    { name: 'plateau_joint', value: { positive_share: 0.94, median_r: 0.81 }, threshold: { positive_share: 0.9, median_r: 0.7 }, passed: true, applicable: true, status: 'passed' },
    { name: 'walk_forward', value: 0.3333333, threshold: 0.6, passed: false, applicable: true, status: 'failed' },
    { name: 'average_exposure', value: false, threshold: true, passed: false, applicable: true, status: 'failed' },
    { name: 'placebos', value: 0.972, threshold: 0.95, passed: true, applicable: true, status: 'passed' },
    { name: 'plateau_heatmaps', value: 0.667, threshold: 0.6, passed: true, applicable: true, status: 'passed' },
  ];

  it('R145: prints each gate in words, never raw JSON, and the walk-forward share as windows', () => {
    const run = { diagnostics: { walkforward: { n_windows: 3, oos_positive_share: 0.3333333 } }, verdict: 'unvalidated', sensitivity_status: 'done' };
    const table = validation.gateTable(GATES, run);
    assert.doesNotMatch(table.textContent, /[{}"]/, 'no JSON');
    assert.deepEqual(cells(row(table, 'Plateau one at a time')), ['r10 0.917 · r20 0.802 · largest step 0.120 · sign change: no', 'r10 0.700 · r20 0.500 · largest step 0.300']);
    assert.deepEqual(cells(row(table, 'Plateau joint')), ['positive share 94% · median ratio 0.810', 'positive share 90% · median ratio 0.700']);
    assert.deepEqual(cells(row(table, 'Walk forward')), ['1 of 3 windows (33%)', '60%']);
    assert.deepEqual(cells(row(table, 'Average exposure')), ['No', 'Yes']);
    assert.deepEqual(cells(row(table, 'Placebos')), ['97th percentile', '95th percentile']);
    assert.deepEqual(cells(row(table, 'Plateau heatmaps')), ['67%', '60%']);
    // Without diagnostics the walk-forward share falls back to a percentage.
    assert.equal(cells(row(validation.gateTable(GATES), 'Walk forward'))[0], '33%');
  });

  it('R145: gives every gate name an accessible tooltip, shown on focus and hover, hidden on blur, mouse-out and Escape', () => {
    const table = validation.gateTable([...GATES, { name: 'dsr_min', value: 0.9, threshold: 0.95, passed: false, applicable: true }]);
    document.body.appendChild(table);
    try {
      for (const trigger of table.querySelectorAll('tbody th')) {
        const btn = trigger.querySelector('button.quant-tip-btn');
        assert.ok(btn, 'a focusable trigger');
        const bubble = document.getElementById(btn.getAttribute('aria-describedby'));
        assert.equal(bubble.getAttribute('role'), 'tooltip');
        assert.ok(bubble.textContent.length > 20, 'it says something');
        assert.equal(bubble.hidden, true);
      }
      const exposure = row(table, 'Average exposure').querySelector('.quant-tip-btn');
      const bubble = document.getElementById(exposure.getAttribute('aria-describedby'));
      assert.match(bubble.textContent, /average exposure/i);
      assert.match(bubble.textContent, /Passes on Yes/);
      exposure.focus();
      assert.equal(bubble.hidden, false, 'shown on focus');
      document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      assert.equal(bubble.hidden, true, 'Escape hides it');
      exposure.blur();
      const wrap = exposure.parentElement;
      wrap.dispatchEvent(new dom.window.MouseEvent('mouseenter'));
      assert.equal(bubble.hidden, false, 'shown on hover');
      wrap.dispatchEvent(new dom.window.MouseEvent('mouseleave'));
      assert.equal(bubble.hidden, true, 'hidden on mouse-out');
      exposure.focus();
      exposure.blur();
      assert.equal(bubble.hidden, true, 'hidden on blur');
      assert.match(document.getElementById(row(table, 'Walk forward').querySelector('.quant-tip-btn').getAttribute('aria-describedby')).textContent, /12-month windows/);
      // A redraw that removes the tip while its bubble shows: the next key press lets go of the page.
      wrap.dispatchEvent(new dom.window.MouseEvent('mouseenter'));
      assert.equal(bubble.hidden, false);
      const released = [];
      const remove = document.removeEventListener;
      document.removeEventListener = function (type, ...rest) {
        released.push(type);
        return remove.call(this, type, ...rest);
      };
      try {
        wrap.remove();
        document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'a', bubbles: true }));
      } finally {
        document.removeEventListener = remove;
      }
      assert.deepEqual(released, ['keydown'], 'the detached tip releases its Escape listener');
    } finally {
      table.remove();
    }
  });

  it('R146: shows walk-forward windows, PBO and IC decay as tables, and the rest without repeating them', () => {
    const diagnostics = {
      walkforward: { n_windows: 2, oos_positive_share: 0.5, scheme: 'expanding', windows: [
        { train_start: '2006-01-03', train_end: '2008-12-31', test_start: '2009-01-02', test_end: '2009-12-31', n_sessions: 252, sharpe: 0.84 },
        { train_start: '2006-01-03', train_end: '2009-12-31', test_start: '2010-01-04', test_end: '2010-12-31', n_sessions: 252, sharpe: -0.2 },
      ] },
      pbo: { pbo: 0.125, n_splits: 70, n_blocks: 8, n_configs: 40, logit_mean: 1.2, logit_p5: -0.4, most_selected_config: 7, most_selected_share: 0.3 },
      signal: { ic_mean: 0.03, ic_decay: { 1: 0.0276, 2: 0.0233, 3: null, 6: 0.01 } },
      return_risk: { sharpe: 0.71 },
    };
    const report = validation.renderReport(BACKTEST({ diagnostics }));
    const box = report.querySelector('details.quant-diagnostics:last-of-type');
    const tables = [...box.querySelectorAll('table')];
    assert.equal(tables.length, 3);
    const text = (table) => [...table.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((cell) => cell.textContent).join(' | '));
    assert.deepEqual(text(tables[0])[0], '1 | 2009-01-02 to 2009-12-31 | 2006-01-03 to 2008-12-31 | 252 | 0.84');
    assert.ok(text(tables[1]).includes('Probability of backtest overfitting | 0.125'));
    assert.ok(text(tables[1]).includes('Most selected share | 30%'));
    assert.deepEqual(text(tables[2]), ['1 month | 0.0276', '2 months | 0.0233', '3 months | —', '6 months | 0.0100']);
    const spark = box.querySelector('svg.quant-spark');
    assert.equal(spark.getAttribute('aria-hidden'), 'true', 'the table is the accessible version');
    assert.match(spark.querySelector('path').getAttribute('d'), /^M.*L.*M/, 'a null breaks the line');
    const generic = box.querySelector('.quant-kv').textContent;
    assert.match(generic, /Return risk/);
    assert.match(generic, /Ic mean/i);
    assert.doesNotMatch(generic, /2009-01-02|Ic decay|Logit/i, 'nothing tabled is repeated');
    assert.match(validation.renderReport(BACKTEST({ diagnostics: { pbo: { pbo: null, n_configs: 1, note: 'one configuration' } } })).textContent, /Probability of backtest overfittingNot computed/);
  });

  it('R146: adds beta, information ratio and ex-top-10-months Sharpe to the headline metrics, "—" when absent', () => {
    const facts = (run) => Object.fromEntries([...validation.renderReport(run).querySelector('.quant-metrics').querySelectorAll('.quant-fact')].map((item) => [item.querySelector('dt').textContent, item.querySelector('dd').textContent]));
    const shown = facts(BACKTEST({ diagnostics: { benchmark: { equity: { beta: 0.4213 }, template: { information_ratio: 0.38 } }, concentration: { ex_top10_months_sharpe: 0.21 } } }));
    assert.equal(shown['Beta vs equity benchmark'], '0.42');
    assert.equal(shown['Information ratio vs benchmark'], '0.38');
    assert.equal(shown['Sharpe excluding the top 10 months'], '0.21');
    const empty = facts(BACKTEST({ diagnostics: null }));
    assert.equal(empty['Beta vs equity benchmark'], '—');
    assert.equal(empty['Sharpe excluding the top 10 months'], '—');
    assert.equal('Beta vs equity benchmark' in Object.fromEntries([...validation.metricFacts({ sharpe: 1 }).querySelectorAll('dt')].map((dt) => [dt.textContent, 1])), false, 'a holdout\'s metrics stay as they were');
  });

  it('R147: prints Final NAV as currency and the config hash as 12 characters with the whole hash on hover', () => {
    const metrics = validation.metricFacts({ final_nav: 1753072.242, config_hash: 'abc123def4567890ffff' });
    assert.match(metrics.textContent, /Final NAV\$1,753,072/);
    const hash = metrics.querySelector('abbr.quant-hash');
    assert.equal(hash.textContent, 'abc123def456');
    assert.equal(hash.title, 'abc123def4567890ffff');
  });
});
