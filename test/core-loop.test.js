import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBashTool, createGmEngine, createGmSession, createRunCodeTool, defineTool } from '../src/index.js';
import { createNodeHost } from '../src/node/index.js';
import { fakeSettings, scriptedProvider, toolMessages } from '../src/testing/fake-provider.js';

const workspace = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  mkdirSync(join(dir, 'home'));
  mkdirSync(join(dir, 'ws'));
  return { root: join(dir, 'ws'), home: join(dir, 'home') };
};

const sessionFor = async (t, steps, options = {}) => {
  const { root, home } = workspace(t);
  const provider = scriptedProvider(steps);
  const host = createNodeHost({ root, home, fetch: provider.fetch, ...options.host });
  const events = [];
  const session = await createGmSession({ host, settings: fakeSettings(), interactive: false, surface: 'all', onEvent: (event) => events.push(event), ...options.session });
  t.after(() => session.close());
  return { session, provider, events, root, home, host };
};

test('the engine streams text and runs a tool between model calls', async () => {
  const provider = scriptedProvider([{ text: 'checking', tools: [{ name: 'echo', args: { word: 'hi' } }] }, { text: 'the tool said hi' }]);
  const echo = defineTool('echo', 'echo a word', { word: { type: 'string' } }, ['word'], async ({ word }) => `echo:${word}`, { idempotent: true });
  const engine = createGmEngine({ model: 'fake/model', provider: { name: 'fake', baseUrl: 'https://fake.invalid/v1' }, apiKey: 'k', tools: [echo], fetch: provider.fetch });
  const turn = engine.prompt('say hi');
  const types = [];
  for await (const event of turn) types.push(event.type);
  const result = await turn.result;
  assert.equal(result.stopReason, 'end_turn');
  assert.deepEqual([...new Set(types)], ['text_delta', 'tool_args_delta', 'tool_start', 'tool_end']);
  assert.equal(provider.requests.length, 2);
  assert.deepEqual(toolMessages(provider.requests[1].body), [{ role: 'tool', tool_call_id: 'call_0_0', content: 'echo:hi' }]);
  assert.equal(engine.messages.at(-1).text, 'the tool said hi');
  assert.equal(provider.requests[0].headers.authorization, 'Bearer k');
});

test('a session reads a file, runs a shell command and writes a file on the real filesystem', async (t) => {
  const steps = [
    { tools: [{ name: 'read_file', args: { path: 'in.txt' } }, { name: 'Bash', args: { command: 'printf shell-ok' } }] },
    { tools: [{ name: 'write_file', args: { path: 'out/result.txt', content: 'done\n' } }] },
    { tools: [{ name: 'Bash', args: { command: 'cat out/result.txt' } }] },
    { text: 'all three steps finished' },
  ];
  const { session, provider, root } = await sessionFor(t, steps);
  writeFileSync(join(root, 'in.txt'), 'alpha line\n');
  const text = await session.prompt('do the three steps');
  assert.equal(text, 'all three steps finished');
  const results = toolMessages(provider.requests[1].body).map((message) => message.content);
  assert.match(results[0], /alpha line/);
  assert.match(results[1], /"exit_code":0/);
  assert.match(results[1], /shell-ok/);
  assert.equal(readFileSync(join(root, 'out/result.txt'), 'utf8'), 'done\n');
  assert.equal(session.usage.turns, 1);
});

test('the system prompt carries the environment, the runtime context and the project AGENTS.md', async (t) => {
  const { session, provider, root } = await sessionFor(t, [{ text: 'ok' }]);
  writeFileSync(join(root, 'AGENTS.md'), '- project rule: use tabs\n');
  await session.prompt('hello');
  const system = provider.requests[0].body.messages[0];
  assert.equal(system.role, 'system');
  assert.match(system.content, /You are gm/);
  assert.match(system.content, /a Node CLI/);
  assert.match(system.content, /project rule: use tabs/);
  assert.ok(system.content.includes(`workspace_root: ${root}`));
  assert.doesNotMatch(system.content, /just-bash|emscripten/);
});

