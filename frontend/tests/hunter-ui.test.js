import { describe, it, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

/* R27 (.claude/specs/2026-10-03-hunter.md): the Hunter screens, each driven
   against a stubbed fetch - the mode picker, resumes, the approval card, the
   vault's step-up and 30-second re-mask, the email flows, and the status
   board with its suggestions inbox. */

// setImmediate, not setTimeout: the vault case mocks setTimeout.
const settle = async () => {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

let dom;
let calls;
let routes;
let modules;

const ok = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => String(body), blob: async () => new Blob([String(body)]) });
const fail = (code, detail) => ({ ok: false, status: code, json: async () => (detail === undefined ? {} : { detail }) });
const bodyOf = (call) => (typeof call.init.body === 'string' ? JSON.parse(call.init.body) : call.init.body);
const find = (method, path) => calls.filter((call) => call.method === method && call.url.pathname === path);

/** routes: { 'GET /api/hunter/profile': (call) => response | [responses...] } */
function route(key, handler) {
  routes[key] = handler;
}

function container() {
  const node = document.createElement('div');
  document.body.appendChild(node);
  return node;
}

function click(node) {
  node.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
}

function submit(form) {
  form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
}

const byText = (root, selector, text) => [...root.querySelectorAll(selector)].find((node) => node.textContent.trim().includes(text));

before(async () => {
  const html = readFileSync(new URL('../hunter.html', import.meta.url), 'utf8');
  dom = new JSDOM(html, { url: 'https://rjasti.com/hunter.html', pretendToBeVisual: true });
  global.window = dom.window;
  global.document = dom.window.document;
  global.localStorage = dom.window.localStorage;
  global.sessionStorage = dom.window.sessionStorage;
  global.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
  global.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
  global.Element = dom.window.Element;
  global.AbortController = dom.window.AbortController;
  global.Event = dom.window.Event;
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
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
  modules = {
    profile: await import('../js/hunter/hunter-profile.js'),
    resumes: await import('../js/hunter/hunter-resumes.js'),
    review: await import('../js/hunter/hunter-review.js'),
    vault: await import('../js/hunter/hunter-vault.js'),
    mail: await import('../js/hunter/hunter-mail.js'),
    pipeline: await import('../js/hunter/hunter-pipeline.js'),
    answers: await import('../js/hunter/hunter-answers.js'),
  };
});

after(() => {
  dom.window.close();
  for (const name of ['window', 'document', 'localStorage', 'sessionStorage', 'getComputedStyle',
    'requestAnimationFrame', 'Element', 'AbortController', 'Event', 'fetch']) {
    delete global[name];
  }
});

beforeEach(() => {
  calls.length = 0;
  routes = {};
  localStorage.clear();
  localStorage.setItem('rj_access_token', 'staff-token');
  dom.window.history.replaceState(null, '', '/hunter.html');
});

const PROFILE = {
  legal_first_name: 'Rajeev', legal_middle_name: null, legal_last_name: 'Jasti', preferred_name: null,
  contact_email: 'owner@example.com', phone_e164: null, city: null, region: null, postal_code: null, country: 'US',
  links: [], current_employer: null, current_title: null, apply_mode: 'copilot', auto_min_fit_score: 80,
  default_rewrite_level: 1, cover_letter_mode: 'when_required', pace_max_per_day: 5, pace_min_interval_minutes: 60,
  pace_active_start_min: 540, pace_active_end_min: 1080, pace_timezone: 'America/New_York', pace_active_days: 31,
  per_company_cap_30d: 2, max_open_per_company: 3, max_ready_backlog: 10, ai_daily_budget_usd: '2.00',
  ai_daily_budget_ceiling_usd: '5.00', ghost_after_days: 21, regions: ['US'], skills_inventory: [],
  use_plus_alias: false, paused_at: null, paused_reason: null,
  available_modes: ['copilot', 'review_each', 'review_documents', 'paused'],
};

