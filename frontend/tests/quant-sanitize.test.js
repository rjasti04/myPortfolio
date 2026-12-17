import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import {
  $,
  BACKTEST,
  CATALOG,
  DEPLOYMENT,
  ID,
  OVERVIEW,
  PLATEAU,
  RUN_ID,
  SUMMARY,
  admitAdmin,
  byText,
  click,
  ok,
  route,
  settle,
  useQuantDom,
} from './quant-test-helpers.js';

/* R53 (.claude/specs/2026-11-28-quant.md): owner-entered and server text
   reaches the DOM as text, never markup - checked two ways. Statically: no
   module under js/quant/ uses innerHTML, insertAdjacentHTML, outerHTML or
   document.write. Dynamically: hostile strings in a deployment's name and
   pause reason, a hypothesis, a gate note, an alert's title, detail and
   note, and diagnostics keys and values all render as their literal text. */

useQuantDom();

const XSS = '<img src=x onerror=alert(1)>';
const BOLD = '<b id="pwned">bold</b>';
let main;

before(async () => {
  main = await import('../js/quant/main.js');
  const api = await import('../js/quant/api.js');
  api.setPollTiming({ initial: 0, max: 0, factor: 1 });
});

/** No element any hostile string could have smuggled in exists in `root`. */
function assertInert(root) {
  assert.equal(root.querySelector('img'), null, 'no <img> was parsed');
  assert.equal(root.querySelector('#pwned'), null, 'no <b> was parsed');
  assert.equal(root.querySelector('script'), null, 'no <script> was parsed');
  for (const node of root.querySelectorAll('*')) {
    for (const attr of node.attributes) assert.doesNotMatch(attr.name, /^on/i, `${node.tagName} carries ${attr.name}`);
  }
}