test('ask mode asks before a write and a refusal leaves the file untouched', async (t) => {
  const questions = [];
  const steps = [{ tools: [{ name: 'write_file', args: { path: 'blocked.txt', content: 'x' } }] }, { text: 'it was refused' }];
  const { session, provider, root } = await sessionFor(t, steps, { host: { ask: async (question) => questions.push(question) && 'n' }, session: { interactive: true, permissionMode: 'ask' } });
  await session.prompt('write it');
  assert.equal(questions.length, 1);
  assert.match(questions[0], /Allow write_file blocked.txt/);
  assert.match(toolMessages(provider.requests[1].body)[0].content, /permission denied/);
  assert.equal(existsSync(join(root, 'blocked.txt')), false);
});

test('rewind restores the files a turn changed and drops the turn', async (t) => {
  const steps = [{ tools: [{ name: 'edit_file', args: { path: 'a.txt', old_string: 'one', new_string: 'two' } }] }, { tools: [{ name: 'Bash', args: { command: 'cat a.txt' } }] }, { text: 'edited' }];
  const { session, root } = await sessionFor(t, steps);
  writeFileSync(join(root, 'a.txt'), 'one\n');
  await session.prompt('edit a.txt');
  assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'two\n');
  assert.match(await session.undo.diff(), /-one\n\+two/);
  const { turns, files } = await session.rewind(1);
  assert.equal(turns, 1);
  assert.deepEqual(files, ['a.txt']);
  assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'one\n');
  assert.equal(session.messageCount(), 0);
});

test('rewind restores a file written under two spellings of its path to its content before the turn', async (t) => {
  const steps = [{ tools: [{ name: 'write_file', args: { path: 'a.txt', content: 'first\n' } }] }, { tools: [{ name: 'edit_file', args: { path: './a.txt', old_string: 'first', new_string: 'second' } }] }, { text: 'done' }];
  const { session, root } = await sessionFor(t, steps);
  writeFileSync(join(root, 'a.txt'), 'original\n');
  await session.prompt('rewrite a.txt twice');
  assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'second\n');
  const { files } = await session.rewind(1);
  assert.deepEqual(files, ['a.txt']);
  assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'original\n');
});

test('a session is saved under the host session directory and resumes as latest', async (t) => {
  const { session, root, home, host } = await sessionFor(t, [{ text: 'first answer' }]);
  await session.prompt('remember this');
  assert.ok(host.sessionDir.startsWith(join(home, '.gm', 'projects')));
  const provider = scriptedProvider([{ text: 'second answer' }]);
  const again = await createGmSession({ host: createNodeHost({ root, home, fetch: provider.fetch }), settings: fakeSettings(), interactive: false, resume: 'latest' });
  t.after(() => again.close());
  assert.equal(again.id, session.id);
  assert.equal(again.resumed, true);
  await again.prompt('and now?');
  assert.deepEqual(provider.requests[0].body.messages.filter((message) => message.role === 'user').map((message) => message.content.split('\n')[0]), ['remember this', 'and now?']);
});

test('run_code calls verbs from cjs and esm bodies in Node', async (t) => {
  const steps = [
    { tools: [{ name: 'run_code', args: { body: "const text = await read_file({ path: 'n.txt' });\nreturn { cjs: text.includes('42'), path: require('node:path').basename('/a/b.txt') };" } }] },
    { tools: [{ name: 'run_code', args: { format: 'esm', body: "import { basename } from 'node:path';\nreturn { esm: (await read_file({ path: 'm.txt' })).includes('43'), base: basename('/x/y.js') };" } }] },
    { text: 'ran both' },
  ];
  const { session, provider, root } = await sessionFor(t, steps);
  writeFileSync(join(root, 'n.txt'), 'answer 42\n');
  writeFileSync(join(root, 'm.txt'), 'answer 43\n');
  await session.prompt('run code');
  assert.deepEqual(JSON.parse(toolMessages(provider.requests[1].body)[0].content), { cjs: true, path: 'b.txt' });
  assert.deepEqual(JSON.parse(toolMessages(provider.requests[2].body)[1].content), { esm: true, base: 'y.js' });
});