describe('mode picker', () => {
  it('enables the Phase 1 modes and shows the auto modes disabled, labelled Phase 2', async () => {
    route('GET /api/hunter/profile', ok(PROFILE));
    const root = container();
    await modules.profile.createProfile(root, {}).load();

    for (const mode of ['auto_strong', 'auto_all']) {
      const radio = root.querySelector(`#hunter-mode-${mode}`);
      assert.equal(radio.disabled, true, mode);
      assert.match(root.querySelector(`label[for="hunter-mode-${mode}"]`).textContent, /Phase 2/);
    }
    for (const mode of PROFILE.available_modes) {
      assert.equal(root.querySelector(`#hunter-mode-${mode}`).disabled, false, mode);
    }
    assert.equal(root.querySelector('#hunter-mode-copilot').checked, true);
  });

  it('says a 409 phase_unavailable in words', async () => {
    route('GET /api/hunter/profile', ok(PROFILE));
    route('PUT /api/hunter/profile', fail(409, 'phase_unavailable'));
    const root = container();
    await modules.profile.createProfile(root, {}).load();
    root.querySelector('#hunter-mode-review_each').checked = true;
    submit(root.querySelector('form'));
    await settle();

    const sent = bodyOf(find('PUT', '/api/hunter/profile')[0]);
    assert.equal(sent.apply_mode, 'review_each');
    assert.deepEqual(sent.regions, ['US']);
    const alert = root.querySelector('[role="alert"]');
    assert.ok(alert, 'the refusal is announced');
    assert.match(alert.textContent, /Phase 2/);
  });
});

describe('resumes', () => {
  const DOCS = {
    items: [
      { id: 'd1', kind: 'master_resume', label: 'Data', parent_id: null, mime: 'application/pdf', filename: 'data.pdf', size_bytes: 2048,
        sha256: 'x', rewrite_level: null, active: true, active_since: null, archived_at: null, locked_at: null, parsed: true, created_at: null,
        tailored_count: 1, deletable: false, delete_blocked: 'has_sent_copies' },
      { id: 't1', kind: 'tailored_resume', label: 'Data Tailored', parent_id: 'd1', mime: 'application/pdf', filename: 'data-tailored.pdf', size_bytes: 2048,
        sha256: 'x2', rewrite_level: 2, active: false, active_since: null, archived_at: null, locked_at: null, parsed: true, created_at: null,
        state: 'draft', application: { id: 'app1', title: 'Data Eng', company: 'Acme', status: 'ready_for_review' }, deletable: true },
      { id: 'd2', kind: 'master_resume', label: null, parent_id: null, mime: 'application/pdf', filename: 'ml.pdf', size_bytes: 4096,
        sha256: 'y', rewrite_level: null, active: false, active_since: null, archived_at: null, locked_at: null, parsed: true, created_at: null,
        tailored_count: 0, deletable: true, delete_blocked: null },
    ],
  };

  it('lists cards, activates, renames, deletes, downloads and uploads', async () => {
    route('GET /api/hunter/documents', ok(DOCS));
    route('POST /api/hunter/documents/d2/activate', ok({}));
    route('PATCH /api/hunter/documents/d2', ok({ id: 'd2', label: 'Machine Learning' }));
    route('DELETE /api/hunter/documents/d2', ok({}));
    route('GET /api/hunter/documents/d1/file', ok('%PDF'));
    route('POST /api/hunter/documents', ok({}));
    const created = [];
    const originalCreate = URL.createObjectURL;
    URL.createObjectURL = (blob) => {
      created.push(blob);
      return 'blob:test';
    };
    try {
      const root = container();
      await modules.resumes.createResumes(root, {}).load();
      const cards = root.querySelectorAll('.hunter-resume-card');
      assert.equal(cards.length, 2);
      assert.match(cards[0].textContent, /Used for tailoring/);
      // Only the inactive resume offers Activate.
      assert.equal(cards[0].querySelector('[aria-label^="Make"]'), null);

      click(cards[1].querySelector('[aria-label="Make ml.pdf the active resume"]'));
      await settle();
      assert.equal(find('POST', '/api/hunter/documents/d2/activate').length, 1);

      // Rename
      click(cards[1].querySelector('[aria-label="Rename ml.pdf"]'));
      const renameForm = cards[1].querySelector('.hunter-rename-slot form');
      assert.ok(renameForm);
      renameForm.querySelector('input').value = 'Machine Learning';
      submit(renameForm);
      await settle();
      assert.equal(find('PATCH', '/api/hunter/documents/d2').length, 1);

      // Delete (d2 is deletable)
      click(cards[1].querySelector('[aria-label="Delete ml.pdf"]'));
      click(document.body.querySelector('.confirm-modal-confirm'));
      await settle();
      assert.equal(find('DELETE', '/api/hunter/documents/d2').length, 1);

      // Download
      click(root.querySelector('[aria-label="Download Data"]'));
      await settle();
      assert.equal(find('GET', '/api/hunter/documents/d1/file').length, 1);
      assert.equal(created.length, 1);

      // Tailored copy grouped under d1
      const tailoredItem = cards[0].querySelector('.hunter-tailored-item');
      assert.ok(tailoredItem);
      assert.match(tailoredItem.textContent, /Data Eng at Acme/);
      assert.match(tailoredItem.textContent, /Draft/);

      const form = root.querySelector('form');
      const fileInput = form.querySelector('input[type="file"]');
      Object.defineProperty(fileInput, 'files', { value: [new File(['resume'], 'new.pdf', { type: 'application/pdf' })] });
      form.querySelector('input[name="label"]').value = 'Platform';
      submit(form);
      await settle();
      const upload = find('POST', '/api/hunter/documents')[0];
      assert.ok(upload.init.body instanceof FormData);
      assert.equal(upload.init.body.get('file').name, 'new.pdf');
      assert.equal(upload.init.body.get('label'), 'Platform');
      assert.equal(upload.init.body.get('activate'), 'true');
      assert.equal(upload.init.headers['Content-Type'], undefined, 'the browser sets the multipart boundary');
    } finally {
      URL.createObjectURL = originalCreate;
    }
  });
});

