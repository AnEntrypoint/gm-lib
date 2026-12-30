import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createGmHostTools } from '../src/library.js';
import { callModel, gmSettings, requestBody, resolveProvider } from '../src/core/provider.js';
import { createFreefall, createNodeDesktop, freefallArgs, freefallClientArgs, freefallPlanner, runDesktop } from '../src/node/freefall.js';
import { createNodeHost } from '../src/node/index.js';
import { JPEG, SCREEN, WINDOWS, brain, homeOf } from './support/freefall.js';

const run = promisify(execFile);
const BIN = fileURLToPath(new URL('../bin/gm.js', import.meta.url));

const toolsOf = (home, options) => createGmHostTools(createNodeHost({ root: home, home, env: { PATH: '' }, ...options }));
const named = (tools, name) => tools.find((tool) => tool.name === name);

test('desktop observe answers with the size and the picture, and run_code hands the picture on beside its value', async (t) => {
  const home = homeOf(t);
  await brain(t, home, SCREEN);
  const tools = toolsOf(home);
  const picture = { type: 'image', mediaType: 'image/jpeg', data: JPEG };
  const seen = await named(tools, 'desktop').execute({ op: 'observe' }, {});
  assert.deepEqual(JSON.parse(seen.blocks[0].text), { seq: 7, width: 800, height: 600, mode: 'dry-run', label: 'Listening' });
  assert.deepEqual(seen.blocks[1], picture);
  const inBody = await named(tools, 'run_code').execute({ body: "return JSON.parse(await desktop({ op: 'observe' })).width;" }, {});
  assert.deepEqual(inBody, { type: 'gm.tool-content', blocks: [{ type: 'text', text: '800' }, picture] });
  const many = await named(tools, 'run_code').execute({ body: "for (let i = 0; i < 6; i++) await desktop({ op: 'observe' });" }, {});
  assert.equal(many.blocks.length, 5);
  assert.deepEqual(JSON.parse(many.blocks[0].text), { value: null, pictures_dropped: 2 });
});

test('a Freefall that wants the token it wrote is reached with it, and not started a second time', async (t) => {
  const home = homeOf(t);
  await brain(t, home, SCREEN, { token: 'a'.repeat(64) });
  let starts = 0;
  const client = createFreefall({ home, start: async () => `started ${starts += 1} more`, startMs: 2000 });
  assert.equal((await client('observe')).seq, 7);
  assert.equal(starts, 0);
});

test('desktop act runs the lines and shows the screen after them; an error of Freefall is the error of the tool', async (t) => {
  const home = homeOf(t);
  const calls = await brain(t, home, { ...SCREEN, act: ({ lines }) => (lines[0] === 'nonsense' ? { error: 'invalid command batch' } : { value: lines.map((line) => `${line} (ok)`) }) });
  const desktop = named(toolsOf(home), 'desktop');
  const { blocks } = await desktop.execute({ op: 'act', lines: ['click 40 60', 'type "hi"'] }, {});
  assert.deepEqual(JSON.parse(blocks[0].text).lines, ['click 40 60 (ok)', 'type "hi" (ok)']);
  assert.equal(blocks[1].data, JPEG);
  assert.deepEqual(calls.map((call) => call.op), ['act', 'observe']);
  await assert.rejects(desktop.execute({ op: 'act', lines: ['nonsense'] }, {}), /^Error: Freefall: invalid command batch$/);
  await assert.rejects(desktop.execute({ op: 'act' }, {}), /desktop act needs "lines"/);
});

test('desktop run_task answers when the task ended, and stops it when the call is aborted', async (t) => {
  const home = homeOf(t);
  let asked = 0;
  const task = (state) => ({ value: { task_id: 5, title: 'x', state, notes: [], origin: 'model', outcome: state === 'done' ? 'completed' : null } });
  const calls = await brain(t, home, { run_task: () => task('active'), task_status: () => task(++asked === 2 ? 'done' : 'active'), stop: () => ({ value: { stopped: true } }) });
  const desktop = named(toolsOf(home), 'desktop');
  assert.equal(JSON.parse(await desktop.execute({ op: 'run_task', text: 'open notes', mode: 'background' }, {})).outcome, 'completed');
  assert.deepEqual(calls[0], { op: 'run_task', text: 'open notes', mode: 'background' });
  const controller = new AbortController();
  const pending = desktop.execute({ op: 'run_task', text: 'more' }, { signal: controller.signal });
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(calls.at(-1).op, 'stop');
});