test('run_code replies are the value alone: console only when printed, failures as one error field', async (t) => {
  const steps = [
    { tools: [{ name: 'run_code', args: { body: "return { a: 1 };" } }] },
    { tools: [{ name: 'run_code', args: { body: "console.log('hi'); return 2;" } }] },
    { tools: [{ name: 'run_code', args: { body: "return await fs_stat({ path: 'in.txt' });" } }] },
    { tools: [{ name: 'run_code', args: { body: "throw new Error('boom');" } }] },
    { text: 'checked' },
  ];
  const { session, provider, root } = await sessionFor(t, steps, { session: { surface: 'code' } });
  writeFileSync(join(root, 'in.txt'), 'abc');
  await session.prompt('shapes');
  const replies = toolMessages(provider.requests[4].body).map((message) => message.content);
  assert.equal(replies[0], '{"a":1}');
  assert.deepEqual(JSON.parse(replies[1]), { value: 2, console: 'hi\n' });
  assert.deepEqual(Object.keys(JSON.parse(replies[2])).sort(), ['mode', 'mtimeMs', 'ok', 'size', 'type']);
  assert.deepEqual(JSON.parse(replies[2]).size, 3);
  assert.deepEqual(JSON.parse(replies[3]), { error: 'boom' });
});

test('a session runs from a directory with no git repository', async (t) => {
  const { session, provider, root } = await sessionFor(t, [
    { tools: [{ name: 'run_code', args: { body: "await write_file({ path: 'note.txt', content: 'kept' });\nreturn String(await read_file({ path: 'note.txt' }));" } }] },
    { text: 'done' },
  ], { session: { surface: 'code' } });
  await session.prompt('write and read a note');
  assert.match(provider.requests[0].body.messages[0].content, /git_worktree: unavailable/);
  const reply = toolMessages(provider.requests[1].body)[0].content;
  assert.match(reply, /kept/);
  assert.doesNotMatch(reply, /fatal|not a git repository/);
  assert.equal(existsSync(join(root, '.git')), false);
});

test('a provider error surfaces with the key redacted and the turn fails', async (t) => {
  const { session } = await sessionFor(t, [{ status: 400, error: 'bad key test-key here' }]);
  await assert.rejects(session.prompt('hi'), (error) => /HTTP 400/.test(error.message) && !error.message.includes('test-key'));
});

test('a timed-out shell command is stopped and reported', async (t) => {
  const steps = [{ tools: [{ name: 'Bash', args: { command: 'sleep 30', timeout: 1 } }] }, { text: 'gave up' }];
  const { session, provider } = await sessionFor(t, steps);
  const started = Date.now();
  await session.prompt('wait');
  assert.ok(Date.now() - started < 10000);
  assert.match(toolMessages(provider.requests[1].body)[0].content, /TimeoutExpired/);
});

test('a timed-out shell command reports the output it had produced before the timeout', async (t) => {
  const steps = [{ tools: [{ name: 'Bash', args: { command: 'echo BEFORE; echo ERR >&2; sleep 30', timeout: 1 } }] }, { text: 'gave up' }];
  const { session, provider } = await sessionFor(t, steps);
  await session.prompt('wait');
  const reply = JSON.parse(toolMessages(provider.requests[1].body)[0].content);
  assert.equal(reply.error, 'TimeoutExpired');
  assert.match(reply.output_delta, /BEFORE/);
  assert.match(reply.output_delta, /ERR/);
});

test('host extra tools reach the model, gate in ask mode and show to read-only subagents', async (t) => {
  const asked = [];
  const extraTools = (toolHost) => [
    defineTool('host_publish', 'publish', { id: { type: 'string' } }, ['id'], async ({ id }) => `published ${id} from ${toolHost.workspace}`, { gatedIn: ['ask'] }),
    defineTool('host_peek', 'peek', {}, [], async () => 'peeked', { idempotent: true, readOnly: true }),
  ];
  const steps = [{ tools: [{ name: 'host_publish', args: { id: 'site' } }] }, { text: 'published' }];
  const { session, provider, root } = await sessionFor(t, steps, { host: { extraTools, ask: async (question) => asked.push(question) && 'y' }, session: { interactive: true, permissionMode: 'ask' } });
  await session.prompt('publish');
  const offered = provider.requests[0].body.tools.map((tool) => tool.function.name);
  assert.ok(offered.includes('host_publish') && offered.includes('host_peek') && offered.includes('Agent'));
  assert.equal(asked.length, 1);
  assert.equal(toolMessages(provider.requests[1].body)[0].content, `published site from ${root}`);
  const { visibleTools, PROFILES } = await import('../src/index.js');
  assert.deepEqual(visibleTools(PROFILES.explore, session.tools()).map((tool) => tool.name), ['read_file', 'glob_files', 'grep_files', 'Bash', 'host_peek']);
});

