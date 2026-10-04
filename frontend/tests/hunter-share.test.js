import { describe, it } from 'node:test';
import assert from 'node:assert';
import { JSDOM } from 'jsdom';
import { extractFirstHttpsUrl, parseShareParams, handleBookmarkletMessage } from '../js/hunter/hunter-share.js';

describe('Hunter Share-Target and Bookmarklet Ingest Handler (R28)', () => {
  describe('extractFirstHttpsUrl', () => {
    it('extracts clean https URL from string', () => {
      const url = extractFirstHttpsUrl('https://example.com/jobs/123');
      assert.strictEqual(url, 'https://example.com/jobs/123');
    });

    it('extracts first https URL embedded inside surrounding text', () => {
      const text = 'Check out this position: https://boards.greenhouse.io/acme/jobs/456! Apply now.';
      const url = extractFirstHttpsUrl(text);
      assert.strictEqual(url, 'https://boards.greenhouse.io/acme/jobs/456');
    });

    it('ignores http:// or non-URL strings', () => {
      assert.strictEqual(extractFirstHttpsUrl('http://insecure.example.com/job'), null);
      assert.strictEqual(extractFirstHttpsUrl('random text without url'), null);
      assert.strictEqual(extractFirstHttpsUrl(''), null);
      assert.strictEqual(extractFirstHttpsUrl(null, undefined), null);
    });

    it('searches multiple inputs in priority order', () => {
      const url = extractFirstHttpsUrl('plain text', 'https://second.example.com', 'https://third.example.com');
      assert.strictEqual(url, 'https://second.example.com/');
    });
  });

  describe('parseShareParams', () => {
    it('parses URL from url parameter', () => {
      const result = parseShareParams('?url=https%3A%2F%2Fjobs.lever.co%2Facme%2F789&title=Senior+Engineer');
      assert.strictEqual(result.url, 'https://jobs.lever.co/acme/789');
      assert.strictEqual(result.rawTitle, 'Senior Engineer');
    });

    it('extracts URL from text parameter if url parameter is absent', () => {
      const result = parseShareParams('?text=Applying+here%3A+https%3A%2F%2Fcompany.com%2Fcareer&title=Dev');
      assert.strictEqual(result.url, 'https://company.com/career');
      assert.strictEqual(result.rawTitle, 'Dev');
    });

    it('returns null url if query params contain no https URL', () => {
      const result = parseShareParams('?text=No+URL+here&title=Test');
      assert.strictEqual(result.url, null);
    });
  });

  describe('handleBookmarkletMessage', () => {
    it('rejects events without window.opener as source', () => {
      const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>');
      const fakeOpener = {};
      dom.window.opener = fakeOpener;
      global.window = dom.window;

      let received = null;
      const handled = handleBookmarkletMessage(
        { source: {}, origin: 'https://rjasti.com', data: { url: 'https://job.com' } },
        'rjasti.com',
        (u) => { received = u; }
      );

      assert.strictEqual(handled, false);
      assert.strictEqual(received, null);
    });

    it('rejects events with mismatched host origin', () => {
      const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>');
      const fakeOpener = {};
      dom.window.opener = fakeOpener;
      global.window = dom.window;

      let received = null;
      const handled = handleBookmarkletMessage(
        { source: fakeOpener, origin: 'https://malicious.com', data: { url: 'https://job.com' } },
        'rjasti.com',
        (u) => { received = u; }
      );

      assert.strictEqual(handled, false);
      assert.strictEqual(received, null);
    });

    it('accepts and extracts URL when opener and host match', () => {
      const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>');
      const fakeOpener = {};
      dom.window.opener = fakeOpener;
      global.window = dom.window;

      let received = null;
      const handled = handleBookmarkletMessage(
        {
          source: fakeOpener,
          origin: 'https://rjasti.com',
          data: { url: 'https://jobs.apple.com/us/en/details/12345' },
        },
        'rjasti.com',
        (u) => { received = u; }
      );

      assert.strictEqual(handled, true);
      assert.strictEqual(received, 'https://jobs.apple.com/us/en/details/12345');
    });
  });
});