test('calls made while Freefall is down start it once and wait for a connected app and its first picture', async (t) => {
  const home = homeOf(t);
  let starts = 0;
  let offline = 2;
  let calls;
  const client = createFreefall({ home, start: async () => {
    starts += 1;
    calls = await brain(t, home, { tasks: () => (offline-- > 0 ? { offline: true } : { value: [] }), set_mode: ({ mode }) => ({ value: { mode } }) });
    return new Promise(() => {});
  } });
  await assert.rejects(client('stop'), /^Error: Freefall is not running$/);
  assert.equal(starts, 0);
  assert.deepEqual(await Promise.all([client('set_mode', { mode: 'guide' }), client('set_mode', { mode: 'guide' })]), [{ mode: 'guide' }, { mode: 'guide' }]);
  assert.equal(starts, 1);
  assert.deepEqual(calls.slice(-4).map((call) => call.op), ['tasks', 'observe', 'set_mode', 'set_mode']);
});

test('the errors name what is missing: the program, the app, or what the program said before it ended', async (t) => {
  const home = homeOf(t);
  await assert.rejects(createFreefall({ home })('observe'), /Freefall is not running: open the Freefall app/);
  await assert.rejects(createFreefall({ home, clientMs: 10, start: async () => 'Freefall ended with exit code 2: port in use' })('observe'), /exit code 2: port in use/);
  await assert.rejects(createFreefall({ home, startMs: 10, start: () => new Promise(() => {}) })('observe'), /did not start within 0.01 s/);
  await assert.rejects(createNodeDesktop({ home, env: { PATH: home }, settings: () => gmSettings({ model: 'auto' }) })('observe'), /There is no freefall command on this computer/);
  await assert.rejects(createNodeDesktop({ home, env: {}, settings: () => gmSettings({ model: 'm', baseUrl: 'ftp://x' }) })('observe'), /must use https/);
  await brain(t, home, { tasks: () => ({ offline: true }) });
  await assert.rejects(createFreefall({ home, clientMs: 10 })('tasks'), /no app is connected to it: open the Freefall app/);
});

test('the model of gm becomes the model of Freefall, with the key only in its environment', () => {
  const planner = (settings) => freefallPlanner(resolveProvider(gmSettings(settings)), 'k');
  assert.deepEqual(planner({ baseUrl: 'https://openrouter.ai/api/v1', model: 'a/b:free' }), { spec: 'openrouter:a/b:free', env: { FREEFALL_OPENROUTER_BASE_URL: 'https://openrouter.ai/api/v1', OPENROUTER_API_KEY: 'k' } });
  assert.deepEqual(planner({ baseUrl: 'https://api.deepseek.com/v1/', model: 'd' }), { spec: 'deepseek:d', env: { FREEFALL_DEEPSEEK_BASE_URL: 'https://api.deepseek.com/v1', DEEPSEEK_API_KEY: 'k' } });
  assert.deepEqual(planner({ baseUrl: 'http://localhost:1234/v1', model: 'm' }), { spec: 'openai-compatible:m', env: { FREEFALL_OPENAI_COMPATIBLE_BASE_URL: 'http://localhost:1234/v1', OPENAI_COMPATIBLE_API_KEY: 'k' } });
  assert.deepEqual(planner({ baseUrl: 'https://api.anthropic.com/v1', protocol: 'anthropic-messages', model: 'c' }), { spec: 'anthropic:c', env: { FREEFALL_ANTHROPIC_BASE_URL: 'https://api.anthropic.com/v1', ANTHROPIC_API_KEY: 'k' } });
  assert.deepEqual(freefallArgs({ planner: 'x:y', decider: 'local' }), ['serve', '--host', '127.0.0.1', '--port', '8765', '--only-named-hosted', '--app-provider', 'x:y', '--decider', 'local']);
});

test('gm starts the freefall on PATH with the model settings, and reports how it ended', { skip: WINDOWS && 'the stand-in program is a shell script' }, async (t) => {
  const home = homeOf(t);
  const bin = join(home, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'freefall'), `#!/bin/sh\necho "$@" > "${home}/args"\nprintf %s "$OPENAI_COMPATIBLE_API_KEY" > "${home}/key"\necho "$FREEFALL_MAX_TOKENS $FREEFALL_MAX_TURNS" > "${home}/room"\necho 'port 8765 is in use' >&2\nexit 2\n`);
  chmodSync(join(bin, 'freefall'), 0o755);
  const env = { PATH: [bin, process.env.PATH].join(delimiter), HOME: home, GM_API_KEY: 'k-1', GM_MODEL: 'chat', GM_DESKTOP_MODEL: 'sees', GM_BASE_URL: 'https://example.com/v1', FREEFALL_MAX_TURNS: '7' };
  await assert.rejects(run(process.execPath, [BIN, 'desktop', 'observe'], { env, cwd: home }), (error) => {
    assert.equal(error.code, 1);
    assert.equal(error.stderr, 'gm desktop: Freefall ended with exit code 2: port 8765 is in use\n');
    return true;
  });
  assert.equal(readFileSync(join(home, 'args'), 'utf8'), 'serve --host 127.0.0.1 --port 8765 --only-named-hosted --app-provider openai-compatible:sees\n');
  assert.equal(readFileSync(join(home, 'key'), 'utf8'), 'k-1');
  assert.equal(readFileSync(join(home, 'room'), 'utf8'), '8000 7\n');
});