const DETAIL = () => ({
  application: {
    id: 'app1', posting_id: 'p1', status: 'ready_for_review', status_changed_at: null, block_reason: null,
    target: 'greenhouse', title: 'Staff Data Engineer', company: 'Acme', apply_url: 'javascript:alert(1)',
    fit_score: 88, rewrite_level: 3, apply_mode_at_decision: null, submitted_at: null, ghosted: false, version: 3,
  },
  posting: {
    id: 'p1', canonical_key: 'gh:acme:1', target: 'greenhouse', source: 'paste', source_kind: null, title: 'Staff Data Engineer',
    company: 'Acme', locations: [], workplace_type: null, employment_type: null, salary_min: null, salary_max: null,
    salary_currency: null, shared_url: null, canonical_url: null, apply_url: 'javascript:alert(1)', resolution_state: 'resolved',
    jd_source: 'api', has_jd: true, fit_score: 88, fit_detail: null, first_seen_at: null,
  },
  notes: null,
  approved_at: null,
  submitted_document_id: null,
  package: {
    document_id: 'doc9', filename: 'tailored.pdf', sha256: 'f'.repeat(64), rewrite_level: 3, package_sha256: 'a'.repeat(64),
    diff: [
      { section: 'Experience', bullet_id: 'b1', kind: 'kept', text: 'Built pipelines', master_text: null, sources: [], flags: [] },
      { section: 'Experience', bullet_id: 'b2', kind: 'reworded', text: 'Led Kafka migration', master_text: 'Worked on Kafka', sources: [], flags: [] },
      { section: 'Skills', bullet_id: null, kind: 'added', text: 'Flink', master_text: null, sources: [], flags: ['inferred'] },
      { section: 'Skills', bullet_id: null, kind: 'removed', text: 'Perl', master_text: null, sources: [], flags: [] },
    ],
    unverified_claims: [
      { id: 'c1', bullet_id: 'b2', text: 'Led Kafka migration', reason: 'leadership_not_in_master' },
      { id: 'c2', bullet_id: null, text: 'Flink', reason: 'skill_not_in_master' },
    ],
    verification: {},
  },
  answers_plan: [
    { question_key: 'work_auth_us', question_text: 'Authorised to work in the US?', source: 'saved', answer_mode: 'saved',
      sensitivity: 'normal', value: true, masked: false, required: true },
    { question_key: 'why_us', question_text: 'Why us?', source: 'ai_draft', answer_mode: 'saved',
      sensitivity: 'normal', value: 'Because data.', masked: false, required: false },
    { question_key: 'eeo_disability', question_text: 'Disability status', source: 'saved', answer_mode: 'saved',
      sensitivity: 'special', value: null, masked: true, required: false },
  ],
  events: [],
  allowed_actions: ['tailor', 'approve', 'skip'],
});

