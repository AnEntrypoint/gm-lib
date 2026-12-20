import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { main, parseArgs } from '../src/node/cli.js';
import { loadNodeSettings, parseEnvFile, peerEnvironment } from '../src/node/settings.js';
import { gmSettings, resolveProvider } from '../src/index.js';
import { startProviderServer } from '../src/testing/fake-provider.js';

const run = promisify(execFile);
const BIN = fileURLToPath(new URL('../bin/gm.js', import.meta.url));

test('gm -p runs one turn against the provider and exits', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  writeFileSync(join(dir, 'in.txt'), 'cli input\n');
  writeFileSync(join(dir, 'keys.env'), 'OPENROUTER_API_KEY="cli-secret"\n');
  const server = await startProviderServer([
    { tools: [{ name: 'read_file', args: { path: 'in.txt' } }, { name: 'Bash', args: { command: 'echo from-shell' } }] },
    { tools: [{ name: 'write_file', args: { path: 'out.txt', content: 'written by gm\n' } }] },
    { tools: [{ name: 'Bash', args: { command: 'cat out.txt' } }] },
    { text: 'finished the cli turn' },
  ]);
  t.after(() => server.close());
  const { stdout, stderr } = await run(process.execPath, [BIN, '--env-file', join(dir, 'keys.env'), '--base-url', server.url, '-m', 'fake/model', '--surface', 'all', '--scope', 'full', '--trace', '-p', 'do it'], { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir } });
  assert.equal(stdout, 'finished the cli turn\n');
  assert.match(stderr, /\[read_file in.txt\]\n\[Bash echo from-shell\]\n\[write_file out.txt\]/);
  assert.equal(readFileSync(join(dir, 'out.txt'), 'utf8'), 'written by gm\n');
  assert.equal(server.requests[0].headers.authorization, 'Bearer cli-secret');
  assert.ok(!stdout.includes('cli-secret') && !stderr.includes('cli-secret'));
});

test('gm -p under the default surface runs its turn through run_code alone', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  writeFileSync(join(dir, 'in.txt'), 'cli input\n');
  writeFileSync(join(dir, 'keys.env'), 'OPENROUTER_API_KEY="cli-secret"\n');
  const server = await startProviderServer([
    { tools: [{ name: 'run_code', args: { body: "const text = String(await read_file({ path: 'in.txt' }));\nawait write_file({ path: 'out.txt', content: text.toUpperCase() });\nreturn 'copied';" } }] },
    { tools: [{ name: 'run_code', args: { body: "return await Bash({ command: 'cat out.txt' });" } }] },
    { text: 'finished the code turn' },
  ]);
  t.after(() => server.close());
  const { stdout } = await run(process.execPath, [BIN, '--env-file', join(dir, 'keys.env'), '--base-url', server.url, '-m', 'fake/model', '--scope', 'full', '-p', 'do it'], { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir } });
  assert.equal(stdout, 'finished the code turn\n');
  assert.match(readFileSync(join(dir, 'out.txt'), 'utf8'), /CLI INPUT/);
  assert.deepEqual(server.requests[0].body.tools.map((tool) => tool.function.name), ['run_code']);
});

test('gm -p --trace writes each call as it starts, names a run_code body, and keeps the lines when the turn then fails', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-cli-trace-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const server = await startProviderServer([
    { tools: [{ name: 'run_code', args: { body: "return await Bash({ command: 'echo traced' });" } }] },
    { status: 400, error: 'bad request after the tool' },
  ]);
  t.after(() => server.close());
  const failed = await run(process.execPath, [BIN, '--base-url', server.url, '-m', 'fake/model', '--scope', 'full', '--trace', '-p', 'do it'], { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, GM_API_KEY: 'k' } }).then(() => null, (error) => error);
  assert.equal(failed?.code, 1);
  assert.match(failed.stderr, /^\[run_code return await Bash\(\{ command: 'echo traced' \}\);\]\ngm: .*HTTP 400: bad request after the tool/);
});

test('gm check runs from a directory with no git repository', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-nogit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  writeFileSync(join(dir, 'keys.env'), 'OPENROUTER_API_KEY="check-secret"\n');
  const { stdout } = await run(process.execPath, [BIN, '--env-file', join(dir, 'keys.env'), 'check'], { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir } });
  assert.match(stdout, /^gm ready: .*key set; workspace .*; tools list_projects, start, cycle, stop, status, instruct, journal/);
  assert.ok(!stdout.includes('check-secret'));
});

test('gm reports a bad option and its version', async () => {
  await assert.rejects(run(process.execPath, [BIN, '--nope']), (error) => error.code === 2 && /unknown option '--nope'/.test(error.stderr));
  const { stdout } = await run(process.execPath, [BIN, '--version']);
  assert.match(stdout, /^gm-lib \d+\.\d+\.\d+\n$/);
});

