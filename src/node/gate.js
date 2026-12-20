import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { killTree } from './process-tree.js';
import { alive, countFlag, readJson, sleep, withLock, writeJsonAtomic as writeJson } from './state.js';

const LABEL = /^[a-z0-9][a-z0-9-]*$/;
const FINAL = ['passed', 'failed', 'cancelled'];
const BIN = fileURLToPath(new URL('../../bin/gm.js', import.meta.url));

const partOf = (label) => label.replace(/-/g, '_').toUpperCase();
const WAIT_OUTPUT_BYTES = 64 * 1024;
const passedKey = (ticket) => `${ticket.label} on ${ticket.tree} #${createHash('sha256').update(`${ticket.root}\0${ticket.command}`).digest('hex').slice(0, 16)}`;
const shellWord = (word) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, "'\\''")}'`);
export const commandOf = (words) => (words.length === 1 ? words[0] : words.map(shellWord).join(' '));
const projectOf = (root) => basename(resolve(root)).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'root';

const git = (root, args, options = {}) => spawnSync('git', args, { cwd: root, encoding: 'latin1', windowsHide: true, maxBuffer: 1024 * 1024 * 1024, ...options });

const treeOf = (root, given) => {
  if (given) return given;
  const head = git(root, ['rev-parse', '--short', 'HEAD']);
  if (head.status !== 0) return null;
  const status = git(root, ['status', '--porcelain', '-z', '--untracked-files=all']);
  if (status.status !== 0 || status.stdout === '') return head.stdout.trim();
  const diff = git(root, ['diff', 'HEAD', '--binary', '--no-ext-diff', '--no-textconv', '--no-color']);
  const untracked = status.stdout.split('\0').filter((entry) => entry.startsWith('?? ')).map((entry) => entry.slice(3));
  const hashes = untracked.length > 0 ? git(root, ['hash-object', '--', ...untracked]).stdout : '';
  const digest = git(root, ['hash-object', '--stdin'], { input: `${diff.stdout}\0${untracked.join('\0')}\0${hashes}` });
  return digest.status === 0 ? `${head.stdout.trim()}+${digest.stdout.trim().slice(0, 10)}` : null;
};

