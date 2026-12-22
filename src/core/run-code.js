import { decodeArgs, failure } from './tool-args.js';
import { consoleSink, plainValue, verbScope } from './code-source.js';
import { verifyClaim } from './verify.js';

const MAX_PICTURES = 4;
const BATCH_NOTICE = 'Three run_code bodies in a row each made one verb call; put a step\'s independent calls in one body, for example with Promise.all.';
const ALIASES = { run_shell: 'Bash', grep: 'grep_files', find: 'glob_files', fetch: 'FetchURL' };
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

const HOST_VERBS = [
  { name: 'process_info', description: 'Report cwd, pid, platform, homedir, tmpdir, parallelism and env.', properties: {}, required: [] },
  { name: 'fs_exists', description: 'Report whether a path exists.', properties: { path: { type: 'string' } }, required: ['path'] },
  { name: 'fs_stat', description: 'Report type, size, mode and mtimeMs of a path.', properties: { path: { type: 'string' }, follow: { type: 'boolean' } }, required: ['path'] },
  { name: 'fs_read', description: 'Read a whole file: { ok: true, base64 } by default, or { ok: true, text } with encoding utf8.', properties: { path: { type: 'string' }, encoding: { type: 'string', enum: ['base64', 'utf8'] } }, required: ['path'] },
  { name: 'fs_write', description: 'Write a file from exactly one of text (UTF-8) or base64 (bytes), replacing it unless append is true. Resolves to { ok: true, path, bytes }, path as given.', properties: { path: { type: 'string' }, text: { type: 'string', description: 'The content as UTF-8 text. Give text or base64, not both.' }, base64: { type: 'string', description: 'The content as base64 bytes. Give text or base64, not both.' }, append: { type: 'boolean', description: 'Add to the end of the file instead of replacing it.' } }, required: ['path'] },
  { name: 'fs_readdir', description: 'List the entries of a directory.', properties: { path: { type: 'string' } }, required: ['path'] },
  { name: 'fs_mkdir', description: 'Create a directory.', properties: { path: { type: 'string' }, recursive: { type: 'boolean', description: 'Also create missing parent directories, and succeed when the directory exists.' } }, required: ['path'] },
  { name: 'fs_remove', description: 'Remove a file or directory.', properties: { path: { type: 'string' }, recursive: { type: 'boolean', description: 'Remove a directory with everything in it.' }, force: { type: 'boolean', description: 'Succeed when the path does not exist.' } }, required: ['path'] },
  { name: 'fs_rename', description: 'Rename a path.', properties: { from: { type: 'string' }, to: { type: 'string' } }, required: ['from', 'to'] },
  { name: 'fs_copy', description: 'Copy a file, or a tree when recursive.', properties: { from: { type: 'string' }, to: { type: 'string' }, recursive: { type: 'boolean', description: 'Copy a directory and everything in it.' } }, required: ['from', 'to'] },
  { name: 'row_add', description: 'Open a row of this run. A run cannot finish while a row is open.', properties: { text: { type: 'string' } }, required: ['text'] },
  { name: 'row_done', description: 'Close a row of this run by its id.', properties: { id: { type: 'string' } }, required: ['id'] },
  { name: 'rows', description: 'List the rows of this run with their state.', properties: {}, required: [] },
  { name: 'quarantine', description: 'Record in the run log a field or item that could not be proven, so the other items of a batch can complete.', properties: { field: { type: 'string' }, reason: { type: 'string' } }, required: ['reason'] },
  { name: 'tdd_begin', description: 'Create the test area of this run, the folder .gm-ephemeral-<run>/ in the project root, and add .gm-ephemeral-*/ to the project .gitignore (creating it when absent; gitignoreUpdated says whether it changed). The area holds .manifest.json, which lists the kept names; the test-area verbs maintain it.', properties: {}, required: [] },
  { name: 'tdd_add', description: 'Write a file into the test area of this run. name is 1 to 128 letters, digits, ., _ or -, with no directory; only names ending in .test.js, .test.mjs or .test.cjs are run. The area is one directory below the project root, as test/ is, so a test imports project code as ../<path> and a kept test that passed in the last tdd_run moves into test/ unchanged when the turn finishes. The area is a hidden folder, so a bare node --test in the project does not run its files. keep true marks the file to survive tdd_clean. Files in the area never need the changed-file check before finish.', properties: { name: { type: 'string' }, body: { type: 'string' }, keep: { type: 'boolean' } }, required: ['name', 'body'] },
  { name: 'tdd_run', description: 'Run the test files of the test area with node --test and report each test as pass or fail; passing lists the files whose every test passed, and each failing file is listed under failures with its exit code and the tail of its output.', properties: {}, required: [] },
  { name: 'tdd_clean', description: 'Delete every asset of the test area that is not marked keep.', properties: {}, required: [] },
  { name: 'verify_claim', description: 'Check a claim with checker subagents (default 3, run at once). Two refutations kill it; fewer than two valid votes leave it unverified.', properties: { claim: { type: 'string' }, checkers: { type: 'integer' } }, required: ['claim'] },
];

