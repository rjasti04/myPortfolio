import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { useHunterDom, settle, ok, fail, find, route, container, click, byText, DETAIL } from './hunter-test-helpers.js';

/* R33 and R34 (.claude/specs/2026-10-03-hunter.md, Revision 2): the Home tab.
   The "Get set up" checklist from /setup, "Your next steps", the mail
   suggestions, the grouped status board and adding a job, driven against a
   stubbed fetch. Shared setup is in hunter-test-helpers.js. */

useHunterDom();

let createPipeline;
let createShare;
before(async () => {
  ({ createPipeline } = await import('../js/hunter/hunter-pipeline.js'));
  ({ createShare } = await import('../js/hunter/hunter-share.js'));
});

const app = (overrides) => ({
  id: 'a', posting_id: 'p', status: 'queued', block_reason: null, target: 'greenhouse', title: 'Role',
  company: 'Co', apply_url: null, fit_score: null, rewrite_level: 1, apply_mode_at_decision: null,
  submitted_at: null, status_changed_at: null, ghosted: false, version: 1, ...overrides,
});

const SETUP = (overrides = {}) => ({
  profile_ready: false,
  profile_missing: ['legal_first_name', 'phone_e164'],
  active_resume: null,
  resumes: 2,
  core_answers: { answered: 5, total: 13, missing: ['work_auth_us'] },
  mail: { connected: false, state: null, provider: null },
  applications: 0,
  complete: false,
  ...overrides,
});

/** The Home tab with its intake card, as hunter.js wires it. */
function mountHome(ctxOverrides = {}) {
  const root = container();
  const ctx = { ...ctxOverrides };
  let pipeline = null;
  ctx.share = createShare({ openReview: (id) => pipeline.openReview(id), onLinked: () => pipeline.load() });
  ctx.share.admit();
  pipeline = createPipeline(root, ctx);
  return { root, ctx, pipeline };
}

const confirmModal = () => document.querySelector('.confirm-modal');

describe('Get set up (R33)', () => {
  it('renders the five items in order from /setup, each with a text state', async () => {
    route('GET /api/hunter/setup', ok(SETUP()));
    route('GET /api/hunter/applications', ok({ items: [], counts: {} }));
    route('GET /api/hunter/suggestions', ok({ items: [] }));
    const { root, pipeline } = mountHome();
    await pipeline.load();

    const checklist = root.querySelector('#hunter-setup');
    assert.ok(checklist, 'the checklist shows until complete');
    assert.match(checklist.textContent, /Get set up/);
    const items = [...checklist.querySelectorAll('.hunter-setup-item')];
    assert.deepEqual(items.map((item) => item.dataset.item), ['resume', 'profile', 'answers', 'mail', 'job']);
    assert.match(items[0].textContent, /Choose a default resume/);
    assert.match(items[1].textContent, /legal first name, phone/);
    assert.match(items[2].textContent, /5 of 13 answered/, 'the total is the server\'s, not a local 14');
    assert.match(items[3].textContent, /Email \(optional\)/);
    assert.match(items[4].textContent, /First job/);
    for (const item of items) assert.match(item.textContent, /Done|To do/, 'state is in words, not colour alone');
    assert.match(checklist.textContent, /0 of 5 done/);
  });

  it('shows the default resume by name when one is set', async () => {
    route('GET /api/hunter/setup', ok(SETUP({ active_resume: { id: 'd1', name: 'Data resume' }, profile_ready: true, profile_missing: [] })));
    route('GET /api/hunter/applications', ok({ items: [], counts: {} }));
    route('GET /api/hunter/suggestions', ok({ items: [] }));
    const { root, pipeline } = mountHome();
    await pipeline.load();
    const resume = root.querySelector('.hunter-setup-item[data-item="resume"]');
    assert.match(resume.textContent, /Data resume/);
    assert.ok(resume.classList.contains('is-done'));
    assert.match(root.querySelector('#hunter-setup').textContent, /2 of 5 done/);
  });

  it('opens each item\'s tab, and the first-job item focuses the link field', async () => {
    route('GET /api/hunter/setup', ok(SETUP()));
    route('GET /api/hunter/applications', ok({ items: [], counts: {} }));
    route('GET /api/hunter/suggestions', ok({ items: [] }));
    const opened = [];
    const { root, pipeline } = mountHome({ openTab: (tab) => opened.push(tab) });
    await pipeline.load();
    for (const key of ['resume', 'profile', 'answers', 'mail']) {
      click(root.querySelector(`.hunter-setup-item[data-item="${key}"] button`));
    }
    assert.deepEqual(opened, ['resumes', 'profile', 'answers', 'mail']);
    click(root.querySelector('.hunter-setup-item[data-item="job"] button'));
    assert.equal(document.activeElement, root.querySelector('.hunter-intake input[name="url"]'));
  });

  it('hides when the server says setup is complete', async () => {
    route('GET /api/hunter/setup', ok(SETUP({ complete: true })));
    route('GET /api/hunter/applications', ok({ items: [], counts: {} }));
    route('GET /api/hunter/suggestions', ok({ items: [] }));
    const { root, pipeline } = mountHome();
    await pipeline.load();
    assert.equal(root.querySelector('#hunter-setup'), null);
  });

  it('hides silently on a 404 from /setup, without a re-gate', async () => {
    route('GET /api/hunter/applications', ok({ items: [app({ id: 'a1' })], counts: { queued: 1 } }));
    route('GET /api/hunter/suggestions', ok({ items: [] }));
    let denied = 0;
    const { root, pipeline } = mountHome({ onDenied: () => { denied += 1; } });
    assert.equal(await pipeline.load(), true);
    assert.equal(find('GET', '/api/hunter/setup').length, 1);
    assert.equal(root.querySelector('#hunter-setup'), null);
    assert.equal(root.querySelector('[role="alert"]'), null, 'no error is shown for it');
    assert.equal(denied, 0);
    assert.ok(root.querySelector('#hunter-board'));
  });
});