describe('approval card', () => {
  it('shows the diff, gates Approve on every claim, and posts the snapshot', async () => {
    route('GET /api/hunter/applications/app1', () => ok(DETAIL()));
    route('POST /api/hunter/applications/app1/approve', ok({}));
    const root = container();
    await modules.review.createReview(root, {}).open('app1');

    const items = root.querySelectorAll('.hunter-diff-item');
    assert.equal(items.length, 4);
    assert.equal(root.querySelector('.hunter-diff-item--reworded del').textContent, 'Worked on Kafka');
    assert.equal(root.querySelector('.hunter-diff-item--reworded ins').textContent, 'Led Kafka migration');
    assert.equal(root.querySelector('.hunter-diff-item--added ins').textContent, 'Flink');
    assert.equal(root.querySelector('.hunter-diff-item--removed del').textContent, 'Perl');
    // A javascript: apply URL is never made a link.
    assert.equal(root.querySelector('a[href^="javascript"]'), null);

    const approve = root.querySelector('#hunter-approve');
    const boxes = root.querySelectorAll('.hunter-claims input[type="checkbox"]');
    assert.equal(boxes.length, 2);
    assert.equal(approve.disabled, true);
    boxes[0].checked = true;
    boxes[0].dispatchEvent(new dom.window.Event('change'));
    assert.equal(approve.disabled, true, 'one tick of two is not enough');
    boxes[1].checked = true;
    boxes[1].dispatchEvent(new dom.window.Event('change'));
    assert.equal(approve.disabled, false);

    click(approve);
    await settle();
    assert.deepEqual(bodyOf(find('POST', '/api/hunter/applications/app1/approve')[0]), {
      package_sha256: 'a'.repeat(64),
      accepted_claims: ['c1', 'c2'],
      version: 3,
    });
  });

  it('badges each answer by source and unmasks a special one only on click', async () => {
    route('GET /api/hunter/applications/app1', () => ok(DETAIL()));
    route('GET /api/hunter/answers', ok({ items: [
      { question_key: 'eeo_disability', scope: 'global', answer_mode: 'saved', sensitivity: 'special', value_kind: 'select',
        value: 'Prefer not to say', question_text: null, source: 'user', use_count: 0, last_used_at: null, updated_at: null },
    ] }));
    const root = container();
    await modules.review.createReview(root, {}).open('app1');

    const answers = [...root.querySelectorAll('.hunter-answer')];
    assert.equal(answers.length, 3);
    assert.match(answers[0].querySelector('.admin-badge').textContent, /Saved answer/);
    assert.match(answers[1].querySelector('.admin-badge').textContent, /AI draft/);
    assert.equal(answers[0].querySelector('.hunter-answer-value').textContent, 'Yes');
    assert.equal(find('GET', '/api/hunter/answers').length, 0, 'nothing special is fetched up front');
    assert.ok(!root.textContent.includes('Prefer not to say'));

    click(answers[2].querySelector('button'));
    await settle();
    assert.equal(find('GET', '/api/hunter/answers').length, 1);
    assert.equal(answers[2].querySelector('.hunter-answer-value').textContent, 'Prefer not to say');
  });

  it('reloads on snapshot_mismatch and says why', async () => {
    route('GET /api/hunter/applications/app1', () => ok(DETAIL()));
    route('POST /api/hunter/applications/app1/approve', fail(409, 'snapshot_mismatch'));
    const root = container();
    await modules.review.createReview(root, {}).open('app1');
    for (const box of root.querySelectorAll('.hunter-claims input')) {
      box.checked = true;
      box.dispatchEvent(new dom.window.Event('change'));
    }
    click(root.querySelector('#hunter-approve'));
    await settle();
    assert.equal(find('GET', '/api/hunter/applications/app1').length, 2, 'the card reloaded');
    assert.match(root.querySelector('[role="alert"]').textContent, /package changed/);
    assert.equal(root.querySelector('#hunter-approve').disabled, true, 'the ticks start again');
  });

  for (const [status, code, pattern] of [
    [429, 'ai_budget_exhausted', /AI budget is spent/],
    [429, 'ai_busy', /busy/],
    [409, 'l3_claims_unacknowledged', /Tick every unverified claim/],
  ]) {
    it(`says ${code} in words`, async () => {
      route('GET /api/hunter/applications/app1', () => ok(DETAIL()));
      route('POST /api/hunter/applications/app1/tailor', fail(status, code));
      const root = container();
      await modules.review.createReview(root, {}).open('app1');
      submit(root.querySelector('.hunter-actions form'));
      await settle();
      assert.deepEqual(bodyOf(find('POST', '/api/hunter/applications/app1/tailor')[0]), { version: 3, rewrite_level: 3 });
      assert.match(root.querySelector('[role="alert"]').textContent, pattern);
    });
  }

  it('asks for the job description when Hunter could not fetch it, and offers the other actions', async () => {
    const detail = DETAIL();
    detail.application.status = 'needs_input';
    detail.application.block_reason = 'jd_text_required';
    detail.package = null;
    detail.allowed_actions = ['tailor', 'applied', 'outcome', 'skip'];
    route('GET /api/hunter/applications/app1', () => ok(detail));
    route('POST /api/hunter/applications/app1/tailor', ok({}));
    route('POST /api/hunter/applications/app1/applied', ok({}));
    route('POST /api/hunter/applications/app1/outcome', ok({}));
    route('POST /api/hunter/applications/app1/skip', ok({}));
    const root = container();
    await modules.review.createReview(root, {}).open('app1');

    const jd = root.querySelector('textarea[name="jd_text"]');
    assert.ok(jd);
    jd.value = 'x'.repeat(60);
    submit(root.querySelector('.hunter-actions form'));
    await settle();
    assert.equal(bodyOf(find('POST', '/api/hunter/applications/app1/tailor')[0]).jd_text, 'x'.repeat(60));

    click(byText(root, 'button', 'I applied'));
    click(document.body.querySelector('.confirm-modal-confirm'));
    await settle();
    assert.deepEqual(bodyOf(find('POST', '/api/hunter/applications/app1/applied')[0]), { version: 3 });

    root.querySelector('select[name="outcome"]').value = 'interviewing';
    click(byText(root, 'button', 'Record outcome'));
    await settle();
    assert.deepEqual(bodyOf(find('POST', '/api/hunter/applications/app1/outcome')[0]), { outcome: 'interviewing', version: 3 });

    click(byText(root, 'button', 'Skip'));
    click(document.body.querySelector('.confirm-modal-confirm'));
    await settle();
    assert.equal(find('POST', '/api/hunter/applications/app1/skip').length, 1);
  });
});

