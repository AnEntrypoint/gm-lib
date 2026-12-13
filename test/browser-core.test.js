import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SPEC = /(?:from|import)\s*['"]([^'"]+)['"]/g;

const reach = (entry) => {
  const seen = new Set();
  const queue = [resolve(ROOT, entry)];
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const match of readFileSync(file, 'utf8').matchAll(SPEC)) {
      if (!match[1].startsWith('.')) continue;
      const next = resolve(dirname(file), match[1]);
      if (existsSync(next)) queue.push(next);
    }
  }
  return [...seen].map((file) => relative(ROOT, file).split(sep).join('/'));
};

test('the browser core entry reaches no TUI module', () => {
  const files = reach('src/browser/core.js');
  assert.ok(files.includes('src/library.js'));
  assert.deepEqual(files.filter((file) => file.startsWith('src/tui/')), []);
});

test('the browser entry keeps its TUI surface, and the package exports the core entry', async () => {
  const browser = await import('../src/browser/index.js');
  assert.equal(typeof browser.runPageTui, 'function');
  assert.equal(typeof browser.createBrowserHost, 'function');
  const core = await import('../src/browser/core.js');
  assert.equal(typeof core.createBrowserHost, 'function');
  assert.equal(typeof core.createGmSession, 'function');
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.exports['./browser-core'], './src/browser/core.js');
  assert.deepEqual(pkg.sideEffects, ['./src/node/run-code.js']);
});