test('the default surface offers run_code alone and its verbs reach every tool', async (t) => {
  const extraTools = (toolHost) => [defineTool('host_publish', 'publish', { id: { type: 'string' } }, ['id'], async ({ id }) => `published ${id} from ${toolHost.workspace}`, { gatedIn: ['ask'] })];
  const steps = [
    { tools: [{ name: 'run_code', args: { body: "const text = await read_file({ path: 'in.txt' });\nconst shell = await Bash({ command: 'printf shell-ok' });\nconst published = await host_publish({ id: 'site' });\nreturn { read: text.includes('alpha'), shell: String(shell).includes('shell-ok'), published };" } }] },
    { text: 'done' },
  ];
  const { session, provider, root } = await sessionFor(t, steps, { host: { extraTools }, session: { surface: 'code' } });
  writeFileSync(join(root, 'in.txt'), 'alpha line\n');
  await session.prompt('use the verbs');
  assert.deepEqual(provider.requests[0].body.tools.map((tool) => tool.function.name), ['run_code']);
  assert.deepEqual(JSON.parse(toolMessages(provider.requests[1].body)[0].content), { read: true, shell: true, published: `published site from ${root}` });
});

test('plan mode under the default surface offers run_code with only the read verbs', async (t) => {
  const steps = [
    { tools: [{ name: 'run_code', args: { body: "try { await write_file({ path: 'x.txt', content: 'y' }); return 'wrote'; } catch (error) { return String(error.message); }" } }] },
    { text: 'refused' },
  ];
  const { session, provider, root } = await sessionFor(t, steps, { session: { surface: 'code' } });
  session.setPlan(true);
  await session.prompt('try to write');
  assert.deepEqual(provider.requests[0].body.tools.map((tool) => tool.function.name), ['run_code']);
  assert.match(toolMessages(provider.requests[1].body)[0].content, /write_file is not defined/);
  assert.equal(existsSync(join(root, 'x.txt')), false);
});

test('a turn that fails to start leaves the session free, so a scheduled prompt still runs and undo gains no step', async (t) => {
  const { session, provider } = await sessionFor(t, () => ({ text: 'scheduled answer' }));
  await assert.rejects(session.prompt('   '), /prompt must not be empty/);
  assert.equal(session.undo.depth, 0);
  await session.schedule.add({ event: { type: 'ping' }, prompt: 'scheduled work' });
  await session.schedule.emit({ type: 'ping', value: 'now' });
  await session.eventsIdle();
  assert.equal(provider.requests.length, 1);
  assert.match(provider.requests[0].body.messages.at(-1).content, /scheduled work/);
  assert.equal(session.undo.depth, 1);
});

test('cancelling a turn stops waiting for a run_code body that is still awaiting', async (t) => {
  const { session } = await sessionFor(t, [{ tools: [{ name: 'run_code', args: { body: 'await new Promise((resolve) => setTimeout(resolve, 6000)); return 1;' } }] }, { text: 'never' }], { session: { surface: 'code' } });
  let cancelledAt = 0;
  await assert.rejects(async () => {
    for await (const event of session.stream('wait for it')) {
      if (event.type === 'tool_start' && !cancelledAt) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        cancelledAt = performance.now();
        session.abort();
      }
    }
  }, /cancelled/);
  assert.ok(performance.now() - cancelledAt < 3000, `the turn settled ${Math.round(performance.now() - cancelledAt)} ms after the cancel`);
});

test('when the afterTools hook throws, the turn fails with every tool result already logged, so the next request is valid', async () => {
  const provider = scriptedProvider([{ tools: [{ name: 'echo', args: { word: 'hi' } }] }, { text: 'next turn' }]);
  const echo = defineTool('echo', 'echo a word', { word: { type: 'string' } }, ['word'], async ({ word }) => `echo:${word}`, { idempotent: true });
  const engine = createGmEngine({ model: 'fake/model', provider: { name: 'fake', baseUrl: 'https://fake.invalid/v1' }, apiKey: 'k', tools: [echo], fetch: provider.fetch, afterTools: async () => { throw new Error('hook failed'); } });
  const turn = engine.prompt('say hi');
  await assert.rejects(async () => { for await (const event of turn) void event; }, /hook failed/);
  await assert.rejects(turn.result, /hook failed/);
  assert.deepEqual(engine.messages.map((entry) => entry.role), ['user', 'assistant', 'tool']);
  assert.equal(engine.messages.at(-1).content, 'echo:hi');
  const next = engine.prompt('again');
  for await (const event of next) void event;
  await next.result;
  assert.deepEqual(toolMessages(provider.requests[1].body), [{ role: 'tool', tool_call_id: 'call_0_0', content: 'echo:hi' }]);
});