const reply = (fields) => ({ ok: true, ...fields });

const verdictOf = (text) => (/REFUTED/.test(text) ? 'refuted' : /HOLDS/.test(text) ? 'holds' : 'error');

const verifyViaAgents = async (args, dispatch) => {
  const claim = String(args.claim ?? '');
  if (claim === '') throw Object.assign(new Error('field "claim" must be a string'), { code: 'EINVAL' });
  const checkers = Number.isInteger(args.checkers) && args.checkers > 0 ? args.checkers : 3;
  const verdicts = await Promise.all(Array.from({ length: checkers }, (_, index) => dispatch('Agent', {
    description: `checker ${index}`,
    subagent_type: 'explore',
    prompt: `CHECKER ${index}. Try to refute this claim by reading the code. Claim: ${claim}\nReply with one word: REFUTED or HOLDS.`,
  }).then((raw) => verdictOf(JSON.parse(raw).result ?? ''), () => 'error')));
  return verifyClaim({ claim, checkers, check: ({ index }) => verdicts[index] });
};

const hostError = (error) => {
  const message = String(error?.message ?? error);
  const code = (typeof error?.code === 'string' ? error.code : null) ?? /^([A-Z0-9]+):/.exec(message)?.[1] ?? 'EIO';
  return { ok: false, code, error: message };
};

const invalidField = (name, expected) => ({ ok: false, code: 'EINVAL', error: `field "${name}" must be ${expected}` });

const stringField = (args, name) => (typeof args?.[name] === 'string' ? args[name] : null);

const textField = (args, name) => {
  if (typeof args?.[name] !== 'string') throw Object.assign(new Error(`field "${name}" must be a string`), { code: 'EINVAL' });
  return args[name];
};

const runVerb = (runOf) => (fn) => async (args) => {
  const current = runOf();
  if (!current) return { ok: false, code: 'ENORUN', error: 'no run is open' };
  try {
    const value = await fn(current, args ?? {});
    return value?.ok === false ? value : reply(value);
  } catch (error) {
    return hostError(error);
  }
};

