import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callModel, gmSettings, resolveProvider, usageOf } from '../src/index.js';
import * as browserCore from '../src/browser/core.js';
import * as nodeEntry from '../src/node/index.js';
import { fakeSettings, scriptedProvider } from '../src/testing/fake-provider.js';

const message = [{ role: 'user', content: 'hi' }];
const call = (provider, fetch, extra = {}) => callModel({ provider, apiKey: 'k-events', system: '', messages: message, tools: [], fetch, ...extra });

test('usageOf is exported from every entry and normalises both usage shapes', () => {
  assert.equal(browserCore.usageOf, usageOf);
  assert.equal(nodeEntry.usageOf, usageOf);
  assert.deepEqual(usageOf({ prompt_tokens: 100, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 40 }, completion_tokens_details: { reasoning_tokens: 3 } }), { inputTokens: 60, outputTokens: 7, cacheReadTokens: 40, reasoningTokens: 3 });
  assert.deepEqual(usageOf({ input_tokens: 12, output_tokens: 5, cache_read_input_tokens: 2, cache_creation_input_tokens: 9 }), { inputTokens: 12, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 9 });
  assert.deepEqual(usageOf(undefined), {});
  assert.deepEqual(usageOf({}), {});
});

test('retry attempts 1 through settings reaches the provider and a transient 503 is returned after one call with no retry event', async () => {
  const settings = gmSettings(fakeSettings({ baseUrl: 'https://fake.invalid/v1', retry: { attempts: 1 } }));
  assert.deepEqual(settings.retry, { attempts: 1 });
  const provider = resolveProvider(settings);
  assert.deepEqual(provider.retry, { attempts: 1 });
  let calls = 0;
  const fetch = async () => {
    calls += 1;
    return new Response('busy', { status: 503 });
  };
  const events = [];
  await assert.rejects(call(provider, fetch, { onEvent: (event) => events.push(event) }), /network or provider outage: .* did not answer after 1 attempt \(.*HTTP 503/);
  assert.equal(calls, 1);
  assert.deepEqual(events.map((event) => event.type), ['transport.start', 'transport.response']);
});

test('retry attempts 1 returns a 429 and a thrown fetch at once, and attempts 2 retries once', async () => {
  const provider = resolveProvider(fakeSettings({ baseUrl: 'https://fake.invalid/v1', retry: { attempts: 1 } }));
  let calls = 0;
  await assert.rejects(call(provider, async () => {
    calls += 1;
    return new Response('slow', { status: 429 });
  }), /answered HTTP 429/);
  assert.equal(calls, 1);
  calls = 0;
  const events = [];
  await assert.rejects(call(provider, async () => {
    calls += 1;
    throw new TypeError('Failed to fetch');
  }, { onEvent: (event) => events.push(event) }), /did not answer after 1 attempt \(Failed to fetch\)/);
  assert.equal(calls, 1);
  assert.equal(events.filter((event) => event.type === 'transport.retry').length, 0);
  assert.equal(events.filter((event) => event.type === 'transport.error').length, 1);
  const twice = resolveProvider(fakeSettings({ baseUrl: 'https://fake.invalid/v1', retry: { attempts: 2, baseMs: 1 } }));
  const chat = scriptedProvider([{ text: 'ok' }]);
  calls = 0;
  const result = await call(twice, async (url, init) => {
    calls += 1;
    return calls === 1 ? new Response('busy', { status: 503 }) : chat.fetch(url, init);
  });
  assert.equal(result.text, 'ok');
  assert.equal(calls, 2);
});

test('onEvent receives the retry events with the fields a host bridges to its own log', async () => {
  const provider = resolveProvider(fakeSettings({ baseUrl: 'https://fake.invalid/v1', retry: { attempts: 3, baseMs: 5, maxMs: 50 } }));
  const chat = scriptedProvider([{ text: 'late' }]);
  let calls = 0;
  const fetch = async (url, init) => {
    calls += 1;
    if (calls === 1) throw new TypeError('Failed to fetch');
    if (calls === 2) return new Response('busy', { status: 503 });
    return chat.fetch(url, init);
  };
  const events = [];
  const result = await call(provider, fetch, { onEvent: (event) => events.push(event) });
  assert.equal(result.text, 'late');
  const retries = events.filter((event) => event.type === 'transport.retry');
  assert.equal(retries.length, 2);
  assert.deepEqual(retries.map(({ attempt, nextAttempt, waitMs }) => ({ attempt, nextAttempt, waitMs })), [{ attempt: 1, nextAttempt: 2, waitMs: 5 }, { attempt: 2, nextAttempt: 3, waitMs: 10 }]);
  assert.match(retries[0].error, /Failed to fetch/);
  assert.match(retries[1].error, /HTTP 503/);
  for (const event of retries) {
    assert.equal(typeof event.elapsedMs, 'number');
    assert.equal(typeof event.timestamp, 'number');
  }
  assert.deepEqual(events.map((event) => event.type), ['transport.start', 'transport.error', 'transport.retry', 'transport.start', 'transport.response', 'transport.retry', 'transport.start', 'transport.response']);
});

test('a host that owns retry passes priorAttempts and the outage error counts every attempt it made', async () => {
  const provider = resolveProvider(fakeSettings({ baseUrl: 'https://fake.invalid/v1', retry: { attempts: 1, priorAttempts: 10 } }));
  let calls = 0;
  await assert.rejects(call(provider, async () => {
    calls += 1;
    return new Response('busy', { status: 503 });
  }), /did not answer after 11 attempts \(.*HTTP 503/);
  assert.equal(calls, 1);
  await assert.rejects(call(provider, async () => {
    throw new TypeError('Failed to fetch');
  }), /did not answer after 11 attempts \(Failed to fetch\)/);
});

test('the outage error names the host once when the provider is named after it', async () => {
  const fail = async () => { throw new TypeError('Failed to fetch'); };
  const unnamed = resolveProvider(fakeSettings({ baseUrl: 'https://fake.invalid/v1', providerName: '', retry: { attempts: 1 } }));
  await assert.rejects(call(unnamed, fail), /network or provider outage: fake\.invalid did not answer after 1 attempt \(/);
  const named = resolveProvider(fakeSettings({ baseUrl: 'https://fake.invalid/v1', providerName: 'deepseek', retry: { attempts: 1 } }));
  await assert.rejects(call(named, fail), /network or provider outage: deepseek at fake\.invalid did not answer after 1 attempt \(/);
});
