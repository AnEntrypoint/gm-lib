import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callModel, gmSettings, resolveProvider } from '../src/index.js';
import { fakeSettings, scriptedProvider } from '../src/testing/fake-provider.js';

const message = [{ role: 'user', content: 'hi' }];
const quick = { attempts: 4, baseMs: 10, maxMs: 1000 };
const provider = (retry = quick) => resolveProvider(fakeSettings({ baseUrl: 'https://fake.invalid/v1', retry }));

test('a transient fetch failure is retried with exponential backoff and then succeeds', async () => {
  const chat = scriptedProvider([{ text: 'recovered' }]);
  let calls = 0;
  const fetch = async (url, init) => {
    calls += 1;
    if (calls <= 2) throw new TypeError('Failed to fetch');
    return chat.fetch(url, init);
  };
  const events = [];
  const result = await callModel({ provider: provider(), apiKey: 'k-retry-ok', system: '', messages: message, tools: [], fetch, onEvent: (event) => events.push(event) });
  assert.equal(result.text, 'recovered');
  assert.equal(calls, 3);
  assert.deepEqual(events.filter((event) => event.type === 'transport.retry').map((event) => event.waitMs), [10, 20]);
});

test('when every attempt fails the error names a network or provider outage, after the configured attempts', async () => {
  let calls = 0;
  const fetch = async () => {
    calls += 1;
    throw new TypeError('Failed to fetch');
  };
  const events = [];
  await assert.rejects(callModel({ provider: provider(), apiKey: 'k-retry-down', system: '', messages: message, tools: [], fetch, onEvent: (event) => events.push(event) }), (error) => {
    assert.match(error.message, /network or provider outage: .* did not answer after 4 attempts \(Failed to fetch\)/);
    return true;
  });
  assert.equal(calls, 4);
  assert.deepEqual(events.filter((event) => event.type === 'transport.retry').map((event) => event.waitMs), [10, 20, 40]);
});

test('a 503 that persists is an outage, and a 429 that persists is reported as rate limiting', async () => {
  const fetch503 = async () => new Response('busy', { status: 503 });
  await assert.rejects(callModel({ provider: provider({ attempts: 2, baseMs: 5, maxMs: 50 }), apiKey: 'k-503', system: '', messages: message, tools: [], fetch: fetch503 }), /network or provider outage: .* answered HTTP 503/);
  const fetch429 = async () => new Response('slow down', { status: 429 });
  await assert.rejects(callModel({ provider: provider({ attempts: 2, baseMs: 5, maxMs: 50 }), apiKey: 'k-429', system: '', messages: message, tools: [], fetch: fetch429 }), (error) => {
    assert.match(error.message, /answered HTTP 429/);
    assert.doesNotMatch(error.message, /outage/);
    return true;
  });
});

test('Retry-After is read as seconds or an HTTP date and never waits longer than maxMs', async () => {
  const firstWait = async (header) => {
    const controller = new AbortController();
    let wait = null;
    const fetch = async () => new Response('slow', { status: 429, headers: { 'retry-after': header } });
    await callModel({ provider: provider(), apiKey: 'k-retry-after', system: '', messages: message, tools: [], fetch, signal: controller.signal, onEvent: (event) => {
      if (event.type === 'transport.retry' && wait === null) {
        wait = event.waitMs;
        controller.abort();
      }
    } }).catch(() => {});
    return wait;
  };
  assert.equal(await firstWait('86400'), quick.maxMs);
  assert.equal(await firstWait('0'), 0);
  const dated = await firstWait(new Date(Date.now() + 3000).toUTCString());
  assert.ok(dated > 10 && dated <= quick.maxMs, `waited ${dated} ms`);
  assert.equal(await firstWait('soon'), quick.baseMs);
});