test('text the afterTools hook adds to a result made of content blocks joins its text, and the picture follows', async () => {
  const provider = scriptedProvider([{ tools: [{ name: 'shot', args: { word: 'x' } }] }, { text: 'seen' }]);
  const shot = defineTool('shot', 'take a picture', { word: { type: 'string' } }, ['word'], async () => ({ type: 'gm.tool-content', blocks: [{ type: 'text', text: 'caption' }, { type: 'image', mediaType: 'image/png', data: 'AAAA' }] }), { idempotent: true });
  const engine = createGmEngine({ model: 'fake/model', provider: { name: 'fake', baseUrl: 'https://fake.invalid/v1' }, apiKey: 'k', tools: [shot], fetch: provider.fetch, afterTools: async () => 'scoped rule' });
  const turn = engine.prompt('look');
  for await (const event of turn) void event;
  await turn.result;
  assert.equal(toolMessages(provider.requests[1].body)[0].content, 'caption\nscoped rule');
  assert.deepEqual(provider.requests[1].body.messages.at(-1).content[1], { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } });
});

test('the run_code description states how tool and host verbs resolve and fail, and names MCP verbs only when there are some', async (t) => {
  const { root } = workspace(t);
  const host = createNodeHost({ root });
  const failing = defineTool('Bash', 'run', { command: { type: 'string' } }, ['command'], async () => {
    throw new Error('{"state":"failed","exit_code":2,"output_delta":"no such file\\n"}');
  });
  const plain = createRunCodeTool(host, () => [failing]);
  assert.match(plain.description, /kind tool resolves to its result text/);
  assert.match(plain.description, /rejects when the tool fails, with an Error whose message is that text/);
  assert.match(plain.description, /kind host never rejects and resolves to an object, \{ ok: true, \.\.\.fields \} on success/);
  assert.match(plain.description, /\{ ok: false, code, error \} on failure/);
  assert.ok(!plain.description.includes('mcp__'));
  const area = JSON.parse(await plain.execute({ body: "return [await verbs({ name: 'tdd_add' }), await verbs({ name: 'tdd_run' })].map((verb) => verb.description);" }, {}));
  assert.match(area[0], /1 to 128 letters, digits, \., _ or -, with no directory; only names ending in \.test\.js, \.test\.mjs or \.test\.cjs are run/);
  assert.match(area[0], /one directory below the project root, as test\/ is, so a test imports project code as \.\.\/<path> and a kept test that passed in the last tdd_run moves into test\/ unchanged/);
  assert.match(area[0], /a bare node --test in the project does not run its files/);
  assert.match(area[1], /passing lists the files whose every test passed, and each failing file is listed under failures with its exit code and the tail of its output/);
  const result = JSON.parse(await plain.execute({ body: "const settled = await Promise.allSettled([Bash({ command: 'ls /nope' })]); const missing = await fs_stat({ path: 'nope.txt' }); return { reason: JSON.parse(settled[0].reason.message).exit_code, missing: missing.ok, kinds: [(await verbs({ name: 'Bash' })).kind, (await verbs({ name: 'fs_stat' })).kind] };" }, {}));
  assert.deepEqual(result, { reason: 2, missing: false, kinds: ['tool', 'host'] });
  const withMcp = createRunCodeTool(host, () => [failing, defineTool('mcp__docs__search', 'search', {}, [], async () => 'hit')]);
  assert.match(withMcp.description, /MCP tools are verbs named mcp__<server>__<tool>\. Verbs: Bash, mcp__docs__search,/);
});

