import { createGmEngine } from './engine.js';
import { gmSettings, modelLabel, resolveProvider } from './provider.js';
import { systemPromptFor } from './prompt.js';
import { createGmHostTools } from './tools.js';
import { createRun } from './run.js';
import { createScheduler, scheduleTools } from './schedule.js';
import { CAPABILITIES_PROMPT } from './capabilities.js';
import { ORCHESTRATE_RULES } from './orchestrate.js';
import { createRunCodeTool } from './run-code.js';
import { PROFILES, createAgentTool, visibleTools } from './subagent.js';
import { createInstructionContext } from './instructions.js';
import { createSessionStore, validateSessionId } from './session.js';
import { createPermissions } from './permissions.js';
import { createUndo } from './undo.js';
import { messagesToMarkdown } from './export.js';
import { publishGmStatus } from './status.js';

const PLAN_NOTE = 'Plan mode is on: you can only read. Investigate, then answer with a plan; do not claim to have changed anything.';
const COMPACT_PROMPT = 'Summarize this conversation so far for your own later use: the goal, decisions made, files touched, and open tasks. Be compact and factual.';

export const lastAssistantText = (messages) => {
  const last = [...messages].reverse().find((message) => message.role === 'assistant' && message.text);
  return last ? last.text.trim() : '';
};

const providerOptions = (settings, model) => ({
  apiKey: settings.apiKey,
  model: { id: model || settings.model || undefined, effort: settings.effort },
  provider: { name: settings.providerName || 'custom', baseUrl: settings.baseUrl, protocol: settings.protocol, models: settings.models, fallbacks: settings.fallbacks ?? [] },
});

const contextTokensOf = (usage) => (usage?.inputTokens === undefined ? undefined : usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0));

const userIndexes = (messages) => messages.flatMap((message, at) => (message.role === 'user' ? [at] : []));

const superagentToolsOf = (host) => {
  if (typeof host?.superagentTools !== 'function') throw new Error('scope superagent needs a host that offers superagent tools');
  return host.superagentTools();
};

export const createGmSession = async ({ host, settings = gmSettings(), resume = null, onEvent = () => {}, tools, extraTools, profiles, store = createSessionStore(host), interactive = true, permissionMode = 'yolo', surface = host?.surface ?? 'code', scope = host?.scope ?? 'full', sessionId = null } = {}) => {
  if (surface !== 'code' && surface !== 'all') throw new TypeError('surface must be code or all');
  if (scope !== 'full' && scope !== 'superagent') throw new TypeError('scope must be full or superagent');
  resolveProvider(settings);
  const systemPrompt = scope === 'full' ? `${systemPromptFor(host)}\n\n${CAPABILITIES_PROMPT}` : systemPromptFor(host);
  const workspace = host?.workspace ?? '/workspace';
  const record = resume === null ? null : resume === 'latest' ? await store.latest().then((entry) => (entry ? store.load(entry.id) : null)) : await store.load(resume);
  if (resume !== null && resume !== 'latest' && record === null) throw new Error(`saved session ${resume} not found; refusing a fresh start`);
  if (sessionId !== null) validateSessionId(sessionId);
  if (sessionId !== null && record !== null) throw new Error(`session ${sessionId} already exists; resume it instead`);
  const permissions = createPermissions({ ask: interactive ? host?.ask : undefined, mode: permissionMode });
  const undo = createUndo((payload) => host.fsOp(payload));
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
  const deliver = (text) => {
    if (active) active.steer(text);
    else session.prompt(text).catch(() => {});
  };
  const wake = (text) => (active ? Promise.resolve(active.steer(text)) : session.prompt(text));
  const scheduler = createScheduler({ host, path: `${host.sessionDir ?? `${workspace}/.gm/sessions`}/schedules.json`, deliver: (prompt, meta) => wake(`<scheduled-follow-up job="${meta.job}" reason="${meta.reason}">\n${prompt}\n</scheduled-follow-up>`) });
  if (!tools && scope === 'full') hostTools.push(...scheduleTools(scheduler));
  if (!tools && scope === 'full') hostTools.push(createAgentTool({ host, rootTools: () => hostTools, engineOptions: (model) => engineBase(model), deliver, profiles, systemPrompt }));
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
      contextMessages: () => instructions.contextMessages(),
      afterTools: async (calls, results) => {
        await quarantineFailures(results);
        calls.forEach((call, index) => run?.observe(call.name, call.input ?? {}, results[index]?.content ?? '', results[index]?.isError === true));
        await run?.step(calls.map((call) => call.name));
        await run?.housekeep();
        return instructions.scopedRules(calls);
      },
      beforeEnd: () => run?.beforeEnd(schemaOf()) ?? '',
      sessionId: id,
      onEvent,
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
    offered: () => offeredTools().map((tool) => tool.name),
    title: () => title,
    planMode: () => plan,
    messageCount: () => engine.messages.length,
    async *stream(text) {
      publishGmStatus({ state: 'running', activity: 'thinking', model: modelLabel(engine.provider) });
      undo.begin();
      run = createRun({ host, task: text });
      await run.begin(schemaOf());
      const turn = engine.prompt(text);
      active = turn;
      let failure = null;
      try {
        for await (const event of turn) {
          if (event.type === 'tool_start') publishGmStatus({ activity: event.name });
          else if (event.type === 'tool_args_delta') publishGmStatus({ activity: `writing ${event.name ?? 'arguments'}` });
          onEvent(event);
          yield event;
        }
        const result = await turn.result;
        usage.turns += 1;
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
      clearInterval(schedulerTimer);
      active?.cancel();
      engine.close();
    },
  };
  return session;
};