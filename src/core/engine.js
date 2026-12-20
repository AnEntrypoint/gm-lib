import { callModel, maxTokensOf, resolveProvider } from './provider.js';
import { escapeCarried } from './tool-args.js';
import { schemaProblems } from './schema.js';

const MAX_MODEL_TURNS = 200;
const MAX_CUT_CONTINUES = 2;
const MAX_TOOL_RESULT_CHARS = 200000;
const ID_PATTERN = /^[A-Za-z0-9._-]{1,255}$/;
const CHECKPOINT_VERSION = 1;

const idGenerator = (prefix) => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

const addUsage = (total, part) => {
  for (const [key, value] of Object.entries(part ?? {})) if (typeof value === 'number') total[key] = (total[key] ?? 0) + value;
  return total;
};

const promptText = (input) => {
  if (typeof input === 'string') return input;
  if (!Array.isArray(input)) throw new TypeError('prompt input must be a string or an array of blocks');
  return input.map((block) => {
    if (block?.type === 'text') return String(block.text ?? '');
    if (block?.type === 'resource') return `${block.resource?.uri ?? block.uri ?? ''}${block.resource?.text ?? block.text ?? ''}`;
    throw new TypeError(`unsupported prompt block "${block?.type}"`);
  }).join('\n');
};

const quoteArguments = (text) => (text.length > 400 ? `${text.slice(0, 280)} ... ${text.slice(-100)}` : text);

const aliased = (tool, input) => (tool.aliases && input && typeof input === 'object' && !Array.isArray(input) ? Object.fromEntries(Object.entries(input).map(([key, value]) => [tool.aliases[key] ?? key, value])) : input);

const validateTools = (tools) => {
  const list = Array.isArray(tools) ? tools : Object.entries(tools ?? {}).map(([name, tool]) => ({ ...tool, name: tool.name ?? name }));
  const seen = new Set();
  for (const tool of list) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(tool?.name ?? '')) throw new TypeError(`tool name "${tool?.name}" must be 1 to 64 letters, digits, _ or -`);
    if (seen.has(tool.name)) throw new TypeError(`tool "${tool.name}" is declared twice`);
    seen.add(tool.name);
    if (tool.providerExecuted) throw new TypeError(`tool "${tool.name}": provider-executed tools are not supported`);
    if (typeof tool.execute !== 'function') throw new TypeError(`tool "${tool.name}" needs an execute function`);
  }
  return list;
};

const resultText = (value) => {
  if (value?.type === 'gm.tool-content') return value.blocks.map((block) => (block.type === 'text' ? { type: 'text', text: escapeCarried(block.text) } : block));
  let text;
  if (typeof value === 'string') text = value;
  else if (value?.type === 'gm.tool-result') text = String(value.text ?? '');
  else text = JSON.stringify(value ?? null);
  const escaped = escapeCarried(text);
  return escaped.length > MAX_TOOL_RESULT_CHARS ? `${escaped.slice(0, MAX_TOOL_RESULT_CHARS)}\n[truncated: ${escaped.length - MAX_TOOL_RESULT_CHARS} more characters]` : escaped;
};

const eventQueue = () => {
  const items = [];
  let waiting = null;
  let closed = false;
  let failure = null;
  return {
    push(event) {
      if (closed) return;
      items.push(event);
      waiting?.();
    },
    close(error = null) {
      closed = true;
      failure = error;
      waiting?.();
    },
    async *iterate() {
      for (;;) {
        if (items.length) {
          yield items.shift();
          continue;
        }
        if (closed) {
          if (failure) throw failure;
          return;
        }
        await new Promise((resolve) => {
          waiting = resolve;
        });
        waiting = null;
      }
    },
  };
};