export const createGate = ({ root, home, env = process.env, out = (text) => process.stdout.write(text) }) => {
  const project = projectOf(root);
  const dir = join(home, '.gm', 'gate');
  const passedPath = join(dir, 'passed.json');
  const historyPath = join(dir, 'history.jsonl');
  for (const sub of ['tickets', 'results', 'slots']) mkdirSync(join(dir, sub), { recursive: true });
  const ticketPath = (id) => join(dir, 'tickets', `${id}.json`);
  const readTicket = (id) => {
    if (typeof id !== 'string' || id === '') throw Object.assign(new Error('a ticket id is required'), { usage: true });
    if (!existsSync(ticketPath(id))) throw new Error(`no ticket ${id}; gm gate list shows the tickets`);
    return readJson(ticketPath(id));
  };
  const writeTicket = (ticket) => writeJson(ticketPath(ticket.id), ticket);
  const tickets = () => readdirSync(join(dir, 'tickets')).filter((file) => file.endsWith('.json')).map((file) => readJson(join(dir, 'tickets', file), null)).filter((ticket) => ticket !== null);
  const passedTable = () => readJson(passedPath, {});
  const active = new Map();
  const slotCount = () => Math.max(1, Number.parseInt(env.GM_GATE_SLOTS ?? '1', 10) || 1);

  const checkLabel = (label) => {
    if (typeof label !== 'string') throw Object.assign(new Error(`a label is required: gm gate run ${project}-<name> -- <command>`), { usage: true });
    if (!LABEL.test(label) || !label.startsWith(`${project}-`)) throw Object.assign(new Error(`label must start with ${project}- and use lowercase letters, digits and dashes: ${label}`), { usage: true });
  };

  const holderGone = (file) => {
    try {
      return !alive(readJson(file).pid);
    } catch {
      return false;
    }
  };

  const acquire = async (ticket) => {
    for (;;) {
      for (let index = 0; index < slotCount(); index++) {
        const file = join(dir, 'slots', `${index}.lock`);
        try {
          closeSync(openSync(file, 'wx'));
          writeJson(file, { pid: process.pid, ticket: ticket.id });
          return file;
        } catch (error) {
          if (error.code !== 'EEXIST') throw error;
          if (holderGone(file)) rmSync(file, { force: true });
        }
      }
      await sleep(100);
    }
  };

  const execute = async (ticket, sink) => {
    const slot = await acquire(ticket);
    const running = { ...ticket, status: 'running', pid: process.pid, startedAt: new Date().toISOString() };
    writeTicket(running);
    const child = spawn('bash', ['-c', ticket.command], { cwd: root, env: { ...env, GATE_TREE: ticket.tree, GATE_LABEL: ticket.label }, detached: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    writeTicket({ ...running, childPid: child.pid });
    active.set(ticket.id, child);
    const decoders = { stdout: new TextDecoder(), stderr: new TextDecoder() };
    for (const name of ['stdout', 'stderr']) child[name].on('data', (chunk) => sink(decoders[name].decode(chunk, { stream: true })));
    const code = await new Promise((done) => {
      child.on('error', (error) => {
        sink(`${error.message}\n`);
        done(127);
      });
      child.on('close', (exitCode, signal) => done(exitCode ?? (signal === 'SIGKILL' ? 137 : 143)));
      child.on('exit', () => {
        if (!readTicket(ticket.id).cancelled) return;
        child.stdout.destroy();
        child.stderr.destroy();
      });
    });
    for (const decoder of Object.values(decoders)) {
      const rest = decoder.decode();
      if (rest) sink(rest);
    }
    active.delete(ticket.id);
    const latest = readTicket(ticket.id);
    const status = latest.cancelled ? 'cancelled' : code === 0 ? 'passed' : 'failed';
    sink(`${partOf(ticket.label)}_DONE ${code}\n`);
    const finished = { ...running, status, exitCode: code, endedAt: new Date().toISOString(), childPid: undefined };
    writeTicket(finished);
    appendFileSync(historyPath, `${JSON.stringify(finished)}\n`);
    if (status === 'passed' && ticket.cacheable !== false) await withLock(passedPath, () => writeJson(passedPath, { ...passedTable(), [passedKey(ticket)]: true }));
    rmSync(slot, { force: true });
    return finished;
  };

  return {
    dir,
    async run({ label, command, tree: given, force = false, detach = false, sink = out }) {
      checkLabel(label);
      if (typeof command !== 'string' || command.trim() === '') throw Object.assign(new Error('a command is required after --'), { usage: true });
      const known = treeOf(root, given);
      const tree = known ?? 'untracked';
      const ticket = { id: `${label}-${Date.now().toString(36)}${randomBytes(3).toString('hex')}`, label, command, tree, root: resolve(root), cacheable: known !== null, status: 'queued', createdAt: new Date().toISOString() };
      if (!force && ticket.cacheable && passedTable()[passedKey(ticket)]) {
        sink(`CACHED ${label} on ${tree}\n${partOf(label)}_DONE 0\n`);
        return { status: 'cached', exitCode: 0 };
      }
      writeTicket(ticket);
      const result = join(dir, 'results', `${ticket.id}.log`);
      if (!detach) {
        writeFileSync(result, '');
        return execute(ticket, (text) => {
          appendFileSync(result, text);
          sink(text);
        });
      }
      const fd = openSync(result, 'w');
      const child = spawn(process.execPath, [BIN, 'gate', 'exec', ticket.id, '--root', root, '--home', home], { cwd: root, env, detached: true, windowsHide: true, stdio: ['ignore', fd, fd] });
      child.unref();
      closeSync(fd);
      return { id: ticket.id, result, status: 'queued' };
    },
    async exec(id) {
      return execute(readTicket(id), (text) => process.stdout.write(text));
    },
    resultOf(id) {
      const path = join(dir, 'results', `${id}.log`);
      if (!existsSync(path)) return null;
      const size = statSync(path).size;
      if (size <= WAIT_OUTPUT_BYTES) return { path, text: readFileSync(path, 'utf8'), omitted: 0 };
      const bytes = readFileSync(path);
      return { path, text: new TextDecoder().decode(bytes.subarray(size - WAIT_OUTPUT_BYTES)).replace(/^\uFFFD+/, ''), omitted: size - WAIT_OUTPUT_BYTES };
    },
    async wait(id, timeoutMs) {
      const until = Date.now() + timeoutMs;
      for (;;) {
        const ticket = readTicket(id);
        if (FINAL.includes(ticket.status)) return ticket;
        if (Date.now() >= until) return { ...ticket, timedOut: true };
        await sleep(100);
      }
    },
    interrupt() {
      for (const [id, child] of active) {
        writeTicket({ ...readTicket(id), cancelled: true });
        try {
          killTree(child.pid);
        } catch {}
      }
      return active.size;
    },
    stop(id) {
      const ticket = readTicket(id);
      if (ticket.status !== 'running' || ticket.childPid === undefined) return false;
      writeTicket({ ...ticket, cancelled: true });
      try {
        killTree(ticket.childPid);
      } catch {}
      return true;
    },
    list() {
      return tickets().sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    },
    history(count = 10) {
      if (!existsSync(historyPath)) return [];
      return count === 0 ? [] : readFileSync(historyPath, 'utf8').trim().split('\n').filter(Boolean).slice(-count).map((line) => JSON.parse(line));
    },
    async wake(timeoutMs) {
      const watched = tickets().filter((ticket) => !FINAL.includes(ticket.status)).map((ticket) => ticket.id);
      if (watched.length === 0) return null;
      const until = Date.now() + timeoutMs;
      for (;;) {
        for (const id of watched) {
          const ticket = readJson(ticketPath(id), null);
          if (ticket !== null && FINAL.includes(ticket.status)) return ticket;
        }
        if (Date.now() >= until) return null;
        await sleep(100);
      }
    },
  };
};

const flagValue = (args, name) => {
  const at = args.indexOf(name);
  return at < 0 ? undefined : args[at + 1];
};

const VALUED = new Set(['--root', '--home', '--timeout', '--tree']);

const positionals = (args) => args.filter((arg, at) => !arg.startsWith('--') && !VALUED.has(args[at - 1]));

const gateUsage = (root) => `usage: gm gate run <label> [--tree T] [--force] [--detach] -- <command> | exec <id> | wait <id> [--timeout ms] | stop <id> | wake [--timeout ms] | list | history [n] | help\nA label starts with ${projectOf(root)}- (this folder's name) and holds lowercase letters, digits and dashes. --detach prints the ticket id for wait and stop; list and history show every ticket's id.\n`;

export const runGateCommand = async (argv, { root, home, env = process.env, stdout, stderr }) => {
  const [verb, ...rest] = argv;
  const options = rest.includes('--') ? rest.slice(0, rest.indexOf('--')) : rest;
  if (verb === undefined || ['-h', '--help', 'help'].includes(verb) || options.includes('--help') || options.includes('-h')) {
    (verb === undefined ? stderr : stdout).write(gateUsage(flagValue(rest, '--root') ?? root));
    return verb === undefined ? 2 : 0;
  }
  const gate = createGate({ root: flagValue(rest, '--root') ?? root, home: flagValue(rest, '--home') ?? home, env, out: (text) => stdout.write(text) });
  const interrupt = () => gate.interrupt();
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, interrupt);
  try {
    if (verb === 'run') {
      const separator = rest.indexOf('--');
      const head = separator < 0 ? rest : rest.slice(0, separator);
      const command = separator < 0 ? '' : commandOf(rest.slice(separator + 1));
      const label = head.find((arg, at) => !arg.startsWith('--') && head[at - 1] !== '--tree');
      const result = await gate.run({ label, command, tree: flagValue(head, '--tree'), force: head.includes('--force'), detach: head.includes('--detach') });
      if (result.result !== undefined) stdout.write(`${result.id}\n`);
      return result.exitCode ?? 0;
    }
    if (verb === 'exec') return (await gate.exec(positionals(rest)[0])).exitCode;
    if (verb === 'wait') {
      const ticket = await gate.wait(positionals(rest)[0], countFlag(flagValue(rest, '--timeout'), 600000, '--timeout'));
      const result = gate.resultOf(ticket.id);
      if (ticket.timedOut) {
        stdout.write(`${ticket.id} still ${ticket.status}${result ? `; output so far in ${result.path}` : ''}\n`);
        return 124;
      }
      if (result) stdout.write(`${result.omitted ? `[${result.omitted} bytes before this; the whole output is in ${result.path}]\n` : ''}${result.text}${result.text.endsWith('\n') || result.text === '' ? '' : '\n'}`);
      stdout.write(`${ticket.id} ${ticket.status} ${ticket.exitCode}\n`);
      return ticket.status === 'passed' ? 0 : ticket.exitCode || 1;
    }
    if (verb === 'stop') return gate.stop(positionals(rest)[0]) ? 0 : 1;
    if (verb === 'wake') {
      const ticket = await gate.wake(countFlag(flagValue(rest, '--timeout'), 600000, '--timeout'));
      if (ticket === null) {
        stdout.write('no open ticket left the gate\n');
        return 124;
      }
      stdout.write(`${ticket.id} ${ticket.status} ${ticket.exitCode}\n`);
      return ticket.status === 'passed' ? 0 : ticket.exitCode || 1;
    }
    if (verb === 'list') {
      const tickets = gate.list();
      if (tickets.length > 0) stdout.write('id label tree status exit created\n');
      for (const ticket of tickets) stdout.write(`${ticket.id} ${ticket.label} ${ticket.tree} ${ticket.status} ${ticket.exitCode ?? '-'} ${ticket.createdAt}\n`);
      return 0;
    }
    if (verb === 'history') {
      const tickets = gate.history(countFlag(positionals(rest)[0], 10, 'the history count'));
      if (tickets.length > 0) stdout.write('id label tree status exit started ended command\n');
      for (const ticket of tickets) stdout.write(`${ticket.id} ${ticket.label} ${ticket.tree} ${ticket.status} ${ticket.exitCode} ${ticket.startedAt} ${ticket.endedAt} ${JSON.stringify(ticket.command ?? '')}\n`);
      return 0;
    }
    stderr.write(`gm gate: unknown verb ${verb}\n${gateUsage(flagValue(rest, '--root') ?? root)}`);
    return 2;
  } catch (error) {
    stderr.write(`gm gate: ${error.message}\n`);
    return error.usage ? 2 : 1;
  } finally {
    for (const signal of ['SIGINT', 'SIGTERM']) process.off(signal, interrupt);
  }
};