const hostVerbImpl = (host, runOf = () => null) => {
  const inRun = runVerb(runOf);
  const op = (payload) => {
    if (typeof host.fsOp !== 'function') throw new Error('file access is not available on this host');
    return host.fsOp(payload);
  };
  const withFields = (names, run) => async (args) => {
    for (const name of names) if (stringField(args, name) === null) return invalidField(name, 'a string');
    try {
      return await run(args);
    } catch (error) {
      return hostError(error);
    }
  };
  const flags = (args, names) => Object.fromEntries(names.map((name) => [name, args[name] === true]));
  return {
    process_info: async () => {
      const snapshot = host.localState?.();
      const workspace = host.workspace ?? '/workspace';
      return { ok: true, cwd: snapshot?.run?.cwd ?? workspace, argv: [], execPath: 'gm', pid: 1, platform: 'browser', version: '', release: '', homedir: host.home ?? workspace, tmpdir: '/tmp', tz: Intl.DateTimeFormat().resolvedOptions().timeZone ?? '', parallelism: globalThis.navigator?.hardwareConcurrency ?? 1, ...(host.processInfo?.() ?? {}) };
    },
    fs_exists: withFields(['path'], async ({ path }) => reply({ exists: (await op({ op: 'stat', path })).exists })),
    fs_stat: withFields(['path'], async ({ path }) => {
      const info = await op({ op: 'stat', path });
      if (!info.exists) return { ok: false, code: 'ENOENT', error: `ENOENT: no such file or directory: ${info.path}` };
      return reply({ type: info.type, size: info.size, mode: info.mode, mtimeMs: info.mtimeMs });
    }),
    fs_read: withFields(['path'], async ({ path, encoding = 'base64' }) => {
      if (encoding !== 'base64' && encoding !== 'utf8') return invalidField('encoding', 'base64 or utf8');
      if (encoding === 'base64') return reply({ base64: (await op({ op: 'readBase64', path })).base64 });
      const file = await op({ op: 'read', path });
      if (file.binary) return { ok: false, code: 'EILSEQ', error: `EILSEQ: ${path} is binary or not UTF-8; read it with encoding base64` };
      if (file.capped) return { ok: false, code: 'EFBIG', error: `EFBIG: ${path} is ${file.size} bytes, more than fs_read reads as text (10 MiB); read it with encoding base64, or in parts with read_file` };
      return reply({ text: file.text });
    }),
    fs_write: withFields(['path'], async ({ path, base64, text, ...rest }) => {
      if ((typeof base64 === 'string') === (typeof text === 'string')) return { ok: false, code: 'EINVAL', error: 'fs_write takes one of the string fields "base64" or "text"' };
      const written = await op({ op: 'write', path, ...(typeof text === 'string' ? { content: text } : { base64 }), ...flags(rest, ['append']) });
      return reply({ path, bytes: written?.bytes });
    }),
    fs_readdir: withFields(['path'], async ({ path }) => {
      const listing = await op({ op: 'list', path });
      return reply({ entries: listing.entries.map((entry, index) => ({ name: entry.replace(/\/$/, ''), type: listing.kinds[index] })) });
    }),
    fs_mkdir: withFields(['path'], async ({ path, ...rest }) => (await op({ op: 'mkdir', path, ...flags(rest, ['recursive']) }), reply({ path }))),
    fs_remove: withFields(['path'], async ({ path, ...rest }) => (await op({ op: 'remove', path, ...flags(rest, ['recursive', 'force']) }), reply({ path }))),
    fs_rename: withFields(['from', 'to'], async ({ from, to }) => (await op({ op: 'rename', from, to }), reply({ from, to }))),
    fs_copy: withFields(['from', 'to'], async ({ from, to, ...rest }) => (await op({ op: 'copy', from, to, ...flags(rest, ['recursive']) }), reply({ from, to }))),
    row_add: inRun((run, args) => run.rowAdd(textField(args, 'text'))),
    row_done: inRun((run, args) => run.rowDone(textField(args, 'id'))),
    rows: inRun(async (run) => ({ rows: run.rows() })),
    quarantine: inRun((run, args) => run.quarantine(args.field ?? null, textField(args, 'reason'))),
    tdd_begin: inRun((run) => run.beginAssets()),
    tdd_add: inRun((run, args) => run.addAsset({ name: textField(args, 'name'), body: textField(args, 'body'), keep: args.keep === true })),
    tdd_run: inRun((run) => run.runAssets()),
    tdd_clean: inRun(async (run) => ({ removed: await run.cleanAssets() })),
  };
};

const describeTool = (tool) => ({ name: tool.name, description: tool.description, kind: 'tool', input_schema: tool.inputSchema });

const describeHost = (verb) => ({ name: verb.name, description: verb.description, kind: 'host', input_schema: { type: 'object', properties: verb.properties, required: verb.required, additionalProperties: false } });

const textOfResult = (value) => (typeof value === 'string' ? value : value?.type === 'gm.tool-result' ? String(value.text ?? '') : JSON.stringify(value ?? null));

