import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { useHunterDom, settle, ok, fail, bodyOf, find, route, container, submit, dom, PROFILE } from './hunter-test-helpers.js';

/* R27 and R38 (.claude/specs/2026-10-03-hunter.md): the Profile tab, driven
   against a stubbed fetch. Shared setup is in hunter-test-helpers.js. */

useHunterDom();

let createProfile;
let REGION_CODES;
before(async () => {
  ({ createProfile, REGION_CODES } = await import('../js/hunter/hunter-profile.js'));
});

/** A ctx that records what the tab asks of the shell. */
function fakeCtx() {
  const ctx = { invalidated: [], hook: null };
  ctx.invalidate = (tabId) => ctx.invalidated.push(tabId);
  ctx.setBeforeRefresh = (fn) => {
    ctx.hook = fn;
  };
  return ctx;
}

async function mount(profile = PROFILE, ctx = {}) {
  route('GET /api/hunter/profile', ok(profile));
  const root = container();
  await createProfile(root, ctx).load();
  return root;
}

const legendOf = (node) => node.querySelector(':scope > legend').textContent.trim();
const fieldsetOf = (control) => control.closest('fieldset');

describe('mode picker', () => {
  it('enables the Phase 1 modes and shows the auto modes disabled, labelled Phase 2', async () => {
    const root = await mount();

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
    route('PUT /api/hunter/profile', fail(409, 'phase_unavailable'));
    const root = await mount();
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

  it('puts the auto modes under "Coming later (Phase 2)", disabled', async () => {
    const root = await mount();
    const later = root.querySelector('.hunter-modes-later');
    assert.equal(later.getAttribute('role'), 'group');
    assert.equal(document.getElementById(later.getAttribute('aria-labelledby')).textContent, 'Coming later (Phase 2)');
    const radios = [...later.querySelectorAll('input[name="apply_mode"]')];
    assert.deepEqual(radios.map((radio) => radio.value), ['auto_strong', 'auto_all']);
    assert.ok(radios.every((radio) => radio.disabled));
  });
});

describe('profile form (R38)', () => {
  it('is one form of four fieldsets: About you, How Hunter works, Job intake, Pace & budget', async () => {
    const root = await mount();
    assert.equal(root.querySelectorAll('form').length, 1);
    const sections = [...root.querySelector('form').querySelectorAll(':scope > fieldset')];
    assert.deepEqual(sections.map(legendOf), ['About you', 'How Hunter works', 'Job intake', 'Pace & budget']);
  });

  it('renders Job intake fields and submits them on save', async () => {
    route('PUT /api/hunter/profile', ok(PROFILE));
    const root = await mount();
    const searches = root.querySelector('[name="jobs_per_day_searches"]');
    const alerts = root.querySelector('[name="jobs_per_day_alerts"]');
    const autoEnrich = root.querySelector('[name="auto_enrich_enabled"]');
    const batchSize = root.querySelector('[name="enrich_batch_size"]');
    const retryMin = root.querySelector('[name="enrich_retry_minutes"]');

    assert.ok(searches && alerts && autoEnrich && batchSize && retryMin);
    assert.equal(searches.value, '10');
    assert.equal(alerts.value, '10');
    assert.equal(autoEnrich.checked, false);
    assert.equal(batchSize.value, '20');
    assert.equal(retryMin.value, '60');

    searches.value = '15';
    alerts.value = '5';
    autoEnrich.checked = true;
    batchSize.value = '25';
    retryMin.value = '120';

    submit(root.querySelector('form'));
    await settle();

    const sent = bodyOf(find('PUT', '/api/hunter/profile')[0]);
    assert.equal(sent.jobs_per_day_searches, 15);
    assert.equal(sent.jobs_per_day_alerts, 5);
    assert.equal(sent.auto_enrich_enabled, true);
    assert.equal(sent.enrich_batch_size, 25);
    assert.equal(sent.enrich_retry_minutes, 120);
  });

  it('keeps the AI budget, no-reply and follow-up windows, and the pace limits, with no Phase 2 marker (R84)', async () => {
    const root = await mount({ ...PROFILE, follow_up_after_days: 7 });
    const pace = [...root.querySelectorAll('form > fieldset')][3];
    for (const name of ['ai_daily_budget_usd', 'ghost_after_days', 'follow_up_after_days']) {
      const control = root.querySelector(`[name="${name}"]`);
      assert.equal(fieldsetOf(control), pace, `${name} sits directly in Pace & budget`);
    }
    assert.match(root.querySelector('[name="ai_daily_budget_usd"]').closest('.hunter-field').textContent, /\$5\.00 to \$100\.00 a day/);
    assert.doesNotMatch(pace.textContent, /Phase 2/);
    assert.equal(pace.querySelector('.hunter-phase2'), null);
    const limits = pace.querySelector('.hunter-pace');
    for (const name of ['pace_max_per_day', 'pace_min_interval_minutes', 'pace_active_start_min', 'pace_active_end_min',
      'pace_timezone', 'pace_active_days', 'per_company_cap_30d', 'max_open_per_company', 'max_ready_backlog']) {
      const control = root.querySelector(`[name="${name}"]`);
      assert.ok(limits.contains(control), name);
      assert.equal(control.disabled, false, name);
    }
  });

  it('offers the time zone as a select holding the profile\'s zone, and the country as a select', async () => {
    const root = await mount({ ...PROFILE, pace_timezone: 'Etc/GMT+5' });
    const zone = root.querySelector('[name="pace_timezone"]');
    assert.equal(zone.tagName, 'SELECT');
    assert.equal(zone.value, 'Etc/GMT+5', 'a zone outside the list is kept');
    assert.ok([...zone.options].some((option) => option.value === 'America/New_York'));

    const country = root.querySelector('[name="country"]');
    assert.equal(country.tagName, 'SELECT');
    assert.equal(country.value, 'US');
    assert.ok([...country.options].some((option) => option.value === 'GB'));
  });

  it('offers every catalog region as a checkbox and posts the ticked ones as an array', async () => {
    const catalog = JSON.parse(readFileSync(new URL('../../server/services/hunter/question_catalog.json', import.meta.url), 'utf8'));
    const tagged = new Set(catalog.questions.flatMap((question) => question.regions || []));
    tagged.delete('GLOBAL');
    assert.deepEqual([...REGION_CODES].sort(), [...tagged].sort(), 'the checkboxes match the catalog');

    route('PUT /api/hunter/profile', ok(PROFILE));
    const root = await mount();
    const boxes = root.querySelectorAll('input[type="checkbox"][name="regions"]');
    assert.equal(boxes.length, REGION_CODES.length);
    assert.equal(root.querySelector('input[name="regions"][value="US"]').checked, true);
    root.querySelector('input[name="regions"][value="GB"]').checked = true;
    submit(root.querySelector('form'));
    await settle();

    const sent = bodyOf(find('PUT', '/api/hunter/profile')[0]);
    assert.ok(Array.isArray(sent.regions));
    assert.deepEqual([...sent.regions].sort(), ['GB', 'US']);
    assert.equal(sent.pace_active_days, 31, 'Monday to Friday round-trips');
  });

  it('says why Hunter is paused in words, not the code', async () => {
    const root = await mount({ ...PROFILE, paused_at: '2026-10-01T12:00:00Z', paused_reason: 'account_inactive' });
    const notice = root.querySelector('.hunter-msg--warn');
    assert.match(notice.textContent, /^Paused since .+: this account lost its staff role/);
    assert.doesNotMatch(root.textContent, /account_inactive|Account inactive/);
    assert.equal(notice.getAttribute('role'), null, 'a warning never alerts');
  });

  it('asks before Refresh drops unsaved edits, and Cancel keeps them', async () => {
    const ctx = fakeCtx();
    const root = await mount(PROFILE, ctx);
    assert.equal(typeof ctx.hook, 'function');
    assert.equal(await ctx.hook('profile'), true, 'nothing unsaved: no question');

    const city = root.querySelector('[name="city"]');
    city.value = 'Boston';
    city.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    const unload = new dom.window.Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    assert.equal(unload.defaultPrevented, true, 'leaving the page is guarded');
    assert.equal(await ctx.hook('dashboard'), true, 'another tab refreshes freely');

    const asked = ctx.hook('profile');
    await settle();
    assert.match(document.querySelector('.confirm-modal.active').textContent, /Discard your unsaved changes\?/);
    document.querySelector('.confirm-modal.active .confirm-modal-cancel').click();
    assert.equal(await asked, false, 'Cancel stops the refresh');
    assert.equal(root.querySelector('[name="city"]').value, 'Boston');

    const again = ctx.hook('profile');
    await settle();
    document.querySelector('.confirm-modal.active .confirm-modal-confirm').click();
    assert.equal(await again, true, 'Discard lets the refresh run');
    const after = new dom.window.Event('beforeunload', { cancelable: true });
    window.dispatchEvent(after);
    assert.equal(after.defaultPrevented, false, 'and the unload guard goes with the edits');
  });

  it('invalidates Answers and Home after a save, and disarms the unload guard', async () => {
    route('PUT /api/hunter/profile', ok({ ...PROFILE, city: 'Boston' }));
    const ctx = fakeCtx();
    const root = await mount(PROFILE, ctx);
    const city = root.querySelector('[name="city"]');
    city.value = 'Boston';
    city.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    submit(root.querySelector('form'));
    await settle();

    assert.deepEqual(ctx.invalidated.sort(), ['answers', 'pipeline']);
    assert.equal(document.getElementById('hunter-status').textContent, 'Profile saved.');
    const unload = new dom.window.Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    assert.equal(unload.defaultPrevented, false);
    assert.equal(await ctx.hook('profile'), true);
  });

  it('marks the phone field on a 422 for phone_e164', async () => {
    route('PUT /api/hunter/profile', fail(422, [{ loc: ['body', 'phone_e164'], msg: 'String should match pattern' }]));
    const root = await mount();
    const phone = root.querySelector('[name="phone_e164"]');
    phone.value = '617 555';
    submit(root.querySelector('form'));
    await settle();

    assert.equal(phone.getAttribute('aria-invalid'), 'true');
    assert.match(root.querySelector('[role="alert"]').textContent, /Check Phone/);
  });

  it('shows optional parse and tailor token limits with min/max, hints, and sends null when blank (R7)', async () => {
    route('PUT /api/hunter/profile', ok(PROFILE));
    const root = await mount({ ...PROFILE, parse_max_tokens: 5000, tailor_max_tokens: 7000 });
    const parse = root.querySelector('[name="parse_max_tokens"]');
    const tailor = root.querySelector('[name="tailor_max_tokens"]');
    assert.ok(parse, 'parse_max_tokens input exists');
    assert.ok(tailor, 'tailor_max_tokens input exists');

    assert.equal(parse.getAttribute('min'), '1000');
    assert.equal(parse.getAttribute('max'), '32000');
    assert.equal(tailor.getAttribute('min'), '1000');
    assert.equal(tailor.getAttribute('max'), '32000');
    assert.equal(parse.value, '5000');
    assert.equal(tailor.value, '7000');

    const parseHint = parse.closest('.hunter-field').querySelector('.hunter-hint').textContent;
    const tailorHint = tailor.closest('.hunter-field').querySelector('.hunter-hint').textContent;
    assert.match(parseHint, /8,000/);
    assert.match(parseHint, /8,192/);
    assert.match(parseHint, /32,000/);
    assert.match(tailorHint, /8,000/);
    assert.match(tailorHint, /8,192/);
    assert.match(tailorHint, /32,000/);

    // Leaving blank sends null
    parse.value = '';
    tailor.value = '';
    submit(root.querySelector('form'));
    await settle();

    const sent = bodyOf(find('PUT', '/api/hunter/profile')[0]);
    assert.equal(sent.parse_max_tokens, null);
    assert.equal(sent.tailor_max_tokens, null);
  });

  it('renders master job checking toggle and sends job_checking_enabled in payload', async () => {
    route('PUT /api/hunter/profile', ok(PROFILE));
    const root = await mount({ ...PROFILE, job_checking_enabled: true });
    const toggle = root.querySelector('#hunter-job-checking-toggle');
    assert.ok(toggle, 'job checking master switch exists');
    assert.equal(toggle.checked, true);

    toggle.checked = false;
    submit(root.querySelector('form'));
    await settle();

    const sent = bodyOf(find('PUT', '/api/hunter/profile')[0]);
    assert.equal(sent.job_checking_enabled, false);
  });
});