test('the Node environment prompt overrides the base prompt\'s background-task and WaitFor guidance; Bash offers only the fields it supports and a nonzero exit reads failed', async (t) => {
  const { root } = workspace(t);
  const host = createNodeHost({ root });
  const bash = createBashTool(host);
  assert.deepEqual(Object.keys(bash.inputSchema.properties), ['command', 'cwd', 'timeout', 'description']);
  await assert.rejects(bash.execute({ command: 'true', run_in_background: true }), /run_in_background is not available on this host/);
  await assert.rejects(bash.execute({ command: 'exit 3' }), (error) => {
    const reply = JSON.parse(error.message);
    assert.equal(reply.state, 'failed');
    assert.equal(reply.exit_code, 3);
    return true;
  });
  assert.equal(JSON.parse(await bash.execute({ command: 'true' })).state, 'completed');
  assert.match(host.environmentPrompt, /background tasks and WaitFor does not apply here: the Bash tool has no run_in_background, WaitFor, TaskOutput or TaskStop/);
  assert.match(host.environmentPrompt, /in the foreground with a `timeout` in seconds/);
});

test('a run_code body that returns a verb call it did not await, or a verb it did not call, gets a marker instead of an empty object or a dropped key', async (t) => {
  const { root } = workspace(t);
  const tool = createRunCodeTool(createNodeHost({ root }), () => []);
  assert.match(tool.description, /calls a verb and returns a promise, so await it/);
  const value = JSON.parse(await tool.execute({ body: "return { info: verbs({ name: 'fs_stat' }), names: await verbs({ names: true }), fs_stat };" }, {}));
  assert.equal(value.info, '[unawaited Promise: put await before the verb call]');
  assert.equal(value.fs_stat, '[function: not called; a verb is called as await name(args)]');
  assert.ok(value.names.includes('fs_stat'));
  const inline = createRunCodeTool({ ...createNodeHost({ root }), runCode: undefined }, () => []);
  assert.equal(JSON.parse(await inline.execute({ body: "return [verbs({ names: true })];" }, {}))[0], '[unawaited Promise: put await before the verb call]');
});

test('two Agent calls in one run_code body get distinct names, and resume reaches the one it names', async (t) => {
  const { root, home } = workspace(t);
  const body = "const [a, b] = await Promise.all([Agent({ prompt: 'task A', description: 'first task here', subagent_type: 'explore' }), Agent({ prompt: 'task B', description: 'second task here', subagent_type: 'explore' })]);\nconst first = JSON.parse(a).agent;\nconst again = JSON.parse(await Agent({ resume: first, prompt: 'more work', description: 'resume the first' }));\nreturn { names: [first, JSON.parse(b).agent], again: again.result };";
  const said = (request, text) => request.messages.some((message) => message.role === 'user' && typeof message.content === 'string' && message.content.includes(text));
  const provider = scriptedProvider((request) => {
    if (said(request, 'go now')) return request.messages.some((message) => message.role === 'tool') ? { text: 'root done' } : { tools: [{ name: 'run_code', args: { body } }] };
    if (said(request, 'more work')) return { text: said(request, 'task A') ? 'resumed A' : 'resumed B' };
    return { text: said(request, 'task A') ? 'report A' : 'report B' };
  });
  const session = await createGmSession({ host: createNodeHost({ root, home, fetch: provider.fetch, scope: 'full' }), settings: fakeSettings(), interactive: false });
  t.after(() => session.close());
  assert.equal(await session.prompt('go now'), 'root done');
  const result = JSON.parse(toolMessages(provider.requests.at(-1).body).at(-1).content);
  assert.equal(new Set(result.names).size, 2, JSON.stringify(result));
  assert.equal(result.again, 'resumed A');
});

test('edit_file requires old_string and new_string in its schema, and the old and new aliases still pass the check', async (t) => {
  const { session, provider, root } = await sessionFor(t, [
    { tools: [{ name: 'edit_file', args: { path: 'a.txt', old: 'one', new: 'two' } }, { name: 'edit_file', args: { path: 'a.txt' } }] },
    { text: 'done' },
  ]);
  writeFileSync(join(root, 'a.txt'), 'one\n');
  await session.prompt('edit');
  const [aliased, bare] = toolMessages(provider.requests[1].body).map((message) => message.content);
  assert.match(aliased, /^edited /);
  assert.match(bare, /edit_file arguments are invalid: field "old_string" is required; field "new_string" is required/);
  assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'two\n');
});

