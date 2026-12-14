import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { startProviderServer } from '../src/testing/fake-provider.js';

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
  if (work) rmSync(work, { recursive: true, force: true });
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
