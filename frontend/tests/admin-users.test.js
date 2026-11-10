import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert';
import { JSDOM } from 'jsdom';

/* The admin page's Users tab: the account list and the superuser grant. */

describe('Admin users tab', () => {
  let dom;
  let createUsers;
  let respond;
  let calls;
  let root;
  let denied;
  let users;
  let accounts;

  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const status = (code, body = {}) => ({ ok: false, status: code, json: async () => body });
  const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

  const account = (overrides = {}) => ({
    id: 'user-1',
    email: 'delegate@example.com',
    username: 'delegate',
    created_at: '2026-09-01T00:00:00Z',
    last_login: '2026-09-26T00:00:00Z',
    email_verified_at: '2026-09-01T00:00:00Z',
    is_active: true,
    deleted_at: null,
    role: 'user',
    status: 'active',
    is_totp_enabled: false,
    locked_until: null,
    live_sessions: 2,
    superuser_granted_at: null,
    ...overrides,
  });

  const serve = (url, options = {}) => {
    if (url.pathname.endsWith('/superuser')) {
      const body = JSON.parse(options.body);
      const target = accounts.find((item) => url.pathname.includes(item.id));
      target.role = body.enabled ? 'superuser' : 'user';
      target.superuser_granted_at = body.enabled ? '2026-09-27T00:00:00Z' : null;
      return ok({ user_id: target.id, role: target.role, changed: true });
    }
    return ok({ items: accounts, total: accounts.length, offset: 0, limit: 50 });
  };

  const buttonFor = (id) => root.querySelector(`button[data-user-id="${id}"]`);
  const confirmDialog = () => document.querySelector('.confirm-modal');

  before(async () => {
    dom = new JSDOM(
      '<!DOCTYPE html><html><body><div id="toast-container"></div><div id="panel"></div></body></html>',
      { url: 'http://localhost:8080/admin#users', pretendToBeVisual: true }
    );
    global.window = dom.window;
    global.document = dom.window.document;
    global.localStorage = dom.window.localStorage;
    global.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
    global.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    dom.window.scrollTo = () => {};
    global.fetch = async (url, options = {}) => {
      const parsed = new URL(String(url));
      calls.push({ url: parsed, options });
      return respond(parsed, options);
    };
    ({ createUsers } = await import('../js/admin-users.js'));
  });

  after(() => {
    for (const name of ['window', 'document', 'localStorage', 'requestAnimationFrame', 'getComputedStyle', 'fetch']) {
      delete global[name];
    }
  });

  beforeEach(() => {
    calls = [];
    denied = 0;
    accounts = [
      account({ id: 'admin-1', email: 'owner@example.com', username: 'owner', role: 'admin', is_totp_enabled: true }),
      account(),
      account({ id: 'user-2', email: 'new@example.com', username: null, status: 'unverified', email_verified_at: null }),
      account({ id: 'user-3', email: 'gone@example.com', status: 'deleted', deleted_at: '2026-09-20T00:00:00Z', is_active: false }),
      account({ id: 'user-4', email: 'locked@example.com', status: 'locked', locked_until: '2026-09-27T12:00:00Z' }),
    ];
    respond = serve;
    root = document.getElementById('panel');
    root.replaceChildren();
    document.getElementById('toast-container').replaceChildren();
    dom.window.localStorage.setItem('rj_access_token', 'token');
    users = createUsers(root, { onDenied: () => { denied += 1; } });
  });

  it('lists accounts with role, status, 2FA and signed-in devices', async () => {
    await users.load();

    assert.equal(calls[0].url.pathname, '/api/admin/users');
    assert.equal(calls[0].url.searchParams.get('limit'), '50');
    const rows = [...root.querySelectorAll('tbody tr')];
    assert.equal(rows.length, 5);
    const cells = (tr) => Object.fromEntries([...tr.children].map((td) => [td.dataset.label, td.textContent.trim()]));
    const admin = cells(rows[0]);
    assert.match(admin.Role, /Admin/);
    assert.match(admin['2FA'], /On/);
    assert.match(admin['Superuser access'], /Set by ADMIN_EMAIL/);
    const plain = cells(rows[1]);
    assert.match(plain.Account, /delegate@example\.com/);
    assert.match(plain.Status, /Active/);
    assert.equal(plain['Signed-in devices'], '2');
    assert.match(cells(rows[2]).Account, /No display name/);
    assert.match(cells(rows[2])['Superuser access'], /must be verified/);
    assert.match(cells(rows[3])['Superuser access'], /Deleted accounts/);
    assert.match(cells(rows[4]).Status, /Locked\s*until/);
    assert.ok(buttonFor('user-4'), 'a locked account can still be granted');
    assert.match(root.textContent, /5 accounts/);
  });

  it('labels the devices column by what it counts, and shows none as a dash (R5)', async () => {
    accounts = [account({ live_sessions: 0 }), account({ id: 'user-5', email: 'two@example.com', live_sessions: 3 })];
    await users.load();

    const heads = [...root.querySelectorAll('thead th')].map((th) => th.textContent);
    assert.ok(heads.includes('Signed-in devices'));
    assert.equal(heads.includes('Signed in'), false);
    const devices = [...root.querySelectorAll('td[data-label="Signed-in devices"]')];
    assert.equal(devices[0].textContent, '—');
    const none = devices[0].querySelector('[aria-label]');
    assert.equal(none.getAttribute('aria-label'), 'None');
    assert.equal(none.getAttribute('role'), 'img', 'a generic span cannot carry a name on its own');
    assert.equal(devices[1].textContent, '3');
    assert.equal(devices[1].querySelector('[aria-label]'), null);
  });

  it('keeps a long email to one line, with the full address in its title (R11)', async () => {
    const long = 'a.very.long.address.that.would.wrap@subdomain.example.com';
    accounts = [account({ email: long })];
    await users.load();
    const email = root.querySelector('.admin-account-email');
    assert.equal(email.textContent, long);
    assert.equal(email.title, long);
  });

  it('offers the grant as a quiet button and keeps revoke as danger (R4)', async () => {
    accounts = [account(), account({ id: 'user-6', email: 'su@example.com', role: 'superuser', superuser_granted_at: '2026-09-02T00:00:00Z' })];
    await users.load();

    const grant = buttonFor('user-1');
    assert.ok(grant.classList.contains('admin-btn--quiet'));
    assert.equal(grant.classList.contains('admin-btn--accent'), false);
    assert.equal(grant.textContent, 'Make superuser…');
    const revoke = buttonFor('user-6');
    assert.ok(revoke.classList.contains('admin-btn--danger'));
    assert.equal(revoke.textContent, 'Revoke');

    // The confirmation still comes before any request.
    grant.click();
    await tick();
    assert.ok(confirmDialog().classList.contains('active'));
    assert.equal(calls.some((call) => call.options.method === 'PATCH'), false);
    confirmDialog().querySelector('.confirm-modal-cancel').click();
    await tick();
  });

  it('grants after confirmation, then says so and restores focus', async () => {
    await users.load();
    buttonFor('user-1').click();
    await tick();

    const dialog = confirmDialog();
    assert.ok(dialog.classList.contains('active'), 'the confirm dialog opens');
    assert.match(dialog.textContent, /delegate \(delegate@example\.com\)/);
    assert.match(dialog.textContent, /traffic and AI usage/);
    // The grant shows every anonymous visitor's full address (docs/SECURITY.md),
    // so the dialog must say so rather than promise the opposite.
    assert.match(dialog.textContent, /full IP addresses of anonymous visitors/);
    assert.doesNotMatch(dialog.textContent, /will not see visitor addresses/);
    dialog.querySelector('.confirm-modal-confirm').click();
    await tick();

    const patch = calls.find((call) => call.options.method === 'PATCH');
    assert.equal(patch.url.pathname, '/api/admin/users/user-1/superuser');
    assert.deepEqual(JSON.parse(patch.options.body), { enabled: true });
    assert.match(document.getElementById('toast-container').textContent, /delegate@example\.com is now a superuser/);
    const row = root.querySelector('tr[data-key="user-1"]');
    assert.match(row.textContent, /Superuser/);
    assert.match(buttonFor('user-1').textContent, /Revoke/);
    assert.equal(document.activeElement, buttonFor('user-1'));
  });

  it('does nothing when the confirmation is cancelled', async () => {
    await users.load();
    buttonFor('user-1').click();
    await tick();
    confirmDialog().querySelector('.confirm-modal-cancel').click();
    await tick();
    assert.equal(calls.some((call) => call.options.method === 'PATCH'), false);
  });

  it("shows the server's reason when a change is refused", async () => {
    await users.load();
    respond = (url, options) => (options.method === 'PATCH'
      ? status(409, { detail: 'Inactive accounts cannot be granted superuser access.' })
      : serve(url, options));
    buttonFor('user-1').click();
    await tick();
    confirmDialog().querySelector('.confirm-modal-confirm').click();
    await tick();

    assert.match(document.getElementById('toast-container').textContent, /Inactive accounts cannot/);
    assert.equal(buttonFor('user-1').disabled, false);
  });

  it('steps back a page when a change empties the last page of a filtered list', async () => {
    // 51 plain users match the "user" filter: 50 on page 1, one on page 2.
    const filler = Array.from({ length: 50 }, (_, index) => account({ id: `u-${index}`, email: `u${index}@example.com` }));
    const last = account({ id: 'user-last', email: 'last@example.com', username: 'last' });
    let matching = [...filler, last];
    respond = (url, options) => {
      if (options.method === 'PATCH') {
        matching = filler; // granted, so it no longer matches role=user
        return ok({ user_id: last.id, role: 'superuser', changed: true });
      }
      const offset = Number(url.searchParams.get('offset'));
      return ok({ items: matching.slice(offset, offset + 50), total: matching.length, offset, limit: 50 });
    };
    await users.load();
    root.querySelector('button[aria-label="Next accounts"], .admin-pager button:last-child').click();
    await tick();
    assert.ok(buttonFor('user-last'), 'page 2 shows the last matching account');

    buttonFor('user-last').click();
    await tick();
    confirmDialog().querySelector('.confirm-modal-confirm').click();
    await tick();
    await tick();

    assert.doesNotMatch(root.textContent, /No account matches/);
    assert.ok(buttonFor('u-0'), 'back on page 1, which still has accounts');
    assert.equal(calls.at(-1).url.searchParams.get('offset'), '0');
  });

  it('filters by role and status and searches through the API', async () => {
    await users.load();
    const role = root.querySelector('#admin-users-role');
    role.value = 'superuser';
    role.dispatchEvent(new dom.window.Event('change'));
    await tick();
    const status = root.querySelector('#admin-users-status');
    status.value = 'locked';
    status.dispatchEvent(new dom.window.Event('change'));
    await tick();
    root.querySelector('#admin-users-search').value = 'dele';
    root.querySelector('form').dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
    await tick();

    const params = calls.at(-1).url.searchParams;
    assert.equal(params.get('role'), 'superuser');
    assert.equal(params.get('status'), 'locked');
    assert.equal(params.get('search'), 'dele');
    assert.equal(params.get('offset'), '0');
  });

  it('renders account names and emails as text', async () => {
    accounts = [account({ username: '<img src=x onerror=alert(1)>', email: '"><svg onload=alert(1)>@x.com' })];
    await users.load();
    assert.equal(root.querySelector('img, svg'), null);
    assert.match(root.textContent, /<img src=x/);
  });

  it('clears itself and hands back on a refusal', async () => {
    await users.load();
    respond = () => status(403);
    await users.load();
    assert.equal(root.textContent, '');
    assert.equal(denied, 1);
  });
});
