import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const BIN = fileURLToPath(new URL('../bin/gm.js', import.meta.url));

const setup = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-gate-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const root = join(dir, 'proj');
  mkdirSync(root);
  return { root, env: { PATH: process.env.PATH, HOME: join(dir, 'home'), USERPROFILE: join(dir, 'home'), GM_GATE_SLOTS: '1' } };
};

const gate = (root, env, args) => run(process.execPath, [BIN, 'gate', ...args], { cwd: root, env }).then(
  (result) => ({ code: 0, stdout: result.stdout, stderr: result.stderr }),
  (error) => ({ code: error.code, stdout: error.stdout, stderr: error.stderr }),
);

test('a foreground ticket runs once and prints its DONE line; the same tree is CACHED until forced', async (t) => {
  const { root, env } = setup(t);
  const first = await gate(root, env, ['run', 'proj-unit', '--tree', 'v1', '--', 'echo ran >> runs.txt']);
  assert.equal(first.code, 0);
  assert.equal(first.stdout.trim().split('\n').at(-1), 'PROJ_UNIT_DONE 0');
  const second = await gate(root, env, ['run', 'proj-unit', '--tree', 'v1', '--', 'echo ran >> runs.txt']);
  assert.equal(second.code, 0);
  assert.equal(second.stdout, 'CACHED proj-unit on v1\nPROJ_UNIT_DONE 0\n');
  const forced = await gate(root, env, ['run', 'proj-unit', '--tree', 'v1', '--force', '--', 'echo ran >> runs.txt']);
  assert.equal(forced.code, 0);
  assert.equal(readFileSync(join(root, 'runs.txt'), 'utf8'), 'ran\nran\n');
});

test('a label must start with the project name, and a failing ticket is never recorded as passed', async (t) => {
  const { root, env } = setup(t);
  const wrong = await gate(root, env, ['run', 'other-unit', '--tree', 'v1', '--', 'true']);
  assert.equal(wrong.code, 2);
  assert.match(wrong.stderr, /label must start with proj-/);
  const failing = await gate(root, env, ['run', 'proj-lint', '--tree', 'v1', '--', 'exit 3']);
  assert.equal(failing.code, 3);
  assert.match(failing.stdout, /PROJ_LINT_DONE 3\n$/);
  const again = await gate(root, env, ['run', 'proj-lint', '--tree', 'v1', '--', 'exit 3']);
  assert.equal(again.code, 3);
  assert.doesNotMatch(again.stdout, /CACHED/);
});

test('detached tickets queue on one slot in order, and a wait that times out is not success', async (t) => {
  const { root, env } = setup(t);
  const a = (await gate(root, env, ['run', 'proj-a', '--tree', 'v1', '--detach', '--', 'sleep 0.6; echo A >> order.txt'])).stdout.trim();
  const b = (await gate(root, env, ['run', 'proj-b', '--tree', 'v1', '--detach', '--', 'echo B >> order.txt'])).stdout.trim();
  const early = await gate(root, env, ['wait', a, '--timeout', '0']);
  assert.equal(early.code, 124);
  assert.match(early.stdout, /still/);
  const doneA = await gate(root, env, ['wait', a, '--timeout', '20000']);
  const doneB = await gate(root, env, ['wait', b, '--timeout', '20000']);
  assert.equal(doneA.code, 0);
  assert.equal(doneB.code, 0);
  assert.equal(readFileSync(join(root, 'order.txt'), 'utf8'), 'A\nB\n');
});

test('a ticket counts as finished only after its pass and its history are recorded', async (t) => {
  const { root, env } = setup(t);
  const lock = join(env.HOME, '.gm', 'gate', 'passed.json.lock');
  mkdirSync(join(env.HOME, '.gm', 'gate'), { recursive: true });
  writeFileSync(lock, String(process.pid));
  const ticket = (await gate(root, env, ['run', 'proj-unit', '--tree', 'v1', '--detach', '--', 'echo ran > ran.txt'])).stdout.trim();
  while (!existsSync(join(root, 'ran.txt'))) await new Promise((done) => setTimeout(done, 20));
  const early = await gate(root, env, ['wait', ticket, '--timeout', '1000']);
  rmSync(lock);
  assert.equal(early.code, 124);
  assert.equal((await gate(root, env, ['wait', ticket, '--timeout', '60000'])).code, 0);
  assert.match((await gate(root, env, ['run', 'proj-unit', '--tree', 'v1', '--', 'echo ran > ran.txt'])).stdout, /^CACHED proj-unit on v1/);
  assert.match((await gate(root, env, ['history'])).stdout, new RegExp(ticket));
});

