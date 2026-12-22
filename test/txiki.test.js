import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { startProviderServer } from '../src/testing/fake-provider.js';
import { JPEG, SCREEN, WINDOWS, brain, homeOf } from './support/freefall.js';

const run = promisify(execFile);
const TJS = process.env.GM_TJS;
const BUILD = fileURLToPath(new URL('../txiki/build.mjs', import.meta.url));
const options = { skip: TJS ? false : 'set GM_TJS to a tjs executable (built with txiki/patches) to run the txiki single-binary tests' };

let work;
let binary;

const gm = async (args, dir, extra = {}) => {
  const env = { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, ...extra.env };
  try {
    const { stdout, stderr } = await run(binary, args, { cwd: dir, env, timeout: 60000 });
    return { code: 0, stdout, stderr };
  } catch (error) {
    return { code: error.code, stdout: error.stdout, stderr: error.stderr };
  }
};

const project = (name) => {
  const dir = join(work, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'keys.env'), 'OPENROUTER_API_KEY="txiki-secret"\n');
  return dir;
};

const flags = (dir, server, ...rest) => ['--env-file', join(dir, 'keys.env'), '--base-url', server.url, '-m', 'fake/model', '--scope', 'full', ...rest];

before(() => {
  if (!TJS) return;
  work = mkdtempSync(join(tmpdir(), 'gm-lib-txiki-'));
  binary = join(work, process.platform === 'win32' ? 'gm.exe' : 'gm');
  execFileSync(process.execPath, [BUILD, '--tjs', TJS, '--out', binary], { stdio: 'inherit' });
});

