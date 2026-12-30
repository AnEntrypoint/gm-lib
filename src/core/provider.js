import { rankModels } from './run-events.js';
export const EFFORTS = ['default', 'low', 'medium', 'high', 'xhigh'];

const PROTOCOLS = { 'openai-chat-completions': '/chat/completions', 'anthropic-messages': '/messages' };
export const DEFAULT_MAX_TOKENS = 16384;
export const maxTokensOf = (provider) => provider.models?.[provider.model]?.maxOutputTokens ?? provider.maxTokens ?? DEFAULT_MAX_TOKENS;
const DEFAULT_RETRY = Object.freeze({ attempts: 5, baseMs: 500, maxMs: 16000, priorAttempts: 0 });
const retryOf = (provider) => ({ ...DEFAULT_RETRY, ...(provider.retry ?? {}) });
const backoffMs = (retry, attempt) => Math.min(retry.maxMs, retry.baseMs * 2 ** (attempt - 1));
const providerPlace = (provider) => {
  const host = new URL(provider.endpoint).host;
  return provider.name === host ? host : `${provider.name} at ${host}`;
};

const outageError = (provider, attempts, cause) => new Error(`network or provider outage: ${providerPlace(provider)} did not answer after ${attempts} ${attempts === 1 ? 'attempt' : 'attempts'} (${cause.message}); check the network and the provider's status before the key or the model`);

const statusHint = (status, provider, detail = '') => {
  if (status === 400 && /max_tokens|max_completion_tokens|max_output_tokens|output tokens/i.test(detail)) return `; the request asked for max_tokens ${maxTokensOf(provider)}: set GM_MAX_TOKENS (settings.maxTokens) to the model's output limit`;
  if (status === 401 || status === 403) return `; the key was not accepted: check the API key for ${new URL(provider.endpoint).host}`;
  if (status === 404) return `; the endpoint or model was not found: check the model id (${provider.model}) and the base URL`;
  return '';
};

const keyRefused = (status, detail) => status === 402 || (status === 403 && /limit|credit|quota|billing/i.test(detail));

const isRetryableStatus = (status) => status === 429 || (status >= 500 && status <= 599 && status !== 501 && status !== 505);

const retryDelayMs = (response, attempt, retry) => {
  const raw = response.headers.get('retry-after')?.trim() ?? '';
  const asked = /^\d+$/.test(raw) ? Number(raw) * 1000 : raw ? Date.parse(raw) - Date.now() : Number.NaN;
  return Number.isFinite(asked) ? Math.min(Math.max(0, asked), retry.maxMs) : backoffMs(retry, attempt);
};

export const gmSettings = (value = {}) => {
  const source = value && typeof value === 'object' ? value : {};
  const text = (field) => (typeof source[field] === 'string' ? source[field] : '');
  const provider = source.provider && typeof source.provider === 'object' ? source.provider : null;
  return {
    apiKey: text('apiKey'),
    model: text('model'),
    provider,
    providerName: provider ? provider.name : text('provider') || text('providerName'),
    baseUrl: provider ? provider.baseUrl ?? '' : text('baseUrl'),
    protocol: provider?.protocol ?? (text('protocol') || 'openai-chat-completions'),
    models: provider?.models ?? source.models ?? {},
    effort: text('effort') || (source.thinking && source.thinking !== 'off' ? String(source.thinking) : 'default'),
    sessionDir: source.sessionDir,
    ...(source.maxTokens !== undefined && source.maxTokens !== null && source.maxTokens !== '' ? { maxTokens: source.maxTokens } : {}),
    ...(source.retry && typeof source.retry === 'object' ? { retry: source.retry } : {}),
    fallbacks: Array.isArray(source.fallbacks) ? source.fallbacks : text('fallbackModels').split(',').map((item) => item.trim()).filter(Boolean),
  };
};

const THIS_COMPUTER = /^(?:(?:.+\.)?localhost|127(?:\.\d{1,3}){3}|\[::1\]|host\.(?:docker\.|containers\.)?internal)$/;

