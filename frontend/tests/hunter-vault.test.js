import { describe, it, mock, before } from 'node:test';
import assert from 'node:assert/strict';
import { useHunterDom, settle, dom, ok, fail, bodyOf, find, route, container, click, submit, byText } from './hunter-test-helpers.js';

/* R27 (.claude/specs/2026-10-03-hunter.md): the vault, its step-up and its 30-second re-mask, driven against a
   stubbed fetch. Moved from hunter-ui.test.js; shared setup is in
   hunter-test-helpers.js. */

useHunterDom();

let createVault;
let MESSAGES;
before(async () => {
  ({ createVault } = await import('../js/hunter/hunter-vault.js'));
  ({ MESSAGES } = await import('../js/hunter/hunter-api.js'));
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
    await createVault(root, {}).load();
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
    await createVault(root, { user: { is_totp_enabled: true } }).load();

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

  it('drops a reveal that answers after sign-out: no password in the page, nothing announced', async () => {
    route('GET /api/hunter/vault/accounts', ok(ACCOUNTS));
    let answer;
    const late = new Promise((resolve) => { answer = resolve; });
    route('POST /api/hunter/vault/accounts/v1/reveal', () => late.then(() => ok({ password: 'late-secret-9' })));
    const root = container();
    const tab = createVault(root, { user: { is_totp_enabled: false } });
    await tab.load();
    const status = document.getElementById('hunter-status');
    const before = status ? status.textContent : '';
    click(root.querySelector('.hunter-reveal'));
    await settle();
    tab.clear(); // sign-out or a lost role while the request is in flight
    answer();
    await settle();
    assert.doesNotMatch(document.body.textContent, /late-secret-9/);
    if (status) assert.equal(status.textContent, before, 'nothing was announced');
  });

  it('asks for no code when 2FA is off, and a cancelled step-up reveals nothing', async () => {
    route('GET /api/hunter/vault/accounts', ok(ACCOUNTS));
    route('POST /api/hunter/vault/accounts/v1/reveal', fail(403, 'step_up_required'));
    const root = container();
    await createVault(root, { user: { is_totp_enabled: false } }).load();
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
      await createVault(root, { user: { is_totp_enabled: false } }).load();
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
    await createVault(root, { user: { is_totp_enabled: false } }).load();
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

  /* R40 (Revision 2): purpose line, list first, row-scoped errors, a quiet
     countdown, vendor labels, and Export confirming before step-up. */

  const follows = (a, b) => Boolean(a.compareDocumentPosition(b) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);

  it('renders the purpose line after the operator notice', async () => {
    route('GET /api/hunter/vault/accounts', ok(ACCOUNTS));
    const root = container();
    await createVault(root, {}).load();
    const notice = root.querySelector('#hunter-vault-notice');
    const purpose = root.querySelector('.hunter-vault-purpose');
    assert.ok(purpose, 'a purpose line is shown');
    assert.match(purpose.textContent, /^Keep the logins you create on employer job portals in one place\./);
    assert.match(purpose.textContent, /asks for your password and authenticator code\.$/);
    assert.ok(follows(notice, purpose), 'the notice comes first');
  });

  it('renders the account list before the "Add account" details', async () => {
    route('GET /api/hunter/vault/accounts', ok(ACCOUNTS));
    const root = container();
    await createVault(root, {}).load();
    const row = root.querySelector('.hunter-account[data-id="v1"]');
    const details = root.querySelector('#hunter-vault-add').closest('details');
    assert.ok(row && details);
    assert.equal(details.open, false, 'the add form starts folded');
    assert.ok(follows(row, details), 'the list comes first');
    assert.match(row.textContent, /acme\.wd5\.myworkdayjobs\.com/, 'the tenant host, as text');
    assert.match(row.textContent, /me@example\.com/);
    assert.match(row.textContent, /Active/, 'the state in words');
    assert.match(row.textContent, /No login recorded/);
  });

  it('shows a Reveal 429 inside that account\'s row, and nowhere else', async () => {
    route('GET /api/hunter/vault/accounts', ok({ ...ACCOUNTS, items: [
      ACCOUNTS.items[0],
      { ...ACCOUNTS.items[0], id: 'v2', company_name: 'Beta', tenant_host: 'beta.greenhouse.io', vendor: 'greenhouse' },
    ] }));
    route('POST /api/hunter/vault/accounts/v1/reveal', fail(429, 'reveal_rate_limited'));
    const root = container();
    await createVault(root, {}).load();
    const status = document.getElementById('hunter-status');
    status.textContent = '';
    click(root.querySelector('.hunter-account[data-id="v1"] .hunter-reveal'));
    await settle();
    const alerts = root.querySelectorAll('[role="alert"]');
    assert.equal(alerts.length, 1, 'one inline error');
    assert.equal(alerts[0].textContent, MESSAGES.reveal_rate_limited);
    assert.equal(alerts[0].closest('.hunter-account').dataset.id, 'v1', 'on the row that failed');
    assert.equal(status.textContent, '', 'not repeated in the live region');
  });

  it('announces the reveal once at the start and once at the end, with a visible countdown between', async () => {
    route('GET /api/hunter/vault/accounts', ok(ACCOUNTS));
    route('POST /api/hunter/vault/accounts/v1/reveal',
      ok({ login_url: 'https://acme.wd5.myworkdayjobs.com', login_email: 'me@example.com', username: null, password: 'S3cret-Now' }));
    const root = container();
    await createVault(root, {}).load();
    const status = document.getElementById('hunter-status');
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      click(root.querySelector('.hunter-reveal'));
      await settle();
      assert.match(status.textContent, /^Password shown for 30 seconds/);
      const countdown = root.querySelector('.hunter-countdown');
      assert.equal(countdown.textContent, 'Hides in 30 s');
      mock.timers.tick(1_000);
      assert.equal(countdown.textContent, 'Hides in 29 s');
      mock.timers.tick(28_000);
      assert.equal(countdown.textContent, 'Hides in 1 s');
      assert.match(status.textContent, /^Password shown for 30 seconds/, 'the countdown is not announced');
      mock.timers.tick(999);
      assert.ok(root.textContent.includes('S3cret-Now'));
      mock.timers.tick(1);
      assert.equal(root.querySelector('.hunter-secret-value'), null);
      assert.ok(!document.body.innerHTML.includes('S3cret-Now'));
      assert.match(status.textContent, /^Password hidden again/);
    } finally {
      mock.timers.reset();
    }
  });

  it('labels the vendor "Workday", never the raw "workday"', async () => {
    route('GET /api/hunter/vault/accounts', ok(ACCOUNTS));
    const root = container();
    await createVault(root, {}).load();
    const row = root.querySelector('.hunter-account[data-id="v1"]');
    const vendorBadge = [...row.querySelectorAll('.admin-badge')].map((node) => node.textContent.trim());
    assert.ok(vendorBadge.includes('Workday'));
    assert.ok(!/\bworkday\b/.test(row.textContent), 'no raw vendor code in the row');
    const option = root.querySelector('#hunter-vault-add select[name="vendor"] option[value="workday"]');
    assert.equal(option.textContent, 'Workday');
  });

  it('confirms an export before the step-up, and Cancel sends nothing', async () => {
    route('GET /api/hunter/vault/accounts', ok(ACCOUNTS));
    route('POST /api/hunter/vault/export', fail(403, 'step_up_required'));
    const root = container();
    await createVault(root, { user: { is_totp_enabled: false } }).load();
    click(byText(root, 'button', 'Export CSV'));
    await settle();
    const modal = document.querySelector('.confirm-modal');
    assert.ok(modal.classList.contains('active') || modal.hasAttribute('open'), 'the confirm is open');
    assert.match(modal.querySelector('.confirm-modal-body').textContent, /plain text/);
    assert.equal(document.getElementById('hunter-stepup'), null, 'no step-up before the confirm');
    assert.equal(find('POST', '/api/hunter/vault/export').length, 0);
    click(modal.querySelector('.confirm-modal-cancel'));
    await settle();
    assert.equal(find('POST', '/api/hunter/vault/export').length, 0, 'Cancel sends nothing');
    assert.equal(find('POST', '/api/hunter/step-up').length, 0);
    assert.equal(document.getElementById('hunter-stepup'), null);
  });
});