test('a stream that ends with finish_reason tool_calls but carries no call is retried, then reported', async () => {
  const empty = () => new Response(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'I will begin', tool_calls: [] }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  const chat = scriptedProvider([{ tools: [{ name: 'list_projects', args: {} }] }]);
  let calls = 0;
  const events = [];
  const recovering = async (url, init) => {
    calls += 1;
    return calls === 1 ? empty() : chat.fetch(url, init);
  };
  const result = await callModel({ provider: provider(), apiKey: 'k-empty-calls', system: '', messages: message, tools: [], fetch: recovering, onEvent: (event) => events.push(event) });
  assert.equal(result.toolCalls.length, 1);
  assert.equal(calls, 2);
  assert.match(events.find((event) => event.type === 'transport.retry').error, /finish_reason "tool_calls" but sent no tool call/);
  calls = 0;
  await assert.rejects(callModel({ provider: provider(), apiKey: 'k-empty-calls', system: '', messages: message, tools: [], fetch: async () => { calls += 1; return empty(); } }), /ended the turn with finish_reason "tool_calls" but sent no tool call/);
  assert.equal(calls, 4);
});

test('a 404 and a 401 say what to check, without a retry', async () => {
  for (const [status, hint] of [[404, /model was not found: check the model id \(.+\) and the base URL/], [401, /key was not accepted: check the API key for fake\.invalid/]]) {
    let calls = 0;
    const fetch = async () => { calls += 1; return new Response('nope', { status }); };
    await assert.rejects(callModel({ provider: provider(), apiKey: `k-${status}`, system: '', messages: message, tools: [], fetch }), (error) => {
      assert.match(error.message, new RegExp(`answered HTTP ${status}: nope`));
      assert.match(error.message, hint);
      return true;
    });
    assert.equal(calls, 1);
  }
});

test('a provider without a name is called by its host in errors', async () => {
  const unnamed = resolveProvider(gmSettings({ apiKey: 'k', model: 'm', baseUrl: 'https://api.example.test/v1' }));
  assert.equal(unnamed.name, 'api.example.test');
});

test('a stream that is cut before any finish_reason or [DONE] fails instead of passing a partial reply off as complete', async () => {
  const chunk = (content) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\n`;
  const cut = (body) => async () => new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  await assert.rejects(callModel({ provider: provider(), apiKey: 'k-cut', system: '', messages: message, tools: [], fetch: cut(chunk('partial answer')) }), /closed the stream before the reply finished/);
  let calls = 0;
  const chat = scriptedProvider([{ text: 'whole answer' }]);
  const flaky = async (url, init) => {
    calls += 1;
    return calls === 1 ? cut('')() : chat.fetch(url, init);
  };
  const result = await callModel({ provider: provider(), apiKey: 'k-cut-empty', system: '', messages: message, tools: [], fetch: flaky });
  assert.equal(result.text, 'whole answer');
  assert.equal(calls, 2);
});

test('a stream that breaks with a read error is retried before any output, and moves to the fallback after some', async () => {
  const encoder = new TextEncoder();
  const broken = (prefix) => {
    let pending = prefix;
    return new Response(new ReadableStream({
      pull(controller) {
        if (pending) controller.enqueue(encoder.encode(pending));
        else controller.error(new TypeError('terminated'));
        pending = '';
      },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  let calls = 0;
  const chat = scriptedProvider(() => ({ text: 'whole answer' }));
  const events = [];
  const early = async (url, init) => {
    calls += 1;
    return calls === 1 ? broken('') : chat.fetch(url, init);
  };
  const result = await callModel({ provider: provider(), apiKey: 'k-broken-early', system: '', messages: message, tools: [], fetch: early, onEvent: (event) => events.push(event) });
  assert.equal(result.text, 'whole answer');
  assert.equal(calls, 2);
  assert.match(events.find((event) => event.type === 'transport.retry').error, /broke the stream before the reply finished \(terminated\)/);
  const partial = `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'half' }, finish_reason: null }] })}\n\n`;
  const models = [];
  const late = async (url, init) => {
    const model = JSON.parse(init.body).model;
    models.push(model);
    return model === 'vendor/one' ? broken(partial) : chat.fetch(url, init);
  };
  const fallback = await callModel({ provider: resolveProvider(fakeSettings({ baseUrl: 'https://fake.invalid/v1', retry: quick, model: 'vendor/one', fallbacks: ['vendor/two'] })), apiKey: 'k-broken-late', system: '', messages: message, tools: [], fetch: late });
  assert.equal(fallback.text, 'whole answer');
  assert.deepEqual(models, ['vendor/one', 'vendor/two']);
  await assert.rejects(callModel({ provider: provider(), apiKey: 'k-broken-late', system: '', messages: message, tools: [], fetch: async () => broken(partial) }), /broke the stream before the reply finished \(terminated\)/);
});

test('a tool with no parameters is offered to chat providers with one required reason, and the reason is removed before the call reaches the tool', async () => {
  const bare = { name: 'list_projects', description: 'list', inputSchema: { type: 'object', properties: {} } };
  const sent = [];
  const sse = (args) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'list_projects', arguments: args } }] }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`;
  const fetch = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(sse('{"reason":"to see the projects"}'), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const result = await callModel({ provider: provider(), apiKey: 'k-bare', system: '', messages: message, tools: [bare], fetch });
  assert.deepEqual(sent[0].tools[0].function.parameters.required, ['reason']);
  assert.deepEqual(result.toolCalls[0].input, {});
  await callModel({ provider: provider(), apiKey: 'k-bare', system: '', messages: [...message, { role: 'assistant', text: '', toolCalls: [{ id: 'c1', name: 'list_projects', input: {} }] }, { role: 'tool', id: 'c1', content: 'ok' }], tools: [bare], fetch });
  assert.equal(sent[1].messages.find((entry) => entry.tool_calls).tool_calls[0].function.arguments, '{"reason":"requested"}');
});