export const resolveProvider = (settings = gmSettings()) => {
  const missing = [['Base URL', settings.baseUrl], ['model', settings.model]].filter(([, value]) => !value).map(([label]) => label);
  if (missing.length) throw new Error(`gm is not configured: set the ${missing.join(' and ')} of your provider, and an API key if it needs one`);
  const { protocol } = settings;
  if (!PROTOCOLS[protocol]) throw new Error(`gm: unknown provider protocol "${protocol}"; use openai-chat-completions or anthropic-messages`);
  const base = settings.baseUrl.replace(/\/+$/, '').replace(/\/(chat\/completions|messages)$/, '');
  let url;
  try {
    url = new URL(base);
  } catch {
    throw new Error('gm: the provider baseUrl must be an absolute URL');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && THIS_COMPUTER.test(url.hostname))) throw new Error('gm: the provider baseUrl must use https, or http on this computer (localhost, host.internal)');
  let maxTokens;
  if (settings.maxTokens !== undefined) {
    maxTokens = typeof settings.maxTokens === 'string' && /^\d+$/.test(settings.maxTokens.trim()) ? Number(settings.maxTokens.trim()) : settings.maxTokens;
    if (!Number.isSafeInteger(maxTokens) || maxTokens < 1) throw new Error(`gm: maxTokens (GM_MAX_TOKENS) must be a whole number of tokens above 0; got ${JSON.stringify(settings.maxTokens)}`);
  }
  return { name: settings.providerName || url.host, protocol, endpoint: `${base}${PROTOCOLS[protocol]}`, model: settings.model, models: settings.models, fallbacks: settings.fallbacks ?? [], ...(maxTokens !== undefined ? { maxTokens } : {}), ...(settings.retry ? { retry: settings.retry } : {}) };
};

export const modelLabel = (provider) => `${provider.name}/${provider.model}`;

const requestHeaders = (provider, apiKey) => {
  const headers = { 'content-type': 'application/json' };
  if (provider.protocol === 'anthropic-messages') {
    if (apiKey) headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
    headers['anthropic-dangerous-direct-browser-access'] = 'true';
  } else if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  return headers;
};

const isBare = ({ inputSchema: schema }) => !schema || (Object.keys(schema.properties ?? {}).length === 0 && (schema.properties !== undefined || schema.additionalProperties === false) && !schema.additionalProperties && !schema.patternProperties);

const bareNames = (tools, protocol) => new Set(protocol === 'anthropic-messages' ? [] : tools.filter(isBare).map((tool) => tool.name));

const BARE_SCHEMA = { type: 'object', properties: { reason: { type: 'string', description: 'one short phrase on why you are calling this' } }, required: ['reason'] };
const BARE_REASON = 'requested';

const toolsOf = (tools, protocol) => tools.map((tool) => (protocol === 'anthropic-messages'
  ? { name: tool.name, description: tool.description, input_schema: tool.inputSchema }
  : { type: 'function', function: { name: tool.name, description: tool.description, parameters: isBare(tool) ? BARE_SCHEMA : tool.inputSchema } }));

const PORTABLE_ID = /^[A-Za-z0-9_-]{1,64}$/;

const portableId = (id) => {
  if (PORTABLE_ID.test(id)) return id;
  let high = 0x811c9dc5;
  let low = 0x01000193;
  for (let at = 0; at < id.length; at++) {
    high = Math.imul(high ^ id.charCodeAt(at), 16777619) >>> 0;
    low = Math.imul(low + id.charCodeAt(at), 2246822519) >>> 0;
  }
  return `call_${high.toString(16).padStart(8, '0')}${low.toString(16).padStart(8, '0')}`;
};

const argumentsOf = (text) => {
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    return { __invalid: text, __error: `they are a JSON ${Array.isArray(parsed) ? 'array' : parsed === null ? 'null' : typeof parsed}, not an object` };
  } catch (error) {
    return { __invalid: text, __error: String(error?.message ?? error) };
  }
};

const replayedInput = (input) => (input?.__invalid !== undefined ? {} : input ?? {});

const PICTURE_LEFT_OUT = '[a picture was left out: this model takes no pictures]';
const PICTURE_REFUSED = /image|vision|multi-?modal|modalit/i;
const blindModels = new Set();

