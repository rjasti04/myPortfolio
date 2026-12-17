import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import * as harness from './quant-test-helpers.js';
import {
  $,
  BACKTEST,
  CATALOG,
  OVERVIEW,
  RUN_ID,
  SUMMARY,
  admitAdmin,
  byText,
  click,
  dom,
  fail,
  key,
  ok,
  route,
  settle,
  useQuantDom,
} from './quant-test-helpers.js';

/* R54 (.claude/specs/2026-11-28-quant.md): every chart has a data-table
   fallback, job progress is announced through aria-live, the tabs follow
   the WAI-ARIA tabs pattern from the keyboard, dialogs are labelled and
   keep focus, and every control is a native, focusable one. */

useQuantDom();

let main;
let charts;
const calls = () => harness.calls;

before(async () => {
  main = await import('../js/quant/main.js');
  charts = await import('../js/quant/charts.js');
  const api = await import('../js/quant/api.js');
  api.setPollTiming({ initial: 0, max: 0, factor: 1 });
});

/** A chart figure that a screen reader and a keyboard can both read. */
function assertAccessibleChart(figure) {
  const svg = figure.querySelector('svg.quant-svg');
  assert.ok(svg, 'the chart draws an SVG');
  assert.equal(svg.getAttribute('role'), 'img');
  const caption = figure.querySelector('figcaption');
  assert.ok(caption?.id, 'the figure has a caption with an id');
  assert.equal(svg.getAttribute('aria-labelledby'), caption.id, 'the SVG is named by its caption');
  assert.ok(svg.querySelector('desc')?.textContent.trim(), 'the SVG carries a summary');
  const fallback = figure.querySelector('details.quant-chart-data');
  assert.ok(fallback, 'a data-table fallback sits under the chart');
  assert.match(fallback.querySelector('summary').textContent, /Data table/);
  const table = fallback.querySelector('table');
  assert.ok(table, 'the fallback is a table');
  assert.ok(table.querySelector('caption')?.textContent, 'the table is captioned');
  assert.ok(table.querySelectorAll('thead th[scope="col"]').length >= 1, 'the table has column headers');
}

