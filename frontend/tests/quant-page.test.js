import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const repo = new URL('../../', import.meta.url);

describe('Quant PR 4 cutover', () => {
  it('removes the legacy frontend implementation', () => {
    assert.equal(existsSync(new URL('../quant.html', import.meta.url)), false);
    assert.equal(existsSync(new URL('../quant.css', import.meta.url)), false);
    assert.equal(existsSync(new URL('../js/quant', import.meta.url)), false);
  });

  it('owns a standalone Quant app and route', () => {
    assert.equal(existsSync(new URL('../../quant/index.html', import.meta.url)), true);
    assert.equal(existsSync(new URL('../../quant/src/main.tsx', import.meta.url)), true);
    const index = readFileSync(new URL('../../quant/index.html', import.meta.url), 'utf8');
    assert.match(index, /name="robots" content="noindex, nofollow"/);
    assert.match(index, /script type="module" src="\/src\/main\.tsx"/);
  });

  it('keeps live navigation on the standalone route', () => {
    for (const file of [
      '../js/admin.js',
      '../js/hunter/hunter.js',
      '../js/auth-ui.js',
    ]) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      assert.doesNotMatch(source, /href=["']\/quant\.html["']/);
      assert.match(source, /\/quant\//);
    }
  });
});