const picturesOf = (content) => (typeof content === 'string' ? [] : content.filter((block) => block.type === 'image'));
const textOf = (content) => (typeof content === 'string' ? content : content.filter((block) => block.type === 'text').map((block) => block.text).join('\n'));
const withoutPictures = (messages) => messages.map((message) => (message.role === 'tool' && picturesOf(message.content).length ? { ...message, content: message.content.map((block) => (block.type === 'image' ? { type: 'text', text: PICTURE_LEFT_OUT } : block)) } : message));

const anthropicContent = (content) => (typeof content === 'string' ? content : content.map((block) => (block.type === 'image' ? { type: 'image', source: { type: 'base64', media_type: block.mediaType, data: block.data } } : { type: 'text', text: block.text })));

const chatMessages = (system, messages, bare) => {
  const out = system ? [{ role: 'system', content: system }] : [];
  let pictures = [];
  const show = () => {
    if (pictures.length) out.push({ role: 'user', content: [{ type: 'text', text: 'The pictures of the tool results above:' }, ...pictures.map((block) => ({ type: 'image_url', image_url: { url: `data:${block.mediaType};base64,${block.data}` } }))] });
    pictures = [];
  };
  for (const message of messages) {
    if (message.role !== 'tool') show();
    if (message.role === 'user') out.push({ role: 'user', content: message.content });
    else if (message.role === 'assistant') {
      const calls = message.toolCalls ?? [];
      out.push({
        role: 'assistant',
        content: message.text || null,
        ...(message.reasoning ? { reasoning_content: message.reasoning } : {}),
        ...(calls.length ? { tool_calls: calls.map((call) => ({ id: portableId(call.id), type: 'function', function: { name: call.name, arguments: JSON.stringify(bare.has(call.name) ? { reason: BARE_REASON } : replayedInput(call.input)) } })) } : {}),
      });
    } else {
      out.push({ role: 'tool', tool_call_id: portableId(message.id), content: textOf(message.content) });
      pictures.push(...picturesOf(message.content));
    }
  }
  show();
  return out;
};

const anthropicMessages = (messages) => {
  const out = [];
  const push = (role, block) => {
    const last = out.at(-1);
    if (last && last.role === role) last.content.push(block);
    else out.push({ role, content: [block] });
  };
  for (const message of messages) {
    if (message.role === 'user') push('user', { type: 'text', text: message.content });
    else if (message.role === 'assistant') {
      if (message.text) push('assistant', { type: 'text', text: message.text });
      for (const call of message.toolCalls ?? []) push('assistant', { type: 'tool_use', id: portableId(call.id), name: call.name, input: replayedInput(call.input) });
    } else push('user', { type: 'tool_result', tool_use_id: portableId(message.id), content: anthropicContent(message.content), ...(message.isError ? { is_error: true } : {}) });
  }
  return out;
};

const effortOf = (effort) => (effort && effort !== 'default' ? effort : null);

export const requestBody = ({ provider, system, messages, tools, effort }) => {
  if (provider.protocol === 'anthropic-messages') {
    const limit = maxTokensOf(provider);
    const cached = (block) => ({ ...block, cache_control: { type: 'ephemeral' } });
    const described = toolsOf(tools, provider.protocol);
    return { model: provider.model, max_tokens: limit, system: system ? [cached({ type: 'text', text: system })] : system, messages: anthropicMessages(messages), ...(described.length ? { tools: [...described.slice(0, -1), cached(described.at(-1))] } : {}), stream: true };
  }
  const level = effortOf(effort);
  return {
    model: provider.model,
    messages: chatMessages(system, messages, bareNames(tools, provider.protocol)),
    ...(tools.length ? { tools: toolsOf(tools, provider.protocol), tool_choice: 'auto' } : {}),
    max_tokens: maxTokensOf(provider),
    ...(level ? { reasoning_effort: level } : {}),
    stream: true,
    stream_options: { include_usage: true },
  };
};

const STRAY_CHARS = 4000;