test('stop ends a running ticket as cancelled and frees its slot for the next one', async (t) => {
  const { root, env } = setup(t);
  const long = (await gate(root, env, ['run', 'proj-long', '--tree', 'v1', '--detach', '--', 'sleep 30'])).stdout.trim();
  let stopped = 1;
  for (let attempt = 0; attempt < 50 && stopped !== 0; attempt++) {
    stopped = (await gate(root, env, ['stop', long])).code;
    if (stopped !== 0) await new Promise((done) => setTimeout(done, 100));
  }
  assert.equal(stopped, 0);
  const ended = await gate(root, env, ['wait', long, '--timeout', '20000']);
  assert.match(ended.stdout, /cancelled/);
  assert.notEqual(ended.code, 0);
  const next = await gate(root, env, ['run', 'proj-next', '--tree', 'v1', '--', 'echo free']);
  assert.equal(next.code, 0);
  assert.equal(next.stdout, 'free\nPROJ_NEXT_DONE 0\n');
});

test('list and history show each ticket with its tree and status', async (t) => {
  const { root, env } = setup(t);
  await gate(root, env, ['run', 'proj-hist', '--tree', 'v9', '--', 'true']);
  const listed = await gate(root, env, ['list']);
  assert.match(listed.stdout, /^id label tree status exit created\nproj-hist-\S+ proj-hist v9 passed 0 /);
  const history = await gate(root, env, ['history', '5']);
  assert.match(history.stdout, /^id label tree status exit started ended command\nproj-hist-\S+ proj-hist v9 passed 0 \S+ \S+ "true"\n$/);
});

test('wake returns the first ticket that leaves the gate, and the next one on the following wake', async (t) => {
  const { root, env } = setup(t);
  const first = (await gate(root, env, ['run', 'proj-w1', '--tree', 'v1', '--detach', '--', 'sleep 0.5; echo W1 >> wake.txt'])).stdout.trim();
  const second = (await gate(root, env, ['run', 'proj-w2', '--tree', 'v1', '--detach', '--', 'sleep 1; echo W2 >> wake.txt'])).stdout.trim();
  const woke = await gate(root, env, ['wake', '--timeout', '20000']);
  assert.equal(woke.code, 0);
  assert.match(woke.stdout, new RegExp(`^${first} passed 0\\n$`));
  const next = await gate(root, env, ['wake', '--timeout', '20000']);
  assert.match(next.stdout, new RegExp(`^${second} passed 0\\n$`));
  const none = await gate(root, env, ['wake', '--timeout', '0']);
  assert.equal(none.code, 124);
});

test('a ticket whose shell cannot start finishes with exit 127 instead of waiting forever', async (t) => {
  const { root, env } = setup(t);
  const missing = await gate(root, { ...env, PATH: '' }, ['run', 'proj-noshell', '--tree', 'v1', '--', 'true']);
  assert.equal(missing.code, 127);
  assert.match(missing.stdout, /PROJ_NOSHELL_DONE 127\n$/);
});

test('a character whose bytes arrive in two writes prints whole', async (t) => {
  const { root, env } = setup(t);
  const split = await gate(root, env, ['run', 'proj-utf8', '--tree', 'v1', '--', "printf '\\303'; sleep 0.3; printf '\\251\\n'"]);
  assert.equal(split.code, 0);
  assert.equal(split.stdout, 'é\nPROJ_UTF8_DONE 0\n');
});

test('a timeout or count that is not a whole number is a usage error, not a wait without end', async (t) => {
  const { root, env } = setup(t);
  await gate(root, env, ['run', 'proj-one', '--tree', 'v1', '--', 'true']);
  await gate(root, env, ['run', 'proj-two', '--tree', 'v1', '--', 'true']);
  const id = (await gate(root, env, ['run', 'proj-slow', '--tree', 'v1', '--detach', '--', 'true'])).stdout.trim();
  const bad = await gate(root, env, ['wait', id, '--timeout', 'soon']);
  assert.equal(bad.code, 2);
  assert.match(bad.stderr, /--timeout must be a whole number; got "soon"/);
  assert.equal((await gate(root, env, ['wake', '--timeout', '-5'])).code, 2);
  assert.match((await gate(root, env, ['wait', 'proj-missing-1'])).stderr, /no ticket proj-missing-1; gm gate list shows the tickets/);
  assert.equal((await gate(root, env, ['history', '0'])).stdout, '');
  assert.match((await gate(root, env, ['history', '--home', env.HOME, '1'])).stdout, /\nproj-(two|slow)-\S+ proj-(two|slow) v1 passed 0 /);
  assert.equal((await gate(root, env, ['wait', id])).code, 0);
});

