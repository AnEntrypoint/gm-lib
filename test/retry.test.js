import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callModel, resolveProvider } from '../src/index.js';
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