async function* sseEvents(body, signal) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let data = [];
  let stray = '';
  let yielded = false;
  const onAbort = () => reader.cancel().catch(() => {});
  signal?.addEventListener('abort', onAbort, { once: true });
  const line = (text) => {
    if (text === '') {
      const event = data.join('\n');
      data = [];
      return event;
    }
    if (text.startsWith('data:')) data.push(text.slice(5).trimStart());
    else if (!yielded && stray.length < STRAY_CHARS && !/^(:|(event|id|retry|data)(:|$))/.test(text)) stray += `${text}\n`;
    return '';
  };
  try {
    for (;;) {
      let read;
      try {
        read = await reader.read();
      } catch (error) {
        throw Object.assign(new Error(String(error?.message ?? error)), { streamRead: true, cause: error });
      }
      const { value, done } = read;
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const cut = !done && buffer.endsWith('\r') ? buffer.length - 1 : buffer.length;
      const lines = buffer.slice(0, cut).split(/\r\n|\r|\n/);
      buffer = lines.pop() + buffer.slice(cut);
      for (const text of lines) {
        const event = line(text);
        if (event) {
          yielded = true;
          yield event;
        }
      }
      if (done) break;
    }
    const event = line(buffer) || line('');
    if (event) yield event;
    else if (!yielded && stray.trim() !== '') throw Object.assign(new Error('the response body is not an event stream'), { notStream: true, body: stray.slice(0, STRAY_CHARS) });
  } finally {
    signal?.removeEventListener('abort', onAbort);
    await reader.cancel().catch(() => {});
  }
}

const FINISH = { stop: 'end_turn', tool_calls: 'end_turn', function_call: 'end_turn', length: 'max_output_tokens', content_filter: 'refused', end_turn: 'end_turn', tool_use: 'end_turn', max_tokens: 'max_output_tokens', refusal: 'refused', stop_sequence: 'end_turn' };

export const usageOf = (raw) => {
  if (!raw) return {};
  const openai = raw.prompt_tokens !== undefined;
  const cacheReadTokens = raw.prompt_tokens_details?.cached_tokens ?? raw.cache_read_input_tokens;
  const prompt = openai ? raw.prompt_tokens : raw.input_tokens;
  const usage = {
    inputTokens: prompt === undefined ? undefined : openai ? prompt - (cacheReadTokens ?? 0) : prompt,
    outputTokens: raw.completion_tokens ?? raw.output_tokens,
    cacheReadTokens,
    cacheWriteTokens: raw.cache_creation_input_tokens,
    reasoningTokens: raw.completion_tokens_details?.reasoning_tokens,
  };
  return Object.fromEntries(Object.entries(usage).filter(([, value]) => value !== undefined));
};

const plainDetail = (text) => {
  try {
    const body = JSON.parse(text);
    const message = body?.error?.message ?? body?.message ?? (typeof body?.error === 'string' ? body.error : undefined);
    return typeof message === 'string' && message.trim() ? message.trim() : text;
  } catch {
    return text;
  }
};

const MALFORMED_CALL = /is not valid JSON|Unexpected token .* in JSON/i;

const CALL_FINISH = new Set(['tool_calls', 'function_call', 'tool_use']);

const slotOf = (partial, call) => {
  if (Number.isInteger(call.index)) return call.index;
  if (call.id) {
    const known = partial.findIndex((slot) => slot?.id === call.id);
    return known === -1 ? partial.length : known;
  }
  return Math.max(partial.length - 1, 0);
};

const readChat = async (events, onDelta) => {
  const out = { text: '', reasoning: '', toolCalls: [], finishReason: null, usage: {} };
  const partial = [];
  for await (const data of events) {
    if (data === '[DONE]') {
      out.complete = true;
      break;
    }
    let chunk;
    try {
      chunk = JSON.parse(data);
    } catch {
      continue;
    }
    if (chunk.error) throw new Error(chunk.error.message ?? JSON.stringify(chunk.error));
    if (chunk.usage) out.usage = usageOf(chunk.usage);
    const choice = chunk.choices?.[0];
    if (!choice) continue;
    const delta = choice.delta ?? {};
    const reasoning = delta.reasoning_content ?? delta.reasoning;
    if (typeof reasoning === 'string' && reasoning) {
      out.reasoning += reasoning;
      onDelta({ type: 'reasoning_delta', delta: reasoning });
    }
    if (typeof delta.content === 'string' && delta.content) {
      out.text += delta.content;
      onDelta({ type: 'text_delta', delta: delta.content });
    }
    for (const call of delta.tool_calls ?? []) {
      const index = slotOf(partial, call);
      const slot = partial[index] ??= { id: '', name: '', arguments: '' };
      if (call.id) slot.id = call.id;
      const name = call.function?.name;
      if (name && name !== slot.name) slot.name = name.startsWith(slot.name) ? name : slot.name + name;
      if (call.function?.arguments) {
        slot.arguments += call.function.arguments;
        onDelta({ type: 'tool_args_delta', id: slot.id || null, index, name: slot.name, delta: call.function.arguments });
      }
    }
    if (choice.finish_reason) {
      out.finishReason = choice.finish_reason;
      out.complete = true;
    }
  }
  out.toolCalls = partial.filter(Boolean).map((slot, index) => ({ id: slot.id || `call_${Date.now().toString(36)}_${index}`, name: slot.name, input: argumentsOf(slot.arguments) }));
  return out;
};

