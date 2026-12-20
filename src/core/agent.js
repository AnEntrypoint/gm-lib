import { createGmEngine } from './engine.js';
import { gmSettings, modelLabel, resolveProvider } from './provider.js';
import { systemPromptFor } from './prompt.js';
import { createGmHostTools } from './tools.js';
import { createRun } from './run.js';
import { createScheduler, scheduleTools } from './schedule.js';
import { createEventBus, createSourceRegistry, eventTools, sourceInstructions } from './events.js';
import { CAPABILITIES_PROMPT } from './capabilities.js';
import { ORCHESTRATE_RULES } from './orchestrate.js';
import { createRunCodeTool } from './run-code.js';
import { PROFILES, createAgentTool, visibleTools } from './subagent.js';
import { createInstructionContext } from './instructions.js';
import { createSessionStore, isTurnStart, validateSessionId } from './session.js';
import { createPermissions } from './permissions.js';
import { createUndo } from './undo.js';
import { absolutePath } from './file-tools.js';
import { messagesToMarkdown } from './export.js';
import { publishGmStatus } from './status.js';

const PLAN_NOTE = 'Plan mode is on: you can only read. Investigate, then answer with a plan; do not claim to have changed anything.';
const COMPACT_PROMPT = 'Summarize this conversation so far for your own later use: the goal, decisions made, files touched, and open tasks. Be compact and factual.';

export const lastAssistantText = (messages) => {
  const last = [...messages].reverse().find((message) => message.role === 'assistant' && message.text);
  return last ? last.text.trim() : '';
};

const hostOf = (baseUrl) => { try { return new URL(baseUrl).host; } catch { return ''; } };

const providerOptions = (settings, model) => ({
  apiKey: settings.apiKey,
  model: { id: model || settings.model || undefined, effort: settings.effort },
  provider: { name: settings.providerName || hostOf(settings.baseUrl), baseUrl: settings.baseUrl, protocol: settings.protocol, models: settings.models, fallbacks: settings.fallbacks ?? [], ...(settings.maxTokens !== undefined ? { maxTokens: settings.maxTokens } : {}) },
});

const contextTokensOf = (usage) => (usage?.inputTokens === undefined ? undefined : usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0));

const userIndexes = (messages) => messages.flatMap((message, at) => (isTurnStart(message) ? [at] : []));

const superagentToolsOf = (host) => {
  if (typeof host?.superagentTools !== 'function') throw new Error('scope superagent needs a host that offers superagent tools');
  return host.superagentTools();
};

