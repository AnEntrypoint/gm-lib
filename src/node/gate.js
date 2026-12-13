import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { killTree } from './process-tree.js';

const LABEL = /^[a-z0-9][a-z0-9-]*$/;
const FINAL = ['passed', 'failed', 'cancelled'];
const BIN = fileURLToPath(new URL('../../bin/gm.js', import.meta.url));

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
};
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const writeJson = (path, value) => {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temp, path);
};
const partOf = (label) => label.replace(/-/g, '_').toUpperCase();
const projectOf = (root) => basename(resolve(root)).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'root';

const treeOf = (root, given) => {
  if (given) return given;
  const result = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : 'untracked';
};

export const createGate = ({ root, home, env = process.env, out = (text) => process.stdout.write(text) }) => {
  const project = projectOf(root);
  const dir = join(home, '.gm', 'gate');
  const passedPath = join(dir, 'passed.json');
  const historyPath = join(dir, 'history.jsonl');
  for (const sub of ['tickets', 'results', 'slots']) mkdirSync(join(dir, sub), { recursive: true });
  const ticketPath = (id) => join(dir, 'tickets', `${id}.json`);
  const readTicket = (id) => readJson(ticketPath(id));
  const writeTicket = (ticket) => writeJson(ticketPath(ticket.id), ticket);
  const passedTable = () => (existsSync(passedPath) ? readJson(passedPath) : {});
  const slotCount = () => Math.max(1, Number.parseInt(env.GM_GATE_SLOTS ?? '1', 10) || 1);

  const checkLabel = (label) => {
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
    const child = spawn('bash', ['-c', ticket.command], { cwd: root, env: { ...env, GATE_TREE: ticket.tree, GATE_LABEL: ticket.label }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    writeTicket({ ...running, childPid: child.pid });
    child.stdout.on('data', (chunk) => sink(chunk.toString()));
    child.stderr.on('data', (chunk) => sink(chunk.toString()));
    const code = await new Promise((done) => {
      child.on('error', (error) => {
        sink(`${error.message}\n`);
        done(127);
      });
      child.on('close', (exitCode, signal) => done(exitCode ?? (signal === 'SIGKILL' ? 137 : 143)));
    });
    const latest = readTicket(ticket.id);
    const status = latest.cancelled ? 'cancelled' : code === 0 ? 'passed' : 'failed';
    const finished = { ...running, status, exitCode: code, endedAt: new Date().toISOString(), childPid: undefined };
    writeTicket(finished);
    appendFileSync(historyPath, `${JSON.stringify(finished)}\n`);
    if (status === 'passed') writeJson(passedPath, { ...passedTable(), [`${ticket.label}@${ticket.tree}`]: true });
    rmSync(slot, { force: true });
    sink(`${partOf(ticket.label)}_DONE ${code}\n`);
    return finished;
  };

  return {
    dir,
    async run({ label, command, tree: given, force = false, detach = false, sink = out }) {
      checkLabel(label);
      if (typeof command !== 'string' || command.trim() === '') throw Object.assign(new Error('a command is required after --'), { usage: true });
      const tree = treeOf(root, given);
      if (!force && passedTable()[`${label}@${tree}`]) {
        sink(`CACHED ${label} on ${tree}\n${partOf(label)}_DONE 0\n`);
        return { status: 'cached', exitCode: 0 };
      }
      const ticket = { id: `${label}-${Date.now().toString(36)}${randomBytes(3).toString('hex')}`, label, command, tree, status: 'queued', createdAt: new Date().toISOString() };
      writeTicket(ticket);
      if (!detach) return execute(ticket, sink);
      const result = join(dir, 'results', `${ticket.id}.log`);
      const fd = openSync(result, 'w');
      const child = spawn(process.execPath, [BIN, 'gate', 'exec', ticket.id, '--root', root, '--home', home], { cwd: root, env, detached: true, stdio: ['ignore', fd, fd] });
      child.unref();
      closeSync(fd);
      return { id: ticket.id, result, status: 'queued' };
    },
    async exec(id) {
      return execute(readTicket(id), (text) => process.stdout.write(text));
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
      return readdirSync(join(dir, 'tickets')).map((file) => readTicket(file.slice(0, -5))).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    },
    history(count = 10) {
      if (!existsSync(historyPath)) return [];
      return readFileSync(historyPath, 'utf8').trim().split('\n').filter(Boolean).slice(-count).map((line) => JSON.parse(line));
    },
    async wake(timeoutMs) {
      const open = () => readdirSync(join(dir, 'tickets')).map((file) => file.slice(0, -5)).filter((id) => !FINAL.includes(readTicket(id).status));
      const watched = open();
      if (watched.length === 0) return null;
      const until = Date.now() + timeoutMs;
      for (;;) {
        for (const id of watched) {
          const ticket = readTicket(id);
          if (FINAL.includes(ticket.status)) return ticket;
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

export const runGateCommand = async (argv, { root, home, env = process.env, stdout, stderr }) => {
  const [verb, ...rest] = argv;
  const gate = createGate({ root: flagValue(rest, '--root') ?? root, home: flagValue(rest, '--home') ?? home, env, out: (text) => stdout.write(text) });
  try {
    if (verb === 'run') {
      const separator = rest.indexOf('--');
      const head = separator < 0 ? rest : rest.slice(0, separator);
      const command = separator < 0 ? '' : rest.slice(separator + 1).join(' ');
      const label = head.find((arg, at) => !arg.startsWith('--') && head[at - 1] !== '--tree');
      const result = await gate.run({ label, command, tree: flagValue(head, '--tree'), force: head.includes('--force'), detach: head.includes('--detach') });
      if (result.result !== undefined) stdout.write(`${result.id}\n`);
      return result.exitCode ?? 0;
    }
    if (verb === 'exec') return (await gate.exec(rest[0])).exitCode;
    if (verb === 'wait') {
      const ticket = await gate.wait(rest[0], Number(flagValue(rest, '--timeout') ?? 600000));
      if (ticket.timedOut) {
        stdout.write(`${ticket.id} still ${ticket.status}\n`);
        return 124;
      }
      stdout.write(`${ticket.id} ${ticket.status} ${ticket.exitCode}\n`);
      return ticket.status === 'passed' ? 0 : ticket.exitCode || 1;
    }
    if (verb === 'stop') return gate.stop(rest[0]) ? 0 : 1;
    if (verb === 'wake') {
      const ticket = await gate.wake(Number(flagValue(rest, '--timeout') ?? 600000));
      if (ticket === null) {
        stdout.write('no open ticket left the gate\n');
        return 124;
      }
      stdout.write(`${ticket.id} ${ticket.status} ${ticket.exitCode}\n`);
      return ticket.status === 'passed' ? 0 : ticket.exitCode || 1;
    }
    if (verb === 'list') {
      for (const ticket of gate.list()) stdout.write(`${ticket.id} ${ticket.status} ${ticket.tree} ${ticket.exitCode ?? ''}\n`);
      return 0;
    }
    if (verb === 'history') {
      for (const ticket of gate.history(Number(rest[0] ?? 10))) stdout.write(`${ticket.label} ${ticket.tree} ${ticket.status} ${ticket.exitCode} ${ticket.startedAt} ${ticket.endedAt}\n`);
      return 0;
    }
    stderr.write('usage: gm gate run <label> [--tree T] [--force] [--detach] -- <command> | exec <id> | wait <id> [--timeout ms] | stop <id> | list | history [n]\n');
    return 2;
  } catch (error) {
    stderr.write(`gm gate: ${error.message}\n`);
    return error.usage ? 2 : 1;
  }
};