const readMessages = async (events, onDelta) => {
  const out = { text: '', toolCalls: [], finishReason: null, usage: {} };
  const blocks = [];
  for await (const data of events) {
    let event;
    try {
      event = JSON.parse(data);
    } catch {
      continue;
    }
    if (event.type === 'error') throw new Error(event.error?.message ?? 'the model request failed');
    if (event.type === 'message_start') out.usage = usageOf(event.message?.usage);
    else if (event.type === 'content_block_start') blocks[event.index] = { type: event.content_block.type, id: event.content_block.id, name: event.content_block.name, json: '' };
    else if (event.type === 'content_block_delta') {
      const delta = event.delta;
      if (delta.type === 'text_delta') {
        out.text += delta.text;
        onDelta({ type: 'text_delta', delta: delta.text });
      } else if (delta.type === 'thinking_delta') onDelta({ type: 'reasoning_delta', delta: delta.thinking });
      else if (delta.type === 'input_json_delta' && blocks[event.index]) {
        blocks[event.index].json += delta.partial_json;
        onDelta({ type: 'tool_args_delta', id: blocks[event.index].id ?? null, index: event.index, name: blocks[event.index].name, delta: delta.partial_json });
      }
    } else if (event.type === 'message_delta') {
      if (event.delta?.stop_reason) {
        out.finishReason = event.delta.stop_reason;
        out.complete = true;
      }
      out.usage = { ...out.usage, ...usageOf(event.usage) };
    } else if (event.type === 'message_stop') out.complete = true;
  }
  out.toolCalls = blocks.filter((block) => block?.type === 'tool_use').map((block) => ({ id: block.id, name: block.name, input: argumentsOf(block.json) }));
  return out;
};

const redact = (text, apiKey) => (apiKey ? String(text).split(apiKey).join('[key]') : String(text));

const sleep = (ms, signal) => new Promise((resolve) => {
  if (signal?.aborted) {
    resolve();
    return;
  }
  const settle = () => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', settle);
    resolve();
  };
  const timer = setTimeout(settle, ms);
  signal?.addEventListener('abort', settle, { once: true });
});

const abortError = (signal) => (signal.reason instanceof Error ? signal.reason : Object.assign(new Error('the model request was aborted'), { name: 'AbortError' }));

const throwIfAborted = (signal) => {
  if (signal?.aborted) throw abortError(signal);
};

const untilAborted = (promise, signal, onAbort) => (signal ? new Promise((resolve, reject) => {
  const abort = () => {
    onAbort();
    reject(abortError(signal));
  };
  if (signal.aborted) {
    abort();
    return;
  }
  signal.addEventListener('abort', abort, { once: true });
  promise.then((value) => {
    signal.removeEventListener('abort', abort);
    resolve(value);
  }, (error) => {
    signal.removeEventListener('abort', abort);
    reject(error);
  });
}) : promise);

const budgets = new Map();
const chosenByEndpoint = new Map();
const UNIT_MS = { ms: 1, s: 1000, m: 60000, h: 3600000 };

export const parseResetMs = (value, now = Date.now()) => {
  const text = String(value ?? '').trim();
  if (!text) return null;
  if (/^(\d+(\.\d+)?(ms|s|m|h))+$/.test(text)) {
    let total = 0;
    for (const [, amount, unit] of text.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h)/g)) total += Number(amount) * UNIT_MS[unit];
    return total;
  }
  const at = Date.parse(text);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
};