describe('Quant accessibility (R54)', () => {
  it('gives every chart builder a table fallback with the drawn values', () => {
    const line = charts.lineChart({
      title: 'NAV',
      dates: ['2020-01-03', '2020-01-10', '2020-01-17'],
      series: [
        { name: 'NAV', values: [1, 1.1, 1.05] },
        { name: 'Frictionless NAV', values: [1, 1.12, 1.08] },
      ],
    });
    assertAccessibleChart(line);
    assert.equal(line.querySelectorAll('tbody tr').length, 3);
    assert.match(line.querySelector('tbody').textContent, /2020-01-10/);
    assert.match(line.querySelector('tbody').textContent, /1\.12/);
    // Two series are told apart by a legend with words, not colour alone.
    assert.deepEqual([...line.querySelectorAll('.quant-legend-item')].map((item) => item.textContent), ['NAV', 'Frictionless NAV']);

    const area = charts.lineChart({ title: 'Drawdown', dates: ['a', 'b'], series: [{ name: 'Drawdown', values: [0, -0.1], area: true }], baseline: 0 });
    assertAccessibleChart(area);
    assert.ok(area.querySelector('path.quant-area'), 'the drawdown is filled');

    const heat = charts.heatmap({
      title: 'Heatmap',
      xName: 'window',
      yName: 'cost',
      xValues: [0.8, 1],
      yValues: [1, 2],
      r: [[0.9, 0.3], [1, 0.6]],
      threshold: 0.5,
      share: 0.75,
      passed: true,
    });
    assertAccessibleChart(heat);
    assert.equal(heat.querySelectorAll('tbody tr').length, 2);
    assert.match(heat.querySelector('tbody').textContent, /0\.30/);
    assert.ok(heat.querySelector('.quant-heat-legend'), 'the heatmap has a legend');
    assert.match(heat.querySelector('.quant-heat-legend').textContent, /dashed: below 0\.5/);
    // Every cell prints its value, so colour is never the only reading.
    const values = [...heat.querySelectorAll('text.quant-heat-value')].map((node) => node.textContent).sort();
    assert.deepEqual(values, ['0.30', '0.60', '0.90', '1.00']);

    const torn = charts.tornado({ title: 'Tornado', rows: [{ param: 'top_k', metric: 'sharpe', values: [2, 3, 4], r: [0.8, 1, 0.9], passed: false }] });
    assertAccessibleChart(torn);
    assert.match(torn.querySelector('tbody').textContent, /Failed/);
    assert.ok([...torn.querySelectorAll('svg text')].some((node) => /\(failed\)/.test(node.textContent)), 'a failed row says so');

    const empty = charts.lineChart({ title: 'Empty', dates: [], series: [{ name: 'NAV', values: [] }] });
    assertAccessibleChart(empty);
    assert.match(empty.textContent, /No points to draw yet/);
  });

  it('gives every chart in a validation report its table, and announces job progress politely', async () => {
    admitAdmin();
    route('GET /api/quant/catalog', ok(CATALOG()));
    route('GET /api/quant/backtests', ok({ runs: [SUMMARY()] }));
    route(`GET /api/quant/backtests/${RUN_ID}`, ok(BACKTEST()));
    await main.initQuantPage();
    click($('quant-tab-validation'));
    await settle();
    const figures = [...$('quant-panel-validation').querySelectorAll('figure.quant-chart')];
    assert.equal(figures.length, 4, 'NAV, drawdown, tornado and one heatmap');
    figures.forEach(assertAccessibleChart);

    const jobs = $('quant-jobs');
    assert.equal(jobs.getAttribute('aria-live'), 'polite');
    assert.equal(jobs.getAttribute('role'), 'status');
    const status = $('quant-status');
    assert.equal(status.getAttribute('aria-live'), 'polite');
    main.ctx.jobStatus('Backtest of X: running 40%.');
    assert.equal(jobs.textContent, 'Backtest of X: running 40%.');
  });

  it('follows the WAI-ARIA tabs pattern from the keyboard', async () => {
    admitAdmin();
    route('GET /api/quant/catalog', ok(CATALOG()));
    route('GET /api/quant/presets', ok({ presets: [] }));
    await main.initQuantPage();
    const list = $('quant-tabs');
    assert.equal(list.getAttribute('role'), 'tablist');
    assert.ok(list.getAttribute('aria-label'));
    const tabs = [...list.querySelectorAll('[role="tab"]')];
    assert.equal(tabs.length, 9);
    for (const tab of tabs) {
      assert.equal(tab.tagName, 'BUTTON', 'a tab is a native button');
      const panel = $(tab.getAttribute('aria-controls'));
      assert.ok(panel, `${tab.id} controls a panel`);
      assert.equal(panel.getAttribute('role'), 'tabpanel');
      assert.equal(panel.getAttribute('aria-labelledby'), tab.id);
    }
    const selected = () => tabs.filter((tab) => tab.getAttribute('aria-selected') === 'true').map((tab) => tab.dataset.tab);
    const tabbable = () => tabs.filter((tab) => tab.tabIndex === 0).map((tab) => tab.dataset.tab);
    assert.deepEqual(selected(), ['overview']);
    assert.deepEqual(tabbable(), ['overview'], 'one tab stop: roving tabindex');

    $('quant-tab-overview').focus();
    key(document.activeElement, 'ArrowRight');
    await settle();
    assert.deepEqual(selected(), ['new']);
    assert.equal(document.activeElement, $('quant-tab-new'), 'focus follows the selection');
    assert.equal($('quant-panel-new').hidden, false);
    assert.equal($('quant-panel-overview').hidden, true);

    key(document.activeElement, 'End');
    await settle();
    assert.deepEqual(selected(), ['alerts']);
    key(document.activeElement, 'ArrowRight');
    await settle();
    assert.deepEqual(selected(), ['overview'], 'the arrow keys wrap');
    key(document.activeElement, 'ArrowLeft');
    await settle();
    assert.deepEqual(selected(), ['alerts']);
    key(document.activeElement, 'Home');
    await settle();
    assert.deepEqual(selected(), ['overview']);
    assert.deepEqual(tabbable(), ['overview']);
  });

  it('labels the step-up dialog, keeps focus in it, and closes it on Escape without a request', async () => {
    admitAdmin(
      OVERVIEW({
        controls: { kill_switch_engaged: true, engaged_at: null, engaged_by: 'owner', engaged_reason: 'test', released_at: null, updated_at: null },
      })
    );
    route('POST /api/quant/kill-switch', fail(403, 'step_up_required'));
    await main.initQuantPage();
    const overview = $('quant-panel-overview');
    const release = byText(overview, 'button', 'Release kill switch');
    assert.match(release.textContent, /Needs re-authentication/);
    // A keyboard user's activation: focus, then press.
    release.focus();
    click(release);
    await settle();
    const dialog = document.getElementById('quant-stepup');
    assert.ok(dialog);
    assert.equal(dialog.tagName, 'DIALOG');
    const heading = document.getElementById(dialog.getAttribute('aria-labelledby'));
    assert.equal(heading?.textContent, 'Confirm it is you');
    assert.ok(document.getElementById(dialog.getAttribute('aria-describedby'))?.textContent);
    for (const control of dialog.querySelectorAll('input')) {
      assert.ok(dialog.querySelector(`label[for="${control.id}"]`), `${control.name} is labelled`);
    }
    assert.equal(document.activeElement, document.getElementById('quant-stepup-password'), 'focus starts on the password');

    // Tab from the last control wraps to the first; Shift+Tab from the first to the last.
    const focusable = [...dialog.querySelectorAll('input, button')];
    focusable.at(-1).focus();
    key(focusable.at(-1), 'Tab');
    assert.equal(document.activeElement, focusable[0]);
    key(focusable[0], 'Tab', { shiftKey: true });
    assert.equal(document.activeElement, focusable.at(-1));

    const before = dom.window.document.querySelectorAll('dialog').length;
    key(dialog, 'Escape');
    await settle();
    assert.equal(document.getElementById('quant-stepup'), null, 'Escape closes it');
    assert.equal(dom.window.document.querySelectorAll('dialog').length, before - 1);
    assert.equal(document.activeElement, release, 'focus returns to the button that opened it');
    assert.equal(calls().filter((call) => call.url.pathname === '/api/quant/step-up').length, 0, 'a cancelled step-up asks nothing');
    assert.equal(calls().filter((call) => call.url.pathname === '/api/quant/kill-switch').length, 1, 'and retries nothing');
  });

  it('builds the wizard from native, keyboard-reachable controls with visible labels', async () => {
    admitAdmin();
    route('GET /api/quant/catalog', ok(CATALOG()));
    route('GET /api/quant/presets', ok({ presets: [] }));
    await main.initQuantPage();
    click($('quant-tab-new'));
    await settle();
    const panel = $('quant-panel-new');
    const steps = panel.querySelector('ol.quant-steps');
    assert.ok(steps.querySelector('[aria-current="step"]'), 'the current step is marked for assistive tech');
    click(panel.querySelector('input[name="quant-template"]'));
    click(byText(panel, 'button', 'Next'));
    // Every field has a label; every custom control is focusable.
    for (const control of panel.querySelectorAll('input, textarea')) {
      const labelled =
        panel.querySelector(`label[for="${control.id}"]`) || control.closest('label') || control.getAttribute('aria-label');
      assert.ok(labelled, `${control.name || control.type} has a label`);
    }
    for (const combo of panel.querySelectorAll('[role="combobox"]')) {
      assert.equal(combo.tabIndex, 0, 'a combobox is in the tab order');
      assert.ok(combo.getAttribute('aria-labelledby'));
    }
    for (const select of panel.querySelectorAll('select')) {
      assert.ok(select.classList.contains('sr-only'), 'no unstyled native select');
    }
    // Nothing clickable is a div or a span.
    for (const node of panel.querySelectorAll('div[onclick], span[onclick], [role="button"]:not(button)')) {
      assert.fail(`a non-native control: ${node.outerHTML.slice(0, 60)}`);
    }
    // Status words, not colour alone: every badge carries text.
    for (const badge of document.querySelectorAll('.quant-shell .admin-badge')) {
      if (badge.id === 'quant-role-badge' && !badge.childElementCount) continue;
      assert.ok(badge.textContent.trim(), 'a badge has words');
    }
  });
});

