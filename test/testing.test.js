import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startProviderServer, requestView } from 'gm-lib/testing';
import { mcpServer } from 'gm-lib';

const post = (url, body) => fetch(`${url}/chat/completions`, { method: 'POST', headers: { authorization: 'Bearer k' }, body: JSON.stringify(body) });

test('gm-lib/testing serves a function script with custom usage and call ids, open to cross-origin pages', async (t) => {
  const server = await startProviderServer((body, index) => (index === 0 ? { tools: [{ id: 'call_x', name: 'write', args: { a: 1 } }], usage: { prompt_tokens: 3 } } : { text: `saw ${body.messages.length}` }));
  t.after(() => server.close());
  const preflight = await fetch(`${server.url}/chat/completions`, { method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
  const first = await (await post(server.url, { model: 'm', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], tools: [{ function: { name: 'write' } }] })).text();
  assert.match(first, /"id":"call_x"/);
  assert.match(first, /"usage":\{"prompt_tokens":3\}/);
  assert.match(await (await post(server.url, { messages: [] })).text(), /saw 0/);
  assert.deepEqual(requestView(server.requests[0]), { authorization: 'Bearer k', model: 'm', tools: ['write'], messages: [{ role: 'user', text: 'hi', toolCalls: [] }] });
});

test('mcpServer answers ping and batches, ignores notifications, and reports a throw with its detail', async () => {
  const boom = () => {
    throw Object.assign(new Error('no'), { detail: { why: 'because' } });
  };
  const server = mcpServer({ info: { name: 'x', version: '1' }, tools: { echo: { description: 'e', run: (args) => args.text }, boom: { description: 'b', run: boom } } });
  assert.deepEqual(await server.dispatch({ jsonrpc: '2.0', id: 1, method: 'ping' }), { jsonrpc: '2.0', id: 1, result: {} });
  assert.equal(await server.dispatch({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  const replies = await server.handle([
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'echo', arguments: { text: 'plain' } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'boom' } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'nope' } },
  ]);
  assert.equal(replies[0].result.content[0].text, 'plain');
  assert.equal(replies[1].result.isError, true);
  assert.deepEqual(JSON.parse(replies[1].result.content[0].text), { error: 'no', why: 'because' });
  assert.equal(replies[2].error.code, -32602);
});

test('the provider server decodes a large request body without splitting a character between chunks', async (t) => {
  const server = await startProviderServer([{ text: 'ok' }]);
  t.after(() => server.close());
  const text = '€'.repeat(100000);
  await (await post(server.url, { model: 'm', messages: [{ role: 'user', content: text }] })).text();
  assert.equal(server.requests[0].body.messages[0].content, text);
});