const BRAIN_STUB = `#!${process.execPath}
const { existsSync, writeFileSync } = require('node:fs');
const { createServer } = require('node:net');
const at = process.env.STUB;
writeFileSync(at + '/brain', JSON.stringify({ args: process.argv.slice(2), token: process.env.FREEFALL_OWNER_TOKEN, pid: process.pid }));
createServer({ allowHalfOpen: true }, (socket) => socket.once('data', (data) => {
  const { op } = JSON.parse(data);
  const value = op === 'observe' ? { jpeg: '${JPEG}', seq: 1, label: 'Listening', mode: 'background', elements: ['#1 button "Go" @1,1'] } : [];
  socket.end(JSON.stringify(existsSync(at + '/client') ? { value } : { offline: true }) + '\\n');
})).listen(process.env.HOME + '/.freefall/control-8765.sock');
`;
const CLIENT_STUB = `#!${process.execPath}
require('node:fs').writeFileSync(process.env.STUB + '/client', JSON.stringify({ args: process.argv.slice(2), token: process.env.FREEFALL_OWNER_TOKEN, url: process.env.FREEFALL_OWNER_BRAIN, pid: process.pid }));
setInterval(() => {}, 1000);
`;

const stubs = (t, programs) => {
  let home;
  t.after(async () => {
    for (const name of ['brain', 'client']) {
      if (!existsSync(join(home, name))) continue;
      const { pid } = JSON.parse(readFileSync(join(home, name), 'utf8'));
      process.kill(pid);
      for (;;) {
        try {
          process.kill(pid, 0);
        } catch (error) {
          if (error.code !== 'ESRCH') throw error;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
  });
  home = homeOf(t);
  const bin = join(home, 'bin');
  mkdirSync(bin);
  for (const [name, text] of Object.entries(programs)) {
    writeFileSync(join(bin, name), text);
    chmodSync(join(bin, name), 0o755);
  }
  return { home, env: { PATH: bin, HOME: home, STUB: home }, settings: () => gmSettings({ model: 'auto' }) };
};

test('on Linux gm starts the brain and a client that stays connected, proving to each other that gm started both', { skip: WINDOWS && 'the stand-in programs are scripts' }, async (t) => {
  const { home, env, settings } = stubs(t, { freefall: BRAIN_STUB, 'freefall-linux': CLIENT_STUB });
  const desktop = createNodeDesktop({ home, env: { ...env, GM_DESKTOP_APP: 'gedit', FREEFALL_OWNER_TOKEN: 'from-outside' }, settings, platform: 'linux' });
  const { answer } = await runDesktop(desktop, { op: 'observe' });
  assert.deepEqual(answer.elements, ['#1 button "Go" @1,1']);
  const [brain, client] = ['brain', 'client'].map((name) => JSON.parse(readFileSync(join(home, name), 'utf8')));
  assert.equal(brain.args[0], 'serve');
  assert.deepEqual(client.args, ['--brain', 'ws://127.0.0.1:8765/v1/session', '--stay', '--mode', 'background', '--private', 'gedit']);
  assert.match(brain.token, /^[0-9a-f]{64}$/);
  assert.equal(client.token, brain.token);
  assert.equal(client.url, 'ws://127.0.0.1:8765/v1/session');
  assert.deepEqual(freefallClientArgs({ port: 9 }), ['--brain', 'ws://127.0.0.1:9/v1/session', '--stay']);
});

test('on Linux the errors say which program is missing or cannot stay connected, and what a client said', { skip: WINDOWS && 'the stand-in programs are scripts' }, async (t) => {
  const rejects = async (programs, pattern) => {
    const { home, env, settings } = stubs(t, programs);
    await assert.rejects(createNodeDesktop({ home, env, settings, platform: 'linux' })('observe'), pattern);
  };
  await rejects({ freefall: BRAIN_STUB }, /There is no freefall-linux command/);
  await rejects({ freefall: '#!/bin/sh\necho "unknown argument serve" >&2\nexit 2\n' }, /AppImage, which has no serve command/);
  await rejects({ freefall: BRAIN_STUB, 'freefall-linux': '#!/bin/sh\necho "unknown argument --stay" >&2\nexit 2\n' }, /has no --stay/);
  await rejects({ freefall: BRAIN_STUB, 'freefall-linux': '#!/bin/sh\necho "error: no screen sent: add --yes" >&2\nexit 1\n' }, /Freefall's client ended with exit code 1: error: no screen sent: add --yes/);
});

test('gm desktop writes the picture to a file and prints the rest as JSON', async (t) => {
  const home = homeOf(t);
  await brain(t, home, SCREEN);
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home };
  const { stdout } = await run(process.execPath, [BIN, 'desktop', 'observe', '--image', 'shot.jpg'], { env, cwd: home });
  const answer = JSON.parse(stdout);
  assert.equal(answer.width, 800);
  assert.equal(readFileSync(answer.image).toString('base64'), JPEG);
  if (!WINDOWS) assert.equal(statSync(answer.image).mode & 0o777, 0o600);
  await assert.rejects(run(process.execPath, [BIN, 'desktop', 'act'], { env, cwd: home }), (error) => error.code === 2 && /usage: gm desktop/.test(error.stderr));
  assert.equal(existsSync(join(home, '.gm', 'desktop.jpg')), false);
});

test('gm mcp answers with the screen as an image content, from its desktop tool and from a run_code that looked', async (t) => {
  const home = homeOf(t);
  await brain(t, home, SCREEN);
  const child = spawn(process.execPath, [BIN, 'mcp'], { cwd: home, env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home }, stdio: ['pipe', 'pipe', 'inherit'] });
  const ended = new Promise((resolve) => child.once('exit', resolve));
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  const calls = [{ name: 'run_code', arguments: { body: "return JSON.parse(await desktop({ op: 'observe' })).height;" } }, { name: 'desktop', arguments: { op: 'observe' } }];
  child.stdin.end(calls.map((params, id) => `${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params })}\n`).join(''));
  await ended;
  const [ran, looked] = output.trim().split('\n').map((line) => JSON.parse(line).result.content);
  const picture = { type: 'image', data: JPEG, mimeType: 'image/jpeg' };
  assert.deepEqual(ran, [{ type: 'text', text: '600' }, picture]);
  assert.equal(JSON.parse(looked[0].text).height, 600);
  assert.deepEqual(looked[1], picture);
});

const conversation = [{ role: 'user', content: 'look' }, { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'desktop', input: {} }, { id: 'c2', name: 'desktop', input: {} }] }, ...['c1', 'c2'].map((id) => ({ role: 'tool', id, name: 'desktop', content: [{ type: 'text', text: id }, { type: 'image', mediaType: 'image/jpeg', data: id }] }))];