test('an HTTP error whose body is JSON reports the provider message, not the raw body', async () => {
  const body = (text) => async () => new Response(text, { status: 400, headers: { 'content-type': 'application/json' } });
  await assert.rejects(callModel({ provider: provider(), apiKey: 'k-json', system: '', messages: message, tools: [], fetch: body('{"error":{"message":"context length exceeded","type":"invalid_request_error"}}') }), (error) => {
    assert.match(error.message, /answered HTTP 400: context length exceeded$/);
    return true;
  });
  await assert.rejects(callModel({ provider: provider(), apiKey: 'k-json', system: '', messages: message, tools: [], fetch: body('plain text failure') }), /answered HTTP 400: plain text failure/);
});

test('a gateway 400 that the model wrote a tool call which is not valid JSON is retried, and a long body still reports its message', async () => {
  const chat = scriptedProvider([{ text: 'recovered' }]);
  const long = `Unexpected token 'L', ..."reason": List avail"... is not valid JSON ${'x'.repeat(600)}`;
  let calls = 0;
  const fetch = async (url, init) => {
    calls += 1;
    if (calls === 1) return new Response(JSON.stringify({ error: { type: 'unexpected', message: long } }), { status: 400, headers: { 'content-type': 'application/json' } });
    return chat.fetch(url, init);
  };
  const result = await callModel({ provider: provider(), apiKey: 'k-malformed', system: '', messages: message, tools: [], fetch });
  assert.equal(result.text, 'recovered');
  assert.equal(calls, 2);
  const always = async () => new Response(JSON.stringify({ error: { type: 'unexpected', message: long } }), { status: 400, headers: { 'content-type': 'application/json' } });
  await assert.rejects(callModel({ provider: provider(), apiKey: 'k-malformed', system: '', messages: message, tools: [], fetch: always }), (error) => {
    assert.match(error.message, /answered HTTP 400: Unexpected token 'L'/);
    assert.ok(!error.message.includes('{"error"'));
    return true;
  });
});

test('a tool that accepts arguments it does not name keeps them', async () => {
  const sse = (args) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'free', arguments: args } }] }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`;
  for (const inputSchema of [{ type: 'object' }, { type: 'object', properties: {}, additionalProperties: true }, { type: 'object', additionalProperties: { type: 'string' } }, { type: 'object', properties: {}, patternProperties: { '^x-': {} } }]) {
    const sent = [];
    const fetch = async (url, init) => {
      sent.push(JSON.parse(init.body));
      return new Response(sse('{"file_path":"a.txt"}'), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
    const result = await callModel({ provider: provider(), apiKey: 'k-free', system: '', messages: message, tools: [{ name: 'free', description: 'free', inputSchema }], fetch });
    assert.deepEqual(result.toolCalls[0].input, { file_path: 'a.txt' }, JSON.stringify(inputSchema));
    assert.deepEqual(sent[0].tools[0].function.parameters, inputSchema, JSON.stringify(inputSchema));
  }
});
