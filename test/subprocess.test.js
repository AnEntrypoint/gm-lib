import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createNodeBash, createNodeHost } from '../src/node/index.js';
import { OutputCollector, boundedText, childEnv, createProcessInspector, linuxProcessGroupHasLiveMembers, scrubbedParentEnv, spawnSubprocess } from 'gm-lib/node/subprocess';
import { createBashTool } from '../src/core/shell-tools.js';
import { createGmHostTools } from '../src/core/tools.js';

const posix = process.platform !== 'win32';
const linux = process.platform === 'linux';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const dead = (pid) => {
  if (linux) {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      return /^[ZXx]$/.test(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0]);
    } catch {
      return true;
    }
  }
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
};

const until = async (check, ms = 5000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await sleep(20);
  }
  return false;
};

const secrets = { GM_API_KEY: 'sk-gm-secret-value', OPENROUTER_API_KEY: 'sk-or-secret-value', OPENROUTER_KEY: 'sk-or2', GH_TOKEN: 'ghp-token-value', DB_PASSWORD: 'hunter2', CLIENT_SECRET: 'shh', Api_Key: 'mixed-case', VISIBLE_SETTING: 'visible-value' };

test('scrubbedParentEnv drops names containing KEY, TOKEN, SECRET or PASSWORD, in any case', () => {
  const env = scrubbedParentEnv({ ...secrets, PATH: '/bin', EMPTY: undefined });
  assert.deepEqual(Object.keys(env).sort(), ['PATH', 'VISIBLE_SETTING']);
  assert.deepEqual(scrubbedParentEnv({ GM_HOME: 'x', FREDDIE_X: 'y', PATH: '/bin' }, { dropPrefixes: ['freddie_'] }), { GM_HOME: 'x', PATH: '/bin' });
  assert.deepEqual(childEnv({ GM_API_KEY: 'explicit' }, { parentEnv: secrets }), { VISIBLE_SETTING: 'visible-value', GM_API_KEY: 'explicit' });
  assert.equal(childEnv({}, { parentEnv: secrets, scrub: false }).GM_API_KEY, secrets.GM_API_KEY);
});

test('a command that prints env does not see the key variables of the parent environment', { skip: !posix }, async () => {
  const { bash } = createNodeBash({ root: process.cwd(), env: { ...process.env, ...secrets } });
  const { output, exitCode } = await bash('env');
  assert.equal(exitCode, 0);
  for (const value of Object.values(secrets).filter((value) => value !== 'visible-value')) assert.ok(!output.includes(value), `${value} leaked`);
  assert.doesNotMatch(output, /GM_API_KEY|OPENROUTER_API_KEY|GH_TOKEN|DB_PASSWORD/);
  assert.match(output, /VISIBLE_SETTING=visible-value/);
});

test('the default environment is the process environment, scrubbed', { skip: !posix }, async () => {
  const saved = process.env.GM_API_KEY;
  process.env.GM_API_KEY = 'sk-live-process-secret';
  try {
    const { bash } = createNodeBash({ root: process.cwd() });
    const { output } = await bash('env');
    assert.ok(!output.includes('sk-live-process-secret'));
    const host = createNodeHost({ root: process.cwd() });
    assert.ok(!(await host.bash('printenv GM_API_KEY; echo done')).output.includes('sk-live'));
    const open = createNodeBash({ root: process.cwd(), scrubEnv: false });
    assert.match((await open.bash('printenv GM_API_KEY')).output, /sk-live-process-secret/);
  } finally {
    if (saved === undefined) delete process.env.GM_API_KEY;
    else process.env.GM_API_KEY = saved;
  }
});

test('a Bash tool call that prints env returns no key variable', { skip: !posix }, async () => {
  const host = createNodeHost({ root: process.cwd(), env: { ...process.env, ...secrets } });
  const tool = createBashTool(host);
  const reply = await tool.execute({ command: 'env' });
  assert.ok(!reply.includes('sk-gm-secret-value'));
  assert.ok(!reply.includes('hunter2'));
});

