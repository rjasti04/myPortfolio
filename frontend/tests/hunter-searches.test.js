import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { useHunterDom, settle, ok, fail, find, bodyOf, route, container, click, submit, byText } from './hunter-test-helpers.js';

/* R41 (.claude/specs/2026-10-03-hunter.md, Revision 2): Searches tell the
   truth about Phase 1 (they score the jobs you add; nothing checks job
   boards), list first with "New search" folded below, workplaces in words,
   an inline edit that PATCHes only what changed, and no base-resume field. */

useHunterDom();

let createSearches;

before(async () => {
  ({ createSearches } = await import('../js/hunter/hunter-searches.js'));
});

const SEARCH = () => ({
  id: 's1', name: 'Data roles',
  criteria: {
    roles: ['Data engineer'], keywords: ['Spark', 'Kafka'], exclude_keywords: ['Perl'], locations: ['London'],
    workplace_types: ['onsite', 'remote'], employment_types: [], seniority: [], min_salary: 120000, salary_currency: 'USD',
  },
  auto_queue: false, master_document_id: null, rewrite_level_override: null, apply_mode_override: null,
  poll_interval_minutes: 360, last_matched_at: '2026-09-30T12:00:00Z', paused_at: null, created_at: '2026-09-01T00:00:00Z',
});

async function mount(items = [SEARCH()]) {
  route('GET /api/hunter/searches', ok({ items }));
  const root = container();
  const tab = createSearches(root, {});
  assert.equal(await tab.load(), true);
  return root;
}

const row = (root) => root.querySelector('.hunter-search[data-search-id="s1"]');
const openEdit = async (root) => {
  click(row(root).querySelector('.hunter-search-edit'));
  await settle();
  return row(root).querySelector('form');
};

describe('Hunter Searches (R41)', () => {
  it('says what a search does in Phase 1, not "Saved for later"', async () => {
    const root = await mount();
    const note = root.querySelector('.hunter-searches-note');
    assert.equal(note.textContent.trim(),
      "Searches describe the jobs you want. Hunter uses them to score each job you add. It doesn't check job boards yet.");
    assert.notEqual(note.getAttribute('role'), 'alert');
    assert.doesNotMatch(root.textContent, /Saved for later/);
  });

  it('lists saved searches before the collapsible New search', async () => {
    const root = await mount();
    const list = root.querySelector('.hunter-searches-list');
    const details = root.querySelector('details.hunter-searches-new');
    assert.ok(list && details);
    assert.match(details.querySelector('summary').textContent, /New search/);
    assert.ok(list.compareDocumentPosition(details) & document.defaultView.Node.DOCUMENT_POSITION_FOLLOWING);
    assert.equal(details.open, false, 'folded while searches exist');
  });

  it('describes a row in words: workplace labels, salary, paused state and the last match as a date', async () => {
    const root = await mount([SEARCH(), { ...SEARCH(), id: 's2', name: 'Paused one', paused_at: '2026-10-01T00:00:00Z', last_matched_at: null }]);
    const text = row(root).textContent;
    assert.match(text, /On-site or Remote/);
    assert.doesNotMatch(text, /onsite/);
    assert.match(text, /Keywords: Spark, Kafka/);
    assert.match(text, /Excluding Perl/);
    assert.match(text, /From \$120,000/);
    assert.match(text, /Active/);
    assert.match(text, /Last matched .*2026/);
    const paused = root.querySelector('.hunter-search[data-search-id="s2"]').textContent;
    assert.match(paused, /Paused/);
    assert.match(paused, /Not matched yet/);
    const labels = [...root.querySelectorAll('.hunter-check-label')].map((node) => node.textContent);
    assert.ok(labels.includes('On-site') && !labels.includes('onsite'));
  });

  it('inline edit PATCHes only the changed fields; Cancel sends nothing and restores the row', async () => {
    const root = await mount();
    let form = await openEdit(root);
    assert.equal(form.querySelector('[name="name"]').value, 'Data roles');
    assert.equal(form.querySelector('[name="keywords"]').value, 'Spark, Kafka');
    click(byText(form, 'button', 'Cancel'));
    await settle();
    assert.equal(find('PATCH', '/api/hunter/searches/s1').length, 0);
    assert.ok(row(root).querySelector('.hunter-search-edit'), 'the row is back');

    route('PATCH /api/hunter/searches/s1', ok(SEARCH()));
    form = await openEdit(root);
    form.querySelector('[name="name"]').value = 'Data platform roles';
    form.querySelector('[name="paused"]').checked = true;
    submit(form);
    await settle();
    const patches = find('PATCH', '/api/hunter/searches/s1');
    assert.equal(patches.length, 1);
    assert.deepEqual(bodyOf(patches[0]), { name: 'Data platform roles', paused: true });
  });

  it('sends the whole criteria object when one criterion changes', async () => {
    const root = await mount();
    route('PATCH /api/hunter/searches/s1', ok(SEARCH()));
    const form = await openEdit(root);
    form.querySelector('[name="keywords"]').value = 'Spark, Flink';
    submit(form);
    await settle();
    const body = bodyOf(find('PATCH', '/api/hunter/searches/s1')[0]);
    assert.deepEqual(Object.keys(body), ['criteria']);
    assert.deepEqual(body.criteria.keywords, ['Spark', 'Flink']);
    assert.deepEqual(body.criteria.workplace_types, ['remote', 'onsite']);
  });

  it('shows search_name_taken inline on the name field', async () => {
    const root = await mount();
    route('PATCH /api/hunter/searches/s1', fail(409, 'search_name_taken'));
    const form = await openEdit(root);
    const name = form.querySelector('[name="name"]');
    name.value = 'Taken';
    submit(form);
    await settle();
    assert.equal(name.getAttribute('aria-invalid'), 'true');
    const error = document.getElementById(name.getAttribute('aria-describedby').split(' ')[0]);
    assert.equal(error.textContent, 'Choose another name: a saved search already uses that one.');
    assert.equal(error.querySelector('[role="alert"]') !== null, true);
    assert.doesNotMatch(root.textContent, /search_name_taken/);
  });

  it('has no base-resume field in either form, and never sends one', async () => {
    const root = await mount();
    route('POST /api/hunter/searches', ok(SEARCH()));
    await openEdit(root);
    assert.equal(root.querySelectorAll('[name="master_document_id"]').length, 0);
    assert.doesNotMatch(root.textContent, /Base resume/);
    assert.equal(find('GET', '/api/hunter/documents').length, 0);

    const create = root.querySelector('details.hunter-searches-new form');
    create.querySelector('[name="name"]').value = 'New one';
    submit(create);
    await settle();
    const body = bodyOf(find('POST', '/api/hunter/searches')[0]);
    assert.equal(body.name, 'New one');
    assert.equal('master_document_id' in body, false);
    assert.equal('master_document_id' in body.criteria, false);
  });

  it('confirms before deleting', async () => {
    const root = await mount();
    route('DELETE /api/hunter/searches/s1', { ok: true, status: 204, json: async () => null });
    click(row(root).querySelector('.admin-btn--danger'));
    await settle();
    assert.equal(find('DELETE', '/api/hunter/searches/s1').length, 0);
    click(document.body.querySelector('.confirm-modal-confirm'));
    await settle();
    assert.equal(find('DELETE', '/api/hunter/searches/s1').length, 1);
  });
});