test('an interrupted foreground ticket stops its command and is recorded cancelled', { skip: process.platform === 'win32' && 'a signal sent to a Windows process cannot be caught' }, async (t) => {
  const { root, env } = setup(t);
  const child = spawn(process.execPath, [BIN, 'gate', 'run', 'proj-int', '--tree', 'v1', '--', 'sleep 30 & echo $! > sleeper.pid; wait'], { cwd: root, env });
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  const exited = new Promise((done) => child.on('close', done));
  while (!existsSync(join(root, 'sleeper.pid')) || readFileSync(join(root, 'sleeper.pid'), 'utf8').trim() === '') await new Promise((done) => setTimeout(done, 50));
  const sleeper = Number(readFileSync(join(root, 'sleeper.pid'), 'utf8'));
  child.kill('SIGINT');
  assert.equal(await exited, 143);
  assert.match(output, /PROJ_INT_DONE 143\n$/);
  assert.match((await gate(root, env, ['list'])).stdout, /proj-int-\S+ proj-int v1 cancelled 143/);
  const gone = () => {
    try {
      process.kill(sleeper, 0);
    } catch {
      return true;
    }
    return existsSync(`/proc/${sleeper}/stat`) && /^[ZX]$/.test(readFileSync(`/proc/${sleeper}/stat`, 'utf8').split(') ')[1][0]);
  };
  for (let at = 0; at < 60 && !gone(); at++) await new Promise((done) => setTimeout(done, 50));
  assert.ok(gone(), `pid ${sleeper} of the ticket's command is still alive`);
});

test('a temporary file left in the ticket folder by an interrupted write does not break list, wake or cycle', async (t) => {
  const { root, env } = setup(t);
  await gate(root, env, ['run', 'proj-a', '--tree', 'v1', '--', 'true']);
  writeFileSync(join(env.HOME, '.gm', 'gate', 'tickets', 'proj-a-zz.json.4242.tmp'), '{"id":');
  const list = await gate(root, env, ['list']);
  assert.equal(list.code, 0, list.stderr);
  assert.match(list.stdout, /^id label tree status exit created\nproj-a-\S+ proj-a v1 passed 0 \S+\n$/);
  assert.equal((await gate(root, env, ['wake', '--timeout', '50'])).code, 124);
});

test('stop ends a ticket whose shell is gone even while a process that escaped the kill holds its output', { skip: process.platform !== 'linux' && 'setsid is how the test escapes the process group' }, async (t) => {
  const { root, env } = setup(t);
  const id = (await gate(root, env, ['run', 'proj-esc', '--tree', 'v1', '--detach', '--', "(setsid sh -c 'echo $$ > escaped.pid; exec sleep 30' &); sleep 30"])).stdout.trim();
  while (!existsSync(join(root, 'escaped.pid')) || readFileSync(join(root, 'escaped.pid'), 'utf8').trim() === '') await new Promise((done) => setTimeout(done, 50));
  const escaped = Number(readFileSync(join(root, 'escaped.pid'), 'utf8'));
  t.after(() => process.kill(escaped));
  let stopped = 1;
  for (let attempt = 0; attempt < 50 && stopped !== 0; attempt++) {
    stopped = (await gate(root, env, ['stop', id])).code;
    if (stopped !== 0) await new Promise((done) => setTimeout(done, 100));
  }
  assert.equal(stopped, 0);
  const ended = await gate(root, env, ['wait', id, '--timeout', '5000']);
  assert.match(ended.stdout, /cancelled/);
});