test('command output past the bound returns head and tail text with a spill note, and the full output is on disk', { skip: !posix }, async () => {
  const { bash } = createNodeBash({ root: process.cwd() });
  const result = await bash("i=0; while [ $i -lt 60 ]; do head -c 100000 /dev/zero | tr '\\0' 'a'; echo; i=$((i+1)); done; echo THE-END");
  assert.equal(result.exitCode, 0);
  assert.ok(result.output.length < 1.2 * 1024 * 1024, `output was ${result.output.length} characters`);
  assert.ok(result.output.length > 512 * 1024);
  assert.match(result.output, /bytes omitted/);
  assert.match(result.output, /THE-END\n\n\[\d+ bytes of output; full output saved to (.+\.log)\]$/);
  const path = /full output saved to (.+\.log)\]$/.exec(result.output)[1];
  assert.ok(path.startsWith(tmpdir()));
  const total = Number(/\[(\d+) bytes of output/.exec(result.output)[1]);
  assert.equal(total, 60 * 100001 + 'THE-END\n'.length);
  assert.equal(statSync(path).size, total);
  assert.match(readFileSync(path, 'utf8').slice(-8), /THE-END/);
  rmSync(path);
});

test('more than 5 MB of output stays bounded and keeps the end', { skip: !posix }, async () => {
  const { bash } = createNodeBash({ root: process.cwd() });
  const result = await bash("yes 0123456789abcdef | head -c 6000000; printf 'LAST-LINE'");
  assert.ok(result.output.length < 1.2 * 1024 * 1024);
  assert.match(result.output, /LAST-LINE\n\[6000009 bytes of output; full output saved to /);
  const path = /saved to (.+\.log)\]$/.exec(result.output)?.[1];
  assert.ok(path && existsSync(path));
  assert.equal(statSync(path).size, 6000009);
  rmSync(path);
});

test('a small output is returned as it is, stdout and stderr in one stream', { skip: !posix }, async () => {
  const { bash } = createNodeBash({ root: process.cwd() });
  const result = await bash('echo one; echo two >&2; echo three; exit 3');
  assert.equal(result.exitCode, 3);
  assert.deepEqual(result.output.split('\n').sort(), ['', 'one', 'three', 'two']);
  assert.deepEqual(await bash('{ echo one; echo two >&2; } 2>&1'), { output: 'one\ntwo\n', exitCode: 0 });
});

test('output past the spill cap keeps the bound and says no full copy was kept', { skip: !posix }, async () => {
  const { bash } = createNodeBash({ root: process.cwd(), maxOutputBytes: 10000, maxSpillBytes: 20000 });
  const { output } = await bash("yes abcdefgh | head -c 100000");
  assert.ok(output.length < 10500);
  assert.match(output, /\[100000 bytes of output; no full copy was kept\]$/);
});

test('the collector keeps a head and a tail window and reads from an offset', () => {
  const collector = new OutputCollector(10, undefined, 'x', tmpdir(), 4);
  for (const text of ['abcd', 'efgh', 'ijkl', 'mnop']) collector.push(Buffer.from(text));
  const result = collector.finalize();
  assert.equal(result.head, 'abcd');
  assert.equal(result.tail, 'klmnop');
  assert.equal(result.omittedBytes, 6);
  assert.equal(result.truncated, true);
  assert.equal(boundedText(result), 'abcd\n... 6 bytes omitted ...\nklmnop\n[16 bytes of output; no full copy was kept]');
  assert.deepEqual({ ...collector.readFrom(0), spillPath: undefined }, { text: 'abcdklmnop', nextOffset: 16, lossy: true, spillPath: undefined });
  assert.deepEqual(collector.readFrom(12), { text: 'mnop', nextOffset: 16, lossy: false });
  const whole = new OutputCollector(100, undefined, 'x', tmpdir());
  whole.push(Buffer.from('hello'));
  assert.equal(boundedText(whole.finalize()), 'hello');
  assert.deepEqual(whole.readFrom(2), { text: 'llo', nextOffset: 5, lossy: false });
});

