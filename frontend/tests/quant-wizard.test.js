import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
  PRESETS,
  RUN_ID,
  SNAPSHOT_ID,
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

/* R52 (.claude/specs/2026-11-28-quant.md): the wizard runs template ->
   params -> universe -> create -> pre-registration -> backtest report ->
   holdout -> shadow or activate, with budget and limits and risk thresholds
   opened from that last step (R142), rendering gates, diagnostics and
   heatmaps, against a mocked fetch in the shapes of server/schemas/quant.py. */

useQuantDom();

const HOLDOUT_JOB = '66666666-6666-4666-8666-666666666666';
const HOLDOUT_RUN = '77777777-7777-4777-8777-777777777777';
const SENSITIVITY_JOB = '88888888-8888-4888-8888-888888888888';
/* `JobOut.result` as the worker writes it (engine/research.py). */
const BACKTEST_RESULT = {
  mode: 'single',
  backtest_run_ids: [RUN_ID],
  snapshot_id: SNAPSHOT_ID,
  config_hash: 'abc123def4567890',
  n_trials: 4,
  sensitivity_job_id: SENSITIVITY_JOB,
};
const HOLDOUT = {
  id: HOLDOUT_RUN, deployment_version_id: DEPLOYMENT().current_version.id, backtest_run_id: RUN_ID, snapshot_id: SNAPSHOT_ID,
  holdout_start: '2022-01-03', holdout_end: '2026-11-27', metrics: { sharpe: 0.52 }, passed: true, created_at: NOW,
};
let main;

before(async () => {
  main = await import('../js/quant/main.js');
  const api = await import('../js/quant/api.js');
  api.setPollTiming({ initial: 0, max: 0, factor: 1 });
});

const panel = () => $('quant-panel-new');
const title = () => $('quant-wizard-title').textContent;
const button = (text) => byText(panel(), 'button', text);
const submit = (form) => form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));

const PREREG = {
  hypothesis: 'Momentum persists across asset classes because investors under-react.',
  metrics: ['return_risk.sharpe', 'return_risk.max_drawdown'],
  gates: { dsr_min: 0.97 },
  max_drawdown_limit: 0.25,
  published_sharpe: null,
  published_source: null,
};
const LIMITS = { allocated_capital: 10000, max_order_notional: 1000, max_daily_notional: 2000, max_position_notional: 3000, updated_at: NOW };
const WITH_PREREG = (overrides = {}) =>
  DEPLOYMENT({
    limits: LIMITS,
    current_version: { ...DEPLOYMENT().current_version, preregistration: PREREG, preregistered_at: NOW },
    readiness: { shadow: ['backtest_missing'], activate: ['backtest_missing', 'global_limits_missing'] },
    ...overrides,
  });
/* Backtested and held out: a deployment at its launch step. */
const LAUNCH = (overrides = {}) =>
  WITH_PREREG({ latest_backtest: SUMMARY(), holdout: HOLDOUT, readiness: { shadow: [], activate: ['global_limits_missing'] }, ...overrides });