test('a ticket on a git checkout keys its tree on the uncommitted changes too, so a pass on one edit is not CACHED for another', { skip: process.platform === 'win32' && 'git and bash quoting differ on the Windows runner' }, async (t) => {
  const { root, env } = setup(t);
  const git = (...args) => run('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: root, env });
  writeFileSync(join(root, 'value.txt'), 'good\n');
  await git('init', '-q');
  await git('add', '-A');
  await git('commit', '-qm', 'init');
  const check = ['run', 'proj-check', '--', 'grep -q good value.txt && test ! -e extra.txt'];
  assert.equal((await gate(root, env, check)).code, 0);
  assert.match((await gate(root, env, check)).stdout, /^CACHED proj-check on [0-9a-f]+\n/);
  writeFileSync(join(root, 'value.txt'), 'bad\n');
  const edited = await gate(root, env, check);
  assert.equal(edited.code, 1);
  assert.doesNotMatch(edited.stdout, /CACHED/);
  writeFileSync(join(root, 'value.txt'), 'good\n');
  writeFileSync(join(root, 'extra.txt'), 'new file\n');
  const added = await gate(root, env, check);
  assert.equal(added.code, 1);
  assert.doesNotMatch(added.stdout, /CACHED/);
  rmSync(join(root, 'extra.txt'));
  assert.match((await gate(root, env, check)).stdout, /^CACHED proj-check on [0-9a-f]+\n/);
});

test('a command given as several words after -- keeps each word one argument; a single word is a shell command as before', async (t) => {
  const { root, env } = setup(t);
  const split = await gate(root, env, ['run', 'proj-words', '--tree', 'v1', '--', 'sh', '-c', 'echo one two > words.txt; exit 3']);
  assert.equal(split.code, 3);
  assert.equal(readFileSync(join(root, 'words.txt'), 'utf8'), 'one two\n');
  const spaced = await gate(root, env, ['run', 'proj-spaced', '--tree', 'v1', '--', 'printf', '%s|', 'a b', "it's", '']);
  assert.equal(spaced.stdout, "a b|it's||PROJ_SPACED_DONE 0\n");
  const whole = await gate(root, env, ['run', 'proj-whole', '--tree', 'v1', '--', 'echo $((2 + 3)) > sum.txt']);
  assert.equal(whole.code, 0);
  assert.equal(readFileSync(join(root, 'sum.txt'), 'utf8'), '5\n');
});

test('a pass is cached for its label, tree, command and project folder together, and never outside git without --tree', async (t) => {
  const { root, env } = setup(t);
  const first = await gate(root, env, ['run', 'proj-unit', '--tree', 'v1', '--', 'echo one >> runs.txt']);
  assert.equal(first.code, 0);
  const other = await gate(root, env, ['run', 'proj-unit', '--tree', 'v1', '--', 'exit 4']);
  assert.equal(other.code, 4);
  assert.match(other.stdout, /^PROJ_UNIT_DONE 4\n$/);
  assert.match((await gate(root, env, ['run', 'proj-unit', '--tree', 'v1', '--', 'echo one >> runs.txt'])).stdout, /^CACHED proj-unit on v1\n/);
  const twin = join(root, '..', 'elsewhere', 'proj');
  mkdirSync(twin, { recursive: true });
  const elsewhere = await gate(twin, env, ['run', 'proj-unit', '--tree', 'v1', '--', 'echo one >> runs.txt']);
  assert.doesNotMatch(elsewhere.stdout, /CACHED/);
  assert.equal(readFileSync(join(twin, 'runs.txt'), 'utf8'), 'one\n');
  for (let at = 0; at < 2; at++) assert.doesNotMatch((await gate(root, env, ['run', 'proj-loose', '--', 'echo loose >> loose.txt'])).stdout, /CACHED/);
  assert.equal(readFileSync(join(root, 'loose.txt'), 'utf8'), 'loose\nloose\n');
  assert.match((await gate(root, env, ['list'])).stdout, /proj-loose-\S+ proj-loose untracked passed 0/);
});

test('wait prints the ticket output before its status line', async (t) => {
  const { root, env } = setup(t);
  const id = (await gate(root, env, ['run', 'proj-out', '--tree', 'v1', '--detach', '--', 'echo "# pass 3"; echo "# fail 0"'])).stdout.trim();
  const waited = await gate(root, env, ['wait', id, '--timeout', '20000']);
  assert.equal(waited.code, 0);
  assert.equal(waited.stdout, `# pass 3\n# fail 0\nPROJ_OUT_DONE 0\n${id} passed 0\n`);
});

test('help prints the usage and exits 0, and run without a label is a usage error', async (t) => {
  const { root, env } = setup(t);
  for (const args of [['--help'], ['help'], ['run', '--help'], ['wait', '-h']]) {
    const help = await gate(root, env, args);
    assert.equal(help.code, 0, args.join(' '));
    assert.match(help.stdout, /^usage: gm gate run <label>.*\nA label starts with proj- \(this folder's name\)/);
  }
  const bare = await gate(root, env, []);
  assert.equal(bare.code, 2);
  assert.match(bare.stderr, /^usage: gm gate/);
  const unlabelled = await gate(root, env, ['run', '--', 'true']);
  assert.equal(unlabelled.code, 2);
  assert.match(unlabelled.stderr, /^gm gate: a label is required: gm gate run proj-<name> -- <command>\n$/);
  const unknown = await gate(root, env, ['frob']);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /^gm gate: unknown verb frob\nusage:/);
  const passthrough = await gate(root, env, ['run', 'proj-help', '--tree', 'v1', '--', 'echo --help']);
  assert.equal(passthrough.stdout, '--help\nPROJ_HELP_DONE 0\n');
});

test('a foreground ticket keeps its output for wait like a detached one', async (t) => {
  const { root, env } = setup(t);
  assert.equal((await gate(root, env, ['run', 'proj-fg', '--tree', 'v1', '--', 'echo seen; exit 3'])).code, 3);
  const [ticket] = (await gate(root, env, ['history', '1'])).stdout.split('\n')[1].split(' ');
  const waited = await gate(root, env, ['wait', ticket]);
  assert.equal(waited.code, 3);
  assert.equal(waited.stdout, `seen\nPROJ_FG_DONE 3\n${ticket} failed 3\n`);
});
