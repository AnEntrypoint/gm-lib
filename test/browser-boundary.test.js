import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const HOOK = fileURLToPath(new URL('./support/block-builtins.mjs', import.meta.url));

test('src/index.js imports with every Node built-in blocked', async () => {
  const url = new URL('../src/index.js', import.meta.url).href;
  const { stdout } = await run(process.execPath, ['--import', pathToFileURL(HOOK).href, '--input-type=module', '-e', `const m = await import(${JSON.stringify(url)}); console.log(JSON.stringify({ count: Object.keys(m).length, loaded: globalThis.__gmLoaded }))`]);
  const { count, loaded } = JSON.parse(stdout);
  assert.ok(count > 50);
  assert.ok(loaded.length > 20);
  assert.ok(loaded.every((spec) => spec.startsWith('file:')));
});
