import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGmSession, createSessionStore } from '../src/index.js';
import { createNodeHost } from '../src/node/index.js';
import { fakeSettings, scriptedProvider } from '../src/testing/fake-provider.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/old-thebird-session.json', import.meta.url));

const folder = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-old-session-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  mkdirSync(join(dir, 'home'));
  mkdirSync(join(dir, 'ws'));
  mkdirSync(join(dir, 'sessions'));
  return dir;
};

const openOn = async (dir, steps) => {
  const provider = scriptedProvider(steps);
  const host = createNodeHost({ root: join(dir, 'ws'), home: join(dir, 'home'), sessionDir: join(dir, 'sessions'), fetch: provider.fetch });
  return { provider, host };
};

test('a session file written by the thebird copy of gm before the extraction loads, resumes, continues and rewinds', async (t) => {
  const dir = folder(t);
  const record = JSON.parse(readFileSync(FIXTURE, 'utf8'));
  cpSync(FIXTURE, join(dir, 'sessions', `${record.id}.json`));
  const { provider, host } = await openOn(dir, [{ text: 'third answer' }]);
  const listed = await createSessionStore(host).list();
  assert.deepEqual(listed.map((entry) => [entry.id, entry.turns, entry.model]), [[record.id, 2, record.model]]);
  const session = await createGmSession({ host, settings: fakeSettings(), interactive: false, resume: record.id });
  t.after(() => session.close());
  assert.equal(session.resumed, true);
  assert.equal(session.messageCount(), record.messages.length);
  assert.equal(await session.prompt('and a third'), 'third answer');
  const sent = provider.requests[0].body.messages;
  assert.ok(sent.some((message) => message.role === 'user' && /write a\.txt/.test(JSON.stringify(message.content))));
  assert.ok(sent.some((message) => message.role === 'assistant' && JSON.stringify(message).includes('wrote a.txt')));
  assert.deepEqual((await session.rewind(1)).turns, 1);
  assert.equal(session.messageCount(), record.messages.length);
  assert.deepEqual((await session.rewind(1)).turns, 1);
  assert.equal(session.messageCount(), 4);
});

test('a refused finish saved before messages carried refusal true is still not a turn', async (t) => {
  const dir = folder(t);
  const record = JSON.parse(readFileSync(FIXTURE, 'utf8'));
  const legacy = { ...record, messages: [...record.messages.slice(0, 4), { role: 'user', content: 'Finish is refused: open row row-1 (x). Close each open row with row_done, and for each unmarked asset call tdd_clean or add it again with keep set; then answer again.' }, { role: 'assistant', text: 'closing it', toolCalls: [] }, ...record.messages.slice(4)] };
  writeFileSync(join(dir, 'sessions', `${record.id}.json`), JSON.stringify(legacy));
  const { host } = await openOn(dir, []);
  assert.equal((await createSessionStore(host).list())[0].turns, 2);
  const session = await createGmSession({ host, settings: fakeSettings(), interactive: false, resume: record.id });
  t.after(() => session.close());
  assert.equal((await session.rewind(1)).turns, 1);
  assert.equal(session.messageCount(), 6);
  assert.equal((await session.rewind(1)).turns, 1);
  assert.equal(session.messageCount(), 0);
});