after(() => {
  if (work) rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('the compiled binary prints its version and usage', options, async () => {
  const dir = project('basics');
  const version = await gm(['--version'], dir);
  assert.equal(version.code, 0);
  assert.match(version.stdout, /^gm-lib \d+\.\d+\.\d+\n$/);
  const help = await gm(['--help'], dir);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /^usage: gm \[options\] \[prompt\]/);
  const bad = await gm(['--nope'], dir);
  assert.equal(bad.code, 2);
  assert.match(bad.stderr, /unknown option '--nope'/);
});

test('gm -p completes a scripted turn with file and shell tools', options, async () => {
  const dir = project('print');
  writeFileSync(join(dir, 'in.txt'), 'cli input\n');
  const server = await startProviderServer([
    { tools: [{ name: 'read_file', args: { path: 'in.txt' } }, { name: 'Bash', args: { command: 'echo from-shell' } }] },
    { tools: [{ name: 'write_file', args: { path: 'out.txt', content: 'written by gm\n' } }] },
    { tools: [{ name: 'Bash', args: { command: 'cat out.txt' } }] },
    { text: 'finished the cli turn' },
  ]);
  try {
    const { code, stdout, stderr } = await gm(flags(dir, server, '--surface', 'all', '--trace', '-p', 'do it'), dir);
    assert.equal(code, 0);
    assert.equal(stdout, 'finished the cli turn\n');
    assert.match(stderr, /\[read_file in.txt\]\n\[Bash echo from-shell\]\n\[write_file out.txt\]/);
    assert.equal(readFileSync(join(dir, 'out.txt'), 'utf8'), 'written by gm\n');
    assert.equal(server.requests[0].headers.authorization, 'Bearer txiki-secret');
    const toolText = JSON.stringify(server.requests[3].body.messages.filter((message) => message.role === 'tool'));
    assert.match(toolText, /from-shell/);
    assert.match(toolText, /written by gm/);
    assert.ok(!stdout.includes('txiki-secret') && !stderr.includes('txiki-secret'));
  } finally {
    await server.close();
  }
});

test('gm -p under the default surface runs its turn through run_code', options, async () => {
  const dir = project('code');
  writeFileSync(join(dir, 'in.txt'), 'cli input\n');
  const server = await startProviderServer([
    { tools: [{ name: 'run_code', args: { body: "const text = String(await read_file({ path: 'in.txt' }));\nawait write_file({ path: 'out.txt', content: text.toUpperCase() });\nreturn 'copied';" } }] },
    { tools: [{ name: 'run_code', args: { body: "return await Bash({ command: 'cat out.txt' });" } }] },
    { text: 'finished the code turn' },
  ]);
  try {
    const { code, stdout } = await gm(flags(dir, server, '-p', 'do it'), dir);
    assert.equal(code, 0);
    assert.equal(stdout, 'finished the code turn\n');
    assert.match(readFileSync(join(dir, 'out.txt'), 'utf8'), /CLI INPUT/);
    assert.deepEqual(server.requests[0].body.tools.map((tool) => tool.function.name), ['run_code']);
  } finally {
    await server.close();
  }
});

test('sessions persist and gm -p --resume continues one', options, async () => {
  const dir = project('sessions');
  const server = await startProviderServer([{ text: 'first answer' }, { text: 'second answer' }, { text: 'third answer' }]);
  try {
    const first = await gm(flags(dir, server, '--session', 'txiki-one', '-p', 'remember the number forty-two'), dir);
    assert.equal(first.stdout, 'first answer\n');
    const saved = join(dir, '.gm', 'projects');
    assert.ok(existsSync(saved));
    const listed = await gm(['sessions'], dir);
    assert.match(listed.stdout, /txiki-one {2}1 turns/);
    const second = await gm(flags(dir, server, '-r', 'txiki-one', '-p', 'what number?'), dir);
    assert.equal(second.stdout, 'second answer\n');
    const history = JSON.stringify(server.requests[1].body.messages);
    assert.match(history, /remember the number forty-two/);
    assert.match(history, /first answer/);
    const third = await gm(flags(dir, server, '-c', '-p', 'again'), dir);
    assert.equal(third.stdout, 'third answer\n');
    assert.match(JSON.stringify(server.requests[2].body.messages), /second answer/);
    assert.match((await gm(['sessions'], dir)).stdout, /txiki-one {2}3 turns/);
    assert.ok(readdirSync(saved).length > 0);
  } finally {
    await server.close();
  }
});

test('gm -p reads the prompt from piped standard input', options, async () => {
  const dir = project('stdin');
  const server = await startProviderServer([{ text: 'stdin answer' }]);
  try {
    const pending = run(binary, flags(dir, server, '-p'), { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir }, timeout: 60000 });
    pending.child.stdin.end('prompt from a pipe\n');
    const { stdout } = await pending;
    assert.equal(stdout, 'stdin answer\n');
    assert.match(JSON.stringify(server.requests[0].body.messages), /prompt from a pipe/);
  } finally {
    await server.close();
  }
});

test('gm mcp serves run_code over stdio', options, async () => {
  const dir = project('mcp');
  const messages = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'run_code', arguments: { body: "await write_file({ path: 'mcp.txt', content: 'from mcp' });\nreturn await Bash({ command: 'echo mcp-shell' });" } } },
  ];
  const result = spawnSync(binary, ['mcp'], { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir }, input: `${messages.map((message) => JSON.stringify(message)).join('\n')}\n`, encoding: 'utf8', timeout: 60000 });
  assert.equal(result.status, 0);
  const replies = result.stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(replies[0].result.serverInfo.name, 'gm-lib');
  assert.match(replies[1].result.content[0].text, /mcp-shell/);
  assert.equal(readFileSync(join(dir, 'mcp.txt'), 'utf8'), 'from mcp');
});