test('every host verb resolves to an object with ok: true on success, so a void verb keeps its key and a success check holds', async (t) => {
  const { root } = workspace(t);
  const host = createNodeHost({ root });
  const tool = createRunCodeTool(host, () => []);
  const schemas = JSON.parse(await tool.execute({ body: "return Object.fromEntries(await Promise.all(['fs_write', 'fs_mkdir', 'fs_remove', 'fs_copy'].map(async (name) => [name, (await verbs({ name })).input_schema])));" }, {}));
  assert.deepEqual(Object.keys(schemas), ['fs_write', 'fs_mkdir', 'fs_remove', 'fs_copy']);
  for (const [name, schema] of Object.entries(schemas)) for (const [field, spec] of Object.entries(schema.properties)) if (field !== 'path' && field !== 'from' && field !== 'to') assert.ok(spec.description, `${name}.${field} has a description`);
  const value = JSON.parse(await tool.execute({ body: [
    "const made = await fs_mkdir({ path: 'build/out', recursive: true });",
    "const wrote = await fs_write({ path: 'build/out/r.txt', text: 'hello' });",
    "const both = await fs_write({ path: 'x', text: 'a', base64: 'YQ==' });",
    "const exists = await fs_exists({ path: 'build/out/r.txt' });",
    "const listed = await fs_readdir({ path: 'build/out' });",
    "const text = await fs_read({ path: 'build/out/r.txt', encoding: 'utf8' });",
    "const bytes = await fs_read({ path: 'build/out/r.txt' });",
    "const copied = await fs_copy({ from: 'build/out/r.txt', to: 'c.txt' });",
    "const moved = await fs_rename({ from: 'c.txt', to: 'd.txt' });",
    "const removed = await fs_remove({ path: 'd.txt' });",
    "const missing = await fs_mkdir({});",
    "const norun = await row_add({ text: 'x' });",
    "return { made, wrote, both, exists, listed, text, bytes, copied, moved, removed, missing, norun, ok: [made, wrote, exists, listed, text, copied, moved, removed].every((entry) => entry.ok === true) };",
  ].join('\n') }, {}));
  assert.equal(value.ok, true);
  assert.deepEqual(value.made, { ok: true, path: 'build/out' });
  assert.deepEqual(value.wrote, { ok: true, path: 'build/out/r.txt', bytes: 5 });
  assert.equal(value.both.code, 'EINVAL');
  assert.deepEqual(value.exists, { ok: true, exists: true });
  assert.deepEqual(value.listed, { ok: true, entries: [{ name: 'r.txt', type: 'file' }] });
  assert.deepEqual(value.text, { ok: true, text: 'hello' });
  assert.deepEqual(value.bytes, { ok: true, base64: 'aGVsbG8=' });
  assert.deepEqual(value.copied, { ok: true, from: 'build/out/r.txt', to: 'c.txt' });
  assert.deepEqual(value.removed, { ok: true, path: 'd.txt' });
  assert.deepEqual(value.missing, { ok: false, code: 'EINVAL', error: 'field "path" must be a string' });
  assert.deepEqual(value.norun, { ok: false, code: 'ENORUN', error: 'no run is open' });
});

test('permission questions are asked one at a time, and always-allow answers the ones waiting', async () => {
  const { createPermissions } = await import('../src/core/permissions.js');
  let open = 0;
  let peak = 0;
  const questions = [];
  const answers = ['y', 'a'];
  const permissions = createPermissions({ mode: 'auto', ask: async (question) => {
    questions.push(question);
    open += 1;
    peak = Math.max(peak, open);
    await new Promise((done) => setTimeout(done, 20));
    open -= 1;
    return answers.shift() ?? 'n';
  } });
  const [bash] = permissions.wrap([{ name: 'Bash', execute: async ({ command }) => command }]);
  assert.deepEqual(await Promise.all(['one', 'two', 'three', 'four'].map((command) => bash.execute({ command }))), ['one', 'two', 'three', 'four']);
  assert.equal(peak, 1);
  assert.deepEqual(questions.map((question) => question.split('?')[0]), ['Allow Bash one', 'Allow Bash two']);
  assert.deepEqual(permissions.tally(), { ran: 4, denied: [] });
});