test('a collector with no head window keeps only the tail, as Freddie does', () => {
  const collector = new OutputCollector(5, undefined, 'x', tmpdir());
  collector.push(Buffer.from('abcdefgh'));
  assert.equal(collector.finalize().text, 'defgh');
});

test('aborting kills the whole process group, a backgrounded child included', { skip: !posix }, async () => {
  const controller = new AbortController();
  const handle = spawnSubprocess({ argv: ['sh', '-c', 'sleep 30 & echo $!; wait'], graceMs: 2000, drainMs: 200, signal: controller.signal, stdio: { stdin: 'ignore', stdout: { maxBytes: 1000 }, stderr: 'merge' } });
  assert.ok(await until(() => /^\d+\n/.test(handle.collected.stdout.finalize().text)));
  const grandchild = Number(handle.collected.stdout.finalize().text.trim());
  assert.ok(!dead(grandchild));
  assert.equal(handle.alive(), true);
  controller.abort();
  const started = Date.now();
  const outcome = await handle.done;
  assert.equal(outcome.signal ?? outcome.exitCode, outcome.signal ?? 143);
  assert.equal(await handle.waitForExit(), true);
  assert.ok(Date.now() - started < 3000);
  assert.equal(handle.alive(), false);
  assert.ok(await until(() => dead(grandchild)), 'the backgrounded sleep is still running');
  assert.ok(await until(() => dead(handle.pid)));
  if (linux) assert.notEqual(linuxProcessGroupHasLiveMembers(handle.pid), true);
});

test('a process that ignores SIGTERM is killed with SIGKILL after the grace period', { skip: !posix }, async () => {
  const handle = spawnSubprocess({ argv: ['sh', '-c', "trap '' TERM; echo ready; while :; do sleep 0.1; done"], graceMs: 300, drainMs: 100, stdio: { stdin: 'ignore', stdout: { maxBytes: 100 }, stderr: 'merge' } });
  assert.ok(await until(() => handle.collected.stdout.finalize().text.includes('ready')));
  const started = Date.now();
  handle.terminate();
  const outcome = await handle.done;
  const elapsed = Date.now() - started;
  assert.equal(outcome.signal, 'SIGKILL');
  assert.ok(elapsed >= 250, `killed after ${elapsed} ms, before the grace`);
  assert.ok(elapsed < 3000);
  assert.equal(await handle.waitForExit(), true);
});

test('spawnSubprocess refuses a bad grace, an empty argv and an already aborted signal', () => {
  assert.throws(() => spawnSubprocess({ argv: ['true'], graceMs: 0 }), /graceMs must be a positive finite number/);
  assert.throws(() => spawnSubprocess({ argv: [''], graceMs: 10 }), /non-empty program name/);
  const controller = new AbortController();
  controller.abort('stop');
  assert.throws(() => spawnSubprocess({ argv: ['true'], graceMs: 10, signal: controller.signal }), /aborted before spawn: stop/);
});

test('a missing program rejects done with the spawn error and the bash call reports 127', { skip: !posix }, async () => {
  const handle = spawnSubprocess({ argv: ['gm-no-such-program'], graceMs: 100 });
  await assert.rejects(handle.done, /ENOENT/);
  const { bash } = createNodeBash({ root: process.cwd(), shell: 'gm-no-such-shell' });
  const result = await bash('echo hi');
  assert.equal(result.exitCode, 127);
  assert.match(result.output, /ENOENT/);
});

test('cancelBash ends a running call with the SIGTERM exit code and stopOrphans stops a leftover background process', { skip: !posix }, async () => {
  const { bash, cancelBash, stopOrphans } = createNodeBash({ root: process.cwd() });
  const running = bash('sleep 30 & wait');
  await sleep(150);
  cancelBash();
  const result = await running;
  assert.equal(result.exitCode, 143);
  const since = Date.now() - 1;
  const left = await bash('sleep 30 >/dev/null 2>&1 & echo $!');
  const child = Number(left.output.trim());
  assert.ok(!dead(child));
  const stopped = stopOrphans(since);
  assert.equal(stopped.length, 1);
  assert.ok(await until(() => dead(child)), 'the orphan survived stopOrphans');
  assert.deepEqual(stopOrphans(since), []);
});

