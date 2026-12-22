import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callModel, createGmEngine, defineTool, resolveProvider } from '../src/index.js';
import { fakeSettings, scriptedProvider } from '../src/testing/fake-provider.js';

const echo = defineTool('echo', 'echo a word', { word: { type: 'string' } }, ['word'], async ({ word }) => `echo:${word}`, { idempotent: true });
const message = [{ role: 'user', content: 'hi' }];

test('a provider over plain http is accepted on this computer only, so a key never crosses a network in clear text', () => {
  const on = (baseUrl) => resolveProvider(fakeSettings({ baseUrl })).endpoint;
  for (const host of ['localhost', 'models.localhost', '127.0.0.1', '127.0.0.2', '[::1]', 'host.internal', 'host.docker.internal', 'host.containers.internal']) assert.equal(on(`http://${host}:11434/v1`), `http://${host}:11434/v1/chat/completions`);
  for (const host of ['example.com', '192.168.1.5', 'localhost.example.com', '127.0.0.1.example.com', 'notlocalhost', 'db.internal', 'xhost.internal', 'host.internal.example.com']) assert.throws(() => on(`http://${host}/v1`), /must use https, or http on this computer/);
});

test('tool arguments stream as one event per chunk, and the chunks join to the full arguments', async () => {
  const provider = scriptedProvider([{ tools: [{ name: 'echo', args: { word: 'hi' } }] }, { text: 'done' }]);
  const engine = createGmEngine({ model: 'fake/model', provider: { name: 'fake', baseUrl: 'https://fake.invalid/v1' }, apiKey: 'k', tools: [echo], fetch: provider.fetch });
  const turn = engine.prompt('go');
  const deltas = [];
  for await (const event of turn) if (event.type === 'tool_args_delta') deltas.push(event);
  await turn.result;
  assert.ok(deltas.length >= 2);
  assert.deepEqual([...new Set(deltas.map((event) => event.name))], ['echo']);
  assert.equal(deltas.map((event) => event.delta).join(''), '{"word":"hi"}');
});