test('arguments and .env files parse', () => {
  assert.deepEqual(parseArgs(['-p', 'hello world', '-c']), { words: ['hello world'], print: true, continue: true });
  assert.deepEqual(parseArgs(['--model=x/y', 'fix', 'it']), { words: ['fix', 'it'], model: 'x/y' });
  assert.deepEqual(parseEnvFile('A=1\nexport B="two"\n# c\nC=3 # note\n'), { A: '1', B: 'two', C: '3' });
  assert.deepEqual(parseEnvFile('D="four" # note\nE=\'five six\'  # note\nF="a # b"\n'), { D: 'four', E: 'five six', F: 'a # b' });
  assert.deepEqual(parseArgs(['--print=-x']), { words: ['-x'], print: true });
  const settings = loadNodeSettings({ env: { OPENROUTER_API_KEY: 'k', GM_FALLBACK_MODELS: 'a/b, c/d' } });
  assert.deepEqual(gmSettings(settings), settings);
  assert.deepEqual([settings.providerName, settings.model, settings.baseUrl, settings.fallbacks], ['openrouter', 'auto', 'https://openrouter.ai/api/v1', ['a/b', 'c/d']]);
  const custom = loadNodeSettings({ env: { GM_API_KEY: 'k', GM_BASE_URL: 'https://api.example.test/v1', GM_MODEL: 'm' } });
  assert.equal(resolveProvider(custom).name, 'api.example.test');
  assert.equal(resolveProvider(loadNodeSettings({ env: { GM_BASE_URL: 'https://api.example.test/v1', GM_PROVIDER: 'example', GM_MODEL: 'm' } })).name, 'example');
});

test('superagent peers inherit the root run\'s env file, model and base url', () => {
  const env = peerEnvironment({ PATH: '/bin' }, { envFile: 'keys.env', model: 'm/x', baseUrl: 'http://h/v1' }, '/work');
  assert.deepEqual(env, { PATH: '/bin', GM_ENV_FILE: resolve('/work', 'keys.env'), GM_MODEL: 'm/x', GM_BASE_URL: 'http://h/v1' });
  assert.deepEqual(peerEnvironment({ PATH: '/bin' }, {}), { PATH: '/bin' });
});

test('gm -p keeps a character of a piped prompt whose bytes arrive in two chunks', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-cli-stdin-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const server = await startProviderServer([{ text: 'read it' }]);
  t.after(() => server.close());
  const bytes = Buffer.from('café prompt');
  const stdin = Readable.from([bytes.subarray(0, 4), bytes.subarray(4)]);
  const out = [];
  const sink = { write: (text) => out.push(String(text)), isTTY: false };
  const cwd = process.cwd();
  process.chdir(dir);
  let code;
  try {
    code = await main(['--base-url', server.url, '-m', 'fake/model', '--surface', 'all', '--scope', 'full', '-p'], { stdin, stdout: sink, stderr: sink, env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, GM_API_KEY: 'k' } });
  } finally {
    process.chdir(cwd);
  }
  assert.equal(code, 0, out.join(''));
  assert.equal(server.requests[0].body.messages.find((message) => message.role === 'user').content.split('\n')[0], 'café prompt');
});

test('gm -p exits 77 and names the calls when its permission mode denies them', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-cli-perm-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const env = { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, GM_API_KEY: 'k' };
  const denied = await startProviderServer([
    { tools: [{ name: 'run_code', args: { body: "await write_file({ path: 'out.txt', content: 'x' }); return 'wrote';" } }] },
    { text: 'I could not run it' },
  ]);
  t.after(() => denied.close());
  const code = await run(process.execPath, [BIN, '--base-url', denied.url, '-m', 'fake/model', '--scope', 'full', '--permission-mode', 'auto', '-p', 'do it'], { cwd: dir, env }).then(() => null, (error) => error);
  assert.equal(code?.code, 77);
  assert.equal(code.stdout, 'I could not run it\n');
  assert.match(code.stderr, /^gm: 1 of 1 tool call was denied in auto mode, which cannot ask under -p: run_code\. Pass --permission-mode yolo to allow them, or run gm without -p to be asked\.\n$/);
  assert.equal(existsSync(join(dir, 'out.txt')), false);
  const root = await startProviderServer([
    { tools: [{ name: 'list_projects', args: {} }, { name: 'instruct', args: { name: 'web', prompt: 'run the tests' } }] },
    { text: 'the peer was not instructed' },
  ]);
  t.after(() => root.close());
  const dispatch = await run(process.execPath, [BIN, '--base-url', root.url, '-m', 'fake/model', '--permission-mode', 'auto', '-p', 'do it'], { cwd: dir, env }).then(() => null, (error) => error);
  assert.equal(dispatch?.code, 77);
  assert.match(dispatch.stderr, /^gm: 1 of 2 tool calls were denied in auto mode, which cannot ask under -p: instruct web\./);
  const allowed = await startProviderServer([{ tools: [{ name: 'list_projects', args: {} }] }, { text: 'listed' }]);
  t.after(() => allowed.close());
  const listed = await run(process.execPath, [BIN, '--base-url', allowed.url, '-m', 'fake/model', '--permission-mode', 'auto', '-p', 'do it'], { cwd: dir, env });
  assert.equal(listed.stdout, 'listed\n');
  assert.equal(listed.stderr, '');
});