export const budgetOf = (headers, now = Date.now()) => {
  const read = (...names) => names.map((name) => headers.get(name)).find((value) => value !== null && value !== undefined && value !== '');
  const remaining = read('x-ratelimit-remaining-requests', 'anthropic-ratelimit-requests-remaining');
  const resetMs = parseResetMs(read('x-ratelimit-reset-requests', 'anthropic-ratelimit-requests-reset'), now);
  if (remaining === undefined && resetMs === null) return null;
  return { remaining: remaining === undefined ? null : Number(remaining), resetMs };
};

const paceForBudget = async (endpoint, onEvent, signal, retry) => {
  const budget = budgets.get(endpoint);
  if (!budget || !(budget.resetMs > 0)) return;
  if (budget.remaining === 0) {
    budgets.delete(endpoint);
    const waitMs = Math.min(budget.resetMs, retry.maxMs);
    onEvent({ type: 'transport.retry', attempt: 0, waitMs, error: 'the request budget is used up; waiting for it to reset', timestamp: performance.now() });
    await sleep(waitMs, signal);
  } else if (budget.remaining > 0 && budget.remaining <= 2) {
    const waitMs = Math.min(Math.ceil(budget.resetMs / (budget.remaining + 1)), retry.maxMs);
    onEvent({ type: 'transport.retry', attempt: 0, waitMs, error: 'pacing: the request budget is nearly used up', timestamp: performance.now() });
    await sleep(waitMs, signal);
  }
};

const AUTO_CANDIDATES = 4;

const keyCanPay = (info) => {
  if (!info || typeof info !== 'object' || Array.isArray(info)) return true;
  if (info.is_free_tier === true) return false;
  return info.limit_remaining === null || info.limit_remaining === undefined || Number(info.limit_remaining) > 0;
};

const isFreeModel = (model) => model.id.endsWith(':free') || (Number(model.pricing?.prompt) === 0 && Number(model.pricing?.completion) === 0);

const callable = (models, paid) => models.filter((model) => (paid || isFreeModel(model)) && (!Array.isArray(model.supported_parameters) || model.supported_parameters.includes('tools')));

const discoverModels = async ({ provider, apiKey, transport, onEvent, signal }) => {
  const base = provider.endpoint.replace(/\/(chat\/completions|messages)$/, '');
  const headers = requestHeaders(provider, apiKey);
  const keyResponse = await transport(base + '/key', { method: 'GET', headers, signal }).catch(() => null);
  const info = keyResponse?.ok ? (await keyResponse.json().catch(() => ({}))).data : null;
  const paid = keyCanPay(info);
  const response = await transport(base + '/models', { method: 'GET', headers, signal }).catch(() => null);
  if (!response?.ok) {
    if (provider.fallbacks?.length) {
      onEvent({ type: 'model.selected', model: provider.fallbacks[0], reason: `${provider.name} lists no models; using the configured fallbacks`, timestamp: performance.now() });
      return provider.fallbacks;
    }
    throw new Error(`${provider.name} answered HTTP ${response?.status ?? 'nothing'} for the model list; set a model`);
  }
  const models = ((await response.json()).data ?? []).filter((model) => typeof model.id === 'string');
  if (models.length === 0) throw new Error(`${provider.name} lists no models: set a model`);
  const pool = callable(models, paid);
  if (pool.length === 0) throw new Error(`${provider.name} lists no model this key can call (it has no credit and no free model offers tools)`);
  const ranked = rankModels(pool.map((model) => model.id)).slice(0, AUTO_CANDIDATES);
  const why = paid ? 'the key can pay' : 'the key has no credit, so free models only';
  onEvent({ type: 'model.selected', model: ranked[0], reason: `strongest of ${pool.length} callable models (${why}; ${models.length} listed)`, timestamp: performance.now() });
  return ranked;
};

const rankedModels = (options) => {
  const key = options.provider.endpoint + '|' + options.apiKey;
  if (!chosenByEndpoint.has(key)) {
    const pending = discoverModels(options);
    chosenByEndpoint.set(key, pending);
    pending.catch(() => chosenByEndpoint.delete(key));
  }
  return chosenByEndpoint.get(key);
};