test('tool calls without an index stay separate by id, and a name repeated in later chunks is not doubled', async () => {
  const chunk = (delta, finish = null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  const reply = (parts) => async () => new Response(`${parts.join('')}${chunk({}, 'tool_calls')}data: [DONE]\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  const provider = resolveProvider(fakeSettings({ baseUrl: 'https://fake.invalid/v1' }));
  const call = (fetch) => callModel({ provider, apiKey: 'k-slots', system: '', messages: message, tools: [], fetch }).then((result) => result.toolCalls);
  assert.deepEqual(await call(reply([
    chunk({ tool_calls: [{ id: 'a', type: 'function', function: { name: 'echo', arguments: '{"word":' } }] }),
    chunk({ tool_calls: [{ function: { arguments: '"one"}' } }] }),
    chunk({ tool_calls: [{ id: 'b', type: 'function', function: { name: 'echo', arguments: '{"word":"two"}' } }] }),
  ])), [{ id: 'a', name: 'echo', input: { word: 'one' } }, { id: 'b', name: 'echo', input: { word: 'two' } }]);
  assert.deepEqual(await call(reply([
    chunk({ tool_calls: [{ index: 0, id: 'a', type: 'function', function: { name: 'echo', arguments: '{"word":' } }] }),
    chunk({ tool_calls: [{ index: 0, function: { name: 'echo', arguments: '"one"}' } }] }),
    chunk({ tool_calls: [{ index: 1, id: 'b', type: 'function', function: { name: 'read_', arguments: '{}' } }] }),
    chunk({ tool_calls: [{ index: 1, function: { name: 'file' } }] }),
  ])), [{ id: 'a', name: 'echo', input: { word: 'one' } }, { id: 'b', name: 'read_file', input: {} }]);
});

test('a key-limit refusal moves to the next model at once, and each request names its model', async () => {
  const provider = scriptedProvider([{ status: 403, error: 'Key limit exceeded (total limit)' }, { text: 'answer from two' }]);
  const events = [];
  const result = await callModel({ provider: resolveProvider(fakeSettings({ model: 'vendor/one', fallbacks: ['vendor/two'] })), apiKey: 'k', system: '', messages: message, tools: [], fetch: provider.fetch, onEvent: (event) => events.push(event) });
  assert.equal(result.text, 'answer from two');
  assert.deepEqual(provider.requests.map((request) => request.body.model), ['vendor/one', 'vendor/two']);
  assert.deepEqual(events.filter((event) => event.type === 'transport.fallback').map((event) => [event.from, event.to]), [['vendor/one', 'vendor/two']]);
});

test('a 429 is retried on the same model and is not treated as a refusal', async () => {
  const provider = scriptedProvider([{ status: 429, error: 'slow down' }, { text: 'after retry' }]);
  const events = [];
  const result = await callModel({ provider: resolveProvider(fakeSettings({ model: 'vendor/one', fallbacks: ['vendor/two'] })), apiKey: 'k', system: '', messages: message, tools: [], fetch: provider.fetch, onEvent: (event) => events.push(event) });
  assert.equal(result.text, 'after retry');
  assert.deepEqual(provider.requests.map((request) => request.body.model), ['vendor/one', 'vendor/one']);
  assert.equal(events.filter((event) => event.type === 'transport.fallback').length, 0);
  assert.equal(events.filter((event) => event.type === 'transport.retry').length, 1);
});

test('auto with a key that has no credit calls only free models that offer tools', async () => {
  const chat = scriptedProvider([{ text: 'free answer' }]);
  const listed = { data: [
    { id: 'vendor/paid-big', pricing: { prompt: '0.00001', completion: '0.00002' }, supported_parameters: ['tools'] },
    { id: 'vendor/free-tools:free', pricing: { prompt: '0', completion: '0' }, supported_parameters: ['tools'] },
    { id: 'vendor/free-chat:free', pricing: { prompt: '0', completion: '0' }, supported_parameters: ['messages'] },
  ] };
  const fetch = async (url, init) => {
    if (String(url).endsWith('/key')) return Response.json({ data: { is_free_tier: true, limit_remaining: 0 } });
    if (String(url).endsWith('/models')) return Response.json(listed);
    return chat.fetch(url, init);
  };
  const events = [];
  const result = await callModel({ provider: resolveProvider(fakeSettings({ model: 'auto', baseUrl: 'https://fake.invalid/v1' })), apiKey: 'k', system: '', messages: message, tools: [], fetch, onEvent: (event) => events.push(event) });
  assert.equal(result.text, 'free answer');
  assert.deepEqual(chat.requests.map((request) => request.body.model), ['vendor/free-tools:free']);
  assert.match(events.find((event) => event.type === 'model.selected').reason, /free models only/);
});

test('parallel callers on auto share one model discovery', async () => {
  const chat = scriptedProvider([{ text: 'a' }, { text: 'b' }, { text: 'c' }]);
  const hits = { key: 0, models: 0 };
  const fetch = async (url, init) => {
    if (String(url).endsWith('/key')) { hits.key += 1; return Response.json({ data: { limit_remaining: 10 } }); }
    if (String(url).endsWith('/models')) { hits.models += 1; return Response.json({ data: [{ id: 'vendor/model-a', pricing: { prompt: '1', completion: '1' }, supported_parameters: ['tools'] }] }); }
    return chat.fetch(url, init);
  };
  const provider = resolveProvider(fakeSettings({ model: 'auto', baseUrl: 'https://shared-discovery.invalid/v1' }));
  await Promise.all([1, 2, 3].map(() => callModel({ provider, apiKey: 'shared-discovery', system: '', messages: message, tools: [], fetch, onEvent() {} })));
  assert.deepEqual(hits, { key: 1, models: 1 });
});

test('the stream parser splits events on any line ending, in any chunking, and keeps a character split across chunks', async () => {
  const chunk = (delta, finish = null) => JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] });
  const bytes = new TextEncoder().encode(`: comment\r\ndata: ${chunk({ content: 'A' })}\r\n\ndata: ${chunk({ content: 'B' })}\r\rdata: ${chunk({ content: 'Ω' })}\n\ndata: ${chunk({}, 'stop')}\r\n\r\ndata: [DONE]`);
  const provider = resolveProvider(fakeSettings({ baseUrl: 'https://fake.invalid/v1' }));
  for (const size of [1, 2, 5, bytes.length]) {
    const fetch = async () => new Response(new ReadableStream({
      start(controller) {
        for (let at = 0; at < bytes.length; at += size) controller.enqueue(bytes.slice(at, at + size));
        controller.close();
      },
    }), { status: 200 });
    const result = await callModel({ provider, apiKey: 'k-lines', system: '', messages: message, tools: [], fetch });
    assert.equal(result.text, 'ABΩ', `chunks of ${size} bytes`);
  }
});

test('a cancel during auto model discovery ends the call at once, and the next call discovers again', async () => {
  const chat = scriptedProvider([{ text: 'after' }]);
  const hits = { key: 0 };
  let hang = true;
  const fetch = async (url, init) => {
    if (String(url).endsWith('/key')) {
      hits.key += 1;
      if (hang) return new Promise(() => {});
      return Response.json({ data: { limit_remaining: 10 } });
    }
    if (String(url).endsWith('/models')) return Response.json({ data: [{ id: 'vendor/model-a', pricing: { prompt: '1', completion: '1' }, supported_parameters: ['tools'] }] });
    return chat.fetch(url, init);
  };
  const provider = resolveProvider(fakeSettings({ model: 'auto', baseUrl: 'https://stuck-discovery.invalid/v1' }));
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 50);
  const started = Date.now();
  await assert.rejects(callModel({ provider, apiKey: 'stuck-discovery', system: '', messages: message, tools: [], fetch, signal: controller.signal }), { name: 'AbortError' });
  assert.ok(Date.now() - started < 2000);
  hang = false;
  const result = await callModel({ provider, apiKey: 'stuck-discovery', system: '', messages: message, tools: [], fetch });
  assert.equal(result.text, 'after');
  assert.equal(hits.key, 2);
});

test('a cancel in the middle of a streamed reply rejects with an AbortError, as a cancel before the response does', async () => {
  const fetch = async (url, init) => new Response(new ReadableStream({
    start(stream) {
      stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'once upon' }, finish_reason: null }] })}\n\n`));
      init.signal.addEventListener('abort', () => stream.error(init.signal.reason), { once: true });
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  const provider = resolveProvider(fakeSettings({ baseUrl: 'https://fake.invalid/v1' }));
  const controller = new AbortController();
  const deltas = [];
  const call = callModel({ provider, apiKey: 'k-mid-abort', system: '', messages: message, tools: [], fetch, signal: controller.signal, onDelta: (delta) => {
    deltas.push(delta);
    controller.abort();
  } });
  await assert.rejects(call, { name: 'AbortError' });
  assert.deepEqual(deltas, [{ type: 'text_delta', delta: 'once upon' }]);
});

