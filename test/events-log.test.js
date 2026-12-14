import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEventBus } from '../src/index.js';
import { createNodeHost } from '../src/node/index.js';

test('the firing log rotates to one previous file when it reaches its size limit, so it stays bounded', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-events-log-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  mkdirSync(join(dir, 'h'));
  const host = createNodeHost({ root: dir, home: join(dir, 'h') });
  const path = join(dir, 'h', 'events.json');
  let clock = 0;
  const bus = createEventBus({ host, path, limits: { logBytes: 300, dedupeMs: 0, perSubscription: 1000, global: 1000 }, actions: { notify: async () => {} }, now: () => clock });
  await bus.on({ id: 'loud', source: 'x', action: { type: 'notify', message: 'hi' } });
  for (let step = 0; step < 40; step++) {
    clock = step;
    await bus.emit('x', { step });
  }
  assert.ok(existsSync(`${path}.log.1`));
  assert.ok(statSync(`${path}.log`).size < 300 + 200);
  assert.match(readFileSync(`${path}.log.1`, 'utf8'), /"kind":"fired"/);
});