describe('Your next steps (R34)', () => {
  it('lists the four waiting statuses, most urgent first, each with its action', async () => {
    route('GET /api/hunter/applications', ok({
      items: [
        app({ id: 'q', status: 'queued', title: 'Queued role' }),
        app({ id: 's', status: 'submitted', title: 'Sent role' }),
        app({ id: 'w', status: 'awaiting_submission', title: 'Apply role' }),
        app({ id: 'r', status: 'ready_for_review', title: 'Review role' }),
        app({ id: 'n', status: 'needs_input', block_reason: 'jd_text_required', title: null, company: null,
          apply_url: 'https://boards.greenhouse.io/acme/jobs/1' }),
      ],
      counts: {},
    }));
    route('GET /api/hunter/suggestions', ok({ items: [] }));
    const { root, pipeline } = mountHome();
    await pipeline.load();

    const steps = root.querySelector('#hunter-needs-input');
    const rows = [...steps.querySelectorAll('.hunter-next-step')];
    assert.deepEqual(rows.map((row) => row.dataset.status), ['needs_input', 'ready_for_review', 'awaiting_submission', 'queued']);
    assert.match(rows[0].textContent, /Job at boards\.greenhouse\.io/);
    assert.match(rows[0].textContent, /Paste the job description/);
    assert.match(rows[0].textContent, /Needs your input/);
    assert.match(rows[1].textContent, /Review role · Co/);
    assert.match(rows[3].textContent, /Tailor your resume for this job/);
    assert.doesNotMatch(steps.textContent, /Sent role/);
    assert.doesNotMatch(steps.textContent, /greenhouse(?!\.io)/, 'never the raw target');
  });

  it('shows one quiet line when nothing is waiting', async () => {
    route('GET /api/hunter/applications', ok({ items: [app({ status: 'submitted' })], counts: { submitted: 1 } }));
    route('GET /api/hunter/suggestions', ok({ items: [] }));
    const { root, pipeline } = mountHome();
    await pipeline.load();
    const steps = root.querySelector('#hunter-needs-input');
    assert.match(steps.textContent, /Nothing needs you right now/);
    assert.equal(steps.querySelectorAll('li').length, 0);
  });
});