test('a 200 whose body is not an event stream fails at once and quotes the body, instead of retrying as a cut stream', async () => {
  let requests = 0;
  const fetch = async () => {
    requests += 1;
    return new Response(JSON.stringify({ error: { message: 'this model does not support streaming' } }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const provider = resolveProvider(fakeSettings({ baseUrl: 'https://fake.invalid/v1', retry: { baseMs: 1 } }));
  await assert.rejects(callModel({ provider, apiKey: 'k-json', system: '', messages: message, tools: [], fetch }), /fake answered HTTP 200 with a body that is not an event stream \(content-type application\/json\): this model does not support streaming/);
  assert.equal(requests, 1);
});

test('a chat request carries max_tokens: 16384 by default, settings.maxTokens or GM_MAX_TOKENS, and a model\'s own limit first', async () => {
  const { requestBody, DEFAULT_MAX_TOKENS } = await import('../src/index.js');
  const { loadNodeSettings } = await import('../src/node/settings.js');
  const bodyOf = (settings) => requestBody({ provider: resolveProvider(fakeSettings(settings)), system: '', messages: message, tools: [], effort: 'default' });
  assert.equal(DEFAULT_MAX_TOKENS, 16384);
  assert.equal(bodyOf({}).max_tokens, 16384);
  assert.equal(bodyOf({ protocol: 'anthropic-messages' }).max_tokens, 16384);
  assert.equal(bodyOf({ maxTokens: 4000 }).max_tokens, 4000);
  assert.equal(bodyOf({ maxTokens: 4000, protocol: 'anthropic-messages' }).max_tokens, 4000);
  assert.equal(bodyOf({ maxTokens: 4000, models: { 'fake/model': { maxOutputTokens: 900 } } }).max_tokens, 900);
  const fromEnv = loadNodeSettings({ env: { GM_BASE_URL: 'https://fake.invalid/v1', GM_MODEL: 'fake/model', GM_MAX_TOKENS: '2048' } });
  assert.equal(requestBody({ provider: resolveProvider(fromEnv), system: '', messages: message, tools: [], effort: 'default' }).max_tokens, 2048);
  assert.throws(() => resolveProvider(fakeSettings({ maxTokens: 'lots' })), /GM_MAX_TOKENS\) must be a whole number of tokens above 0; got "lots"/);
  assert.throws(() => resolveProvider(fakeSettings({ maxTokens: 0 })), /must be a whole number/);
  const engine = createGmEngine({ model: 'fake/model', provider: { name: 'fake', baseUrl: 'https://fake.invalid/v1', maxTokens: 777 }, apiKey: 'k', tools: [], fetch: scriptedProvider([{ text: 'ok' }]).fetch });
  const spy = scriptedProvider([{ text: 'ok' }]);
  const spied = createGmEngine({ model: 'fake/model', provider: { name: 'fake', baseUrl: 'https://fake.invalid/v1', maxTokens: 777 }, apiKey: 'k', tools: [], fetch: spy.fetch });
  await spied.prompt('go').result;
  assert.equal(spy.requests[0].body.max_tokens, 777);
  engine.close?.();
});

test('a 400 that names max_tokens says how to lower it', async () => {
  const provider = scriptedProvider([{ status: 400, error: '{"error":{"message":"max_tokens must be at most 8192"}}' }]);
  await assert.rejects(callModel({ provider: resolveProvider(fakeSettings()), apiKey: 'test-secret', system: '', messages: message, tools: [], fetch: provider.fetch, retry: { attempts: 1 } }), /max_tokens 16384: set GM_MAX_TOKENS/);
});

test('a reply cut at max_tokens is continued, and a tool call cut mid-arguments is named as cut', async () => {
  const provider = scriptedProvider([
    { text: 'half an ans', finish: 'length' },
    { tools: [{ name: 'echo', rawArgs: '{"word":"unfinis' }], finish: 'length' },
    { text: 'whole answer' },
  ]);
  const engine = createGmEngine({ model: 'fake/model', provider: { name: 'fake', baseUrl: 'https://fake.invalid/v1', maxTokens: 50 }, apiKey: 'k', tools: [echo], fetch: provider.fetch });
  const turn = engine.prompt('go');
  const ends = [];
  for await (const event of turn) if (event.type === 'tool_end') ends.push(event.content);
  await turn.result;
  assert.equal(provider.requests.length, 3);
  const second = provider.requests[1].body.messages.at(-1);
  assert.match(second.content, /^Your last reply was cut off: the reply reached the output limit of 50 tokens \(max_tokens/);
  assert.match(ends[0], /^echo arguments were cut off: the reply reached the output limit of 50 tokens/);
});

test('arguments that are not a JSON object are refused with the parse error and the text sent, and replayed as {}', async () => {
  const provider = scriptedProvider([
    { tools: [{ name: 'echo', rawArgs: '{"word": "hi" ,,, }' }, { name: 'echo', rawArgs: '["hi"]', id: 'call_array' }] },
    { text: 'done' },
  ]);
  const engine = createGmEngine({ model: 'fake/model', provider: { name: 'fake', baseUrl: 'https://fake.invalid/v1' }, apiKey: 'k', tools: [echo], fetch: provider.fetch });
  await engine.prompt('go').result;
  const second = provider.requests[1].body.messages;
  const [broken, array] = second.filter((entry) => entry.role === 'tool').map((entry) => entry.content);
  assert.match(broken, /^echo arguments are not valid JSON \(.*JSON.*\), so the call did not run\. You sent: \{"word": "hi" ,,, \}\. Send the call again with its arguments as one JSON object; the conversation shows this call's arguments as \{\}\.$/);
  assert.match(array, /^echo arguments are not valid JSON \(they are a JSON array, not an object\)/);
  const replayed = second.find((entry) => entry.role === 'assistant').tool_calls.map((call) => call.function.arguments);
  assert.deepEqual(replayed, ['{}', '{}']);
  assert.doesNotMatch(JSON.stringify(second), /__invalid|__error/);
});
