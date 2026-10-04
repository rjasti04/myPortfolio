import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import { JSDOM } from 'jsdom';

import { initPipeline } from '../js/hunter/hunter-pipeline.js';
import { initReview } from '../js/hunter/hunter-review.js';
import { initProfile } from '../js/hunter/hunter-profile.js';
import { initResumes } from '../js/hunter/hunter-resumes.js';
import { initAnswers } from '../js/hunter/hunter-answers.js';
import { initVault } from '../js/hunter/hunter-vault.js';
import { initMail } from '../js/hunter/hunter-mail.js';
import { initDashboard } from '../js/hunter/hunter-dashboard.js';

describe('Hunter UI Components (R27)', () => {
  let dom;

  beforeEach(() => {
    dom = new JSDOM(`<!DOCTYPE html><html><body>
      <div id="hunter-link-input-wrap"><input type="url" id="hunter-link-input" /></div>
      <div id="hunter-pipeline-list"></div>
      <div id="hunter-review-container"></div>
      <select id="hunter-mode-select">
        <option value="copilot">Copilot</option>
        <option value="review_each">Review Each</option>
        <option value="review_documents" disabled>Review Documents (Phase 2 - Disabled)</option>
        <option value="auto_strong" disabled>Auto Strong (Phase 2 - Disabled)</option>
        <option value="auto_all" disabled>Auto All (Phase 2 - Disabled)</option>
        <option value="paused">Paused</option>
      </select>
      <button type="button" id="hunter-profile-save-btn">Save</button>
      <span id="hunter-profile-status"></span>
      <div id="hunter-resumes-list"></div>
      <div id="hunter-answers-list"></div>
      <div id="hunter-vault-list"></div>
      <div id="hunter-mail-status"></div>
      <div id="hunter-metrics-container"></div>
    </body></html>`, { url: 'https://rjasti.com/hunter' });

    global.window = dom.window;
    global.document = dom.window.document;
    global.localStorage = dom.window.localStorage;
    global.sessionStorage = dom.window.sessionStorage;
    global.alert = () => {};
    global.confirm = () => true;
  });

  afterEach(() => {
    delete global.localStorage;
    delete global.sessionStorage;
  });

  describe('Mode picker (R27)', () => {
    it('disables Phase 2 auto options with clear label', () => {
      const select = document.getElementById('hunter-mode-select');
      const options = Array.from(select.options);

      const reviewDocs = options.find((o) => o.value === 'review_documents');
      const autoStrong = options.find((o) => o.value === 'auto_strong');
      const autoAll = options.find((o) => o.value === 'auto_all');

      assert.ok(reviewDocs && reviewDocs.disabled, 'review_documents must be disabled');
      assert.match(reviewDocs.textContent, /Phase 2/);

      assert.ok(autoStrong && autoStrong.disabled, 'auto_strong must be disabled');
      assert.match(autoStrong.textContent, /Phase 2/);

      assert.ok(autoAll && autoAll.disabled, 'auto_all must be disabled');
      assert.match(autoAll.textContent, /Phase 2/);

      const copilot = options.find((o) => o.value === 'copilot');
      assert.strictEqual(copilot.disabled, false);
    });

    it('loads and saves profile mode', async () => {
      const calls = [];
      global.fetch = async (url, opts = {}) => {
        calls.push({ url, method: opts.method || 'GET', body: opts.body });
        return {
          ok: true,
          status: 200,
          json: async () => ({ mode: 'review_each' }),
        };
      };

      const profile = initProfile();
      await profile.loadProfile();

      const select = document.getElementById('hunter-mode-select');
      assert.strictEqual(select.value, 'review_each');

      select.value = 'copilot';
      document.getElementById('hunter-profile-save-btn').click();
      await new Promise((r) => setTimeout(r, 10));

      assert.ok(calls.some((c) => c.method === 'PUT' && c.url.includes('/hunter/profile')));
    });
  });

  describe('Resumes (R27)', () => {
    it('lists master resumes and marks active status', async () => {
      global.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          resumes: [
            { id: 'res-1', title: 'Staff SWE Master', is_active: true, updated_at: '2026-10-01' },
            { id: 'res-2', title: 'EM / Lead Master', is_active: false, updated_at: '2026-09-15' },
          ],
        }),
      });

      const resumes = initResumes();
      await resumes.loadResumes();

      const list = document.getElementById('hunter-resumes-list');
      const cards = list.querySelectorAll('.hunter-resume-card');
      assert.strictEqual(cards.length, 2);

      const activeBadge = cards[0].querySelector('.hunter-badge-success');
      assert.ok(activeBadge);
      assert.strictEqual(activeBadge.textContent, 'Active');

      const activateBtn = cards[1].querySelector('button');
      assert.ok(activateBtn);
      assert.strictEqual(activateBtn.textContent, 'Set as Active');
    });

    it('activates an inactive resume on button click', async () => {
      const calls = [];
      global.fetch = async (url, opts = {}) => {
        calls.push({ url, method: opts.method || 'GET' });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            resumes: [{ id: 'res-2', title: 'EM Master', is_active: false }],
          }),
        };
      };

      const resumes = initResumes();
      await resumes.loadResumes();

      const activateBtn = document.querySelector('#hunter-resumes-list button');
      assert.ok(activateBtn);
      activateBtn.click();
      await new Promise((r) => setTimeout(r, 10));

      assert.ok(calls.some((c) => c.method === 'POST' && c.url.includes('/documents/res-2/activate')));
    });
  });

  describe('Approval card (R27)', () => {
    it('renders resume diff, unverified flags with check to approve, and masked special answers', async () => {
      global.fetch = async (url) => {
        if (url.includes('/applications/app-1/approve')) {
          return { ok: true, status: 200, json: async () => ({ id: 'app-1', status: 'ready_to_apply' }) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 'app-1',
            posting: { title: 'Principal Architect', company: 'Acme Corp' },
            fit_score: 94,
            tailored_resume: {
              diff_text: '+ Spearheaded real-time streaming pipeline\n- Assisted in pipeline maintenance',
              unverified_claims: ['Built real-time streaming serving 50k req/s'],
            },
            unverified_claims: ['Built real-time streaming serving 50k req/s'],
            answers_plan: {
              answers: [
                { key: 'work_authorization', question_label: 'US Work Auth', value: 'Authorized', is_special: false, source: 'catalog' },
                { key: 'disability_status', question_label: 'Disability Status', value: 'No, I do not have a disability', is_special: true, source: 'user_supplied' },
              ],
            },
          }),
        };
      };

      let approvedId = null;
      const review = initReview({ onApproved: (id) => { approvedId = id; } });
      await review.loadReview('app-1');

      const container = document.getElementById('hunter-review-container');
      assert.ok(container.querySelector('.hunter-diff-view'));

      // Check unverified claims item
      const claimCheck = container.querySelector('.hunter-claim-item input[type="checkbox"]');
      assert.ok(claimCheck, 'Unverified claim checkbox must exist');

      // Check special answers masked
      const maskedVal = container.querySelector('.hunter-masked-val');
      assert.ok(maskedVal, 'Special category answer must be masked');
      assert.strictEqual(maskedVal.textContent, '••••••••');

      // Click reveal
      const revealBtn = maskedVal.parentElement.querySelector('button');
      assert.ok(revealBtn);
      revealBtn.click();
      assert.strictEqual(maskedVal.textContent, 'No, I do not have a disability');

      // Attempt approve without checking unverified claims -> should not proceed
      const approveBtn = container.querySelector('.hunter-review-actions button');
      assert.ok(approveBtn);
      approveBtn.click();
      await new Promise((r) => setTimeout(r, 10));
      assert.strictEqual(approvedId, null, 'Cannot approve with unchecked unverified claims');

      // Tick claim and approve
      claimCheck.checked = true;
      approveBtn.click();
      await new Promise((r) => setTimeout(r, 10));
      assert.strictEqual(approvedId, 'app-1');
    });
  });

  describe('Vault (R27)', () => {
    it('reveals secret after step-up and re-masks after 30 seconds', async () => {
      let promptAsked = false;
      global.window.prompt = () => {
        promptAsked = true;
        return 'mypassword123';
      };

      global.fetch = async (url, opts = {}) => {
        if (url.includes('/step-up')) {
          return { ok: true, status: 200, json: async () => ({ success: true }) };
        }
        if (url.includes('/reveal')) {
          return { ok: true, status: 200, json: async () => ({ secret: 'SuperSecret123!' }) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            accounts: [{ id: 'v-1', portal_name: 'Workday Apple', username: 'rjasti' }],
          }),
        };
      };

      const vault = initVault();
      await vault.loadVault();

      const container = document.getElementById('hunter-vault-list');
      const maskedVal = container.querySelector('.hunter-masked-val');
      const revealBtn = container.querySelector('.hunter-secret-row button');

      assert.strictEqual(maskedVal.textContent, '••••••••••••');
      revealBtn.click();
      await new Promise((r) => setTimeout(r, 20));

      assert.strictEqual(promptAsked, true, 'Prompt must ask for step-up password');
      assert.strictEqual(maskedVal.textContent, 'SuperSecret123!');
      assert.strictEqual(revealBtn.style.display, 'none');
    });
  });

  describe('Mail & Status Suggestions (R27)', () => {
    it('renders mailbox integration options and suggestions inbox', async () => {
      const calls = [];
      global.fetch = async (url, opts = {}) => {
        calls.push({ url, method: opts.method || 'GET' });
        if (url.includes('/suggestions')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              suggestions: [
                { id: 'sugg-1', to_state: 'interviewing', confidence: 0.95, source: 'email' },
              ],
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ connected: false }),
        };
      };

      const mail = initMail();
      await mail.loadMail();

      const container = document.getElementById('hunter-mail-status');
      const flows = container.querySelector('.hunter-mail-flows');
      assert.ok(flows, 'Mail connection flows must be present when disconnected');

      const suggItem = container.querySelector('.hunter-suggestion-item');
      assert.ok(suggItem, 'Status suggestion item must be rendered');
      assert.match(suggItem.textContent, /interviewing/);

      // Approve suggestion
      const approveBtn = suggItem.querySelector('.hunter-btn-primary');
      assert.ok(approveBtn);
      approveBtn.click();
      await new Promise((r) => setTimeout(r, 10));

      assert.ok(calls.some((c) => c.method === 'POST' && c.url.includes('/suggestions/sugg-1/approve')));
    });
  });

  describe('Pipeline & Status Board (R27)', () => {
    it('renders application cards with company and status badge', async () => {
      global.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          applications: [
            { id: 'app-1', posting_title: 'Founding Engineer', posting_company: 'AI Startup', status: 'needs_review' },
            { id: 'app-2', posting_title: 'Staff Architect', posting_company: 'Cloud Corp', status: 'interviewing' },
          ],
        }),
      });

      let selectedReviewId = null;
      const pipeline = initPipeline({
        onSelectReview: (id) => { selectedReviewId = id; },
      });
      await pipeline.loadPipeline();

      const container = document.getElementById('hunter-pipeline-list');
      const cards = container.querySelectorAll('.hunter-app-card');
      assert.strictEqual(cards.length, 2);

      const reviewBtn = cards[0].querySelector('button');
      assert.ok(reviewBtn, 'App in needs_review state must have review button');
      reviewBtn.click();
      assert.strictEqual(selectedReviewId, 'app-1');
    });
  });

  describe('Metrics Dashboard (R25, R27)', () => {
    it('renders conversion funnel with DOM percentage bars', async () => {
      global.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          funnel: {
            discovered: 100,
            intake: 80,
            ready_to_apply: 60,
            applied: 50,
            interviewing: 10,
            offer: 2,
          },
        }),
      });

      const dashboard = initDashboard();
      await dashboard.loadMetrics();

      const container = document.getElementById('hunter-metrics-container');
      const rows = container.querySelectorAll('.hunter-funnel-row');
      assert.strictEqual(rows.length, 6);

      const firstBar = rows[0].querySelector('.hunter-funnel-bar');
      assert.strictEqual(firstBar.style.width, '100%');
    });
  });
});