const decodeRunCode = (input) => {
  const args = decodeArgs('run_code', input, ['body', 'format', 'deadline_ms']);
  if (args.raw('body') === undefined || args.raw('body') === null) failure('run_code field "body" is required');
  const body = args.raw('body');
  if (typeof body !== 'string') failure('run_code field "body" must be a string');
  const format = args.raw('format') ?? 'cjs';
  if (typeof format !== 'string') failure('run_code field "format" must be a string');
  if (format !== 'cjs' && format !== 'esm') failure('run_code field "format" must be cjs or esm');
  let deadline = null;
  if (args.raw('deadline_ms') !== undefined && args.raw('deadline_ms') !== null) {
    deadline = args.raw('deadline_ms');
    if (!Number.isInteger(deadline)) failure('run_code field "deadline_ms" must be an integer');
    if (deadline < 1) failure('run_code field "deadline_ms" must be a positive number of milliseconds');
  }
  return { body, format, deadline };
};

const inlineRunner = async ({ body, format, names }, dispatch) => {
  if (format === 'esm') failure('run_code format "esm" needs a host runCode adapter');
  const sink = consoleSink();
  const scope = verbScope(names, dispatch);
  const require = (spec) => {
    throw new Error(`Cannot find module '${spec}'`);
  };
  try {
    const value = await new AsyncFunction(...scope.names, 'console', 'require', `${body}\n`)(...scope.values, sink.api, require);
    return { ok: true, value: plainValue(value), console: sink.text(), console_dropped: sink.dropped() };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error), console: sink.text(), console_dropped: sink.dropped() };
  }
};

