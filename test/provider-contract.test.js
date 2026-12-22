import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callModel, defineTool, requestBody, resolveProvider } from '../src/index.js';
import { fakeSettings, scriptedProvider } from '../src/testing/fake-provider.js';

const message = [{ role: 'user', content: 'hi' }];
const sse = (lines) => new Response(lines.map((line) => `data: ${line}\n\n`).join('') + 'data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
const echo = defineTool('echo', 'echo a word', { word: { type: 'string' } }, ['word'], async ({ word }) => word, { idempotent: true });

test('tool-call argument deltas carry the call id and arrive one piece at a time', async () => {
  const provider = scriptedProvider([{ tools: [{ name: 'echo', args: { word: 'hi' } }] }]);
  const deltas = [];
  await callModel({ provider: resolveProvider(fakeSettings({ baseUrl: 'https://fake.invalid/v1' })), apiKey: 'k-delta', system: '', messages: message, tools: [echo], fetch: provider.fetch, onDelta: (event) => event.type === 'tool_args_delta' && deltas.push(event) });
  assert.ok(deltas.length >= 2);
  assert.deepEqual([...new Set(deltas.map((event) => event.id))], ['call_0_0']);
  assert.equal(deltas.map((event) => event.delta).join(''), '{"word":"hi"}');
});

test('usage counts input without the cached part and reports the cached part separately', async () => {
  const fetch = async () => sse([
    JSON.stringify({ choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] }),
    JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 40 } } }),
  ]);
  const result = await callModel({ provider: resolveProvider(fakeSettings({ baseUrl: 'https://fake.invalid/v1' })), apiKey: 'k-usage', system: '', messages: message, tools: [], fetch });
  assert.deepEqual(result.usage, { inputTokens: 60, outputTokens: 5, cacheReadTokens: 40 });
});

test('anthropic usage keeps the input count from message_start when message_delta reports only output', async () => {
  const fetch = async () => sse([
    JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 10 } } }),
    JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text' } }),
    JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hi' } }),
    JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } }),
  ]);
  const result = await callModel({ provider: resolveProvider(fakeSettings({ baseUrl: 'https://fake.invalid/v1', protocol: 'anthropic-messages' })), apiKey: 'k-anthropic', system: '', messages: message, tools: [], fetch });
  assert.equal(result.usage.inputTokens, 10);
  assert.equal(result.usage.outputTokens, 5);
});

test('reasoning comes back on the reply and is sent on the next request as reasoning_content', async () => {
  const fetch = async () => sse([
    JSON.stringify({ choices: [{ index: 0, delta: { reasoning_content: 'think first' } }] }),
    JSON.stringify({ choices: [{ index: 0, delta: { content: 'answer' }, finish_reason: 'stop' }] }),
  ]);
  const provider = resolveProvider(fakeSettings({ baseUrl: 'https://fake.invalid/v1' }));
  const first = await callModel({ provider, apiKey: 'k-reason', system: '', messages: message, tools: [], fetch });
  assert.equal(first.reasoning, 'think first');
  const body = requestBody({ provider, system: '', messages: [...message, { role: 'assistant', text: first.text, toolCalls: [], reasoning: first.reasoning }, { role: 'user', content: 'again' }], tools: [], effort: 'default' });
  assert.equal(body.messages[1].reasoning_content, 'think first');
});

test('a tool result may carry an image block, sent as an image part on each protocol', () => {
  const blocks = [{ type: 'text', text: 'picture' }, { type: 'image', mediaType: 'image/png', data: 'AAAA' }];
  const messages = [...message, { role: 'assistant', text: '', toolCalls: [{ id: 'call_1', name: 'echo', input: {} }] }, { role: 'tool', id: 'call_1', name: 'echo', content: blocks }];
  const chat = requestBody({ provider: resolveProvider(fakeSettings({ baseUrl: 'https://fake.invalid/v1' })), system: '', messages, tools: [], effort: 'default' });
  assert.equal(chat.messages.at(-2).content, 'picture');
  assert.deepEqual(chat.messages.at(-1).content.at(-1), { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } });
  const anthropic = requestBody({ provider: resolveProvider(fakeSettings({ baseUrl: 'https://fake.invalid/v1', protocol: 'anthropic-messages' })), system: '', messages, tools: [], effort: 'default' });
  assert.deepEqual(anthropic.messages.at(-1).content[0].content, [{ type: 'text', text: 'picture' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }]);
});

test('auto without a /key answer still ranks the models the endpoint lists', async () => {
  const chat = scriptedProvider([{ text: 'ranked answer' }]);
  const fetch = async (url, init) => {
    if (String(url).endsWith('/key')) return new Response('', { status: 404 });
    if (String(url).endsWith('/models')) return Response.json({ data: [{ id: 'vendor/strong', pricing: { prompt: '0.1', completion: '0.1' }, supported_parameters: ['tools'] }] });
    return chat.fetch(url, init);
  };
  const result = await callModel({ provider: resolveProvider(fakeSettings({ model: 'auto', baseUrl: 'https://fake.invalid/v1' })), apiKey: 'k-nokey', system: '', messages: message, tools: [], fetch });
  assert.equal(result.text, 'ranked answer');
  assert.deepEqual(chat.requests.map((request) => request.body.model), ['vendor/strong']);
});

test('auto falls back to the configured models when the endpoint lists no models', async () => {
  const chat = scriptedProvider([{ text: 'fallback answer' }]);
  const fetch = async (url, init) => (String(url).endsWith('/key') || String(url).endsWith('/models') ? new Response('', { status: 404 }) : chat.fetch(url, init));
  const result = await callModel({ provider: resolveProvider(fakeSettings({ model: 'auto', baseUrl: 'https://fake.invalid/v1', fallbacks: ['vendor/two'] })), apiKey: 'k-nolist', system: '', messages: message, tools: [], fetch });
  assert.equal(result.text, 'fallback answer');
  assert.deepEqual(chat.requests.map((request) => request.body.model), ['vendor/two']);
});
