import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { useHunterDom, settle, ok, find, route, container, click, byText } from './hunter-test-helpers.js';

/* R42 (.claude/specs/2026-10-03-hunter.md, Revision 2): Insights shows an
   empty state until there is a submission, "—" for a rate with nothing to
   measure, the funnel once, splits in words (the base resume by `label`,
   never its id) with single-bucket splits hidden, and a loading state that
   keeps the old figures while the window changes. */

useHunterDom();

let createDashboard;

before(async () => {
  ({ createDashboard } = await import('../js/hunter/hunter-dashboard.js'));
});

const FUNNEL = { tailored: 4, submitted: 4, responded: 1, interviewing: 1, offer: 0, rejected: 1, ghosted: 1 };
const EMPTY = { tailored: 2, submitted: 0, responded: 0, interviewing: 0, offer: 0, rejected: 0, ghosted: 0 };
const METRICS = (over = {}) => ({
  days: 30, response_rate: 0.25, funnel: FUNNEL,
  by_apply_mode: [{ key: 'copilot', submitted: 4, responded: 1, response_rate: 0.25, label: null }],
  by_rewrite_level: [
    { key: '1', submitted: 3, responded: 1, response_rate: 0.3333, label: null },
    { key: '3', submitted: 1, responded: 0, response_rate: 0, label: null },
  ],
  by_source: [
    { key: 'link', submitted: 3, responded: 1, response_rate: 0.3333, label: null },
    { key: 'unknown', submitted: 1, responded: 0, response_rate: 0, label: null },
  ],
  by_master_variant: [
    { key: '7d9f0c1e-0000-4000-8000-000000000001', submitted: 3, responded: 1, response_rate: 0.3333, label: 'Platform resume' },
    { key: '7d9f0c1e-0000-4000-8000-000000000002', submitted: 1, responded: 0, response_rate: 0, label: 'Deleted resume' },
  ],
  ...over,
});

async function mount(metrics, ctx = {}) {
  route('GET /api/hunter/metrics', metrics);
  const root = container();
  const tab = createDashboard(root, ctx);
  await tab.load();
  return root;
}

const windowButton = (root, days) => root.querySelector(`.hunter-window button[data-days="${days}"]`);

describe('Hunter Insights (R42)', () => {
  it('shows the first-application empty state on the longest window, and its button opens Home', async () => {
    const opened = [];
    const root = await mount(() => ok(METRICS({ funnel: EMPTY, response_rate: 0 })), { openTab: (id) => opened.push(id) });
    assert.match(root.textContent, /No applications sent in the last 30 days\./);
    assert.match(root.textContent, /Try a longer window: 90 days or 1 year\./);
    assert.ok(root.querySelector('.hunter-window'), 'the window picker stays visible');
    assert.equal(root.querySelector('.admin-kpis'), null, 'no rates in place of the empty state');

    click(windowButton(root, 365));
    await settle();
    assert.match(root.textContent, /Insights appear once you've sent your first application\. Mark a job as applied from Home\./);
    click(byText(root, 'button', 'Go to Home'));
    assert.deepEqual(opened, ['pipeline']);
  });

  it('shows "—" for a rate with no submissions, never 0.0% or NaN', async () => {
    const root = await mount(() => ok(METRICS({
      by_rewrite_level: [
        { key: '1', submitted: 4, responded: 1, response_rate: 0.25, label: null },
        { key: '2', submitted: 0, responded: 0, response_rate: 0, label: null },
      ],
    })));
    const split = root.querySelector('[data-split="by_rewrite_level"]');
    const details = [...split.querySelectorAll('.admin-bar-detail')].map((node) => node.textContent);
    assert.deepEqual(details, ['1 responded · 25.0%', '0 responded · —']);
    assert.doesNotMatch(root.textContent, /NaN/);
  });

  it('renders the funnel once, with the response rate', async () => {
    const root = await mount(() => ok(METRICS()));
    assert.match(root.textContent, /25\.0%/);
    const named = (text) => [...root.querySelectorAll('.admin-kpi-label, .admin-bar-label')].filter((node) => node.textContent === text);
    for (const stage of ['Tailored', 'Submitted', 'Responded', 'Interviewing', 'Offers', 'Rejected', 'Ghosted']) {
      assert.equal(named(stage).length, 1, `${stage} appears once`);
    }
  });

  it('labels splits in words: the base resume by label, never its id', async () => {
    const root = await mount(() => ok(METRICS()));
    const labels = (key) => [...root.querySelectorAll(`[data-split="${key}"] .admin-bar-label`)].map((node) => node.textContent);
    assert.deepEqual(labels('by_master_variant'), ['Platform resume', 'Deleted resume']);
    assert.doesNotMatch(root.textContent, /7d9f0c1e/);
    assert.deepEqual(labels('by_source'), ['A link you added', 'Not recorded']);
    assert.match(labels('by_rewrite_level')[0], /^L1 /);
  });

  it('hides a split with a single bucket', async () => {
    const root = await mount(() => ok(METRICS()));
    assert.equal(root.querySelector('[data-split="by_apply_mode"]'), null);
    assert.doesNotMatch(root.textContent, /By apply mode/);
    assert.ok(root.querySelector('[data-split="by_master_variant"]'));
  });

  it('refetches on a window change and shows loading while keeping the old figures', async () => {
    let release;
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    const answers = [ok(METRICS()), pending];
    const root = await mount(() => answers.shift());
    const ninety = windowButton(root, 90);
    click(ninety);
    await settle();
    const metrics = find('GET', '/api/hunter/metrics');
    assert.equal(metrics.length, 2);
    assert.equal(metrics[1].url.searchParams.get('days'), '90');
    assert.equal(ninety.getAttribute('aria-pressed'), 'true');
    assert.equal(ninety.getAttribute('aria-busy'), 'true');
    assert.equal(root.querySelector('.hunter-dashboard').getAttribute('aria-busy'), 'true');
    assert.match(root.textContent, /25\.0%/, 'the old figures stay while loading');

    release(ok(METRICS({ days: 90, response_rate: 0.5, funnel: { ...FUNNEL, submitted: 2 } })));
    await settle();
    assert.equal(ninety.hasAttribute('aria-busy'), false);
    assert.equal(root.querySelector('.hunter-dashboard').hasAttribute('aria-busy'), false);
    assert.match(root.textContent, /50\.0%/);
    assert.match(root.textContent, /last 90 days/);
  });
});