export const createRunCodeTool = (host, siblings, { hostVerbs = HOST_VERBS.map((verb) => verb.name), run = () => null } = {}) => {
  const impl = hostVerbImpl(host, run);
  let consecutiveSingle = 0;
  const visibleHost = () => HOST_VERBS.filter((verb) => hostVerbs.includes(verb.name));
  const toolList = () => siblings().filter((tool) => tool.name !== 'run_code');
  const catalog = () => [...toolList().map(describeTool), ...visibleHost().map(describeHost)];
  const names = () => catalog().map((verb) => verb.name);
  return {
    name: 'run_code',
    get description() {
      const all = names();
      return `Run a JavaScript function body and return its value. <verb>(args) calls a verb and returns a promise, so await it; verbs and call are verbs too. verbs({names:true}) lists names, verbs({name}) gives a description, input schema and kind, and call(name, args) calls any verb by name. Two result shapes: a verb of kind host never rejects and resolves to an object, { ok: true, ...fields } on success (fs_exists { ok, exists }, fs_read { ok, base64 } or with encoding utf8 { ok, text }, fs_readdir { ok, entries }, fs_mkdir { ok, path }) and { ok: false, code, error } on failure. A verb of kind tool resolves to its result text and rejects when the tool fails, with an Error whose message is that text, so catch it or use Promise.allSettled to keep the body going: Bash resolves to a JSON string to JSON.parse for state, exit_code and output_delta, and rejects on a nonzero exit (state failed) or a timeout (state stopped); read_file with raw: true resolves to the file's exact text.${all.some((name) => name.startsWith('mcp__')) ? ' MCP tools are verbs named mcp__<server>__<tool>.' : ''} Verbs: ${all.join(', ')}.`;
    },
    inputSchema: {
      type: 'object',
      properties: {
        body: { type: 'string', description: 'Function body; the value it returns is the result.' },
        format: { type: 'string', description: 'cjs (default) or esm, which allows import statements at the top.' },
        deadline_ms: { type: 'integer', description: 'Optional wall-clock budget for the whole body, verb calls included. Without it the body runs until it finishes.' },
      },
      required: ['body'],
      additionalProperties: false,
    },
    idempotent: false,
    execute: async (input, context) => {
      const { body, format, deadline } = decodeRunCode(input);
      const entries = new Map(catalog().map((verb) => [verb.name, verb]));
      const tools = new Map(toolList().map((tool) => [tool.name, tool]));
      const allowed = new Set(visibleHost().map((verb) => verb.name));
      const started = performance.now();
      const pictures = [];
      let calls = 0;
      let remaining = () => (deadline === null ? Infinity : deadline - (performance.now() - started));
      const callTool = async (tool, args) => {
        if (remaining() <= 0) throw new Error('the body passed its JavaScript deadline before this call');
        let arguments_ = args ?? {};
        if (tool.name === 'Bash' && arguments_ && typeof arguments_ === 'object' && (Number.isInteger(arguments_.timeout) || (deadline !== null && arguments_.timeout === undefined))) arguments_ = { ...arguments_, timeout: Math.max(1, Math.min(arguments_.timeout ?? Infinity, Math.ceil(remaining() / 1000))) };
        const value = await tool.execute(arguments_, context);
        if (value?.type !== 'gm.tool-content') return textOfResult(value);
        pictures.push(...value.blocks.filter((block) => block.type === 'image'));
        return value.blocks.filter((block) => block.type === 'text').map((block) => block.text).join('\n');
      };
      const verbs = (args) => {
        if (args && args.names) return names();
        if (args && args.name !== undefined) {
          const found = entries.get(args.name);
          if (found === undefined) throw new Error(`unknown verb: ${args.name}`);
          return found;
        }
        return [...entries.values()];
      };
      const dispatch = async (name, args) => {
        if (name === 'verbs') return verbs(args);
        if (name === 'verify_claim') {
          try {
            return reply(await verifyViaAgents(args ?? {}, dispatch));
          } catch (error) {
            return hostError(error);
          }
        }
        const target = ALIASES[name] ?? name;
        const tool = tools.get(target);
        if (tool) {
          calls += 1;
          const text = await callTool(tool, args);
          run()?.observe(target, args ?? {}, text, false);
          return text;
        }
        if (allowed.has(target)) {
          calls += 1;
          const value = await impl[target](args ?? {});
          run()?.observe(target, args ?? {}, '', value?.ok === false);
          return value;
        }
        throw new Error(`unknown verb: ${name}`);
      };
      const known = [...names(), ...Object.keys(ALIASES).filter((alias) => tools.has(ALIASES[alias])), 'verbs'];
      const controller = new AbortController();
      const turnSignal = context?.signal;
      let timer;
      let onCancel = null;
      let outcome;
      try {
        const runner = host.runCode ? (payload, call) => host.runCode(payload, call, controller.signal) : inlineRunner;
        const running = runner({ body, format, names: known }, dispatch);
        outcome = await Promise.race([
          running,
          ...(deadline === null ? [] : [new Promise((resolve) => {
            timer = setTimeout(() => {
              controller.abort();
              resolve({ ok: false, error: `the body passed its JavaScript deadline of ${deadline} ms`, console: '', console_dropped: 0 });
            }, Math.min(deadline, 2147483647));
          })]),
          ...(turnSignal ? [new Promise((resolve) => {
            onCancel = () => {
              controller.abort();
              resolve({ ok: false, error: 'the body was stopped because its turn was cancelled', console: '', console_dropped: 0 });
            };
            if (turnSignal.aborted) onCancel();
            else turnSignal.addEventListener('abort', onCancel, { once: true });
          })] : []),
        ]);
      } catch (error) {
        outcome = { ok: false, error: String(error?.message ?? error), console: '', console_dropped: 0 };
      } finally {
        clearTimeout(timer);
        if (onCancel) turnSignal.removeEventListener('abort', onCancel);
      }
      remaining = () => 0;
      consecutiveSingle = calls === 1 ? consecutiveSingle + 1 : 0;
      const extra = { ...(outcome.console ? { console: outcome.console } : {}), ...(outcome.console_dropped ? { console_dropped: outcome.console_dropped } : {}) };
      if (!outcome.ok) failure(JSON.stringify({ error: outcome.error, ...extra }));
      if (outcome.ok && consecutiveSingle >= 3) extra.notice = BATCH_NOTICE;
      const dropped = pictures.length - MAX_PICTURES;
      if (dropped > 0) extra.pictures_dropped = dropped;
      const text = Object.keys(extra).length === 0 ? JSON.stringify(outcome.value ?? null) : JSON.stringify({ value: outcome.value ?? null, ...extra });
      return pictures.length === 0 ? text : { type: 'gm.tool-content', blocks: [{ type: 'text', text }, ...pictures.slice(-MAX_PICTURES)] };
    },
  };
};