describe('Quant sanitisation (R53)', () => {
  it('uses no markup sink anywhere under js/quant/', () => {
    const dir = new URL('../js/quant/', import.meta.url);
    const files = readdirSync(dir).filter((name) => name.endsWith('.js'));
    assert.ok(files.length >= 12, 'every quant module is scanned');
    for (const name of files) {
      const code = readFileSync(new URL(name, dir), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      for (const sink of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'createContextualFragment']) {
        assert.equal(code.includes(sink), false, `${name} uses ${sink}`);
      }
      assert.doesNotMatch(code, /\.srcdoc\s*=|setAttribute\(\s*["']on/i, `${name} sets an event-handler or srcdoc attribute`);
    }
  });

  it('renders hostile deployment names on the Overview as text', async () => {
    admitAdmin(
      OVERVIEW({
        deployments: [
          {
            id: ID, name: XSS, template: 'momentum_rotation', template_label: BOLD, family: 'trend', stage: 'draft', mode: 'shadow',
            current_version: 1, active_version: null, activation_label: null, latest_verdict: null, allocated_capital: null,
            hindsight_selected: true, updated_at: '2026-11-30T12:00:00Z',
          },
        ],
        controls: { kill_switch_engaged: true, engaged_at: '2026-11-30T12:00:00Z', engaged_by: 'owner', engaged_reason: XSS, released_at: null, updated_at: null },
        recent_risk_events: [
          { id: RUN_ID, deployment_id: ID, scope: BOLD, kind: XSS, action: null, detail: { [XSS]: XSS }, session_date: null, occurred_at: '2026-11-30T12:00:00Z', decision: null, decided_at: null },
        ],
      })
    );
    await main.initQuantPage();
    const panel = $('quant-panel-overview');
    assert.ok(byText(panel, '.quant-dep-name', XSS), 'the name is shown literally');
    assert.match(panel.textContent, /<b id="pwned">bold<\/b>/);
    assert.match(panel.querySelector('.quant-kill').textContent, /<img src=x onerror=alert\(1\)>/);
    assertInert(panel);
  });

  it('renders a hostile name, pause reason and hypothesis in the deployment detail as text', async () => {
    admitAdmin();
    route('GET /api/quant/deployments', ok({ deployments: [] }));
    route(
      `GET /api/quant/deployments/${ID}`,
      ok(
        DEPLOYMENT({
          name: XSS,
          stage: 'paused',
          status: 'paused',
          paused_at: '2026-11-30T12:00:00Z',
          paused_by: 'owner',
          pause_reason: BOLD,
          current_version: {
            ...DEPLOYMENT().current_version,
            tickers: [XSS],
            universe: { [BOLD]: XSS },
            preregistration: { hypothesis: XSS, metrics: [BOLD], gates: {}, max_drawdown_limit: 0.2, published_sharpe: 0.5, published_source: XSS },
          },
        })
      )
    );
    await main.initQuantPage();
    main.ctx.openDeployment(ID);
    await settle();
    const panel = $('quant-panel-deployments');
    assert.equal(panel.querySelector('.quant-report-title').textContent, XSS);
    assert.match(panel.textContent, /<b id="pwned">bold<\/b>/);
    assert.ok(byText(panel, '.quant-hypothesis', XSS));
    assertInert(panel);
  });

  it('renders hostile alert titles, details and notes as text', async () => {
    admitAdmin();
    route(
      'GET /api/quant/alerts',
      ok({
        open_count: 1,
        alerts: [
          {
            id: RUN_ID, severity: 'P1', kind: XSS, source: 'worker', deployment_id: ID, title: XSS, detail: { [BOLD]: [XSS, { nested: BOLD }] },
            first_seen_at: '2026-11-30T12:00:00Z', last_seen_at: '2026-11-30T12:00:00Z', occurrences: 2, acknowledged_at: null, note: null,
          },
          {
            id: ID, severity: 'P3', kind: 'x', source: 'api', deployment_id: null, title: BOLD, detail: XSS,
            first_seen_at: '2026-11-30T12:00:00Z', last_seen_at: '2026-11-30T12:00:00Z', occurrences: 1, acknowledged_at: '2026-11-30T12:00:00Z', note: XSS,
          },
        ],
      })
    );
    await main.initQuantPage();
    click($('quant-tab-alerts'));
    await settle();
    const panel = $('quant-panel-alerts');
    assert.ok(byText(panel, '.quant-dep-name', XSS), 'the title is shown literally');
    assert.ok(byText(panel, '.quant-note', XSS), 'the note is shown literally');
    assert.match(panel.querySelector('.quant-diagnostics').textContent, /<b id="pwned">bold<\/b>/);
    assertInert(panel);
  });

  it('renders hostile diagnostics keys and values, gate notes and run errors as text', async () => {
    admitAdmin();
    route('GET /api/quant/catalog', ok(CATALOG()));
    route('GET /api/quant/backtests', ok({ runs: [SUMMARY({ deployment_name: XSS })] }));
    route(
      `GET /api/quant/backtests/${RUN_ID}`,
      ok(
        BACKTEST({
          deployment_name: XSS,
          diagnostics: { [XSS]: { [BOLD]: XSS }, list: [XSS, BOLD] },
          gate_results: [{ name: XSS, value: BOLD, threshold: 1, passed: false, applicable: true, keys: [], note: XSS }],
          preregistration: { hypothesis: BOLD, metrics: [XSS], gates: {}, max_drawdown_limit: 0.3, published_sharpe: null, published_source: null },
          sensitivity: {
            ...BACKTEST().sensitivity,
            plateau: PLATEAU({
              tornado: [{ param: XSS, metric: BOLD, values: [1, 2, 3], r: [0.5, 1, 0.9], passed: false }],
              heatmaps: [{ name: XSS, x: BOLD, y: XSS, x_values: [1, 2], y_values: [1, 2], r: [[1, 0.9], [0.8, 0.7]], share: 1, passed: true }],
            }),
          },
        })
      )
    );
    await main.initQuantPage();
    click($('quant-tab-validation'));
    await settle();
    const panel = $('quant-panel-validation');
    const report = panel.querySelector('.quant-report');
    assert.ok(report);
    assert.equal(report.querySelector('.quant-report-title').textContent.startsWith(XSS), true);
    assert.match(report.querySelector('.quant-diagnostics').textContent, /<img src=x onerror=alert\(1\)>/);
    assert.match(report.querySelector('.quant-gates').textContent, /<b id="pwned">bold<\/b>/);
    assert.ok([...report.querySelectorAll('svg text')].some((node) => node.textContent.includes(XSS)), 'SVG labels are text too');
    assertInert(panel);

    // A failed run's error sentence is text as well.
    route(`GET /api/quant/backtests/${RUN_ID}`, ok(BACKTEST({ status: 'failed', error: XSS })));
    await main.initQuantPage();
    click($('quant-tab-validation'));
    await settle();
    assert.ok(byText($('quant-panel-validation'), '.quant-msg', XSS));
    assertInert($('quant-panel-validation'));
  });
});