describe('Quant accessibility, P2 (R150, R151)', () => {
  const ROW = (id, name, stage, version) => ({
    id, name, template: 'momentum_rotation', template_label: 'T3', family: 'trend', stage, mode: 'shadow', current_version: version,
    active_version: null, activation_label: null, latest_verdict: null, verdict_state: 'none', verdict_note: null, allocated_capital: null,
    hindsight_selected: false, updated_at: '2026-11-30T12:00:00Z',
  });
  const A = '11111111-1111-4111-8111-111111111111';
  const B = '66666666-6666-4666-8666-666666666666';

  it('R150: the Overview filters are labelled groups of toggle buttons with aria-pressed, no native select, and keep their state across a poll', async () => {
    const api = await import('../js/quant/api.js');
    api.setListPollTiming({ initial: 0, max: 0, factor: 1 });
    let overview = OVERVIEW({ deployments: [ROW(A, 'Trend A', 'shadow', 3), ROW(B, 'Idea B', 'draft', 1)] });
    admitAdmin();
    route('GET /api/quant/overview', () => ok(overview));
    try {
      await main.initQuantPage();
      click($('quant-tab-overview'));
      await settle(5);
      const panel = $('quant-panel-overview');
      assert.equal(panel.querySelector('select:not(.sr-only)'), null);
      const groups = [...panel.querySelectorAll('.quant-filter[role="group"]')];
      assert.deepEqual(groups.map((group) => document.getElementById(group.getAttribute('aria-labelledby')).textContent), ['Stage', 'Verdict']);
      for (const toggle of panel.querySelectorAll('.quant-filter button')) {
        assert.match(toggle.getAttribute('aria-pressed'), /^(true|false)$/);
        assert.ok(toggle.textContent.trim(), 'a visible name');
      }
      const draft = byText(groups[0], 'button', 'Draft');
      assert.equal(draft.getAttribute('aria-pressed'), 'false', 'Draft hidden by default');
      assert.equal(byText(groups[0], 'button', 'Stopped').getAttribute('aria-pressed'), 'false');
      assert.equal(panel.querySelector('.quant-filter-count').getAttribute('aria-live'), 'polite');
      draft.focus();
      click(draft);
      assert.equal(draft.getAttribute('aria-pressed'), 'true');
      // A poll brings a change: the table is redrawn, the filter kept and focus on the same toggle.
      overview = OVERVIEW({ deployments: [ROW(A, 'Trend A', 'paper', 3), ROW(B, 'Idea B', 'draft', 1)] });
      await settle(20);
      const after = byText(panel.querySelector('.quant-filter'), 'button', 'Draft');
      assert.notEqual(after, draft, 'redrawn');
      assert.equal(after.getAttribute('aria-pressed'), 'true', 'the filter survives the redraw');
      assert.equal(document.activeElement, after, 'focus kept');
      assert.equal(byText(panel, '.quant-dep-table tr', 'Idea B').hidden, false);
    } finally {
      api.stopPolls();
      api.setListPollTiming({ initial: 5000, max: 30000, factor: 1.5 });
    }
  });

  it('R151: names each "Queue a backtest" checkbox by deployment and version, never its id', async () => {
    admitAdmin();
    route('GET /api/quant/deployments', ok({ deployments: [ROW(A, 'Trend A', 'shadow', 3), ROW(B, 'Idea B', 'draft', 1)] }));
    route('GET /api/quant/backtests', ok({ runs: [] }));
    await main.initQuantPage();
    click($('quant-tab-backtests'));
    await settle();
    const panel = $('quant-panel-backtests');
    const names = [...panel.querySelectorAll('.quant-options input[type="checkbox"]')].map((box) => document.querySelector(`label[for="${box.id}"]`).textContent);
    assert.deepEqual(names, ['Trend A v3', 'Idea B v1']);
    assert.doesNotMatch(panel.querySelector('.quant-options').outerHTML, /11111111|66666666/, 'no id in the form');
  });
});