describe('mail suggestions (R34)', () => {
  const SUGGESTIONS = [
    { id: 's1', application_id: 'a2', title: 'Role B', company: 'B', source: 'mail', from_state: 'submitted',
      to_state: 'interviewing', confidence: '0.9', rule_id: 'r1', status: 'pending', created_at: null, decided_at: null },
    { id: 's2', application_id: 'a1', title: 'Role A', company: 'A', source: 'mail', from_state: 'submitted',
      to_state: 'rejected', confidence: null, rule_id: 'r2', status: 'pending', created_at: null, decided_at: null },
    { id: 's3', application_id: 'a3', title: 'Role C', company: 'C', source: 'mail', from_state: 'awaiting_submission',
      to_state: 'submitted', confidence: '0.8', rule_id: 'r3', status: 'pending', created_at: null, decided_at: null },
  ];

  it('reads "Mark as {status}", and marking as Interviewing reloads the board', async () => {
    route('GET /api/hunter/applications', ok({ items: [], counts: {} }));
    route('GET /api/hunter/suggestions', ok({ items: SUGGESTIONS }));
    route('POST /api/hunter/suggestions/s1/approve', ok({}));
    route('POST /api/hunter/suggestions/s2/decline', ok({}));
    const { root, pipeline } = mountHome();
    await pipeline.load();

    const suggestions = root.querySelector('#hunter-suggestions');
    assert.match(suggestions.textContent, /Submitted → Interviewing/);
    assert.match(suggestions.textContent, /90% sure/);
    const mark = suggestions.querySelector('[aria-label="Mark Role B as Interviewing"]');
    assert.match(mark.textContent, /Mark as Interviewing/);
    click(mark);
    await settle();
    assert.equal(confirmModal()?.classList.contains('active') ?? false, false, 'Interviewing does not confirm');
    assert.equal(find('POST', '/api/hunter/suggestions/s1/approve').length, 1);
    assert.equal(find('GET', '/api/hunter/applications').length, 2, 'the board reloads');

    click(root.querySelector('#hunter-suggestions [aria-label="Dismiss suggestion for Role A"]'));
    await settle();
    assert.equal(find('POST', '/api/hunter/suggestions/s2/decline').length, 1);
  });

  it('confirms before marking as rejected, and a cancel sends nothing', async () => {
    route('GET /api/hunter/applications', ok({ items: [], counts: {} }));
    route('GET /api/hunter/suggestions', ok({ items: SUGGESTIONS }));
    route('POST /api/hunter/suggestions/s2/approve', ok({}));
    const { root, pipeline } = mountHome();
    await pipeline.load();

    click(root.querySelector('[aria-label="Mark Role A as Rejected"]'));
    await settle();
    assert.ok(confirmModal().classList.contains('active'));
    assert.match(confirmModal().querySelector('.confirm-modal-title').textContent, /Role A as rejected/);
    assert.ok(confirmModal().querySelector('.confirm-modal-confirm').classList.contains('is-destructive'));
    click(confirmModal().querySelector('.confirm-modal-cancel'));
    await settle();
    assert.equal(find('POST', '/api/hunter/suggestions/s2/approve').length, 0);
  });

  it('confirms marking as applied without the destructive style', async () => {
    route('GET /api/hunter/applications', ok({ items: [], counts: {} }));
    route('GET /api/hunter/suggestions', ok({ items: SUGGESTIONS }));
    route('POST /api/hunter/suggestions/s3/approve', ok({}));
    const { root, pipeline } = mountHome();
    await pipeline.load();

    click(root.querySelector('[aria-label="Mark Role C as Submitted"]'));
    await settle();
    const modal = confirmModal();
    assert.equal(modal.querySelector('.confirm-modal-title').textContent, 'Mark as applied?');
    assert.equal(modal.querySelector('.confirm-modal-body').textContent,
      'This records the application as sent and keeps its resume as the record.');
    assert.equal(modal.querySelector('.confirm-modal-confirm').classList.contains('is-destructive'), false);
    click(modal.querySelector('.confirm-modal-confirm'));
    await settle();
    assert.equal(find('POST', '/api/hunter/suggestions/s3/approve').length, 1);
  });

  it('shows an already-decided suggestion inline and reloads', async () => {
    route('GET /api/hunter/applications', ok({ items: [], counts: {} }));
    route('GET /api/hunter/suggestions', ok({ items: SUGGESTIONS }));
    route('POST /api/hunter/suggestions/s1/approve', fail(409, 'suggestion_decided'));
    const { root, pipeline } = mountHome();
    await pipeline.load();
    click(root.querySelector('[aria-label="Mark Role B as Interviewing"]'));
    await settle();
    assert.equal(find('GET', '/api/hunter/suggestions').length, 2, 'the inbox reloads');
    const alert = root.querySelector('#hunter-suggestions [role="alert"]');
    assert.match(alert.textContent, /already decided/);
  });
});

