import { describe, it } from 'node:test';
import assert from 'node:assert';
import { JSDOM } from 'jsdom';
import { isAllowedRole, verifyHunterAccess, setSafeText } from '../js/hunter/hunter-gate.js';

describe('Hunter Role Gate (R26)', () => {
  describe('isAllowedRole', () => {
    it('admits admin and superuser roles', () => {
      assert.strictEqual(isAllowedRole('admin'), true);
      assert.strictEqual(isAllowedRole('superuser'), true);
    });

    it('denies standard user, guest, empty, and null roles', () => {
      assert.strictEqual(isAllowedRole('user'), false);
      assert.strictEqual(isAllowedRole('guest'), false);
      assert.strictEqual(isAllowedRole(''), false);
      assert.strictEqual(isAllowedRole(null), false);
      assert.strictEqual(isAllowedRole(undefined), false);
    });
  });

  describe('verifyHunterAccess', () => {
    const apiBase = 'https://rjasti.com/api';

    it('denies immediately if no token is present without making network requests', async () => {
      let fetchCalled = false;
      const fakeFetch = async () => {
        fetchCalled = true;
        return { ok: true, json: async () => ({}) };
      };

      const result = await verifyHunterAccess(apiBase, fakeFetch, null);
      assert.strictEqual(result.allowed, false);
      assert.strictEqual(result.reason, 'signin');
      assert.strictEqual(fetchCalled, false);
    });

    it('calls /auth/me and denies user role without calling /api/hunter routes', async () => {
      const calls = [];
      const fakeFetch = async (url) => {
        calls.push(url);
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: 'u1', email: 'test@example.com', role: 'user' }),
        };
      };

      const result = await verifyHunterAccess(apiBase, fakeFetch, 'valid-token');
      assert.strictEqual(result.allowed, false);
      assert.strictEqual(result.reason, 'denied');
      assert.deepStrictEqual(calls, [`${apiBase}/auth/me`]);
      // Verify NO hunter route was touched
      assert.ok(!calls.some((c) => c.includes('/hunter')));
    });

    it('calls /auth/me and admits superuser role', async () => {
      const calls = [];
      const fakeFetch = async (url) => {
        calls.push(url);
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: 'u1', email: 'admin@example.com', role: 'superuser' }),
        };
      };

      const result = await verifyHunterAccess(apiBase, fakeFetch, 'valid-token');
      assert.strictEqual(result.allowed, true);
      assert.strictEqual(result.user.role, 'superuser');
      assert.deepStrictEqual(calls, [`${apiBase}/auth/me`]);
    });

    it('handles 401/403 responses gracefully', async () => {
      const fakeFetch = async () => ({
        ok: false,
        status: 401,
        json: async () => ({ detail: 'Unauthorized' }),
      });

      const result = await verifyHunterAccess(apiBase, fakeFetch, 'expired-token');
      assert.strictEqual(result.allowed, false);
      assert.strictEqual(result.reason, 'signin');
    });

    it('handles network errors gracefully', async () => {
      const fakeFetch = async () => {
        throw new Error('Network failure');
      };

      const result = await verifyHunterAccess(apiBase, fakeFetch, 'valid-token');
      assert.strictEqual(result.allowed, false);
      assert.strictEqual(result.reason, 'error');
    });
  });

  describe('setSafeText', () => {
    it('sets textContent and never executes markup as HTML', () => {
      const dom = new JSDOM('<!DOCTYPE html><html><body><div id="target"></div></body></html>');
      const el = dom.window.document.getElementById('target');

      setSafeText(el, '<script>alert("xss")</script><b>Bold Text</b>');
      assert.strictEqual(el.textContent, '<script>alert("xss")</script><b>Bold Text</b>');
      assert.strictEqual(el.children.length, 0);
    });

    it('handles null, undefined, or missing elements safely', () => {
      const dom = new JSDOM('<!DOCTYPE html><html><body><div id="target">initial</div></body></html>');
      const el = dom.window.document.getElementById('target');

      setSafeText(el, null);
      assert.strictEqual(el.textContent, '');

      setSafeText(el, undefined);
      assert.strictEqual(el.textContent, '');

      assert.doesNotThrow(() => setSafeText(null, 'safe'));
    });
  });
});