describe('Quant wizard (R52)', () => {
  it('walks every step in order, with a step-up retry and a refusal shown as a sentence (R142)', async () => {
    admitAdmin();
    route('GET /api/quant/catalog', ok(CATALOG()));
    route('GET /api/quant/presets', ok(PRESETS()));
    route('GET /api/quant/limits', ok({ limits: null, allocated_total: 0, active_deployments: 0 }));
    await main.initQuantPage();
    assert.equal($('quant-state-content').hidden, false);

    click($('quant-tab-new'));
    await settle();

    // 1. Template: the edge source, why it persists and when it fails.
    assert.match(title(), /Step 1 of 8: Template/);
    assert.match(panel().textContent, /Cross-sectional momentum across asset classes/);
    assert.match(panel().textContent, /Investors under-react to slow news/);
    assert.match(panel().textContent, /Sharp reversals after crashes/);
    assert.match(panel().textContent, /252 sessions/);
    click(button('Next'));
    assert.match(title(), /Step 1 of 8/, 'no template chosen, no advance');
    assert.match(panel().querySelector('.quant-msg-slot').textContent, /Choose a template/);
    click(panel().querySelector('input[name="quant-template"][value="momentum_rotation"]'));
    click(button('Next'));

    // 2. Params, generated from params_schema, changed fields marked.
    assert.match(title(), /Step 2 of 8: Parameters/);
    type(panel().querySelector('input[name="name"]'), 'Momentum test');
    const topK = panel().querySelector('input[name="top_k"]');
    assert.equal(topK.min, '1');
    assert.equal(topK.max, '15');
    type(topK, '4');
    const topWrap = topK.closest('.quant-param');
    assert.ok(topWrap.classList.contains('is-changed'));
    assert.match(topWrap.textContent, /Changed from the default \(3\)/);
    const window = panel().querySelector('input[name="window_multiplier"]').closest('.quant-param');
    assert.equal(window.classList.contains('is-changed'), false);
    assert.equal(window.querySelector('.quant-changed').textContent, '');
    assert.ok(byText(panel(), '.quant-param', 'Weighting').querySelector('[role="combobox"]'), 'an enum is a Liquid Glass combobox');
    const rules = panel().querySelector('.quant-rules');
    assert.match(rules.textContent, /Turning it on counts as a trial/);
    const x1 = byText(rules, '.quant-check', 'X1').querySelector('input');
    click(x1);
    assert.match(x1.closest('.quant-check').textContent, /Changed from the default/);
    // Out of bounds is caught before anything is sent.
    type(topK, '99');
    click(button('Next'));
    assert.match(title(), /Step 2 of 8/);
    assert.equal(topK.getAttribute('aria-invalid'), 'true');
    type(topK, '4');
    click(button('Next'));

    // 3. Universe: a custom list is validated and labelled hindsight-selected.
    assert.match(title(), /Step 3 of 8: Universe/);
    click(panel().querySelector('input[name="quant-universe"][value="custom"]'));
    assert.match(byText(panel(), '.quant-option', 'Custom ticker list').textContent, /Hindsight-selected/);
    type(panel().querySelector('textarea[name="tickers"]'), 'spy, tqqq');
    route(
      'POST /api/quant/tickers/validate',
      ok({
        valid: false,
        tickers: ['SPY', 'TQQQ'],
        asset_classes: { SPY: 'equity', TQQQ: 'equity' },
        issues: [
          { code: 'leveraged_or_inverse', level: 'refuse', ticker: 'TQQQ', message: 'refused' },
          { code: 'alpaca_unchecked', level: 'warn', ticker: 'SPY', message: 'warned' },
        ],
      })
    );
    click(button('Validate list'));
    await settle();
    assert.deepEqual(bodyOf(find('POST', '/api/quant/tickers/validate')[0]), {
      template: 'momentum_rotation',
      tickers: ['SPY', 'TQQQ'],
      asset_classes: {},
    });
    assert.match(panel().textContent, /TQQQ is a leveraged or inverse fund/);
    assert.match(panel().textContent, /SPY has not been checked against the broker yet/);
    assert.match(panel().querySelector('.quant-issues-refuse').textContent, /TQQQ/);
    click(button('Next'));
    await settle();
    assert.match(title(), /Step 3 of 8/, 'a refused list does not advance');
    assert.match(panel().querySelector('.quant-msg-slot').textContent, /Fix the refused tickers/);

    route(
      'GET /api/quant/tickers/search',
      ok({
        query: 'GLD',
        template: 'momentum_rotation',
        as_of: '2026-11-27',
        results: [
          {
            ticker: 'GLD', permaticker: 1, table_name: 'SFP', kind: 'fund', category: 'ETF', exchange: 'NYSEARCA', sector: null,
            industry: null, is_delisted: false, first_price_date: '2004-11-18', last_price_date: '2026-11-27', sessions: 5550,
            median_dollar_volume: 1.2e9, asset_class: 'commodity', alpaca_tradable: true, alpaca_fractionable: true, issues: [],
          },
        ],
      })
    );
    type(panel().querySelector('input[name="q"]'), 'GLD');
    click(button('Search'));
    await settle();
    const search = find('GET', '/api/quant/tickers/search')[0];
    assert.equal(search.url.searchParams.get('q'), 'GLD');
    assert.equal(search.url.searchParams.get('template'), 'momentum_rotation');
    assert.match(panel().querySelector('.quant-search-results').textContent, /as of 2026-11-27/);
    click(panel().querySelector('button[aria-label="Add GLD"]'));
    assert.match(panel().querySelector('textarea[name="tickers"]').value, /GLD/);

    // ...then a fitting preset instead, checked against the reference before it is used (R136).
    click(panel().querySelector('input[name="quant-universe"][value="preset:multi_asset_20"]'));
    click(button('Next'));
    await settle();

    // 4. Create.
    assert.match(title(), /Step 4 of 8: Create/);
    assert.match(panel().textContent, /top_k = 4/);
    assert.match(panel().textContent, /Multi-asset 20/);
    route('POST /api/quant/deployments', ok(DEPLOYMENT(), 201));
    click(button('Create deployment'));
    await settle();
    assert.deepEqual(bodyOf(find('POST', '/api/quant/deployments')[0]), {
      name: 'Momentum test',
      template: 'momentum_rotation',
      params: { top_k: 4, x1_slot_crash: true },
      universe: { kind: 'preset', preset: 'multi_asset_20' },
      offline_trials: 0,
    });

    // 5. Pre-registration, straight after Create: Next never passes through limits or risk (R142).
    assert.match(title(), /Step 5 of 8: Pre-registration/);
    assert.deepEqual(
      [...panel().querySelectorAll('.quant-step-label')].map((node) => node.textContent),
      ['Template', 'Parameters', 'Universe', 'Create', 'Pre-registration', 'Backtest', 'Holdout', 'Shadow or activate']
    );
    // Readiness codes as sentences from here on, only this step's (R149).
    const readiness = panel().querySelector('.quant-readiness');
    assert.match(readiness.textContent, /Pre-register the hypothesis and gates/);
    assert.doesNotMatch(readiness.textContent, /account-wide limits|dollar limits/);
    assert.doesNotMatch(readiness.textContent, /preregistration_missing|global_limits_missing/);
    // R144: the hypothesis starts from the template's catalog text.
    assert.equal(
      panel().querySelector('textarea[name="hypothesis"]').value,
      'Edge source: Cross-sectional momentum across asset classes. Persists because: Investors under-react to slow news. Fails when: Sharp reversals after crashes.'
    );
    const dsr = panel().querySelector('input[name="dsr_min"]');
    assert.equal(dsr.min, '0.95', 'a min gate may only rise');
    assert.equal(panel().querySelector('input[name="pbo_max"]').max, '0.2', 'a max gate may only fall');
    type(panel().querySelector('textarea[name="hypothesis"]'), PREREG.hypothesis);
    type(dsr, '0.97');
    click(button('Pre-register'));
    await settle();
    assert.equal(find('PUT', `/api/quant/deployments/${ID}/preregistration`).length, 0);
    assert.equal(panel().querySelector('input[name="max_drawdown_limit"]').getAttribute('aria-invalid'), 'true');
    type(panel().querySelector('input[name="max_drawdown_limit"]'), '0.25');
    type(panel().querySelector('input[name="published_sharpe"]'), '0.8');
    click(button('Pre-register'));
    await settle();
    assert.match(panel().querySelector('.quant-msg-slot').textContent, /published Sharpe and its source together/);
    type(panel().querySelector('input[name="published_sharpe"]'), '');
    route(`PUT /api/quant/deployments/${ID}/preregistration`, ok(WITH_PREREG()));
    click(button('Pre-register'));
    await settle();
    const confirm = document.querySelector('.confirm-modal.active');
    assert.match(confirm.textContent, /written once and can never be replaced/);
    click(confirm.querySelector('.confirm-modal-confirm'));
    await settle();
    assert.deepEqual(bodyOf(find('PUT', `/api/quant/deployments/${ID}/preregistration`)[0]), {
      hypothesis: PREREG.hypothesis,
      metrics: PREREG.metrics,
      gates: { dsr_min: 0.97 },
      max_drawdown_limit: 0.25,
    });

    // 6. Backtest: a job polled to the end, then the validation report.
    assert.match(title(), /Step 6 of 8: Backtest/);
    assert.match(panel().querySelector('.quant-readiness').textContent, /Run a backtest of the current version/);
    assert.doesNotMatch(panel().querySelector('.quant-readiness').textContent, /account-wide limits/, 'R149: not this step\'s');
    route('POST /api/quant/backtests', ok({ jobs: [JOB()] }, 202));
    route(`GET /api/quant/jobs/${JOB_ID}`, [
      ok(JOB({ status: 'running', progress: 0.5 })),
      ok(JOB({ status: 'succeeded', progress: 1, result: BACKTEST_RESULT })),
    ]);
    route(`GET /api/quant/deployments/${ID}`, ok(WITH_PREREG({ latest_backtest: SUMMARY(), readiness: { shadow: [], activate: ['global_limits_missing'] } })));
    route(`GET /api/quant/backtests/${RUN_ID}`, ok(BACKTEST()));
    click(button('Run backtest'));
    await settle(80);
    assert.deepEqual(bodyOf(find('POST', '/api/quant/backtests')[0]), { deployment_ids: [ID], mode: 'single' });
    assert.equal(find('GET', `/api/quant/jobs/${JOB_ID}`).length, 2, 'polled until done, then stopped');
    assert.match($('quant-jobs').textContent, /Backtest finished/);
    const report = panel().querySelector('.quant-report');
    assert.ok(report, 'the validation report is drawn');
    assert.match(report.querySelector('.quant-report-head').textContent, /Verdict: Unvalidated/);
    // Headline metrics: the trial count, DSR and PSR.
    assert.match(report.textContent, /Trials counted\s*4/);
    assert.match(report.textContent, /Deflated Sharpe \(DSR\)\s*0\.910/);
    assert.match(report.textContent, /PSR \(Sharpe > 0\)\s*0\.970/);
    // gate_results: name, value, threshold, passed / not applicable, note.
    const gates = [...report.querySelectorAll('.quant-gates tbody tr')];
    assert.equal(gates.length, 2);
    assert.match(gates[0].textContent, /DSR min/);
    assert.match(gates[0].textContent, /0\.910/);
    assert.match(gates[0].textContent, /0\.950/);
    assert.match(gates[0].textContent, /Failed/);
    assert.match(gates[0].textContent, /Deflated by 4 trials/);
    assert.match(gates[1].textContent, /Not applicable/);
    // NAV, frictionless NAV and drawdown, then the tornado and the heatmap.
    const titles = [...report.querySelectorAll('.quant-chart-title')].map((node) => node.textContent);
    assert.ok(titles.includes('NAV and frictionless NAV'));
    assert.ok(titles.includes('Drawdown'));
    assert.ok(titles.some((text) => /tornado/i.test(text)));
    const heat = [...report.querySelectorAll('.quant-chart')].find((node) => /Heatmap/.test(node.textContent));
    assert.ok(heat, 'the heatmap is drawn');
    assert.equal(heat.querySelectorAll('rect.quant-heat-cell').length - heat.querySelectorAll('.quant-legend rect').length, 6);
    assert.equal(heat.querySelectorAll('rect.is-below:not(.quant-heat-none)').length, 1, 'the one cell below 0.5 is outlined');
    assert.match(heat.querySelector('table').textContent, /0\.40/);
    assert.match(heat.textContent, /67% of cells/);
    assert.match(report.textContent, /window_multiplier \(failed\)/);
    // Diagnostics, rendered generically.
    const diagnostics = report.querySelector('.quant-diagnostics');
    assert.match(diagnostics.textContent, /Return risk/);
    assert.match(diagnostics.textContent, /Sortino/);
    assert.match(diagnostics.textContent, /Cost drag bp/);

    // 7. The one-time holdout, behind a "can be run once" confirm.
    click(button('Next'));
    assert.match(title(), /Step 7 of 8: Holdout/);
    assert.match(panel().querySelector('.quant-readiness').textContent, /Nothing on this step blocks shadow or activation/);
    route(`POST /api/quant/backtests/${RUN_ID}/holdout`, ok(JOB({ id: HOLDOUT_JOB, status: 'queued' }), 202));
    route(
      `GET /api/quant/jobs/${HOLDOUT_JOB}`,
      ok(JOB({ id: HOLDOUT_JOB, status: 'succeeded', result: { mode: 'holdout', holdout_run_id: HOLDOUT_RUN, snapshot_id: SNAPSHOT_ID } }))
    );
    route(
      `GET /api/quant/deployments/${ID}`,
      ok(
        LAUNCH({ limits: null, readiness: { shadow: [], activate: ['limits_missing', 'global_limits_missing'] } })
      )
    );
    click(button('Run the one-time holdout'));
    await settle();
    const once = document.querySelector('.confirm-modal.active');
    assert.match(once.textContent, /can be run once/);
    click(once.querySelector('.confirm-modal-confirm'));
    await settle(60);
    assert.equal(find('POST', `/api/quant/backtests/${RUN_ID}/holdout`).length, 1);
    assert.match(panel().querySelector('.quant-holdout').textContent, /Passed/);
    assert.match(panel().querySelector('.quant-holdout').textContent, /2022-01-03 to 2026-11-27/);

    // 8. Activate is gated on readiness (A11): disabled, and saying why,
    // until `readiness.activate` is empty; then step-up (cancel changes
    // nothing) and a 409 shown as a sentence; then shadow.
    click(button('Next'));
    assert.match(title(), /Step 8 of 8: Shadow or activate$/);
    assert.match(panel().querySelector('.quant-readiness').textContent, /Set this deployment's dollar limits/);
    let activate = button('Activate on paper');
    assert.match(activate.textContent, /Needs re-authentication/);
    assert.equal(activate.disabled, true, 'blocked while readiness.activate is non-empty');
    const why = document.getElementById(activate.getAttribute('aria-describedby'));
    assert.ok(why, 'the disabled button points at its reasons');
    assert.match(why.textContent, /Set the account-wide limits on the Limits tab first/);
    assert.equal(button('Start in shadow').disabled, false, 'shadow is ready');
    assert.equal(button('Start in shadow').hasAttribute('aria-describedby'), false);
    click(activate);
    await settle();
    assert.equal(find('POST', `/api/quant/deployments/${ID}/activate`).length, 0, 'a blocked activate sends nothing');
    assert.equal(document.getElementById('quant-stepup'), null, 'and asks for no step-up');

    // R142: budget and limits open from here, a sub-view of this step, and keep their step-up.
    click(button('Budget and limits'));
    await settle();
    assert.match(title(), /Step 8 of 8: Shadow or activate - Budget and limits/);
    assert.equal(panel().querySelector('.quant-step.is-current .quant-step-label').textContent, 'Shadow or activate');
    assert.match(panel().querySelector('.quant-readiness').textContent, /Set this deployment's dollar limits/);
    assert.match(panel().textContent, /account-wide limits are not set yet/);
    type(panel().querySelector('input[name="allocated_capital"]'), '10000');
    type(panel().querySelector('input[name="max_order_notional"]'), '1000');
    type(panel().querySelector('input[name="max_daily_notional"]'), '2000');
    type(panel().querySelector('input[name="max_position_notional"]'), '3000');
    route(`PUT /api/quant/deployments/${ID}/limits`, [fail(403, 'step_up_required'), ok(LAUNCH())]);
    route('POST /api/quant/step-up', ok({ step_up_expires_at: NOW, max_age_seconds: 300 }));
    const save = button('Save and return');
    assert.match(save.textContent, /needs re-authentication/);
    click(save);
    await settle();
    const dialog = document.getElementById('quant-stepup');
    assert.ok(dialog, 'a 403 step_up_required opens the step-up dialog');
    type(document.getElementById('quant-stepup-password'), 'correct horse');
    type(document.getElementById('quant-stepup-code'), '123456');
    submit(dialog.querySelector('form'));
    await settle();
    assert.deepEqual(bodyOf(find('POST', '/api/quant/step-up')[0]), { password: 'correct horse', code: '123456' });
    assert.equal(find('PUT', `/api/quant/deployments/${ID}/limits`).length, 2, 'the request is retried once');
    assert.deepEqual(bodyOf(find('PUT', `/api/quant/deployments/${ID}/limits`)[1]), {
      allocated_capital: 10000,
      max_order_notional: 1000,
      max_daily_notional: 2000,
      max_position_notional: 3000,
    });
    assert.equal(document.getElementById('quant-stepup'), null, 'the dialog closes');
    assert.equal(find('PUT', '/api/quant/budgets').length, 0, 'an untouched budget is not written');
    // Back on the launch step, its readiness re-read from the saved deployment.
    assert.match(title(), /Step 8 of 8: Shadow or activate$/);
    assert.match(panel().querySelector('.quant-msg-slot').textContent, /Limits saved/);
    assert.doesNotMatch(panel().querySelector('.quant-readiness').textContent, /dollar limits/);
    assert.equal(button('Activate on paper').disabled, true, 'still blocked by the account-wide limits');

    // Risk thresholds, defaults from the response's `risk`; Back saves nothing.
    click(button('Risk thresholds'));
    assert.match(title(), /Step 8 of 8: Shadow or activate - Risk thresholds/);
    click(button('Back to Shadow or activate'));
    assert.match(title(), /Step 8 of 8: Shadow or activate$/);
    click(button('Risk thresholds'));
    assert.match(panel().textContent, /These are the §10 defaults/);
    route(`PUT /api/quant/deployments/${ID}/risk`, ok(LAUNCH()));
    click(button('Save and return'));
    await settle();
    assert.equal(find('PUT', `/api/quant/deployments/${ID}/risk`).length, 1);
    const risk = bodyOf(find('PUT', `/api/quant/deployments/${ID}/risk`)[0]);
    assert.equal(risk.daily_loss_pct, 0.05);
    assert.equal(risk.stop_loss_pct, null);
    assert.equal(risk.breakdown_multiple, 1.25);
    assert.equal(risk.reentry_cooldown_sessions, 5);
    assert.equal(risk.trailing_stop_kind, null);
    assert.equal(risk.stop_check, 'close');
    assert.match(title(), /Step 8 of 8: Shadow or activate$/);
    assert.match(panel().querySelector('.quant-msg-slot').textContent, /Risk thresholds saved/);

    // The account limits get set elsewhere; Refresh re-reads the deployment and re-gates.
    route(
      `GET /api/quant/deployments/${ID}`,
      ok(WITH_PREREG({ latest_backtest: SUMMARY(), holdout: HOLDOUT, readiness: { shadow: [], activate: [] } }))
    );
    click($('quant-refresh'));
    await settle();
    assert.match(title(), /Step 8 of 8/, 'refresh keeps the step');
    activate = button('Activate on paper');
    assert.equal(activate.disabled, false, 'enabled once readiness.activate is empty');
    assert.equal(activate.hasAttribute('aria-describedby'), false);
    assert.match(panel().querySelector('.quant-readiness').textContent, /To activate on paper\s*Ready/);

    // Readiness can still change server-side after the page read it: a 409 is a sentence.
    route(`POST /api/quant/deployments/${ID}/activate`, [fail(403, 'step_up_required'), fail(409, 'kill_switch_engaged')]);
    click(activate);
    await settle();
    const stepUp = document.getElementById('quant-stepup');
    assert.ok(stepUp);
    click(byText(stepUp, 'button', 'Cancel'));
    await settle();
    assert.equal(document.getElementById('quant-stepup'), null);
    assert.equal(find('POST', `/api/quant/deployments/${ID}/activate`).length, 1, 'a cancelled step-up retries nothing');
    assert.equal(find('POST', '/api/quant/step-up').length, 1, 'and asks the server nothing');
    assert.match(panel().querySelector('.quant-readiness').textContent, /Draft/, 'the stage is unchanged');

    click(activate);
    await settle();
    const slot = panel().querySelector('.quant-msg-slot');
    assert.match(slot.textContent, /The kill switch is engaged/);
    assert.doesNotMatch(slot.textContent, /kill_switch_engaged|\{|"detail"/);

    route(`POST /api/quant/deployments/${ID}/shadow`, ok(WITH_PREREG({ status: 'shadow', stage: 'shadow', active_version: 1 })));
    click(button('Start in shadow'));
    await settle();
    assert.match(panel().querySelector('.quant-msg-slot').textContent, /running in shadow/);
    assert.match(panel().querySelector('.quant-readiness').textContent, /Shadow/);
  });

  /* R128: the Create step names the deployments that already have this exact configuration. */
  const OTHER = '99999999-9999-4999-8999-999999999999';
  const EXPECTED_BODY = {
    name: 'Momentum again',
    template: 'momentum_rotation',
    params: {},
    universe: { kind: 'preset', preset: 'multi_asset_20' },
    offline_trials: 0,
  };
  const toCreateStep = async () => {
    admitAdmin();
    route('GET /api/quant/catalog', ok(CATALOG()));
    route('GET /api/quant/presets', ok(PRESETS()));
    route('GET /api/quant/limits', ok({ limits: null, allocated_total: 0, active_deployments: 0 }));
    await main.initQuantPage();
    click($('quant-tab-new'));
    await settle();
    click(panel().querySelector('input[name="quant-template"][value="momentum_rotation"]'));
    click(button('Next'));
    type(panel().querySelector('input[name="name"]'), 'Momentum again');
    click(button('Next'));
    click(panel().querySelector('input[name="quant-universe"][value="preset:multi_asset_20"]'));
    click(button('Next'));
    await settle();
    assert.match(title(), /Step 4 of 8: Create/);
  };

  it('warns before Create when the configuration already exists, as text, and still creates (R128)', async () => {
    route(
      'POST /api/quant/deployments/preview',
      ok({ config_hash: 'abc123', duplicates: [{ deployment_id: OTHER, name: 'Momentum <b>A</b>', version: 2, stage: 'shadow' }] })
    );
    await toCreateStep();
    assert.deepEqual(bodyOf(find('POST', '/api/quant/deployments/preview')[0]), EXPECTED_BODY);
    const warning = panel().querySelector('.quant-duplicates');
    assert.match(warning.textContent, /This configuration already exists/);
    assert.match(warning.textContent, /Same configuration as Momentum <b>A<\/b> \(version 2\)/);
    assert.equal(warning.querySelector('b'), null, 'a name is text, never markup');
    assert.equal(warning.querySelector('button').getAttribute('aria-label'), 'Open Momentum <b>A</b>');

    route('POST /api/quant/deployments', ok(DEPLOYMENT(), 201));
    click(button('Create deployment'));
    await settle();
    assert.deepEqual(bodyOf(find('POST', '/api/quant/deployments')[0]), EXPECTED_BODY);
    assert.match(title(), /Step 5 of 8: Pre-registration/);
  });

  it('opens the existing deployment from the warning, and a failed check says nothing (R128)', async () => {
    route('POST /api/quant/deployments/preview', [
      fail(500),
      ok({ config_hash: 'abc123', duplicates: [{ deployment_id: OTHER, name: 'Momentum A', version: 1, stage: 'draft' }] }),
    ]);
    await toCreateStep();
    assert.equal(panel().querySelector('.quant-duplicates').textContent, '', 'a failed check shows no warning');
    assert.ok(button('Create deployment'), 'and Create is still offered');

    click(button('Back'));
    click(button('Next'));
    await settle();
    assert.match(panel().querySelector('.quant-duplicates').textContent, /Same configuration as Momentum A \(version 1\)/);
    click(panel().querySelector('.quant-duplicates button'));
    await settle();
    assert.equal($('quant-tab-deployments').getAttribute('aria-selected'), 'true');
    assert.equal(find('POST', '/api/quant/deployments').length, 0, 'opening it created nothing');
  });

  it('shows the sensitivity grid in progress, then swaps in the heatmaps when it finishes', async () => {
    admitAdmin();
    route('GET /api/quant/catalog', ok(CATALOG()));
    route('GET /api/quant/backtests', ok({ runs: [SUMMARY({ verdict: null, sensitivity_status: 'in_progress' })] }));
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let reads = 0;
    route(`GET /api/quant/backtests/${RUN_ID}`, () => {
      reads += 1;
      if (reads === 1) {
        return ok(BACKTEST({ verdict: null, sensitivity_status: 'in_progress', sensitivity: { status: 'in_progress', done: 3, total: 10 } }));
      }
      return gate.then(() => ok(BACKTEST()));
    });
    await main.initQuantPage();
    click($('quant-tab-validation'));
    await settle();
    const host = $('quant-panel-validation');
    const progress = host.querySelector('.quant-progress');
    assert.ok(progress, 'progress shows while the grid runs');
    assert.equal(progress.getAttribute('aria-live'), 'polite');
    assert.match(progress.textContent, /3 of 10 configurations/);
    assert.equal(progress.querySelector('progress').value, 3);
    assert.match(host.querySelector('.quant-report-head').textContent, /Verdict: Pending/);
    assert.equal(host.querySelector('.quant-heat'), null);

    release();
    await settle();
    assert.equal(host.querySelector('.quant-progress'), null, 'the progress goes when the grid is done');
    assert.ok(host.querySelector('.quant-heat'), 'the heatmaps appear');
    assert.match(host.querySelector('.quant-report-head').textContent, /Verdict: Unvalidated/);
  });

  it('gates Shadow and Activate on readiness in the Deployments detail (A11), and still shows a 409 as a sentence', async () => {
    admitAdmin();
    route('GET /api/quant/deployments', ok({ deployments: [] }));
    route(`GET /api/quant/deployments/${ID}`, [
      ok(WITH_PREREG()),
      ok(WITH_PREREG({ latest_backtest: SUMMARY(), readiness: { shadow: [], activate: [] } })),
    ]);
    await main.initQuantPage();
    main.ctx.openDeployment(ID);
    await settle();
    const detail = $('quant-panel-deployments');
    let shadow = byText(detail, 'button', 'Start in shadow');
    let activate = byText(detail, 'button', 'Activate on paper');
    assert.equal(shadow.disabled, true);
    assert.equal(activate.disabled, true);
    assert.match(document.getElementById(shadow.getAttribute('aria-describedby')).textContent, /Run a backtest of the current version/);
    assert.match(document.getElementById(activate.getAttribute('aria-describedby')).textContent, /Set the account-wide limits/);
    click(activate);
    await settle();
    assert.equal(find('POST', `/api/quant/deployments/${ID}/activate`).length, 0, 'a blocked activate sends nothing');
    assert.equal(document.getElementById('quant-stepup'), null);

    // Refresh re-reads the deployment: nothing blocks now, so both are enabled.
    click($('quant-refresh'));
    await settle();
    shadow = byText(detail, 'button', 'Start in shadow');
    activate = byText(detail, 'button', 'Activate on paper');
    assert.equal(shadow.disabled, false);
    assert.equal(activate.disabled, false);
    assert.equal(activate.hasAttribute('aria-describedby'), false);

    // The server's answer still wins: a 409 from a state change reads as a sentence.
    route(`POST /api/quant/deployments/${ID}/shadow`, fail(409, 'backtest_missing'));
    click(shadow);
    await settle();
    const slot = detail.querySelector('.quant-msg-slot');
    assert.match(slot.textContent, /Run a backtest of the current version on a passed data snapshot first/);
    assert.doesNotMatch(slot.textContent, /backtest_missing/);
  });

  it('falls back to the deployment\'s newest run when a finished job names none', async () => {
    admitAdmin();
    route('GET /api/quant/catalog', ok(CATALOG()));
    route('GET /api/quant/presets', ok(PRESETS()));
    route(`GET /api/quant/deployments/${ID}`, [
      ok(WITH_PREREG()),
      ok(WITH_PREREG({ latest_backtest: SUMMARY(), readiness: { shadow: [], activate: ['global_limits_missing'] } })),
    ]);
    route('POST /api/quant/backtests', ok({ jobs: [JOB()] }, 202));
    route(`GET /api/quant/jobs/${JOB_ID}`, ok(JOB({ status: 'succeeded', progress: 1, result: null })));
    route(`GET /api/quant/backtests/${RUN_ID}`, ok(BACKTEST()));
    await main.initQuantPage();
    await main.ctx.resumeWizard(ID);
    await settle();
    assert.match(title(), /Step 6 of 8: Backtest/, 'a pre-registered draft resumes at its backtest');
    click(button('Run backtest'));
    await settle(80);
    assert.equal(find('GET', `/api/quant/backtests/${RUN_ID}`).length, 1, 'the run comes from latest_backtest');
    assert.ok(panel().querySelector('.quant-report'));
  });

  it('picks a running backtest up again after Back and Next, rather than offering a second run (R88)', async () => {
    admitAdmin();
    route('GET /api/quant/catalog', ok(CATALOG()));
    route('GET /api/quant/presets', ok(PRESETS()));
    route(`GET /api/quant/deployments/${ID}`, [
      ok(WITH_PREREG()),
      ok(WITH_PREREG({ latest_backtest: SUMMARY(), readiness: { shadow: [], activate: ['global_limits_missing'] } })),
    ]);
    route('POST /api/quant/backtests', ok({ jobs: [JOB()] }, 202));
    let finished = false;
    route(`GET /api/quant/jobs/${JOB_ID}`, () =>
      finished ? ok(JOB({ status: 'succeeded', progress: 1, result: BACKTEST_RESULT })) : ok(JOB({ status: 'running', progress: 0.25 }))
    );
    route(`GET /api/quant/backtests/${RUN_ID}`, ok(BACKTEST()));
    await main.initQuantPage();
    await main.ctx.resumeWizard(ID);
    await settle();
    assert.match(title(), /Step 6 of 8: Backtest/);
    click(button('Run backtest'));
    await settle(10);
    assert.match(panel().querySelector('.quant-progress').textContent, /Running 25%/);

    click(button('Back'));
    assert.match(title(), /Step 5 of 8/);
    await settle(10);
    click(button('Next'));
    assert.match(title(), /Step 6 of 8/);
    await settle(10);
    assert.match(panel().querySelector('.quant-progress').textContent, /Running 25%/, 'the job is shown again');
    assert.equal(button('Run backtest').disabled, true, 'and a second run is not offered while it runs');
    assert.equal(find('POST', '/api/quant/backtests').length, 1);

    finished = true;
    await settle(80);
    assert.ok(panel().querySelector('.quant-report'), 'the report arrives on the step');
    assert.equal(button('Run backtest').disabled, false);
  });

  it('shows the holdout the job wrote, from its run when the deployment does not carry it yet', async () => {
    admitAdmin();
    route('GET /api/quant/catalog', ok(CATALOG()));
    route('GET /api/quant/presets', ok(PRESETS()));
    route(`GET /api/quant/deployments/${ID}`, ok(WITH_PREREG({ latest_backtest: SUMMARY() })));
    route(`POST /api/quant/backtests/${RUN_ID}/holdout`, ok(JOB({ id: HOLDOUT_JOB, status: 'queued' }), 202));
    route(
      `GET /api/quant/jobs/${HOLDOUT_JOB}`,
      ok(JOB({ id: HOLDOUT_JOB, status: 'succeeded', result: { mode: 'holdout', holdout_run_id: HOLDOUT_RUN, snapshot_id: SNAPSHOT_ID } }))
    );
    route(`GET /api/quant/backtests/${RUN_ID}`, ok(BACKTEST({ holdout: HOLDOUT })));
    await main.initQuantPage();
    await main.ctx.resumeWizard(ID);
    await settle();
    assert.match(title(), /Step 7 of 8: Holdout/);
    click(button('Run the one-time holdout'));
    await settle();
    click(document.querySelector('.confirm-modal.active .confirm-modal-confirm'));
    await settle(60);
    assert.equal(find('GET', `/api/quant/backtests/${RUN_ID}`).length, 1, 'read from the run the holdout belongs to');
    assert.match(panel().querySelector('.quant-holdout').textContent, /Passed/);
    assert.match(panel().querySelector('.quant-holdout').textContent, /2022-01-03 to 2026-11-27/);
  });

  it('offers the report of the run a finished job wrote, from the Backtests tab', async () => {
    admitAdmin();
    route('GET /api/quant/deployments', ok({ deployments: [{ id: ID, name: 'Momentum test', template: 'momentum_rotation', template_label: 'T3', family: 'trend', stage: 'draft', mode: 'shadow', current_version: 1, active_version: null, activation_label: null, latest_verdict: null, allocated_capital: null, hindsight_selected: false, updated_at: NOW }] }));
    route('GET /api/quant/backtests', ok({ runs: [] }));
    route('POST /api/quant/backtests', ok({ jobs: [JOB()] }, 202));
    route(`GET /api/quant/jobs/${JOB_ID}`, ok(JOB({ status: 'succeeded', progress: 1, result: BACKTEST_RESULT })));
    route(`GET /api/quant/backtests/${RUN_ID}`, ok(BACKTEST()));
    await main.initQuantPage();
    click($('quant-tab-backtests'));
    await settle();
    const tab = $('quant-panel-backtests');
    click(tab.querySelector('.quant-options input[type="checkbox"]'));
    click(byText(tab, 'button', 'Queue'));
    await settle(60);
    const open = byText(tab, '.quant-job-list button', 'Open the report');
    assert.ok(open, 'a finished job offers its report');
    route('GET /api/quant/backtests', ok({ runs: [SUMMARY()] }));
    click(open);
    await settle();
    assert.equal($('quant-panel-validation').hidden, false);
    assert.equal($('quant-panel-validation').querySelector('.quant-report').dataset.runId, RUN_ID);
  });
});

/* Step 39, the wizard half of the P2 UX items. */
describe('Quant wizard UX (R142-R144, R149, R150)', () => {
  const start = async (catalog = CATALOG()) => {
    admitAdmin();
    route('GET /api/quant/catalog', ok(catalog));
    route('GET /api/quant/presets', ok(PRESETS()));
    await main.initQuantPage();
    click($('quant-tab-new'));
    await settle();
  };
  const pick = (key) => {
    click(panel().querySelector(`input[name="quant-template"][value="${key}"]`));
    click(button('Next'));
  };
  const nameInput = () => panel().querySelector('input[name="name"]');
  const resumeAt = async (deployment, catalog = CATALOG()) => {
    admitAdmin();
    route('GET /api/quant/catalog', ok(catalog));
    route('GET /api/quant/presets', ok(PRESETS()));
    route(`GET /api/quant/deployments/${ID}`, ok(deployment));
    await main.initQuantPage();
    await main.ctx.resumeWizard(ID);
    await settle();
  };

  it('defaults the name to template, universe and "default", follows them until edited, and resets on a new template (R143)', async () => {
    const catalog = CATALOG();
    const long = { ...catalog.templates[0], key: 'trend_ensemble', label: 'T1', name: `Trend ensemble ${'x'.repeat(80)}` };
    catalog.templates.push(long);
    await start(catalog);
    pick('momentum_rotation');
    assert.equal(nameInput().value, 'Momentum rotation default');
    click(button('Next'));
    click(panel().querySelector('input[name="quant-universe"][value="preset:multi_asset_20"]'));
    click(button('Next'));
    await settle();
    assert.match(title(), /Step 4 of 8: Create/);
    assert.match(panel().textContent, /Momentum rotation Multi-asset 20 default/, 'the universe joins the default');
    click(button('Back'));
    click(button('Back'));
    assert.equal(nameInput().value, 'Momentum rotation Multi-asset 20 default');

    // A new template resets the name to its default, cut to the server's 80 characters.
    click(button('Back'));
    pick('trend_ensemble');
    assert.equal(nameInput().value.length, 80);
    assert.ok(nameInput().value.startsWith('Trend ensemble xxx'));

    // A typed name stays while the template does, and a new template resets it (item 15).
    type(nameInput(), 'My own name');
    click(button('Back'));
    pick('trend_ensemble');
    assert.equal(nameInput().value, 'My own name', 'the same template keeps a typed name');
    click(button('Back'));
    pick('momentum_rotation');
    assert.equal(nameInput().value, 'Momentum rotation default', 'a new template resets even a typed name');
  });

  it('says an empty name is wrong inline, tied to the field, and clears it once valid (R143)', async () => {
    await start();
    pick('momentum_rotation');
    const name = nameInput();
    type(name, '   ');
    assert.equal(name.getAttribute('aria-invalid'), 'true');
    const error = document.getElementById(`${name.id}-error`);
    assert.ok(error, 'the inline error has an id');
    assert.ok(name.getAttribute('aria-describedby').split(' ').includes(error.id), 'and the field points at it');
    assert.match(error.textContent, /Enter a deployment name of 1 to 80 characters/);
    click(button('Next'));
    assert.match(title(), /Step 2 of 8/, 'an empty name does not advance');
    assert.equal(document.activeElement, name);
    assert.match(error.textContent, /Enter a deployment name/);

    type(name, 'Momentum test');
    assert.equal(name.hasAttribute('aria-invalid'), false);
    assert.equal(error.textContent, '');
    assert.equal(name.getAttribute('aria-describedby'), `${name.id}-hint`);
    click(button('Next'));
    assert.match(title(), /Step 3 of 8: Universe/);
  });

  it('prefills the hypothesis from the catalog, never past its maximum, and keeps an edit (R144)', async () => {
    const draft = DEPLOYMENT({ limits: LIMITS });
    await resumeAt(draft);
    assert.match(title(), /Step 5 of 8: Pre-registration/, 'a draft resumes at pre-registration, not at limits (R142)');
    assert.equal(button('Back').disabled, true, 'Create is the floor');
    const hypothesis = panel().querySelector('textarea[name="hypothesis"]');
    assert.match(hypothesis.value, /^Edge source: Cross-sectional momentum across asset classes\. Persists because: .+ Fails when: Sharp reversals after crashes\.$/);
    assert.equal(hypothesis.readOnly, false, 'editable');

    type(hypothesis, 'My own hypothesis about under-reaction to slow news.');
    click($('quant-refresh'));
    await settle();
    click(button('Pre-register'));
    await settle();
    assert.equal(panel().querySelector('textarea[name="hypothesis"]').value, 'My own hypothesis about under-reaction to slow news.');
  });

  it('never prefills the hypothesis past the catalog maximum (R144)', async () => {
    const catalog = CATALOG();
    catalog.preregistration = { ...catalog.preregistration, hypothesis_max: 40 };
    await resumeAt(DEPLOYMENT(), catalog);
    const short = panel().querySelector('textarea[name="hypothesis"]');
    assert.equal(short.value, 'Edge source: Cross-sectional momentum ac');
    assert.ok(short.value.length <= 40);
  });

  it('lists only the readiness lines that concern the current step (R149)', async () => {
    const readiness = {
      shadow: ['backtest_missing', 'validation_pending'],
      activate: ['preregistration_missing', 'backtest_missing', 'limits_missing', 'kill_switch_engaged', 'brand_new_code'],
    };
    const box = () => panel().querySelector('.quant-readiness');

    await resumeAt(DEPLOYMENT({ readiness }));
    assert.match(title(), /Pre-registration/);
    assert.equal(box().getAttribute('aria-label'), 'Readiness');
    assert.match(box().textContent, /Pre-register the hypothesis/);
    assert.doesNotMatch(box().textContent, /Run a backtest|dollar limits|kill switch|Brand new code|To start in shadow/);

    await resumeAt(WITH_PREREG({ readiness }));
    assert.match(title(), /Backtest/);
    assert.match(box().textContent, /To start in shadow/);
    assert.match(box().textContent, /Run a backtest/);
    assert.match(box().textContent, /sensitivity grid has not finished/);
    assert.doesNotMatch(box().textContent, /Pre-register|dollar limits|kill switch|Brand new code/);

    await resumeAt(WITH_PREREG({ latest_backtest: SUMMARY(), readiness }));
    assert.match(title(), /Holdout/);
    assert.equal(box().querySelectorAll('.quant-readiness-row').length, 0);
    assert.match(box().textContent, /Nothing on this step blocks shadow or activation/);

    await resumeAt(LAUNCH({ readiness }));
    assert.match(title(), /Shadow or activate/);
    for (const text of [/Pre-register/, /Run a backtest/, /sensitivity grid/, /dollar limits/, /kill switch is engaged/, /Brand new code/]) {
      assert.match(box().textContent, text, 'every remaining code, unknown ones too, on the launch step');
    }
    assert.match(box().textContent, /To start in shadow.*To activate on paper/s);
    assert.ok(document.getElementById('quant-wizard-ready-shadow'));
    assert.ok(document.getElementById('quant-wizard-ready-activate'));
    click(button('Budget and limits'));
    await settle();
    assert.match(box().textContent, /kill switch is engaged/, 'and on its sub-views');
  });

  it('wraps the stepper past a phone and keeps every step in a focusable strip (R150)', async () => {
    const css = readFileSync(new URL('../quant.css', import.meta.url), 'utf8');
    assert.match(css, /\.quant-steps \{[^}]*overflow-x: auto;/, 'a phone scrolls the strip');
    assert.match(css, /@media \(width > 768px\) and \(orientation: landscape\) \{\s*\.quant-steps \{\s*flex-wrap: wrap;/, 'wider windows wrap it');
    await start();
    const strip = panel().querySelector('ol.quant-steps');
    assert.equal(strip.tabIndex, 0, 'a keyboard can reach and scroll the strip');
    assert.equal(strip.getAttribute('aria-label'), 'Wizard steps');
    const steps = [...strip.querySelectorAll('.quant-step')];
    assert.equal(steps.length, 8);
    assert.equal(steps.at(-1).textContent, '8Shadow or activate', 'the last step is drawn');
    assert.ok(steps.every((step) => !step.hidden));
  });

  it('offers no limits or risk to research access on the launch step (R142, ADR-037)', async () => {
    route('GET /api/auth/me', ok({ username: 'staff', email: 'staff@example.com', role: 'superuser', permissions: ['quant'], is_totp_enabled: true }));
    route('GET /api/quant/overview', ok(OVERVIEW()));
    route('GET /api/quant/catalog', ok(CATALOG()));
    route('GET /api/quant/presets', ok(PRESETS()));
    route(`GET /api/quant/deployments/${ID}`, ok(LAUNCH()));
    await main.initQuantPage();
    await main.ctx.resumeWizard(ID);
    await settle();
    assert.match(title(), /Shadow or activate/);
    assert.equal(button('Budget and limits'), undefined);
    assert.equal(button('Risk thresholds'), undefined);
    assert.match(panel().textContent, /Activating on paper stays with the site owner/);
  });
});