describe('status board (R34)', () => {
  it('groups columns into In progress, With employer and a closed Closed, keeping the server counts', async () => {
    const changed = new Date(Date.now() - 3 * 86_400_000 - 60_000).toISOString();
    route('GET /api/hunter/applications', ok({
      items: [
        app({ id: 'a1', status: 'ready_for_review', title: 'Role A', company: 'A', fit_score: 70 }),
        app({ id: 'a2', status: 'interviewing', title: 'Role B', company: 'B', status_changed_at: changed }),
        app({ id: 'a3', status: 'rejected', title: null, company: 'Gamma', apply_url: 'https://boards.greenhouse.io/gamma/jobs/9' }),
      ],
      counts: { ready_for_review: 1, interviewing: 2, offer: 1, rejected: 4 },
    }));
    route('GET /api/hunter/suggestions', ok({ items: [] }));
    const { root, pipeline } = mountHome();
    await pipeline.load();

    const columns = [...root.querySelectorAll('.hunter-column')].map((column) => [
      column.dataset.status, column.querySelector('.hunter-count').textContent,
    ]);
    assert.deepEqual(columns, [['ready_for_review', '1'], ['interviewing', '2'], ['offer', '1'], ['rejected', '4']]);

    const groups = [...root.querySelectorAll('.hunter-board-group')];
    assert.deepEqual(groups.map((group) => group.dataset.group), ['progress', 'employer', 'closed']);
    assert.match(groups[0].textContent, /^In progress/);
    assert.match(groups[1].textContent, /^With employer/);
    assert.equal(groups[2].tagName, 'DETAILS');
    assert.equal(groups[2].open, false, 'Closed is folded by default');
    assert.match(groups[2].querySelector('summary').textContent, /Closed/);
    assert.ok(groups[2].querySelector('.hunter-column[data-status="rejected"] .hunter-tile'), 'rendered, not lazy');

    const untitled = root.querySelector('[data-application-id="a3"]');
    assert.match(untitled.querySelector('.hunter-tile-title').textContent, /^Job at boards\.greenhouse\.io$/);
    assert.match(untitled.textContent, /Gamma/);
    const aged = root.querySelector('.hunter-tile-btn[data-application-id="a2"]');
    assert.match(aged.textContent, /3d/);
    assert.match(aged.textContent, /Interviewing/);
    assert.match(root.querySelector('.hunter-tile-btn[data-application-id="a1"]').textContent, /Fit 70/);
  });

  it('opens the approval card from a board tile', async () => {
    route('GET /api/hunter/applications', ok({ items: [
      app({ id: 'app1', status: 'ready_for_review', title: 'Staff Data Engineer', company: 'Acme', fit_score: 88, rewrite_level: 3, version: 3 }),
    ], counts: { ready_for_review: 1 } }));
    route('GET /api/hunter/suggestions', ok({ items: [] }));
    route('GET /api/hunter/applications/app1', () => ok(DETAIL()));
    const { root, pipeline } = mountHome();
    await pipeline.load();
    click(root.querySelector('.hunter-tile-btn'));
    await settle();
    const review = root.querySelector('.hunter-review');
    assert.equal(review.hidden, false);
    assert.match(review.textContent, /Resume changes/);
  });
});