export const createGmSession = async ({ host, settings = gmSettings(), resume = null, onEvent = () => {}, tools, extraTools, profiles, store = createSessionStore(host), interactive = true, permissionMode = 'yolo', surface = host?.surface ?? 'code', scope = host?.scope ?? 'full', sessionId = null, eventSources = host?.eventSources ?? [], verification = host?.verification, hub = host?.eventHub ?? null } = {}) => {
  if (surface !== 'code' && surface !== 'all') throw new TypeError('surface must be code or all');
  if (scope !== 'full' && scope !== 'superagent') throw new TypeError('scope must be full or superagent');
  resolveProvider(settings);
  const eventRegistry = hub ? hub.registry : createSourceRegistry(eventSources);
  if (hub) for (const definition of eventSources) if (!eventRegistry.has(definition.name)) eventRegistry.register(definition);
  const systemPrompt = scope === 'full' ? `${systemPromptFor(host)}\n\n${CAPABILITIES_PROMPT}` : systemPromptFor({ ...host, environmentPrompt: host?.superagentEnvironmentPrompt });
  const workspace = host?.workspace ?? '/workspace';
  const record = resume === null ? null : resume === 'latest' ? await store.latest().then((entry) => (entry ? store.load(entry.id) : null)) : await store.load(resume);
  if (resume !== null && resume !== 'latest' && record === null) throw new Error(`saved session ${resume} not found; refusing a fresh start`);
  if (sessionId !== null) validateSessionId(sessionId);
  if (sessionId !== null && record !== null) throw new Error(`session ${sessionId} already exists; resume it instead`);
  const permissions = createPermissions({ ask: interactive ? host?.ask : undefined, mode: permissionMode });
  const undo = createUndo((payload) => host.fsOp(payload), { resolve: (path) => absolutePath(path, workspace) });
  const toolHost = interactive ? host : { ...host, ask: undefined };
  const hostExtras = typeof host?.extraTools === 'function' ? host.extraTools(toolHost) : host?.extraTools ?? [];
  let run = null;
  const runOf = () => run;
  const hostTools = tools ?? (scope === 'superagent' ? superagentToolsOf(host) : createGmHostTools(toolHost, [...hostExtras, ...(extraTools ?? [])], { run: runOf }));
  let current = { ...settings };
  const engineBase = (model) => ({ ...providerOptions(current, model), ...(host?.fetch ? { fetch: host.fetch } : {}) });
  let active = null;
  let plan = false;
  let title = record?.title;
  const usage = { turns: 0, inputTokens: 0, outputTokens: 0, lastInputTokens: 0 };
  let starting = false;
  const pendingSteers = [];
  const wake = (text) => {
    if (active) return Promise.resolve(active.steer(text));
    if (starting) return Promise.resolve(pendingSteers.push(text));
    return session.prompt(text);
  };
  const deliver = (text) => {
    wake(text).catch(() => {});
  };
  const runCodeNow = async (body) => {
    const tool = hostTools.find((candidate) => candidate.name === 'run_code');
    if (!tool) throw new Error('run_code is not offered in this scope');
    return tool.execute({ body }, {});
  };
  const followUp = (sub, source) => `<scheduled-follow-up job="${sub.id}" reason="${source === 'timer' ? 'interval' : `event:${source}`}">\n${sub.action.prompt}\n</scheduled-follow-up>`;
  const notify = (message) => {
    onEvent({ type: 'notification', text: message });
    host?.notify?.(message);
  };
  const eventFailed = (error, sub) => onEvent({ type: 'event.error', sub: sub.id, error: String(error?.message ?? error) });
  const eventWork = new Set();
  const trackEvent = (promise, sub) => {
    const entry = promise.catch((error) => eventFailed(error, sub)).finally(() => eventWork.delete(entry));
    eventWork.add(entry);
  };
  const eventBus = hub ? hub.bus : createEventBus({ host, path: `${host.sessionDir ?? `${workspace}/.gm/sessions`}/events.json`, actions: {
    prompt: ({ sub, source }) => {
      trackEvent(wake(followUp(sub, source)), sub);
    },
    run_code: ({ sub }) => {
      trackEvent(runCodeNow(sub.action.body), sub);
    },
    notify: ({ sub }) => notify(sub.action.message),
  } });
  const detachHub = hub ? hub.attach(() => id, { prompt: wake, runCode: runCodeNow, notify: (sub) => notify(sub.action.message) }) : () => {};
  const scheduler = createScheduler({ bus: eventBus, owner: () => id });
  const observedEvent = (event) => {
    eventBus.touch();
    if (event.type === 'transport.retry' && /HTTP 429|limit/i.test(String(event.error ?? ''))) eventBus.emit('rate-limit', { provider: engine?.provider?.name ?? 'provider', error: String(event.error) }).catch(() => {});
    if (event.type === 'transport.fallback') eventBus.emit('model-change', { from: event.from, to: event.to }).catch(() => {});
    onEvent(event);
  };
  if (!tools && scope === 'full') hostTools.push(...scheduleTools(scheduler), ...eventTools(eventBus, eventRegistry, { owner: () => id, ticker: hub ? hub.ticker : null }));
  if (!tools && scope === 'full') hostTools.push(createAgentTool({ host, rootTools: () => hostTools, engineOptions: (model) => engineBase(model), deliver, profiles, systemPrompt, onDone: (name) => eventBus.emit('subagent-done', { agent: name }).catch(() => {}) }));
  const schedulerTimer = setInterval(() => {
    scheduler.tick().catch(() => {});
  }, 1000);
  schedulerTimer.unref?.();
  permissions.wrap(hostTools);
  if (host?.fsOp) undo.wrap(hostTools);
  let id = record?.id ?? sessionId ?? store.newId();
  const freshInstructions = () => createInstructionContext({ fsOp: host?.fsOp, localState: host?.localState, root: workspace, home: host?.home ?? workspace, runtime: host?.runtime, interactive, permissionMode: permissions.mode });
  let instructions = freshInstructions();
  const rootRunCode = hostTools.find((tool) => tool.name === 'run_code');
  const rootPrompt = scope === 'superagent' ? `${systemPrompt}\n\n${ORCHESTRATE_RULES}` : systemPrompt;
  const offeredTools = () => {
    if (surface === 'all' || !rootRunCode) return plan ? visibleTools(PROFILES.plan, hostTools) : hostTools;
    if (!plan) return [rootRunCode];
    return [createRunCodeTool(host, () => visibleTools(PROFILES.plan, hostTools), { hostVerbs: PROFILES.plan.hostVerbs })];
  };
  const schemaOf = () => JSON.stringify(offeredTools().map((tool) => [tool.name, tool.inputSchema]));
  const quarantineFailures = async (results) => {
    if (!run) return;
    for (const outcome of results) {
      if (!outcome.isError) continue;
      const field = /(?:argument|field) \\?"([A-Za-z_][\w-]*)\\?"/.exec(outcome.content)?.[1];
      if (field) await run.quarantine(field, outcome.content);
    }
  };
  const build = (messages) => {
    const next = createGmEngine({
      ...engineBase(undefined),
      instructions: plan ? `${rootPrompt}\n\n${PLAN_NOTE}` : rootPrompt,
      tools: offeredTools(),
      contextMessages: async () => {
        const base = await instructions.contextMessages();
        const system = Array.isArray(base) ? base : (base?.system ?? []);
        return { system: hostTools.some((tool) => tool.name === 'events_on') ? [...system, sourceInstructions(eventRegistry)] : system, note: Array.isArray(base) ? null : (base?.note ?? null) };
      },
      afterTools: async (calls, results) => {
        await quarantineFailures(results);
        results.forEach((outcome) => {
          if (outcome.isError) eventBus.emit('tool-failure', { tool: outcome.name, message: outcome.content }).catch(() => {});
        });
        calls.forEach((call, index) => run?.observe(call.name, call.input ?? {}, results[index]?.content ?? '', results[index]?.isError === true));
        await run?.step(calls.map((call) => call.name));
        await run?.housekeep();
        return instructions.scopedRules(calls);
      },
      beforeEnd: () => run?.beforeEnd(schemaOf()) ?? '',
      sessionId: id,
      onEvent: observedEvent,
    });
    next.setMessages(messages);
    return next;
  };
  let engine = build(record?.messages ?? []);
  publishGmStatus({ state: 'idle', model: modelLabel(engine.provider), exitCode: null });
  const save = () => store.save({ id, model: modelLabel(engine.provider), messages: engine.messages, title });
  const rebuild = (messages = engine.messages) => {
    engine = build(messages);
    session.engine = engine;
  };
  const session = {
    get id() {
      return id;
    },
    engine,
    store,
    permissions,
    undo,
    usage,
    resumed: record !== null,
    model: () => engine.provider,
    workspace,
    effort: () => current.effort,
    tools: () => hostTools,
    schedule: scheduler,
    events: eventBus,
    addEventSource: (definition) => eventRegistry.register(definition),
    async emitEvent(source, event = {}) {
      if (!eventRegistry.has(source)) throw new TypeError(`unknown event source "${source}"; registered sources: ${eventRegistry.names().join(', ')}`);
      return eventBus.emit(source, event);
    },
    runCode: (body) => runCodeNow(body),
    async eventsIdle() {
      while (eventWork.size > 0) await Promise.all([...eventWork]);
    },
    offered: () => offeredTools().map((tool) => tool.name),
    title: () => title,
    planMode: () => plan,
    messageCount: () => engine.messages.length,
    async *stream(text) {
      if (active || starting) throw new Error('a turn is already running; use steer()');
      starting = true;
      publishGmStatus({ state: 'running', activity: 'thinking', model: modelLabel(engine.provider) });
      let failure = null;
      try {
        run = createRun({ host, task: text, verification, shell: hostTools.some((tool) => tool.name === 'Bash') });
        eventBus.touch();
        await run.begin(schemaOf());
        const turn = engine.prompt(text);
        undo.begin();
        active = turn;
        starting = false;
        for (const queued of pendingSteers.splice(0)) turn.steer(queued);
        for await (const event of turn) {
          if (event.type === 'tool_start') publishGmStatus({ activity: event.name });
          else if (event.type === 'tool_args_delta') publishGmStatus({ activity: `writing ${event.name ?? 'arguments'}` });
          onEvent(event);
          yield event;
        }
        const result = await turn.result;
        usage.turns += 1;
        eventBus.emit('turn-end', { turns: usage.turns }).catch(() => {});
        usage.inputTokens += result.usage?.inputTokens ?? 0;
        usage.outputTokens += result.usage?.outputTokens ?? 0;
        usage.lastInputTokens = contextTokensOf(result.usage) ?? usage.lastInputTokens;
        const end = { type: 'turn_end', stopReason: result.stopReason, usage: result.usage };
        onEvent(end);
        yield end;
        if (result.stopReason === 'cancelled') failure = Object.assign(new Error('cancelled'), { cancelled: true });
        else if (result.stopReason === 'refused') failure = new Error('the model refused the request');
      } catch (error) {
        failure = error;
      } finally {
        active = null;
        starting = false;
        if (run) await run.finish(lastAssistantText(engine.messages)).catch(() => {});
        run = null;
        publishGmStatus({ state: 'idle', activity: null, turns: userIndexes(engine.messages).length });
        await save().catch(() => {});
      }
      if (failure) throw failure;
    },
    async prompt(text) {
      const before = engine.messages.length;
      for await (const event of this.stream(text)) void event;
      return lastAssistantText(engine.messages.slice(before));
    },
    abort: () => active?.cancel(),
    steer: (text) => active?.steer(text),
    reset() {
      id = store.newId();
      title = undefined;
      instructions = freshInstructions();
      rebuild([]);
    },
    async resumeSession(next) {
      const loaded = await store.load(next);
      id = loaded.id;
      title = loaded.title;
      instructions = freshInstructions();
      rebuild(loaded.messages);
      return loaded;
    },
    fork() {
      const messages = structuredClone(engine.messages);
      id = store.newId();
      title = title ? `${title} (fork)` : undefined;
      rebuild(messages);
      return id;
    },
    rename(next) {
      title = next;
      return save();
    },
    setModel(name) {
      current = { ...current, model: name };
      rebuild();
      publishGmStatus({ model: modelLabel(engine.provider) });
    },
    setEffort(level) {
      current = { ...current, effort: level };
      rebuild();
    },
    setPlan(on) {
      plan = Boolean(on);
      rebuild();
    },
    async compact() {
      const helper = createGmEngine({ ...engineBase(undefined), instructions: systemPrompt, tools: [], sessionId: id });
      helper.setMessages(structuredClone(engine.messages));
      const turn = helper.prompt(COMPACT_PROMPT);
      for await (const event of turn) void event;
      await turn.result;
      const summary = lastAssistantText(helper.messages);
      helper.close();
      if (!summary) throw new Error('the model returned no summary');
      const before = engine.messages.length;
      rebuild([{ role: 'user', content: `Summary of the conversation so far:\n${summary}` }, { role: 'assistant', text: 'Understood. I will continue from that summary.', toolCalls: [] }]);
      await save();
      return { before, after: engine.messages.length };
    },
    async rewind(turns = 1) {
      const users = userIndexes(engine.messages);
      const count = Math.min(turns, users.length);
      if (!count) return { turns: 0, files: [] };
      const files = [];
      for (let step = 0; step < count; step++) files.push(...(await undo.undo()));
      rebuild(engine.messages.slice(0, users[users.length - count]));
      await save();
      return { turns: count, files };
    },
    async undoFiles() {
      return undo.undo();
    },
    markdown: () => messagesToMarkdown(engine.messages, { title: title ?? id }),
    async exportMarkdown() {
      const path = `${workspace}/.gm/exports/${id}.md`;
      await host.fsOp({ op: 'write', path, content: session.markdown() });
      return path;
    },
    close() {
      detachHub();
      clearInterval(schedulerTimer);
      active?.cancel();
      engine.close();
    },
  };
  return session;
};