test('the call resolves shortly after the shell exits even when a background child holds the pipe', { skip: !posix }, async () => {
  const { bash, stopOrphans } = createNodeBash({ root: process.cwd() });
  const started = Date.now();
  const result = await bash('sleep 30 & echo started');
  assert.equal(result.output, 'started\n');
  assert.ok(Date.now() - started < 2000);
  stopOrphans(0);
});

const procFixture = (entries) => ({
  readDir: () => Object.keys(entries),
  readFile: (path) => {
    const match = /^\/proc\/(\d+)\/stat$/.exec(path);
    if (match === null || entries[match[1]] === undefined) throw new Error('ENOENT');
    return entries[match[1]];
  },
});

const stat = (pid, state, ppid, pgrp, session = pgrp, tpgid = pgrp) => `${pid} (a b) ${state} ${ppid} ${pgrp} ${session} 0 ${tpgid} 0 0 0 0 0 0 0 0 0 20 0 1 0 ${1000 + pid} 0 0`;

test('process group liveness ignores zombies and reports undefined when no member is visible', () => {
  const fixture = procFixture({ 10: stat(10, 'Z', 1, 10), 11: stat(11, 'Z', 10, 10), 12: stat(12, 'S', 1, 99) });
  assert.equal(linuxProcessGroupHasLiveMembers(10, fixture), false);
  assert.equal(linuxProcessGroupHasLiveMembers(99, fixture), true);
  assert.equal(linuxProcessGroupHasLiveMembers(55, fixture), undefined);
  assert.equal(linuxProcessGroupHasLiveMembers(10, { readDir: () => { throw new Error('no /proc'); }, readFile: () => '' }), undefined);
});

test('the Linux inspector lists a process tree and a session, finds the foreground group and tests liveness', () => {
  const fixture = procFixture({ 20: stat(20, 'S', 1, 20, 20, 21), 21: stat(21, 'S', 20, 21, 20), 22: stat(22, 'S', 21, 21, 20), 30: stat(30, 'S', 1, 30) });
  const inspector = createProcessInspector('linux', 'x64', fixture);
  assert.deepEqual(inspector.processTree(20).map((entry) => entry.pid), [22, 21, 20]);
  assert.deepEqual(inspector.processSession(20).map((entry) => entry.pid), [20, 21, 22]);
  assert.equal(inspector.foregroundPgid(20), 21);
  assert.equal(inspector.isAlive({ pid: 30, started: '1030' }), true);
  assert.equal(inspector.isAlive({ pid: 30, started: '999' }), false);
  assert.equal(inspector.isAlive({ pid: 31, started: '1' }), false);
  assert.throws(() => createProcessInspector('win32'), /unsupported on platform win32/);
});

test('the Linux inspector sees a process group blocked reading stdin through its syscall file', () => {
  const entries = { 40: stat(40, 'S', 1, 40), 41: stat(41, 'S', 40, 40), 42: stat(42, 'S', 1, 42) };
  const syscalls = { '40': '1 0x1 0x2 0x3 0x4 0x5 0x6 0x0', '41': '0 0x0 0x7f00 0x10 0x0 0x0 0x0 0x0', '42': '0 0x0 0x0 0x0 0x0 0x0 0x0 0x0' };
  const fixture = {
    ...procFixture(entries),
    readDir: (path) => (path === '/proc' ? Object.keys(entries) : /^\/proc\/\d+\/task$/.test(path) ? [path.split('/')[2]] : []),
    readFile: (path) => {
      const task = /^\/proc\/(\d+)\/task\/\d+\/syscall$/.exec(path);
      if (task !== null) return syscalls[task[1]];
      return procFixture(entries).readFile(path);
    },
  };
  const inspector = createProcessInspector('linux', 'x64', fixture);
  assert.equal(inspector.isStdinWaiting(40), true);
  assert.equal(inspector.isStdinWaiting(42), true);
  assert.equal(inspector.isStdinWaiting(99), false);
  assert.equal(createProcessInspector('linux', 'ia32', fixture).isStdinWaiting(40), false);
});