export const createGmEngine = (options = {}) => {
  const tools = validateTools(options.tools);
  const toolByName = new Map(tools.map((tool) => [tool.name, tool]));
  const spelled = new Map(tools.map((tool) => [tool.name.toLowerCase(), tool]));
  const resolveTool = (name) => toolByName.get(name) ?? spelled.get(String(name).trim().toLowerCase().replace(/[\s-]+/g, '_'));
  const modelChoice = typeof options.model === 'object' && options.model ? options.model : { id: options.model };
  const effort = modelChoice.effort ?? options.effort ?? 'default';
  const settings = {
    model: modelChoice.id ?? '',
    baseUrl: options.provider?.baseUrl ?? '',
    providerName: options.provider?.name ?? '',
    protocol: options.provider?.protocol ?? 'openai-chat-completions',
    models: options.provider?.models ?? {},
    fallbacks: options.provider?.fallbacks ?? [],
    ...(options.provider?.maxTokens !== undefined ? { maxTokens: options.provider.maxTokens } : {}),
  };
  const provider = resolveProvider(settings);
  if (options.sessionId != null && !ID_PATTERN.test(options.sessionId)) throw new TypeError('sessionId must be 1 to 255 letters, digits, ., _ or -');
  const instructions = Array.isArray(options.instructions) ? options.instructions.join('\n\n') : options.instructions ?? '';
  if (new TextEncoder().encode(instructions).length > 64 * 1024) throw new RangeError('instructions must be at most 64 KiB');
  const sessionId = options.sessionId ?? idGenerator('gm');
  const onEvent = typeof options.onEvent === 'function' ? options.onEvent : () => {};
  const keyOf = async () => {
    if (typeof options.credentials === 'function') return (await options.credentials({ provider: provider.name, sessionId }))?.apiKey ?? '';
    return options.apiKey ?? '';
  };

  let messages = [];
  if (options.checkpoint) {
    const saved = JSON.parse(new TextDecoder().decode(options.checkpoint));
    if (saved.version !== CHECKPOINT_VERSION) throw new RangeError('the checkpoint was written by a different gm version');
    messages = saved.messages;
  }

  let modelSteps = 0;
  let running = null;
  let held = [];
  let closed = false;

  const takeSteers = (turn) => {
    const ready = turn.steers.filter((steer) => turn.requested >= steer.after);
    turn.steers = turn.steers.filter((steer) => !ready.includes(steer));
    return ready;
  };

  const run = (turn, text, { signal }) => (async () => {
    const usage = {};
    const abort = turn.controller;
    const cancelled = () => abort.signal.aborted || signal?.aborted === true;
    signal?.addEventListener('abort', () => abort.abort(), { once: true });
    messages.push({ role: 'user', content: text });
    let stopReason = 'end_turn';
    let cuts = 0;
    try {
      for (let step = 0; ; step++) {
        if (cancelled()) {
          stopReason = 'cancelled';
          break;
        }
        if (step >= MAX_MODEL_TURNS) {
          stopReason = 'max_model_turns';
          break;
        }
        for (const steer of takeSteers(turn)) {
          messages.push({ role: 'user', content: steer.text });
          turn.queue.push({ type: 'user_message', text: steer.text, id: steer.id });
        }
        modelSteps += 1;
        turn.requested += 1;
        const reply = await callModel({
          provider,
          apiKey: await keyOf(),
          system: [instructions, ...turn.contextMessages].filter((part) => part !== '').join('\n\n'),
          messages,
          tools,
          effort,
          fetch: options.fetch,
          signal: abort.signal,
          onDelta: (event) => turn.queue.push(event),
          onEvent,
        });
        addUsage(usage, reply.usage);
        messages.push({ role: 'assistant', text: reply.text, toolCalls: reply.toolCalls, ...(reply.reasoning ? { reasoning: reply.reasoning } : {}) });
        const cut = reply.stopReason === 'max_output_tokens';
        if (reply.toolCalls.length === 0) {
          stopReason = reply.stopReason;
          if (cut && cuts < MAX_CUT_CONTINUES) {
            cuts += 1;
            messages.push({ role: 'user', content: `Your last reply was cut off: ${cutNote()}. Continue from where it stopped, and keep each reply shorter.`, refusal: true });
            continue;
          }
          if (turn.steers.length === 0) {
            const notice = typeof options.beforeEnd === 'function' ? await options.beforeEnd() : '';
            if (!notice) break;
            messages.push({ role: 'user', content: notice, refusal: true });
          }
          continue;
        }
        const results = await executeCalls(reply.toolCalls, { turn, signal: abort.signal, context: turn.context, step: modelSteps, cut });
        let extra = '';
        try {
          extra = typeof options.afterTools === 'function' ? await options.afterTools(reply.toolCalls, results) : '';
        } finally {
          if (extra) {
            const last = results.at(-1);
            last.content = Array.isArray(last.content) ? [...last.content, { type: 'text', text: extra }] : `${last.content}\n\n${extra}`;
          }
          for (const outcome of results) messages.push({ role: 'tool', id: outcome.id, name: outcome.name, content: outcome.content, isError: outcome.isError });
        }
        if (cancelled()) {
          stopReason = 'cancelled';
          break;
        }
      }
    } catch (error) {
      if (cancelled()) return { stopReason: 'cancelled', usage };
      throw error;
    }
    return { stopReason, usage };
  })();

  const cutNote = () => `the reply reached the output limit of ${maxTokensOf(provider)} tokens (max_tokens, set by GM_MAX_TOKENS or settings.maxTokens)`;

  const executeCalls = async (calls, { turn, signal, context, step, cut = false }) => {
    const outcomes = new Array(calls.length);
    const runCall = async (call, index) => {
      const tool = resolveTool(call.name);
      const invalid = call.input?.__invalid;
      turn.queue.push({ type: 'tool_start', id: call.id, name: call.name, input: invalid === undefined ? call.input : undefined });
      let content;
      let isError = false;
      if (!tool) {
        content = `unknown tool: ${call.name}`;
        isError = true;
      } else if (invalid !== undefined) {
        content = cut ? `${call.name} arguments were cut off: ${cutNote()} while writing them, so the call did not run. Send it again in smaller parts, for example a large file as several writes or edits.` : `${call.name} arguments are not valid JSON (${call.input.__error ?? 'they did not parse'}), so the call did not run. You sent: ${quoteArguments(invalid)}. Send the call again with its arguments as one JSON object; the conversation shows this call's arguments as {}.`;
        isError = true;
      } else if (schemaProblems(tool.inputSchema, aliased(tool, call.input ?? {})).length > 0) {
        content = `${call.name} arguments are invalid: ${schemaProblems(tool.inputSchema, aliased(tool, call.input ?? {})).map((problem) => `field "${problem.field}" ${problem.reason}`).join('; ')}`;
        isError = true;
      } else {
        try {
          const value = await tool.execute(call.input ?? {}, { signal, executionId: call.id, sessionId, context, step });
          content = resultText(value);
          isError = value?.isError === true;
        } catch (error) {
          content = String(error?.message ?? error);
          isError = true;
        }
      }
      if (isError && content === '') content = `Tool ${call.name} failed without a message`;
      outcomes[index] = { id: call.id, name: call.name, content, isError };
      turn.queue.push({ type: 'tool_end', id: call.id, name: call.name, content: typeof content === 'string' ? content : content.map((block) => (block.type === 'text' ? block.text : '[image]')).join('\n'), isError });
    };
    let batch = [];
    const flush = async () => {
      await Promise.all(batch);
      batch = [];
    };
    for (const [index, call] of calls.entries()) {
      const tool = resolveTool(call.name);
      const writes = tool ? tool.writes ?? tool.idempotent !== true : true;
      if (writes) await flush();
      batch.push(runCall(call, index));
      if (writes) await flush();
    }
    await flush();
    return outcomes;
  };

  const contextFor = async () => {
    const value = typeof options.contextMessages === 'function' ? await options.contextMessages() : options.contextMessages;
    const system = Array.isArray(value) ? value : Array.isArray(value?.system) ? value.system : [];
    return { system: system.filter((part) => typeof part === 'string' && part.trim() !== ''), note: typeof value?.note === 'string' && value.note !== '' ? value.note : null };
  };

  const start = (input, promptOptions = {}) => {
    if (closed) throw new Error('the engine is closed');
    if (running) throw new Error('a turn is already running; use steer() or followUp()');
    const text = promptText(input);
    if (text.trim() === '') throw new TypeError('prompt must not be empty');
    if (promptOptions.turnId !== undefined && !ID_PATTERN.test(promptOptions.turnId)) throw new TypeError('turnId must be 1 to 128 letters, digits, ., _ or -');
    const queue = eventQueue();
    const turn = { queue, steers: [], context: options.context, contextMessages: [], requested: 0, controller: new AbortController(), abort: () => turn.controller.abort() };
    const done = contextFor().then((context) => {
      turn.contextMessages = context.system;
      return run(turn, context.note ? `${text}\n\n${context.note}` : text, { signal: promptOptions.signal });
    }).then(
      (result) => {
        queue.close();
        return result;
      },
      (error) => {
        queue.close(error);
        throw error;
      },
    );
    const finished = done.finally(() => {
      running = null;
      const next = held.shift();
      if (next) next.start();
    });
    finished.catch(() => {});
    running = finished;
    let consumed = false;
    return {
      id: promptOptions.turnId ?? null,
      result: done,
      cancel: () => turn.abort(),
      steer(steerInput, steerId = idGenerator('steer')) {
        const steer = { id: steerId, text: promptText(steerInput), after: Math.max(1, turn.requested) };
        turn.steers.push(steer);
        return Object.assign(Promise.resolve({ id: steerId }), { id: steerId });
      },
      async withdraw(steerId) {
        const at = turn.steers.findIndex((steer) => steer.id === steerId);
        if (at === -1) return 'already_placed';
        turn.steers.splice(at, 1);
        return 'withdrawn';
      },
      [Symbol.asyncIterator]() {
        if (consumed) throw new Error('a turn has one consumer');
        consumed = true;
        const iterator = queue.iterate();
        return {
          next: () => iterator.next(),
          return: async () => {
            turn.abort();
            return iterator.return();
          },
        };
      },
    };
  };

  return {
    sessionId,
    prompt: start,
    resume: () => null,
    followUp(input) {
      const id = idGenerator('follow');
      const text = promptText(input);
      const promise = new Promise((resolve) => {
        const begin = () => resolve(start(text));
        if (running) held.push({ start: begin });
        else begin();
      });
      return Object.assign(promise, { id, accepted: Promise.resolve({ id }) });
    },
    async checkpoint() {
      if (running) throw new Error('a checkpoint needs the engine to be idle');
      return new TextEncoder().encode(JSON.stringify({ version: CHECKPOINT_VERSION, sessionId, model: provider.model, messages }));
    },
    get messages() {
      return messages;
    },
    get tools() {
      return tools;
    },
    provider,
    setMessages(next) {
      messages = next;
    },
    async close() {
      closed = true;
      held = [];
    },
  };
};
