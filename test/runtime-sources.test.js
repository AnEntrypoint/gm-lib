import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGmSession } from '../src/index.js';
import { createNodeHost } from '../src/node/index.js';
import { fakeSettings, scriptedProvider, toolMessages } from '../src/testing/fake-provider.js';

test('a source registered after the session starts reaches the next turn, the events verbs, and fires', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-runtime-sources-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  mkdirSync(join(dir, 'h'));
  mkdirSync(join(dir, 'w'));
  const provider = scriptedProvider([
    { text: 'first' },
    { tools: [{ name: 'run_code', args: { body: "return await events_on({ source: 'panel-open', filter: { panel: 'notes' }, action: { type: 'notify', message: 'notes opened' } });" } }] },
    { text: 'subscribed' },
    { tools: [{ name: 'run_code', args: { body: 'return await events_sources();' } }] },
    { text: 'listed' },
  ]);
  const notes = [];
  const host = createNodeHost({ root: join(dir, 'w'), home: join(dir, 'h'), fetch: provider.fetch });
  const session = await createGmSession({ host, settings: fakeSettings(), interactive: false, onEvent: (event) => event.type === 'notification' && notes.push(event.text) });
  t.after(() => session.close());
  await session.prompt('before the panel exists');
  assert.ok(!provider.requests[0].body.messages[0].content.includes('- panel-open:'));
  session.addEventSource({ name: 'panel-open', description: 'A panel was opened.', fields: { panel: { type: 'string', description: 'panel name' } }, example: 'events_on({ source: "panel-open", filter: { panel: "notes" }, action: { type: "notify", message: "notes" } })' });
  assert.equal(await session.prompt('subscribe to the panel'), 'subscribed');
  assert.match(provider.requests[1].body.messages[0].content, /- panel-open: A panel was opened\./);
  assert.deepEqual(await session.events.emit('panel-open', { panel: 'notes' }), (await session.events.list()).map((sub) => sub.id));
  assert.deepEqual(notes, ['notes opened']);
  assert.equal(await session.prompt('list the sources'), 'listed');
  const listed = JSON.parse(JSON.parse(toolMessages(provider.requests[4].body)[1].content));
  assert.ok(listed.some((source) => source.name === 'panel-open'));
});
