import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { useHunterDom, settle, dom, fail, route, container, click } from './hunter-test-helpers.js';

/* R36 and R44 (.claude/specs/2026-10-03-hunter.md, Revision 2): the shared
   plumbing - busy(), the 422 field mapping, confirmFirst() refusing over the
   step-up dialog, and the label parsers for diff flags and claim reasons. */

useHunterDom();

let api;
let labels;
before(async () => {
  api = await import('../js/hunter/hunter-api.js');
  labels = await import('../js/hunter/hunter-labels.js');
});

describe('busy()', () => {
  it('marks the button busy without disabling it, guards clicks, and restores all of it', async () => {
    const button = api.button('Save');
    container().appendChild(button);
    let clicks = 0;
    button.addEventListener('click', () => { clicks += 1; });
    let release;
    const pending = api.busy(button, new Promise((resolve) => { release = resolve; }));

    assert.equal(button.getAttribute('aria-disabled'), 'true');
    assert.equal(button.getAttribute('aria-busy'), 'true');
    assert.equal(button.disabled, false, 'never disabled, so it keeps focus');
    click(button);
    assert.equal(clicks, 0, 'a click while busy is swallowed');

    release('done');
    assert.equal(await pending, 'done');
    assert.equal(button.hasAttribute('aria-disabled'), false);
    assert.equal(button.hasAttribute('aria-busy'), false);
    click(button);
    assert.equal(clicks, 1, 'the guard is gone');
  });

  it('restores the button when the work throws', async () => {
    const button = api.button('Save');
    container().appendChild(button);
    await assert.rejects(api.busy(button, () => Promise.reject(new Error('boom'))));
    assert.equal(button.hasAttribute('aria-busy'), false);
    assert.equal(button.hasAttribute('aria-disabled'), false);
  });
});

describe('describeError() and a 422', () => {
  it('maps every coded refusal to words, and an unknown code to itself', () => {
    assert.equal(api.describeError({ status: 409, detail: 'no_master_resume' }), 'Choose a default resume in Resumes first.');
    assert.equal(api.describeError({ status: 400, detail: 'brand_new_code' }), 'brand_new_code');
    assert.match(api.describeError({ status: 0 }), /Could not reach/);
  });

  it('marks the named fields aria-invalid and focuses the first, through send()', async () => {
    const form = document.createElement('form');
    const first = api.input('text', { name: 'legal_first_name' });
    const phone = api.input('tel', { name: 'phone_e164' });
    form.append(api.field('Legal first name', first), api.field('Phone', phone));
    container().appendChild(form);
    route('PUT /api/hunter/profile', fail(422, [
      { loc: ['body', 'phone_e164'], msg: 'Value error, not a phone number' },
      { loc: ['body', 'legal_first_name'], msg: 'too long' },
    ]));

    const result = await api.send('https://rjasti.com/api/hunter/profile', { method: 'PUT', json: {}, form });
    await settle();

    assert.equal(result.ok, false);
    assert.equal(phone.getAttribute('aria-invalid'), 'true');
    assert.equal(first.getAttribute('aria-invalid'), 'true');
    assert.equal(document.activeElement, phone, 'the first bad field takes focus');
    assert.equal(result.message, 'Check Phone: Value error, not a phone number.');
  });

  it('escapes a field name before using it as a selector', () => {
    const form = document.createElement('form');
    const odd = api.input('text', { name: 'a"b]' });
    form.appendChild(odd);
    container().appendChild(form);
    assert.doesNotThrow(() => api.describeError({ status: 422, detail: [{ loc: ['body', 'a"b]'], msg: 'bad' }] }, form));
    assert.equal(odd.getAttribute('aria-invalid'), 'true');
  });
});

describe('confirmFirst()', () => {
  it('refuses without opening while a dialog is open, and opens otherwise', async () => {
    const stepUp = document.createElement('dialog');
    stepUp.setAttribute('open', '');
    document.body.appendChild(stepUp);
    try {
      assert.equal(await api.confirmFirst({ title: 'Forget it?', body: 'Gone.' }), false);
      assert.equal(document.querySelector('.confirm-modal.active'), null);
    } finally {
      stepUp.remove();
    }

    const answer = api.confirmFirst({ title: 'I applied?', body: 'Mark it.', destructive: false });
    const modal = document.querySelector('.confirm-modal.active');
    assert.ok(modal, 'the confirm opened');
    assert.equal(modal.querySelector('.confirm-modal-confirm').classList.contains('is-destructive'), false);
    click(modal.querySelector('.confirm-modal-confirm'));
    assert.equal(await answer, true);
  });

  it('is destructive by default, and dismissConfirm() cancels an open one', async () => {
    const answer = api.confirmFirst({ title: 'Delete it?', body: 'Gone.' });
    const modal = document.querySelector('.confirm-modal.active');
    assert.equal(modal.querySelector('.confirm-modal-confirm').classList.contains('is-destructive'), true);
    api.dismissConfirm();
    assert.equal(await answer, false);
    assert.equal(document.querySelector('.confirm-modal.active'), null);
    assert.equal(dom.window.document.body.contains(modal), true);
  });
});

describe('label parsers', () => {
  it('flagLabel() names the kind and keeps the token as plain text', () => {
    assert.equal(labels.flagLabel('number:40%'), 'New number: 40%');
    assert.equal(labels.flagLabel('scope_verb:led'), 'New scope verb: led');
    assert.equal(labels.flagLabel('technology:<b>Kafka</b>'), 'New technology: <b>Kafka</b>');
    assert.equal(labels.flagLabel('technology:c:\\path'), 'New technology: c:\\path', 'split on the first colon only');
    assert.equal(labels.flagLabel('inferred'), 'Inferred');
  });

  it('claimReasons() reads combined reasons by known kind', () => {
    assert.deepEqual(labels.claimReasons('new_number_scope_verb;not_in_source'),
      ['New number', 'New scope verb', 'Not supported by your resume']);
    assert.deepEqual(labels.claimReasons('new_number_scope_verb_technology'),
      ['New number', 'New scope verb', 'New technology']);
    assert.deepEqual(labels.claimReasons('new_scope_verb'), ['New scope verb']);
    assert.deepEqual(labels.claimReasons('no_source'), ['No source in your resume']);
    assert.deepEqual(labels.claimReasons('skill_not_in_master'), ['Skill not in master']);
    assert.deepEqual(labels.claimReasons(''), []);
  });

  it('label() falls back to humanize for an unknown value', () => {
    assert.equal(labels.label(labels.MAIL_PROVIDERS, 'gmail_oauth'), 'Gmail');
    assert.equal(labels.label(labels.MAIL_STATES, 'pending'), 'Setup not finished');
    assert.equal(labels.label(labels.STATUSES, 'brand_new_state'), 'Brand new state');
    assert.equal(labels.oauthReasonLabel('no_refresh_token').length > 0, true);
  });
});
