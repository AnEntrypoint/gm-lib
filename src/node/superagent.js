import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { cpus, freemem, loadavg, totalmem } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { killTree } from './process-tree.js';
import { PEER_NAME } from '../core/superagent-tools.js';
import { validateSessionId } from '../core/session.js';
import { createGate } from './gate.js';
import { nodeSessionDir } from './host.js';
import { alive, countFlag, readJson, sleep, withLock, writeJsonAtomic as writeJson } from './state.js';

const BIN = fileURLToPath(new URL('../../bin/gm.js', import.meta.url));
const DAY_MS = 24 * 60 * 60 * 1000;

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
    if (!PEER_NAME.test(name)) throw failure(`peer name must be lowercase letters, digits and dashes: ${name}`, 'BAD_NAME', 2);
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

  const instruct = async (name, prompt) => {
    const peer = peerOf(name);
    if (typeof prompt !== 'string' || prompt.trim() === '') throw failure('a prompt is required', 'NO_PROMPT', 2);
    mkdirSync(join(dir, 'busy'), { recursive: true });
    const turn = await withLock(lockOf(name), () => {
      if (busyOf(name) !== null) throw failure(`peer ${name} is busy; send at its turn end`, 'BUSY', 3);
      const first = !sessionSaved(peer) && turnsOf(name).length === 0;
      if (!first) resume(name);
      const sessionArgs = first ? ['--session', peer.session] : ['-r', peer.session];
      const child = spawn(process.execPath, [BIN, '--cwd', peer.dir, '--scope', 'full', ...sessionArgs, '-p', prompt], { cwd: peer.dir, env, detached: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      writeJson(lockOf(name), { pid: child.pid, startedAt: new Date().toISOString() });
      record(name, { kind: 'instruct', pid: child.pid ?? null, prompt });
      return { done: new Promise((done) => {
        let text = '';
        let errors = '';
        const out = new TextDecoder();
        const err = new TextDecoder();
        child.stdout.on('data', (chunk) => {
          text += out.decode(chunk, { stream: true });
        });
        child.stderr.on('data', (chunk) => {
          errors += err.decode(chunk, { stream: true });
        });
        let settled = false;
        const settle = (exitCode, extra = '') => {
          if (settled) return;
          settled = true;
          text += out.decode();
          errors += err.decode();
          rmSync(lockOf(name), { force: true });
          const reply = { name, exitCode, text: text.trim(), stderr: `${errors}${extra}`.trim().slice(-2000) };
          record(name, { kind: 'turn', ...reply });
          done(reply);
        };
        child.on('error', (error) => settle(127, String(error.message)));
        child.on('close', (code, signal) => settle(code ?? (signal ? 143 : 1)));
      }) };
    });
    return turn.done;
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
    journal: (name, count = 10) => (count === 0 ? [] : linesOf(journalOf(name)).slice(-count)),
    list: () => ({ workspace: resolve(root), projectsDir: resolve(projectsRoot), peers: Object.keys(peers()), projects: namesIn(projectsRoot, (name) => existsSync(join(projectsRoot, name, 'AGENTS.md')) || existsSync(join(projectsRoot, name, '.git'))) }),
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
      for (const file of namesIn(join(dir, 'busy'), (entry) => entry.endsWith('.json'))) {
        const lock = readJson(join(dir, 'busy', file), null);
        if (lock !== null && !alive(lock.pid)) drop(join(dir, 'busy', file), `stale busy lock ${file}`);
      }
      const running = (file) => {
        const ticket = readJson(join(home, '.gm', 'gate', 'tickets', `${file.replace(/\.(json|log)$/, '')}.json`), null);
        return ticket?.status === 'running' && alive(ticket.pid);
      };
      for (const sub of ['results', 'tickets']) {
        const folder = join(home, '.gm', 'gate', sub);
        for (const file of namesIn(folder, () => true)) {
          if (Date.now() - statSync(join(folder, file)).mtimeMs > DAY_MS && !running(file)) drop(join(folder, file), `gate ${sub === 'results' ? 'result' : 'ticket'} ${file}`);
        }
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
      const interrupt = () => {
        try {
          superagent.stop(rest[0]);
        } catch {}
      };
      for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, interrupt);
      const reply = await superagent.instruct(rest[0], rest.slice(1).join(' ')).finally(() => {
        for (const signal of ['SIGINT', 'SIGTERM']) process.off(signal, interrupt);
      });
      stdout.write(`${reply.text}\n`);
      if (reply.exitCode !== 0) stderr.write(`${reply.stderr}\n`);
      return reply.exitCode;
    } else if (verb === 'journal') for (const entry of superagent.journal(rest[0], countFlag(rest[1], 10, 'the journal count'))) stdout.write(`${JSON.stringify(entry)}\n`);
    else if (verb === 'stop') show(superagent.stop(rest[0]));
    else if (verb === 'cycle') show(superagent.cycle());
    else if (verb === 'reconcile') show(superagent.reconcile());
    else if (verb === 'decisions') for (const line of superagent.decisions()) stdout.write(`${line}\n`);
    else if (verb === 'house') show(superagent.house({ dryRun: rest.includes('--dry-run') }));
    else if (verb === 'watch') {
      const at = rest.indexOf('--timeout');
      show(await superagent.watch(countFlag(at < 0 ? undefined : rest[at + 1] ?? '', 600000, '--timeout')));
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

export { createSuperagentTools } from '../core/superagent-tools.js';
