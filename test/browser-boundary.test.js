import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const HOOK = fileURLToPath(new URL('./support/block-builtins.mjs', import.meta.url));

for (const entry of ['../src/browser/index.js', '../src/index.js']) {
  test(`${entry.slice(3)} imports with every Node built-in blocked`, async () => {
    const url = new URL(entry, import.meta.url).href;
    const { stdout } = await run(process.execPath, ['--import', pathToFileURL(HOOK).href, '--input-type=module', '-e', `const m = await import(${JSON.stringify(url)}); console.log(JSON.stringify({ count: Object.keys(m).length, loaded: globalThis.__gmLoaded }))`]);
    const { count, loaded } = JSON.parse(stdout);
    assert.ok(count > 50);
    assert.ok(loaded.length > 20);
    assert.ok(loaded.every((spec) => spec.startsWith('file:')));
  });
}

test('the browser adapter keeps the page surface', async () => {
  const browser = await import('../src/browser/index.js');
  for (const name of ['createBrowserHost', 'createGmHost', 'createPageAsk', 'handleGmRequest', 'pageSettings', 'runPageTui', 'createFsOps', 'createGm', 'runGmTui', 'feedGmTui', 'THEBIRD_GM_SYSTEM_PROMPT']) assert.equal(typeof browser[name] === 'function' || typeof browser[name] === 'string', true, name);
  const served = [];
  const host = browser.createBrowserHost({ client: { serve: (handlers) => served.push(handlers), tool: async (command) => ({ output: command, exitCode: 0 }), fsOp: async (payload) => payload }, ask: null, localState: () => null });
  assert.equal(host.workspace, '/workspace');
  assert.match(host.environmentPrompt, /thebird/);
  assert.equal(served.length, 1);
  assert.deepEqual(await host.bash('ls'), { output: 'ls', exitCode: 0 });
});
