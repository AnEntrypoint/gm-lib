import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readJson, sleep, withLock, writeJsonAtomic } from '../src/node/state.js';
import { createSuperagent } from '../src/node/superagent.js';

const scratch = () => mkdtempSync(join(tmpdir(), 'gm-state-'));

test('withLock runs concurrent read-modify-write cycles one at a time', async () => {
  const dir = scratch();
  const file = join(dir, 'table.json');
  writeJsonAtomic(file, {});
  await Promise.all(Array.from({ length: 12 }, (_, index) => withLock(file, async () => {
    const table = readJson(file);
    await sleep(5);
    writeJsonAtomic(file, { ...table, [index]: true });
  })));
  assert.equal(Object.keys(readJson(file)).length, 12);
  assert.equal(existsSync(`${file}.lock`), false);
  rmSync(dir, { recursive: true });
});

test('withLock takes over a lock whose process is gone and releases after an error', async () => {
  const dir = scratch();
  const file = join(dir, 'table.json');
  writeFileSync(`${file}.lock`, '2147483646');
  assert.equal(await withLock(file, () => 'ran'), 'ran');
  await assert.rejects(withLock(file, () => { throw new Error('boom'); }), /boom/);
  assert.equal(existsSync(`${file}.lock`), false);
  rmSync(dir, { recursive: true });
});

test('writeJsonAtomic leaves no temporary file and readJson falls back only when asked', () => {
  const dir = scratch();
  const file = join(dir, 'deep', 'one.json');
  writeJsonAtomic(file, { a: 1 });
  assert.deepEqual(readdirSync(join(dir, 'deep')), ['one.json']);
  assert.deepEqual(readJson(join(dir, 'none.json'), { fallback: true }), { fallback: true });
  assert.throws(() => readJson(join(dir, 'none.json')));
  rmSync(dir, { recursive: true });
});

test('house removes gate tickets and results older than a day and keeps fresh ones', () => {
  const home = scratch();
  const root = join(home, 'proj');
  mkdirSync(root, { recursive: true });
  const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
  for (const sub of ['tickets', 'results']) {
    mkdirSync(join(home, '.gm', 'gate', sub), { recursive: true });
    for (const name of ['old', 'fresh']) writeFileSync(join(home, '.gm', 'gate', sub, `${name}.json`), '{}');
    utimesSync(join(home, '.gm', 'gate', sub, 'old.json'), old, old);
  }
  const { removed } = createSuperagent({ root, home }).house();
  assert.deepEqual(removed.sort(), ['gate result old.json', 'gate ticket old.json']);
  assert.equal(existsSync(join(home, '.gm', 'gate', 'tickets', 'fresh.json')), true);
  assert.equal(readFileSync(join(home, '.gm', 'gate', 'results', 'fresh.json'), 'utf8'), '{}');
  rmSync(home, { recursive: true });
});