test('a model that takes no pictures gets the turn again with a note in their place, and later turns at once', async () => {
  const provider = resolveProvider(gmSettings({ baseUrl: 'https://blind.invalid/v1', model: 'text' }));
  const bodies = [];
  const fetch = async (url, { body }) => {
    bodies.push(JSON.parse(body));
    if (body.includes('image_url')) return new Response(JSON.stringify({ error: { message: 'text is not a multimodal model' } }), { status: 400 });
    return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  for (let turn = 0; turn < 2; turn++) assert.equal((await callModel({ provider, apiKey: 'k', system: '', messages: conversation, tools: [], fetch })).text, 'ok');
  assert.equal(bodies.length, 3);
  assert.deepEqual(bodies[2].messages.at(-1), { role: 'tool', tool_call_id: 'c2', content: 'c2\n[a picture was left out: this model takes no pictures]' });
});

test('the pictures of a chat model\'s tool results follow all of them in one user message', () => {
  const provider = resolveProvider(gmSettings({ baseUrl: 'https://x.invalid/v1', model: 'm' }));
  const { messages } = requestBody({ provider, system: '', messages: conversation, tools: [] });
  assert.deepEqual(messages.map((message) => message.role), ['user', 'assistant', 'tool', 'tool', 'user']);
  assert.equal(messages[2].content, 'c1');
  assert.deepEqual(messages[4].content.slice(1).map((part) => part.image_url.url), ['data:image/jpeg;base64,c1', 'data:image/jpeg;base64,c2']);
});