test('the inspector sees a live process tree and a shell blocked on stdin', { skip: !linux }, async () => {
  const handle = spawnSubprocess({ argv: ['sh', '-c', 'sleep 30 & read line; wait'], graceMs: 500, drainMs: 100, stdio: { stdin: 'pipe', stdout: { maxBytes: 100 }, stderr: 'merge' } });
  try {
    const inspector = createProcessInspector();
    assert.ok(await until(() => inspector.processTree(handle.pid).length >= 2), 'tree should hold the shell and its sleep');
    let readable = true;
    try {
      readFileSync(`/proc/${handle.pid}/task/${handle.pid}/syscall`, 'utf8');
    } catch {
      readable = false;
    }
    if (readable && ['x64', 'arm64'].includes(process.arch)) assert.ok(await until(() => inspector.isStdinWaiting(handle.pid)), 'shell reading stdin should be reported as waiting');
  } finally {
    handle.terminate();
    await handle.done;
    await handle.waitForExit();
  }
});

test('a Bash call that times out stops only its own command, not a call running beside it', { skip: !posix }, async (t) => {
  const host = createNodeHost({ root: process.cwd(), home: tmpdir() });
  const tool = createBashTool(host);
  const [slow, beside] = await Promise.allSettled([tool.execute({ command: 'sleep 5', timeout: 1 }), tool.execute({ command: 'sleep 2; echo beside-finished' })]);
  assert.equal(slow.status, 'rejected');
  assert.match(slow.reason.message, /TimeoutExpired/);
  assert.equal(beside.status, 'fulfilled');
  assert.match(beside.value, /"exit_code":0.*beside-finished/s);
  assert.equal(createNodeHost({ root: process.cwd(), home: tmpdir(), bash: async () => ({ output: '', exitCode: 0 }) }).bashCancelsBySignal, false);
});

test('a Bash verb with no timeout is stopped at its run_code body deadline instead of running on', { skip: !posix }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-deadline-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const host = createNodeHost({ root: dir, home: dir });
  const runCode = createGmHostTools(host, []).find((tool) => tool.name === 'run_code');
  await assert.rejects(runCode.execute({ body: "return await Bash({ command: 'sleep 2; echo late > late.txt' })", deadline_ms: 800 }, {}), /deadline of 800 ms/);
  await sleep(2500);
  assert.equal(existsSync(join(dir, 'late.txt')), false);
});

test('scrubbedParentEnv drops git\'s GIT_CONFIG_COUNT, KEY_n and VALUE_n together, so git in a Bash call still parses its config', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-gitenv-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const parent = { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.extraHeader', GIT_CONFIG_VALUE_0: 'Authorization: Basic c2VjcmV0', git_config_value_1: 'x' };
  assert.deepEqual(Object.keys(scrubbedParentEnv(parent)).sort(), ['HOME', 'PATH']);
  if (process.platform === 'win32') return;
  const { bash } = createNodeBash({ root: dir, env: parent });
  const result = await bash('git init -q && git status --short; echo "exit $?"');
  assert.equal(result.output.trim(), 'exit 0');
});

test('killTree stops a descendant that left the root\'s process group, as taskkill /T does on Windows', { skip: process.platform !== 'linux' }, async () => {
  const { spawn } = await import('node:child_process');
  const { killTree } = await import('../src/node/process-tree.js');
  const root = spawn('bash', ['-c', 'setsid sleep 60 & echo $!; wait'], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const escaped = await new Promise((resolve) => root.stdout.once('data', (chunk) => resolve(Number(String(chunk).trim()))));
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const group = (pid) => Number(readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ')[2]);
  const gone = (pid) => {
    try {
      return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].startsWith('Z');
    } catch {
      return true;
    }
  };
  assert.ok(await until(() => group(escaped) === escaped), 'the child never left the root group');
  killTree(root.pid);
  const stopped = await until(() => gone(escaped), 3000).catch(() => false);
  if (!stopped && alive(escaped)) process.kill(escaped, 'SIGKILL');
  assert.ok(stopped, 'the setsid child outlived killTree');
});