test('run_code bodies import node built-ins, require them, and a Bash timeout kills the process group', options, async () => {
  const dir = project('modules');
  const esm = "import { join } from 'node:path';\nconst fs = await import('node:fs');\nfs.writeFileSync('esm.txt', join('a', 'b'));\nreturn [typeof process.pid, Buffer.from('hi').toString('hex')];";
  const cjs = "const fs = require('fs');\nconst cp = require('node:child_process');\nreturn [fs.readFileSync('esm.txt', 'utf8'), cp.spawnSync('echo', ['sync-spawn'], { encoding: 'utf8' }).stdout];";
  const slow = "return await Bash({ command: 'sleep 40 & sleep 30', timeout: 1 });";
  const server = await startProviderServer([
    { tools: [{ name: 'run_code', args: { format: 'esm', body: esm } }] },
    { tools: [{ name: 'run_code', args: { body: cjs } }] },
    { tools: [{ name: 'run_code', args: { body: slow } }] },
    { text: 'modules done' },
  ]);
  try {
    const { stdout } = await gm(flags(dir, server, '-p', 'go'), dir);
    assert.equal(stdout, 'modules done\n');
    const results = server.requests[3].body.messages.filter((message) => message.role === 'tool').map((message) => message.content);
    assert.match(results[0], /"number","6869"/);
    assert.match(results[1], /a[\\/]+b/);
    assert.match(results[1], /sync-spawn/);
    assert.match(results[2], /TimeoutExpired/);
  } finally {
    await server.close();
  }
});

test('gm desktop talks to the control channel of Freefall and stops on an interrupt', options, async (t) => {
  const home = homeOf(t);
  assert.deepEqual(await gm(['desktop', 'stop'], home), { code: 1, stdout: '', stderr: 'gm desktop: Freefall is not running\n' });
  const large = Buffer.concat([Buffer.from(JPEG, 'base64'), Buffer.alloc(1_000_000, 7)]);
  let waiting;
  const waits = new Promise((resolve) => {
    waiting = resolve;
  });
  const calls = await brain(t, home, {
    observe: () => ({ value: { ...SCREEN.observe().value, jpeg: large.toString('base64') } }),
    act: ({ lines }) => ({ value: lines.map((line) => `${line} (ok)`) }),
    task_status: () => {
      waiting();
      return new Promise(() => {});
    },
  });
  const { stdout } = await gm(['desktop', 'act', 'click 40 60', 'type "hi"', '--image=shot.jpg'], home);
  const answer = JSON.parse(stdout);
  assert.deepEqual([answer.lines, answer.width, answer.height], [['click 40 60 (ok)', 'type "hi" (ok)'], 800, 600]);
  assert.ok(large.equals(readFileSync(answer.image)));
  assert.deepEqual(calls.map((call) => call.op), ['act', 'observe']);
  if (WINDOWS) return;
  const child = spawn(binary, ['desktop', 'task_status', '7'], { cwd: home, env: { PATH: process.env.PATH, HOME: home }, stdio: 'ignore' });
  const ended = new Promise((resolve) => child.once('exit', resolve));
  await waits;
  child.kill('SIGINT');
  assert.equal(await ended, 130);
});

const hasScript = process.platform === 'linux' && spawnSync('script', ['--version'], { stdio: 'ignore' }).status === 0;

test('the interactive TUI renders under a pty and exits cleanly', { skip: TJS ? (hasScript ? false : 'needs util-linux script') : options.skip }, async () => {
  const dir = project('tui');
  const server = await startProviderServer((body, index) => ({ text: `scripted tui reply ${index}` }));
  try {
    const quote = (value) => `'${value}'`;
    const command = [binary, ...flags(dir, server)].map(quote).join(' ');
    const child = spawn('script', ['-qefc', command, '/dev/null'], { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, TERM: 'xterm-256color' } });
    let screen = '';
    child.stdout.on('data', (chunk) => {
      screen += chunk;
    });
    const finished = new Promise((done) => child.on('close', (code) => done(code)));
    const until = async (pattern) => {
      for (let waited = 0; waited < 20000 && !pattern.test(screen); waited += 50) await new Promise((wait) => setTimeout(wait, 50));
      assert.match(screen, pattern);
    };
    await until(/Run \/help for commands/);
    child.stdin.write('hello there\r');
    await until(/scripted tui reply 0/);
    child.stdin.write('/exit\r');
    assert.equal(await finished, 0);
  } finally {
    await server.close();
  }
});
