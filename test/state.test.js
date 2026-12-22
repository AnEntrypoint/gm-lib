import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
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

test('withLock waits through a queue longer than its limit, which counts one holder only', async () => {
  const dir = scratch();
  const file = join(dir, 'table.json');
  const ran = await Promise.all(Array.from({ length: 8 }, (_, index) => withLock(file, () => sleep(100).then(() => index), { pollMs: 5, timeoutMs: 400 })));
  assert.deepEqual(ran, [0, 1, 2, 3, 4, 5, 6, 7]);
  writeFileSync(`${file}.lock`, String(process.pid));
  await assert.rejects(withLock(file, () => 'ran', { pollMs: 5, timeoutMs: 100 }), new RegExp(`held by pid ${process.pid}`));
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

test('processes that find the same stale lock break it once, so only one of them holds it at a time', async () => {
  const worker = `
    import { closeSync, openSync, rmSync } from 'node:fs';
    const { withLock } = await import(${JSON.stringify(new URL('../src/node/state.js', import.meta.url).href)});
    const [file, startAt] = process.argv.slice(1);
    while (Date.now() < Number(startAt));
    let overlap = 0;
    await withLock(file, async () => {
      try { closeSync(openSync(file + '.inside', 'wx')); } catch { overlap = 1; }
      await new Promise((resolve) => setTimeout(resolve, 30));
      if (!overlap) rmSync(file + '.inside', { force: true });
    }, { pollMs: 1 });
    process.stdout.write(String(overlap));`;
  const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))']).stdout.toString();
  let overlaps = 0;
  for (let trial = 0; trial < 4; trial++) {
    const dir = scratch();
    const file = join(dir, 'table.json');
    writeFileSync(`${file}.lock`, dead);
    const startAt = String(Date.now() + 500);
    const outputs = await Promise.all(Array.from({ length: 8 }, () => new Promise((resolve) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', worker, file, startAt]);
      let text = '';
      child.stdout.on('data', (data) => { text += data; });
      child.stderr.on('data', (data) => { text += data; });
      child.on('close', () => resolve(text));
    })));
    for (const text of outputs) assert.match(text, /^[01]$/);
    overlaps += outputs.filter((text) => text === '1').length;
    assert.equal(existsSync(`${file}.lock`), false);
    rmSync(dir, { recursive: true });
  }
  assert.equal(overlaps, 0);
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