describe('vault', () => {
  const ACCOUNTS = {
    operator_access_notice: 'The site operator can technically decrypt stored passwords.',
    items: [
      { id: 'v1', vendor: 'workday', company_name: 'Acme', tenant_host: 'acme.wd5.myworkdayjobs.com', login_url: null,
        login_email: 'me@example.com', username: null, origin: 'imported', state: 'active', auth_kind: 'password',
        rotation_recommended: false, has_password: true, secret_version: 1, created_at: null, last_login_at: null, purged_at: null },
    ],
  };

  it('shows the operator notice before the add form', async () => {
    route('GET /api/hunter/vault/accounts', ok(ACCOUNTS));
    const root = container();
    await modules.vault.createVault(root, {}).load();
    const notice = root.querySelector('#hunter-vault-notice');
    const form = root.querySelector('#hunter-vault-add');
    assert.match(notice.textContent, /technically decrypt/);
    assert.ok(notice.compareDocumentPosition(form) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('reveals through step-up, then removes the password from the DOM after 30 s', async () => {
    route('GET /api/hunter/vault/accounts', ok(ACCOUNTS));
    route('POST /api/hunter/vault/accounts/v1/reveal', [
      fail(403, 'step_up_required'),
      ok({ login_url: 'https://acme.wd5.myworkdayjobs.com', login_email: 'me@example.com', username: null, password: 'Tr0ub4dor&3' }),
    ]);
    route('POST /api/hunter/step-up', ok({ step_up_expires_at: '2026-10-03T12:05:00Z', max_age_seconds: 300 }));
    const root = container();
    await modules.vault.createVault(root, { user: { is_totp_enabled: true } }).load();

    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      click(root.querySelector('.hunter-reveal'));
      await settle();
      const dialog = document.getElementById('hunter-stepup');
      assert.ok(dialog, 'the step-up dialog opened');
      assert.equal(dialog.tagName, 'DIALOG');
      assert.ok(dialog.hasAttribute('open'));
      const code = dialog.querySelector('#hunter-stepup-code');
      assert.ok(code, 'a 2FA account is asked for the code');
      dialog.querySelector('#hunter-stepup-password').value = 'hunter2';
      code.value = '123456';
      submit(dialog.querySelector('form'));
      await settle();

      assert.deepEqual(bodyOf(find('POST', '/api/hunter/step-up')[0]), { password: 'hunter2', code: '123456' });
      assert.equal(find('POST', '/api/hunter/vault/accounts/v1/reveal').length, 2, 'retried once after step-up');
      assert.equal(document.getElementById('hunter-stepup'), null, 'the dialog is gone');
      assert.equal(root.querySelector('.hunter-secret-value').textContent, 'Tr0ub4dor&3');

      mock.timers.tick(29_999);
      assert.ok(root.textContent.includes('Tr0ub4dor&3'));
      mock.timers.tick(1);
      assert.equal(root.querySelector('.hunter-secret-value'), null, 'removed, not hidden');
      assert.ok(!document.body.innerHTML.includes('Tr0ub4dor&3'));
      assert.ok(!JSON.stringify({ ...localStorage }).includes('Tr0ub4dor'));
      assert.ok(!JSON.stringify({ ...sessionStorage }).includes('Tr0ub4dor'));
    } finally {
      mock.timers.reset();
    }
  });

  it('asks for no code when 2FA is off, and a cancelled step-up reveals nothing', async () => {
    route('GET /api/hunter/vault/accounts', ok(ACCOUNTS));
    route('POST /api/hunter/vault/accounts/v1/reveal', fail(403, 'step_up_required'));
    const root = container();
    await modules.vault.createVault(root, { user: { is_totp_enabled: false } }).load();
    click(root.querySelector('.hunter-reveal'));
    await settle();
    const dialog = document.getElementById('hunter-stepup');
    assert.equal(dialog.querySelector('#hunter-stepup-code'), null);
    click(byText(dialog, 'button', 'Cancel'));
    await settle();
    assert.equal(document.getElementById('hunter-stepup'), null);
    assert.equal(find('POST', '/api/hunter/step-up').length, 0);
    assert.equal(root.querySelector('.hunter-secret-value'), null);
  });

  it('exports through step-up as a CSV download, and shows a generated password once, masked', async () => {
    route('GET /api/hunter/vault/accounts', ok(ACCOUNTS));
    route('POST /api/hunter/vault/export', [fail(403, 'step_up_required'), ok('vendor,password\nworkday,x')]);
    route('POST /api/hunter/step-up', ok({ step_up_expires_at: '2026-10-03T12:05:00Z', max_age_seconds: 300 }));
    route('POST /api/hunter/vault/accounts', ok({ account: ACCOUNTS.items[0], generated_password: 'G3n-Pass!' }));
    const blobs = [];
    const originalCreate = URL.createObjectURL;
    URL.createObjectURL = (blob) => {
      blobs.push(blob);
      return 'blob:test';
    };
    try {
      const root = container();
      await modules.vault.createVault(root, { user: { is_totp_enabled: false } }).load();
      click(byText(root, 'button', 'Export CSV'));
      click(document.body.querySelector('.confirm-modal-confirm'));
      await settle();
      const dialog = document.getElementById('hunter-stepup');
      dialog.querySelector('#hunter-stepup-password').value = 'pw';
      submit(dialog.querySelector('form'));
      await settle();
      assert.equal(find('POST', '/api/hunter/vault/export').length, 2);
      assert.equal(blobs.length, 1);
      assert.equal(blobs[0].type, 'text/csv');

      const form = root.querySelector('#hunter-vault-add');
      form.querySelector('select[name="mode"]').value = 'generate';
      form.querySelector('input[name="login_url"]').value = 'https://acme.wd5.myworkdayjobs.com/login';
      form.querySelector('input[name="login_email"]').value = 'me@example.com';
      submit(form);
      await settle();
      const sent = bodyOf(find('POST', '/api/hunter/vault/accounts')[0]);
      assert.equal(sent.mode, 'generate');
      assert.equal(sent.password, undefined);
      const out = root.querySelector('#hunter-generated-password');
      assert.equal(out.type, 'password');
      assert.equal(out.value, 'G3n-Pass!');
      click(byText(root, 'button', 'Show'));
      assert.equal(out.type, 'text');
    } finally {
      URL.createObjectURL = originalCreate;
    }
  });

  it('saves a typed password only through step-up, and clears the field after', async () => {
    route('GET /api/hunter/vault/accounts', ok(ACCOUNTS));
    route('POST /api/hunter/vault/accounts', [
      fail(403, 'step_up_required'),
      ok({ account: ACCOUNTS.items[0], generated_password: null }),
    ]);
    route('POST /api/hunter/step-up', ok({ step_up_expires_at: '2026-10-03T12:05:00Z', max_age_seconds: 300 }));
    const root = container();
    await modules.vault.createVault(root, { user: { is_totp_enabled: false } }).load();
    const form = root.querySelector('#hunter-vault-add');
    form.querySelector('select[name="mode"]').value = 'import';
    form.querySelector('input[name="login_url"]').value = 'https://acme.wd5.myworkdayjobs.com/login';
    form.querySelector('input[name="login_email"]').value = 'me@example.com';
    form.querySelector('input[name="password"]').value = 'Portal-Only-1';
    submit(form);
    await settle();

    const dialog = document.getElementById('hunter-stepup');
    assert.ok(dialog, 'a typed password asks for the step-up');
    dialog.querySelector('#hunter-stepup-password').value = 'pw';
    submit(dialog.querySelector('form'));
    await settle();

    const posts = find('POST', '/api/hunter/vault/accounts');
    assert.equal(posts.length, 2, 'retried once after step-up');
    assert.equal(bodyOf(posts[1]).password, 'Portal-Only-1');
    assert.equal(form.querySelector('input[name="password"]').value, '');
    assert.equal(document.getElementById('hunter-stepup'), null);
  });
});

describe('email settings', () => {
  const STATUS = {
    connected: false, provider: null, address: null, state: null, inbound_address: null, scopes_granted: null,
    last_sync_at: null, last_success_at: null, last_error_code: null,
    providers_available: { google: true, imap: true, forward: false },
    imap_allowed_hosts: ['imap.gmail.com', 'outlook.office365.com'],
    operator_access_notice: 'The operator can technically read connected mail.',
  };

  it('starts Gmail with the transaction cookie, offers IMAP to allowed hosts only, and disables an unavailable provider', async () => {
    route('GET /api/hunter/mail', ok(STATUS));
    route('GET /api/hunter/mail/messages', ok({ items: [] }));
    route('POST /api/hunter/mail/google/start', ok({ auth_url: 'https://accounts.google.com/o/oauth2/v2/auth?x=1' }));
    route('POST /api/hunter/mail/imap', ok({}));
    const went = [];
    const root = container();
    await modules.mail.createMail(root, {}, { navigate: (url) => went.push(url) }).load();

    assert.match(root.querySelector('#hunter-mail-notice').textContent, /technically read/);
    assert.equal(root.querySelector('#hunter-mail-forward').disabled, true);

    click(root.querySelector('#hunter-mail-google'));
    await settle();
    const start = find('POST', '/api/hunter/mail/google/start')[0];
    assert.equal(start.init.credentials, 'include');
    assert.deepEqual(went, ['https://accounts.google.com/o/oauth2/v2/auth?x=1']);

    const form = root.querySelector('#hunter-mail-imap');
    const hosts = [...form.querySelectorAll('select[name="host"] option')].map((option) => option.value);
    assert.deepEqual(hosts, STATUS.imap_allowed_hosts);
    form.querySelector('select[name="host"]').value = 'outlook.office365.com';
    form.querySelector('input[name="username"]').value = 'me@example.com';
    form.querySelector('input[name="app_password"]').value = 'app-pass';
    submit(form);
    await settle();
    assert.deepEqual(bodyOf(find('POST', '/api/hunter/mail/imap')[0]), {
      host: 'outlook.office365.com', port: 993, username: 'me@example.com', app_password: 'app-pass',
    });
  });

  it('issues a forwarding address, and disconnects a connected mailbox', async () => {
    route('GET /api/hunter/mail', [ok({ ...STATUS, providers_available: { google: false, imap: false, forward: true } }),
      ok({ ...STATUS, connected: true, provider: 'forward', inbound_address: 'u1@in.rjasti.com', state: 'active' }),
      ok(STATUS)]);
    route('GET /api/hunter/mail/messages', ok({ items: [] }));
    route('POST /api/hunter/mail/forward', ok({ inbound_address: 'u1@in.rjasti.com' }));
    route('DELETE /api/hunter/mail', ok({}));
    const root = container();
    const mail = modules.mail.createMail(root, {}, { navigate: () => {} });
    await mail.load();
    assert.equal(root.querySelector('#hunter-mail-google').disabled, true);
    click(root.querySelector('#hunter-mail-forward'));
    await settle();
    assert.match(root.querySelector('.hunter-forward-address').textContent, /u1@in\.rjasti\.com/);

    await mail.load();
    click(root.querySelector('#hunter-mail-disconnect'));
    click(document.body.querySelector('.confirm-modal-confirm'));
    await settle();
    assert.equal(find('DELETE', '/api/hunter/mail').length, 1);
  });

  it('announces the OAuth callback\'s result and cleans the address', () => {
    dom.window.history.replaceState(null, '', '/hunter.html?mail=error&reason=access_denied#mail');
    const said = modules.mail.consumeMailReturn();
    assert.equal(said.tone, 'error');
    assert.match(said.text, /denied/);
    assert.equal(dom.window.location.search, '');
    assert.equal(dom.window.location.hash, '#mail');

    dom.window.history.replaceState(null, '', '/hunter.html?mail=connected');
    assert.deepEqual(modules.mail.consumeMailReturn(), { text: 'Gmail connected.', tone: 'ok' });
    assert.equal(modules.mail.consumeMailReturn(), null);
  });
});

describe('status board and suggestions', () => {
  it('groups by status with the server counts, and approves or declines a suggestion', async () => {
    route('GET /api/hunter/applications', ok({
      items: [
        { id: 'a1', posting_id: 'p', status: 'ready_for_review', block_reason: null, target: 'lever', title: 'Role A',
          company: 'A', apply_url: null, fit_score: 70, rewrite_level: 1, apply_mode_at_decision: null, submitted_at: null,
          status_changed_at: null, ghosted: false, version: 1 },
        { id: 'a2', posting_id: 'p', status: 'interviewing', block_reason: null, target: 'lever', title: 'Role B',
          company: 'B', apply_url: null, fit_score: null, rewrite_level: 1, apply_mode_at_decision: null, submitted_at: null,
          status_changed_at: null, ghosted: false, version: 1 },
      ],
      counts: { ready_for_review: 1, interviewing: 2, offer: 1 },
    }));
    route('GET /api/hunter/suggestions', ok({ items: [
      { id: 's1', application_id: 'a2', title: 'Role B', company: 'B', source: 'mail', from_state: 'submitted',
        to_state: 'interviewing', confidence: '0.9', rule_id: 'r1', status: 'pending', created_at: null, decided_at: null },
      { id: 's2', application_id: 'a1', title: 'Role A', company: 'A', source: 'mail', from_state: 'submitted',
        to_state: 'rejected', confidence: null, rule_id: 'r2', status: 'pending', created_at: null, decided_at: null },
    ] }));
    route('POST /api/hunter/suggestions/s1/approve', ok({}));
    route('POST /api/hunter/suggestions/s2/decline', ok({}));
    const root = container();
    await modules.pipeline.createPipeline(root, {}).load();

    const columns = [...root.querySelectorAll('.hunter-column')].map((column) => [
      column.dataset.status, column.querySelector('.hunter-count').textContent,
    ]);
    assert.deepEqual(columns, [['ready_for_review', '1'], ['interviewing', '2'], ['offer', '1']]);
    const suggestions = root.querySelector('#hunter-suggestions');
    assert.match(suggestions.textContent, /Submitted → Interviewing/);
    assert.match(suggestions.textContent, /90% sure/);

    click(suggestions.querySelector('[aria-label="Accept suggestion for Role B"]'));
    await settle();
    assert.equal(find('POST', '/api/hunter/suggestions/s1/approve').length, 1);
    assert.equal(find('GET', '/api/hunter/applications').length, 2, 'the board reloads');

    click(root.querySelector('#hunter-suggestions [aria-label="Dismiss suggestion for Role A"]'));
    await settle();
    assert.equal(find('POST', '/api/hunter/suggestions/s2/decline').length, 1);
  });

  it('opens the approval card from a board tile', async () => {
    route('GET /api/hunter/applications', ok({ items: [
      { id: 'app1', posting_id: 'p', status: 'ready_for_review', block_reason: null, target: 'greenhouse', title: 'Staff Data Engineer',
        company: 'Acme', apply_url: null, fit_score: 88, rewrite_level: 3, apply_mode_at_decision: null, submitted_at: null,
        status_changed_at: null, ghosted: false, version: 3 },
    ], counts: { ready_for_review: 1 } }));
    route('GET /api/hunter/suggestions', ok({ items: [] }));
    route('GET /api/hunter/applications/app1', () => ok(DETAIL()));
    const root = container();
    await modules.pipeline.createPipeline(root, {}).load();
    click(root.querySelector('.hunter-tile-btn'));
    await settle();
    const review = root.querySelector('.hunter-review');
    assert.equal(review.hidden, false);
    assert.match(review.textContent, /Resume changes/);
  });
});