describe('adding a job (R34)', () => {
  it('names the pasted job, offers "Open it", and opens the card from it', async () => {
    route('GET /api/hunter/applications', ok({ items: [], counts: {} }));
    route('GET /api/hunter/suggestions', ok({ items: [] }));
    route('POST /api/hunter/links', ok({ created: true, application_id: 'app1', posting_id: 'p1', status: 'discovered',
      block_reason: null, canonical_key: 'gh:acme:1', target: 'greenhouse' }));
    route('GET /api/hunter/applications/app1', () => ok(DETAIL()));
    const { root, pipeline } = mountHome();
    await pipeline.load();

    const form = root.querySelector('.hunter-intake form');
    form.querySelector('input[name="url"]').value = 'https://boards.greenhouse.io/acme/jobs/1';
    click(form.querySelector('button[type="submit"]'));
    await settle();

    const linked = root.querySelector('.hunter-intake .hunter-linked');
    assert.match(linked.textContent, /Added Job at boards\.greenhouse\.io\./);
    assert.doesNotMatch(linked.textContent, /\(greenhouse\)|\bgreenhouse\b(?!\.io)/, 'never the raw target');
    assert.equal(find('GET', '/api/hunter/applications').length, 2, 'Home reloads after the add');
    const open = byText(linked, 'button', 'Open it');
    assert.ok(open);
    click(open);
    await settle();
    const review = root.querySelector('.hunter-review');
    assert.equal(review.hidden, false);
    assert.match(review.textContent, /Resume changes/);
  });

  it('keeps a bad link inline and posts nothing', async () => {
    route('GET /api/hunter/applications', ok({ items: [], counts: {} }));
    route('GET /api/hunter/suggestions', ok({ items: [] }));
    const { root, pipeline } = mountHome();
    await pipeline.load();
    const form = root.querySelector('.hunter-intake form');
    form.querySelector('input[name="url"]').value = 'not a link';
    click(form.querySelector('button[type="submit"]'));
    await settle();
    assert.match(root.querySelector('.hunter-intake [role="alert"]').textContent, /full http or https link/);
    assert.equal(form.querySelector('input[name="url"]').getAttribute('aria-invalid'), 'true');
    assert.equal(find('POST', '/api/hunter/links').length, 0);
  });
});

describe('Phase 2 states on Home (R85)', () => {
  it('puts an unconfirmed submission first in "Your next steps", and labels the new states on the board', async () => {
    route('GET /api/hunter/applications', ok({
      items: [
        app({ id: 'q', status: 'queued' }),
        app({ id: 'u', status: 'submit_uncertain', title: 'Unsure' }),
        app({ id: 's', status: 'scheduled' }),
        app({ id: 'v', status: 'awaiting_verification' }),
        app({ id: 'm', status: 'submitting' }),
      ],
      counts: { queued: 1, submit_uncertain: 1, scheduled: 1, awaiting_verification: 1, submitting: 1 },
    }));
    route('GET /api/hunter/suggestions', ok({ items: [] }));
    const { root, pipeline } = mountHome();
    await pipeline.load();

    const steps = [...root.querySelectorAll('#hunter-needs-input .hunter-next-step')];
    assert.equal(steps[0].dataset.status, 'submit_uncertain');
    assert.match(steps[0].textContent, /Submission unconfirmed/);
    assert.match(steps[0].textContent, /say whether it went through/);

    const titles = [...root.querySelectorAll('.hunter-column-title span:first-child')].map((node) => node.textContent);
    for (const text of ['Scheduled', 'Submitting', 'Awaiting verification', 'Submission unconfirmed']) {
      assert.ok(titles.includes(text), text);
    }
    assert.doesNotMatch(root.textContent, /submit_uncertain|awaiting_verification/);
  });
});
