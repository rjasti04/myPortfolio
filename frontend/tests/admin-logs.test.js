import { describe, it, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createLogs } from '../js/admin-logs.js';

describe('Admin Logs Component', () => {
  let dom;
  let panel;
  let calls;
  let respond;

  const ok = (data) => ({
    ok: true,
    status: 200,
    json: async () => data,
  });

  const sampleLogs = {
    status: 'connected',
    key: 'logs:list',
    total_buffered: 42,
    has_more: false,
    logs: [
      {
        id: 'log-0',
        timestamp: '2026-11-02T20:15:00.000Z',
        service: 'fastapi',
        level: 'INFO',
        message: 'GET /api/health 200 OK',
        host: 'ip-10-0-9-167',
        raw: { status_code: 200, duration_ms: 1.5 },
      },
      {
        id: 'log-1',
        timestamp: '2026-11-02T20:15:05.000Z',
        service: 'httpd',
        level: 'ERROR',
        message: '404 Not Found /test.html',
        host: 'ip-10-0-9-167',
        raw: { client: '127.0.0.1' },
      },
    ],
  };

  before(() => {
    dom = new JSDOM('<!doctype html><html><body><div id="panel"></div></body></html>', {
      url: 'https://rjasti.com/admin',
    });
    global.window = dom.window;
    global.document = dom.window.document;
    global.localStorage = dom.window.localStorage;
    global.Event = dom.window.Event;
    calls = [];
    global.fetch = async (url, opts = {}) => {
      calls.push({ url: String(url), ...opts });
      return respond(url, opts);
    };
  });

  beforeEach(() => {
    calls.length = 0;
    respond = () => ok(sampleLogs);
    panel = document.getElementById('panel');
    panel.replaceChildren();
  });

  it('renders log records with badges, timestamps, and messages', async () => {
    const logsTab = createLogs(panel);
    await logsTab.load();

    const title = panel.querySelector('.admin-logs-title');
    assert.equal(title.textContent, 'Operational Service Logs');

    const rows = panel.querySelectorAll('.admin-log-row');
    assert.equal(rows.length, 2);

    const firstMsg = rows[0].querySelector('.admin-log-msg');
    assert.equal(firstMsg.textContent, 'GET /api/health 200 OK');

    const badges = rows[0].querySelectorAll('.admin-badge');
    assert.equal(badges.length, 2);
    assert.equal(badges[0].textContent, 'fastapi');
    assert.equal(badges[1].textContent, 'INFO');
  });

  it('toggles live-tail active state on button click', async () => {
    const logsTab = createLogs(panel);
    await logsTab.load();

    const liveBtn = panel.querySelector('.admin-logs-actions button');
    assert.equal(liveBtn.getAttribute('aria-pressed'), 'false');

    liveBtn.click();
    assert.equal(liveBtn.getAttribute('aria-pressed'), 'true');
    assert.ok(liveBtn.classList.contains('btn-live-active'));

    // Click again to turn off
    liveBtn.click();
    assert.equal(liveBtn.getAttribute('aria-pressed'), 'false');

    logsTab.clear();
  });

  it('filters by service when chip is clicked', async () => {
    const logsTab = createLogs(panel);
    await logsTab.load();

    // Find the FastAPI chip
    const chips = [...panel.querySelectorAll('.admin-chip')];
    const fastapiChip = chips.find((c) => c.textContent === 'FastAPI');
    assert.ok(fastapiChip);

    fastapiChip.click();
    await new Promise((r) => setTimeout(r, 10));

    const lastCall = calls[calls.length - 1];
    assert.ok(lastCall.url.includes('service=fastapi'));
  });

  it('ensures zero XSS and strictly uses textContent for untrusted log content', async () => {
    const maliciousPayload = {
      status: 'connected',
      key: 'logs:list',
      total_buffered: 1,
      has_more: false,
      logs: [
        {
          id: 'xss-1',
          timestamp: '2026-11-02T20:00:00Z',
          service: 'fastapi',
          level: 'ERROR',
          message: '<img src=x onerror="window.__xss_fired=true">alert(1)',
          host: 'test-host',
          raw: { payload: '<script>window.__xss_script=true</script>' },
        },
      ],
    };

    respond = () => ok(maliciousPayload);

    const logsTab = createLogs(panel);
    await logsTab.load();

    assert.equal(global.window.__xss_fired, undefined);
    assert.equal(global.window.__xss_script, undefined);

    const msg = panel.querySelector('.admin-log-msg');
    assert.equal(msg.textContent, '<img src=x onerror="window.__xss_fired=true">alert(1)');
    assert.equal(msg.innerHTML, '&lt;img src=x onerror="window.__xss_fired=true"&gt;alert(1)');
  });

  it('renders an informative empty state when no logs match filters', async () => {
    respond = () => ok({ status: 'connected', key: 'logs:list', total_buffered: 0, logs: [] });

    const logsTab = createLogs(panel);
    await logsTab.load();

    const empty = panel.querySelector('.admin-empty');
    assert.ok(empty);
    assert.match(empty.textContent, /No logs/);
  });
});