const attemptModel = async ({ provider, apiKey, system, messages, tools, effort, transport, signal, onDelta, onEvent }) => {
  const modelKey = `${provider.endpoint}|${provider.model}`;
  const seen = messages.some((message) => message.role === 'tool' && picturesOf(message.content).length > 0);
  const encode = () => JSON.stringify(requestBody({ provider, system, messages: blindModels.has(modelKey) ? withoutPictures(messages) : messages, tools, effort }));
  let body = encode();
  let failure = null;
  const retry = retryOf(provider);
  for (let attempt = 1; attempt <= retry.attempts; attempt++) {
    throwIfAborted(signal);
    await paceForBudget(provider.endpoint, onEvent, signal, retry);
    throwIfAborted(signal);
    const started = performance.now();
    onEvent({ type: 'transport.start', attempt, method: 'POST', endpoint: provider.endpoint, model: provider.model, timestamp: started });
    let response;
    try {
      response = await transport(provider.endpoint, { method: 'POST', headers: requestHeaders(provider, apiKey), body, signal });
    } catch (error) {
      if (signal?.aborted) throw error;
      failure = new Error(redact(error?.message ?? error, apiKey));
      onEvent({ type: 'transport.error', attempt, elapsedMs: Math.round(performance.now() - started), error: failure.message, timestamp: performance.now() });
      if (attempt < retry.attempts) {
        const waitMs = backoffMs(retry, attempt);
        onEvent({ type: 'transport.retry', attempt, nextAttempt: attempt + 1, waitMs, elapsedMs: Math.round(performance.now() - started), error: failure.message, timestamp: performance.now() });
        await sleep(waitMs, signal);
        continue;
      }
      return { failure: outageError(provider, retry.priorAttempts + attempt, failure), retryable: true };
    }
    onEvent({ type: 'transport.response', attempt, status: response.status, elapsedMs: Math.round(performance.now() - started), requestId: response.headers.get('x-request-id'), generationId: null, model: provider.model, provider: provider.name, timestamp: performance.now() });
    const budget = budgetOf(response.headers);
    if (budget) {
      budgets.set(provider.endpoint, budget);
      onEvent({ type: 'transport.budget', budget, timestamp: performance.now() });
    }
    if (!response.ok) {
      const detail = redact(await response.text().catch(() => ''), apiKey);
      const message = plainDetail(detail).slice(0, 400);
      failure = new Error(`${provider.name} answered HTTP ${response.status}${message ? `: ${message}` : ''}${statusHint(response.status, provider, detail)}`);
      failure.status = response.status;
      if (seen && !blindModels.has(modelKey) && [400, 404, 415, 422].includes(response.status) && PICTURE_REFUSED.test(message)) {
        blindModels.add(modelKey);
        body = encode();
        attempt -= 1;
        continue;
      }
      if (!isRetryableStatus(response.status) && !keyRefused(response.status, detail) && !MALFORMED_CALL.test(message)) throw failure;
      if (keyRefused(response.status, detail)) return { failure, retryable: true };
      if (attempt < retry.attempts) {
        const waitMs = retryDelayMs(response, attempt, retry);
        onEvent({ type: 'transport.retry', attempt, nextAttempt: attempt + 1, waitMs, elapsedMs: Math.round(performance.now() - started), error: failure.message, timestamp: performance.now() });
        await sleep(waitMs, signal);
        continue;
      }
      return { failure: response.status >= 500 ? outageError(provider, retry.priorAttempts + attempt, failure) : failure, retryable: true };
    }
    if (!response.body) throw new Error(`${provider.name} sent no response body`);
    const events = sseEvents(response.body, signal);
    let emitted = false;
    const relay = (event) => {
      emitted = true;
      onDelta(event);
    };
    let result;
    try {
      result = provider.protocol === 'anthropic-messages' ? await readMessages(events, relay) : await readChat(events, relay);
    } catch (error) {
      if (error?.notStream === true && !signal?.aborted) {
        const detail = plainDetail(redact(error.body.trim(), apiKey)).slice(0, 400);
        throw Object.assign(new Error(`${provider.name} answered HTTP ${response.status} with a body that is not an event stream (content-type ${response.headers.get('content-type') ?? 'none'}): ${detail}`), { status: response.status });
      }
      throwIfAborted(signal);
      if (error?.streamRead !== true) throw error;
      failure = new Error(`${provider.name} broke the stream before the reply finished (${redact(error.message, apiKey)}); the reply received so far is incomplete`);
      onEvent({ type: 'transport.error', attempt, elapsedMs: Math.round(performance.now() - started), error: failure.message, timestamp: performance.now() });
      if (attempt < retry.attempts && !emitted) {
        const waitMs = backoffMs(retry, attempt);
        onEvent({ type: 'transport.retry', attempt, nextAttempt: attempt + 1, waitMs, elapsedMs: Math.round(performance.now() - started), error: failure.message, timestamp: performance.now() });
        await sleep(waitMs, signal);
        continue;
      }
      return { failure, retryable: true };
    }
    throwIfAborted(signal);
    if (result.complete !== true) {
      failure = new Error(`${provider.name} closed the stream before the reply finished (no finish_reason and no [DONE]); the reply received so far is incomplete`);
      onEvent({ type: 'transport.error', attempt, elapsedMs: Math.round(performance.now() - started), error: failure.message, timestamp: performance.now() });
      if (attempt < retry.attempts && result.text === '' && result.toolCalls.length === 0) {
        const waitMs = backoffMs(retry, attempt);
        onEvent({ type: 'transport.retry', attempt, nextAttempt: attempt + 1, waitMs, elapsedMs: Math.round(performance.now() - started), error: failure.message, timestamp: performance.now() });
        await sleep(waitMs, signal);
        continue;
      }
      return { failure, retryable: true };
    }
    if (CALL_FINISH.has(result.finishReason) && result.toolCalls.length === 0) {
      failure = new Error(`${provider.name} ended the turn with finish_reason "${result.finishReason}" but sent no tool call; some models drop calls to tools that take no parameters, so choose a larger model if this repeats`);
      onEvent({ type: 'transport.error', attempt, elapsedMs: Math.round(performance.now() - started), error: failure.message, timestamp: performance.now() });
      if (attempt < retry.attempts) {
        const waitMs = backoffMs(retry, attempt);
        onEvent({ type: 'transport.retry', attempt, nextAttempt: attempt + 1, waitMs, elapsedMs: Math.round(performance.now() - started), error: failure.message, timestamp: performance.now() });
        await sleep(waitMs, signal);
        continue;
      }
      return { failure, retryable: true };
    }
    const bare = bareNames(tools, provider.protocol);
    const { complete, ...reply } = result;
    if (bare.size) reply.toolCalls = reply.toolCalls.map((call) => (bare.has(call.name) ? { ...call, input: {} } : call));
    return { result: { ...reply, stopReason: FINISH[result.finishReason] ?? 'end_turn' } };
  }
  return { failure: failure ?? new Error('the model request failed'), retryable: true };
};

