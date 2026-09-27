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
    assert.equal(plain['Signed in'], '2');
    assert.match(cells(rows[2]).Account, /No display name/);
    assert.match(cells(rows[2])['Superuser access'], /must be verified/);
    assert.match(cells(rows[3])['Superuser access'], /Deleted accounts/);
    assert.match(cells(rows[4]).Status, /Locked\s*until/);
    assert.ok(buttonFor('user-4'), 'a locked account can still be granted');
    assert.match(root.textContent, /5 accounts/);
  });

  it('grants after confirmation, then says so and restores focus', async () => {
    await users.load();
    buttonFor('user-1').click();
    await tick();

    const dialog = confirmDialog();
    assert.ok(dialog.classList.contains('active'), 'the confirm dialog opens');
    assert.match(dialog.textContent, /delegate \(delegate@example\.com\)/);
    assert.match(dialog.textContent, /traffic and AI usage/);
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
