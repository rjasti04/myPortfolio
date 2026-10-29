import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

/* The admin page's Theme tab (spec 2026-10-27, R10): the site default palette
   and mode, written with PUT /api/admin/theme and removed with DELETE. That a
   non-admin never sees the tab is pinned in admin.test.js. */

describe('Admin theme tab', () => {
  let dom;
  let createTheme;
  let AUTH_TOKEN_KEY;
  let respond;
  let calls;
  let root;
  let tab;
  let denied;

  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const noContent = () => ({ ok: true, status: 204, json: async () => { throw new SyntaxError('empty'); } });
  const tick = () => new Promise((resolve) => setTimeout(resolve, 10));
  const SAVED = { mode: 'light', primary: '#0ea5e9', secondary: '#a855f7', accent: '#f59e0b', updated_at: '2026-10-27T10:00:00Z' };

  const hex = (key) => document.getElementById(`admin-theme-${key}`);
  const trigger = () => root.querySelector('[role="combobox"]');
  const button = (text) => [...root.querySelectorAll('button')].find((node) => node.textContent.includes(text));
  const writes = () => calls.filter((call) => call.options.method === 'PUT' || call.options.method === 'DELETE');
  const type = (input, value) => {
    input.value = value;
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  };
  const submit = () => root.querySelector('form').dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
  const confirmDialog = () => document.querySelector('.confirm-modal');

  before(async () => {
    dom = new JSDOM(
      '<!DOCTYPE html><html><head><meta name="theme-color" content="#D88D31" /></head>'
        + '<body><div id="toast-container"></div><div id="panel"></div></body></html>',
      { url: 'https://rjasti.com/admin#theme', pretendToBeVisual: true }
    );
    global.window = dom.window;
    global.document = dom.window.document;
    global.localStorage = dom.window.localStorage;
    global.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
    global.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    global.AbortController = dom.window.AbortController;
    global.Event = dom.window.Event;
    dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    dom.window.scrollTo = () => {};
    global.fetch = async (url, options = {}) => {
      const parsed = new URL(String(url));
      calls.push({ url: parsed, options });
      return respond(parsed, options);
    };
    ({ createTheme } = await import('../js/admin-theme.js'));
    ({ AUTH_TOKEN_KEY } = await import('../js/auth.js'));
  });

  after(() => {
    dom.window.close();
    for (const name of ['window', 'document', 'localStorage', 'requestAnimationFrame', 'getComputedStyle',
      'AbortController', 'Event', 'fetch']) {
      delete global[name];
    }
  });

  beforeEach(() => {
    calls = [];
    denied = 0;
    localStorage.clear();
    localStorage.setItem(AUTH_TOKEN_KEY, 'admin-token');
    respond = (url, options = {}) => {
      if (options.method === 'PUT') return ok({ ...JSON.parse(options.body), updated_at: '2026-10-27T11:00:00Z' });
      if (options.method === 'DELETE') return noContent();
      return ok(SAVED);
    };
    document.body.className = '';
    document.body.removeAttribute('style');
    root = document.getElementById('panel');
    root.replaceChildren();
    tab?.clear();
    tab = createTheme(root, { onDenied: () => { denied += 1; } });
  });

  it('loads GET /api/theme uncached and fills the form from it', async () => {
    assert.equal(await tab.load(), true);

    assert.equal(calls[0].url.pathname, '/api/theme');
    assert.equal(calls[0].options.cache, 'no-store');
    assert.equal(hex('primary').value, '#0EA5E9');
    assert.equal(hex('secondary').value, '#A855F7');
    assert.equal(hex('accent').value, '#F59E0B');
    assert.match(trigger().textContent, /Light/);
    assert.match(root.textContent, /Saved /);
    assert.equal(button('Reset to built-in').disabled, false);
    assert.ok(localStorage.getItem('rj_theme_default'), 'this browser caches the fresh answer');
  });

  it('starts from the built-in colours, with System and no Reset, when nothing is saved', async () => {
    respond = () => ok({ theme: null });
    await tab.load();

    assert.equal(hex('primary').value, '#D88D31');
    assert.match(trigger().textContent, /System/);
    assert.match(root.textContent, /Built-in theme/);
    assert.equal(button('Reset to built-in').disabled, true);
  });

  it('uses a combobox over a hidden native select, and labels every control', async () => {
    await tab.load();

    const native = document.getElementById('admin-theme-mode');
    assert.equal(native.tagName, 'SELECT');
    assert.ok(native.classList.contains('sr-only'));
    assert.equal(native.tabIndex, -1);
    assert.equal(native.getAttribute('aria-hidden'), 'true');
    assert.equal(root.querySelectorAll('select:not(.sr-only)').length, 0, 'no bare <select>');

    const combo = trigger();
    assert.equal(combo.getAttribute('aria-haspopup'), 'listbox');
    assert.equal(combo.tabIndex, 0);
    assert.equal(document.getElementById(combo.getAttribute('aria-labelledby')).textContent, 'Mode');
    assert.deepEqual(
      [...root.querySelectorAll('[role="option"]')].map((node) => node.textContent),
      ['System', 'Light', 'Dark']
    );
    for (const key of ['primary', 'secondary', 'accent']) {
      assert.ok(root.querySelector(`label[for="admin-theme-${key}"]`), key);
      assert.ok(document.getElementById(`admin-theme-${key}-picker`).getAttribute('aria-label'));
    }
  });

  it('opens and closes the mode list from the keyboard', async () => {
    await tab.load();
    const combo = trigger();
    combo.focus();
    combo.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    assert.equal(combo.getAttribute('aria-expanded'), 'true');
    assert.equal(document.activeElement.getAttribute('aria-selected'), 'true', 'focus lands on the current option');

    document.activeElement.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(combo.getAttribute('aria-expanded'), 'false');
    assert.equal(document.activeElement, combo, 'Escape restores focus to the trigger');
  });

  it('marks an invalid hex live with aria-invalid, and blocks Save', async () => {
    await tab.load();

    for (const bad of ['red', '#12345', '#1234567', '#12345g']) {
      type(hex('secondary'), bad);
      assert.equal(hex('secondary').getAttribute('aria-invalid'), 'true', bad);
      const error = document.getElementById(hex('secondary').getAttribute('aria-describedby'));
      assert.equal(error.hidden, false);
      assert.match(error.textContent, /six hex digits/);
    }

    submit();
    await tick();
    assert.deepEqual(writes(), [], 'nothing is sent');
    assert.equal(document.activeElement, hex('secondary'), 'focus goes to the field to fix');

    type(hex('secondary'), '#A855F7');
    assert.equal(hex('secondary').hasAttribute('aria-invalid'), false, 'the mark clears once valid');
  });

  it('Save sends PUT /api/admin/theme with the mode and the lower-cased colours', async () => {
    await tab.load();
    trigger().click();
    root.querySelector('[role="option"][data-value="dark"]').click();
    type(hex('primary'), '#C02645');

    submit();
    await tick();

    const [put] = writes();
    assert.equal(put.url.pathname, '/api/admin/theme');
    assert.equal(put.options.method, 'PUT');
    assert.equal(put.options.headers.Authorization, 'Bearer admin-token');
    assert.deepEqual(JSON.parse(put.options.body), {
      mode: 'dark',
      primary: '#c02645',
      secondary: '#a855f7',
      accent: '#f59e0b',
    });
    assert.equal(JSON.parse(localStorage.getItem('rj_theme_default')).raw.primary, '#c02645');
    assert.match(document.getElementById('toast-container').textContent, /saved/i);
  });

  it('sends System as a null mode', async () => {
    await tab.load();
    trigger().click();
    root.querySelector('[role="option"][data-value=""]').click();

    submit();
    await tick();

    assert.equal(JSON.parse(writes()[0].options.body).mode, null);
  });

  it('keeps the picker and the hex field in step', async () => {
    await tab.load();
    const picker = document.getElementById('admin-theme-accent-picker');
    picker.value = '#112233';
    picker.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    assert.equal(hex('accent').value, '#112233'.toUpperCase());
    type(hex('accent'), '#445566');
    assert.equal(picker.value, '#445566');
  });

  it('Randomize fills all three colours, clears validation errors, and waits for Save', async () => {
    await tab.load();
    type(hex('secondary'), 'bad');
    assert.equal(hex('secondary').getAttribute('aria-invalid'), 'true');

    button('Randomize').click();

    for (const key of ['primary', 'secondary', 'accent']) {
      const value = hex(key).value;
      assert.match(value, /^#[0-9A-F]{6}$/, key);
      assert.equal(document.getElementById(`admin-theme-${key}-picker`).value, value.toLowerCase());
      assert.equal(hex(key).hasAttribute('aria-invalid'), false);
    }
    assert.notEqual(hex('primary').value, '#0EA5E9');
    assert.match(document.getElementById('admin-theme-status').textContent, /Randomised colours:/);
    assert.deepEqual(writes(), [], 'Randomize previews without saving');
  });

  it('Reset sends DELETE after a confirm, and clears this browser\'s cache', async () => {
    await tab.load();

    button('Reset to built-in').click();
    await tick();
    assert.deepEqual(writes(), [], 'the confirmation comes first');
    assert.ok(confirmDialog().classList.contains('active'));
    confirmDialog().querySelector('.confirm-modal-confirm').click();
    await tick();

    const [del] = writes();
    assert.equal(del.url.pathname, '/api/admin/theme');
    assert.equal(del.options.method, 'DELETE');
    assert.equal(del.options.headers.Authorization, 'Bearer admin-token');
    assert.equal(localStorage.getItem('rj_theme_default'), null);
    assert.equal(hex('primary').value, '#D88D31', 'the form goes back to the built-in colours');
    assert.match(trigger().textContent, /System/);
  });

  it('sends nothing when the reset is cancelled', async () => {
    await tab.load();
    button('Reset to built-in').click();
    await tick();
    confirmDialog().querySelector('.confirm-modal-cancel').click();
    await tick();
    assert.deepEqual(writes(), []);
  });

  it('hands a refused write to the page gate', async () => {
    await tab.load();
    respond = (url, options = {}) => (options.method === 'PUT'
      ? { ok: false, status: 403, json: async () => ({ detail: 'Admin only' }) }
      : ok(SAVED));

    submit();
    await tick();

    assert.equal(denied, 1);
    assert.equal(root.childElementCount, 0, 'the panel is cleared');
  });

  it('says why a rejected save failed, as text', async () => {
    await tab.load();
    respond = () => ({ ok: false, status: 422, json: async () => ({ detail: '<b>bad</b> colour' }) });

    submit();
    await tick();

    const toasts = document.getElementById('toast-container');
    assert.match(toasts.textContent, /<b>bad<\/b> colour/);
    assert.equal(toasts.querySelector('b'), null);
  });

  it('shows a retry card when the theme cannot be read', async () => {
    respond = () => Promise.reject(new TypeError('Failed to fetch'));
    await tab.load();
    assert.match(root.textContent, /Could not load/);
    assert.equal(hex('primary'), null);
  });
});