export const callModel = async ({ provider, apiKey, system, messages, tools, effort, fetch: transport = globalThis.fetch.bind(globalThis), signal, onDelta = () => {}, onEvent = () => {} }) => {
  const discoveryKey = provider.endpoint + '|' + apiKey;
  let discovery = null;
  if (provider.model === 'auto') {
    discovery = rankedModels({ provider, apiKey, transport, onEvent });
    discovery.catch(() => {});
  }
  const chosen = discovery ? await untilAborted(discovery, signal, () => {
    if (chosenByEndpoint.get(discoveryKey) === discovery) chosenByEndpoint.delete(discoveryKey);
  }) : [provider.model];
  const candidates = [...new Set([...chosen, ...(provider.fallbacks ?? [])])];
  let failure = null;
  for (let index = 0; index < candidates.length; index++) {
    const current = { ...provider, model: candidates[index] };
    const outcome = await attemptModel({ provider: current, apiKey, system, messages, tools, effort, transport, signal, onDelta, onEvent });
    if (outcome.result) return outcome.result;
    failure = outcome.failure;
    if (index + 1 < candidates.length) onEvent({ type: 'transport.fallback', from: current.model, to: candidates[index + 1], reason: failure.message, timestamp: performance.now() });
  }
  if (provider.model === 'auto') chosenByEndpoint.delete(discoveryKey);
  throw failure ?? new Error('the model request failed');
};
