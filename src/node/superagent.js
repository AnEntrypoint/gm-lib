import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { cpus, freemem, loadavg, totalmem } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { killTree } from './process-tree.js';
import { defineTool } from '../core/common.js';
import { validateSessionId } from '../core/session.js';
import { createGate } from './gate.js';
import { nodeSessionDir } from './host.js';

const BIN = fileURLToPath(new URL('../../bin/gm.js', import.meta.url));
const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
};
const readJson = (path, fallback) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : fallback);
const writeJson = (path, value) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
};
const linesOf = (path) => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);
const namesIn = (path, keep) => (existsSync(path) ? readdirSync(path).filter(keep) : []);
const failure = (message, code, exit) => Object.assign(new Error(message), { code, exit });

export const createSuperagent = ({ root, home, env = process.env, projectsRoot = resolve(root, '..') }) => {
  const dir = join(home, '.gm', 'superagent');
  const peersPath = join(dir, 'peers.json');
  const journalOf = (name) => join(dir, 'journal', `${name}.jsonl`);
  const lockOf = (name) => join(dir, 'busy', `${name}.json`);
  const peers = () => readJson(peersPath, {});
  const peerOf = (name) => {
    const peer = peers()[name];
    if (!peer) throw failure(`no peer named ${name}`, 'NO_PEER', 2);
    return peer;
  };
  const record = (name, entry) => {
    mkdirSync(join(dir, 'journal'), { recursive: true });
    appendFileSync(journalOf(name), `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
  };
  const sessionSaved = (peer) => existsSync(join(nodeSessionDir(peer.dir, home), `${peer.session}.json`));
  const turnsOf = (name) => linesOf(journalOf(name)).filter((entry) => entry.kind === 'turn');
  const busyOf = (name) => {
    const lock = readJson(lockOf(name), null);
    return lock !== null && alive(lock.pid) ? lock : null;
  };

  const start = (name, target) => {
    if (!NAME.test(name)) throw failure(`peer name must be lowercase letters, digits and dashes: ${name}`, 'BAD_NAME', 2);
    const folder = resolve(target);
    if (!existsSync(folder) || !statSync(folder).isDirectory()) throw failure(`not a directory: ${folder}`, 'NO_DIR', 2);
    const registry = peers();
    if (registry[name]) throw failure(`peer ${name} already exists`, 'EXISTS', 2);
    registry[name] = { name, dir: folder, session: validateSessionId(`peer-${name}-${randomBytes(4).toString('hex')}`), createdAt: new Date().toISOString() };
    writeJson(peersPath, registry);
    record(name, { kind: 'start', session: registry[name].session });
    return registry[name];
  };

  const resume = (name) => {
    const peer = peerOf(name);
    if (!sessionSaved(peer)) throw failure(`saved session ${peer.session} of ${name} is missing; refusing a fresh start`, 'SESSION_MISSING', 4);
    record(name, { kind: 'resume', session: peer.session });
    return { name, session: peer.session };
  };

  const instruct = (name, prompt) => {
    const peer = peerOf(name);
    if (typeof prompt !== 'string' || prompt.trim() === '') throw failure('a prompt is required', 'NO_PROMPT', 2);
    if (busyOf(name) !== null) throw failure(`peer ${name} is busy; send at its turn end`, 'BUSY', 3);
    const first = !sessionSaved(peer) && turnsOf(name).length === 0;
    if (!first) resume(name);
    const sessionArgs = first ? ['--session', peer.session] : ['-r', peer.session];
    return new Promise((done) => {
      const child = spawn(process.execPath, [BIN, '--cwd', peer.dir, '--scope', 'full', ...sessionArgs, '-p', prompt], { cwd: peer.dir, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      writeJson(lockOf(name), { pid: child.pid, startedAt: new Date().toISOString() });
      let text = '';
      let errors = '';
      child.stdout.on('data', (chunk) => {
        text += chunk;
      });
      child.stderr.on('data', (chunk) => {
        errors += chunk;
      });
      let settled = false;
      const settle = (exitCode, extra = '') => {
        if (settled) return;
        settled = true;
        rmSync(lockOf(name), { force: true });
        const reply = { name, exitCode, text: text.trim(), stderr: `${errors}${extra}`.trim().slice(-2000) };
        record(name, { kind: 'turn', ...reply });
        done(reply);
      };
      child.on('error', (error) => settle(127, String(error.message)));
      child.on('close', (code, signal) => settle(code ?? (signal ? 143 : 1)));
    });
  };

  const statusOf = (peer) => {
    const turns = turnsOf(peer.name);
    const last = turns.at(-1);
    return { name: peer.name, dir: peer.dir, session: peer.session, sessionSaved: sessionSaved(peer), busy: busyOf(peer.name) !== null, turns: turns.length, lastTurn: last ? { at: last.at, exitCode: last.exitCode } : null };
  };

  const stop = (name) => {
    peerOf(name);
    const lock = readJson(lockOf(name), null);
    if (lock === null) return { name, stopped: false };
    if (alive(lock.pid)) {
      try {
        killTree(lock.pid);
      } catch {}
    }
    rmSync(lockOf(name), { force: true });
    record(name, { kind: 'stop', pid: lock.pid });
    return { name, stopped: true, pid: lock.pid };
  };

  const decisions = () => (existsSync(join(root, 'specs', 'decisions.md')) ? readFileSync(join(root, 'specs', 'decisions.md'), 'utf8').split('\n').filter((line) => /^- D\d+ /.test(line)) : []);

  const queues = () => Object.fromEntries(namesIn(join(root, 'specs', 'queue'), (file) => file.endsWith('.md')).map((file) => [
    file.slice(0, -3),
    readFileSync(join(root, 'specs', 'queue', file), 'utf8').split('\n').filter((line) => /^\d+\. /.test(line)).length,
  ]));

  return {
    start,
    resume,
    instruct,
    stop,
    status: (name) => (name ? statusOf(peerOf(name)) : Object.values(peers()).map(statusOf)),
    journal: (name, count = 10) => linesOf(journalOf(name)).slice(-count),
    list: () => ({ peers: Object.keys(peers()), projects: namesIn(projectsRoot, (name) => existsSync(join(projectsRoot, name, 'AGENTS.md')) || existsSync(join(projectsRoot, name, '.git'))) }),
    decisions,
    reconcile() {
      const ledger = decisions().map((line) => Number(/^- D(\d+) /.exec(line)[1]));
      const cited = new Map();
      const sources = [...namesIn(join(root, 'specs', 'queue'), (file) => file.endsWith('.md')).map((file) => join(root, 'specs', 'queue', file)), ...namesIn(join(root, 'specs'), (file) => file.endsWith('.md') && file !== 'decisions.md').map((file) => join(root, 'specs', file))];
      for (const path of sources) {
        if (!existsSync(path)) continue;
        for (const match of readFileSync(path, 'utf8').matchAll(/\bD(\d+)\b/g)) {
          const number = Number(match[1]);
          cited.set(number, [...(cited.get(number) ?? []), basename(path)]);
        }
      }
      const found = (number) => ({ decision: `D${number}`, cited: [...new Set(cited.get(number))] });
      return {
        missingFromLedger: [...cited.keys()].filter((number) => !ledger.includes(number)).map(found),
        waiting: [...cited.keys()].filter((number) => ledger.includes(number)).map(found),
        unreferenced: ledger.filter((number) => !cited.has(number)).map((number) => `D${number}`),
      };
    },
    cycle() {
      const gate = createGate({ root, home, env, out: () => {} });
      const tickets = gate.list();
      return {
        peers: this.status(),
        gate: { running: tickets.filter((ticket) => ticket.status === 'running').length, queued: tickets.filter((ticket) => ticket.status === 'queued').length, recent: gate.history(5).map((ticket) => ({ id: ticket.id, label: ticket.label, status: ticket.status, exitCode: ticket.exitCode })) },
        specs: namesIn(join(root, 'specs'), (file) => file.endsWith('.md')).map((file) => file.slice(0, -3)),
        queues: queues(),
        decisions: decisions(),
        host: { freeMb: Math.round(freemem() / 2 ** 20), totalMb: Math.round(totalmem() / 2 ** 20), load1: Number(loadavg()[0].toFixed(2)), cpus: cpus().length },
      };
    },
    house({ dryRun = false } = {}) {
      const removed = [];
      const drop = (path, label) => {
        removed.push(label);
        if (!dryRun) rmSync(path, { recursive: true, force: true });
      };
      for (const file of namesIn(join(dir, 'busy'), () => true)) {
        const lock = readJson(join(dir, 'busy', file), null);
        if (lock !== null && !alive(lock.pid)) drop(join(dir, 'busy', file), `stale busy lock ${file}`);
      }
      const results = join(home, '.gm', 'gate', 'results');
      for (const file of namesIn(results, () => true)) {
        if (Date.now() - statSync(join(results, file)).mtimeMs > DAY_MS) drop(join(results, file), `gate result ${file}`);
      }
      return { dryRun, removed };
    },
    async watch(timeoutMs = 600000) {
      const baseline = Object.fromEntries(Object.keys(peers()).map((name) => [name, linesOf(journalOf(name)).length]));
      const until = Date.now() + timeoutMs;
      for (;;) {
        for (const name of Object.keys(peers())) {
          const lines = linesOf(journalOf(name));
          const fresh = lines.slice(baseline[name] ?? 0).filter((entry) => entry.kind === 'turn' || entry.kind === 'stop');
          if (fresh.length > 0) return { name, ...fresh[0] };
        }
        if (Date.now() >= until) return { timedOut: true };
        await sleep(200);
      }
    },
  };
};

export const createSuperagentTools = (superagent) => [
  defineTool('list_projects', 'List the registered peers and the project folders beside the workspace.', {}, [], async () => superagent.list(), { idempotent: true, readOnly: true }),
  defineTool('start', 'Register a peer: a project folder that its own saved session belongs to.', { name: { type: 'string' }, dir: { type: 'string' } }, ['name', 'dir'], async ({ name, dir }) => superagent.start(name, dir)),
  defineTool('cycle', 'Read the whole dispatch state in one call: peers, gate tickets, spec and queue files, decisions and host memory.', {}, [], async () => superagent.cycle(), { idempotent: true, readOnly: true }),
  defineTool('stop', 'Stop the running turn of a peer by its recorded process.', { name: { type: 'string' } }, ['name'], async ({ name }) => superagent.stop(name)),
  defineTool('status', 'Report every peer, or one peer: folder, saved session, busy state and last turn.', { name: { type: 'string' } }, [], async ({ name }) => superagent.status(name), { idempotent: true, readOnly: true }),
  defineTool('instruct', 'Send a prompt to a peer, resume its saved session and wait for the turn to end; the reply is the turn text.', { name: { type: 'string' }, prompt: { type: 'string' } }, ['name', 'prompt'], async ({ name, prompt }) => superagent.instruct(name, prompt)),
  defineTool('journal', 'Read the last entries of a peer journal.', { name: { type: 'string' }, count: { type: 'integer' } }, ['name'], async ({ name, count }) => superagent.journal(name, count ?? 10), { idempotent: true, readOnly: true }),
];

export const runSuperagentCommand = async (argv, { root, home, env = process.env, stdout, stderr }) => {
  const [verb, ...rest] = argv;
  const superagent = createSuperagent({ root, home, env });
  const show = (value) => stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  try {
    if (verb === 'list') show(superagent.list());
    else if (verb === 'start') show(superagent.start(rest[0], rest[1] ?? ''));
    else if (verb === 'status') show(superagent.status(rest[0]));
    else if (verb === 'resume') show(superagent.resume(rest[0]));
    else if (verb === 'instruct') {
      const reply = await superagent.instruct(rest[0], rest.slice(1).join(' '));
      stdout.write(`${reply.text}\n`);
      if (reply.exitCode !== 0) stderr.write(`${reply.stderr}\n`);
      return reply.exitCode;
    } else if (verb === 'journal') for (const entry of superagent.journal(rest[0], Number(rest[1] ?? 10))) stdout.write(`${JSON.stringify(entry)}\n`);
    else if (verb === 'stop') show(superagent.stop(rest[0]));
    else if (verb === 'cycle') show(superagent.cycle());
    else if (verb === 'reconcile') show(superagent.reconcile());
    else if (verb === 'decisions') for (const line of superagent.decisions()) stdout.write(`${line}\n`);
    else if (verb === 'house') show(superagent.house({ dryRun: rest.includes('--dry-run') }));
    else if (verb === 'watch') {
      const at = rest.indexOf('--timeout');
      show(await superagent.watch(at < 0 ? 600000 : Number(rest[at + 1])));
    }
    else {
      stderr.write('usage: gm superagent list | start <name> <dir> | status [name] | resume <name> | instruct <name> <prompt> | journal <name> [n] | stop <name> | cycle | decisions | house [--dry-run] | watch [--timeout ms]\n');
      return 2;
    }
    return 0;
  } catch (error) {
    stderr.write(`gm superagent: ${error.message}\n`);
    return error.exit ?? 1;
  }
};
