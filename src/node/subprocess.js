import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, mkdtempSync, openSync, rmSync, unlinkSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleepMs } from 'node:timers/promises';
import { createProcessInspector, linuxProcessGroupHasLiveMembers } from './process-inspector.js';
import { killTree } from './process-tree.js';

export { createProcessInspector, linuxProcessGroupHasLiveMembers };

export const MAX_TIMER_DELAY_MS = 2147483647;

const SPAWN_FAILED_PID = -1;
const POLL_MS = 15;
const SENSITIVE_ENV_PATTERN = /KEY|PASSWORD|SECRET|TOKEN/i;

export const scrubbedParentEnv = (parent = process.env, { dropPrefixes = [] } = {}) => {
  const prefixes = dropPrefixes.map((prefix) => prefix.toUpperCase());
  const env = {};
  for (const [key, value] of Object.entries(parent)) {
    if (value !== undefined && !SENSITIVE_ENV_PATTERN.test(key) && !prefixes.some((prefix) => key.toUpperCase().startsWith(prefix))) env[key] = value;
  }
  return env;
};

export const childEnv = (extra, { parentEnv = process.env, scrub = true, dropPrefixes = [] } = {}) => ({ ...(scrub ? scrubbedParentEnv(parentEnv, { dropPrefixes }) : parentEnv), ...extra });

let spillCounter = 0;
let defaultSpillDir;

const privateSpillDir = () => {
  if (defaultSpillDir === undefined) {
    const dir = mkdtempSync(join(tmpdir(), 'gm-subprocess-'));
    defaultSpillDir = dir;
    process.once('exit', () => {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {}
    });
  }
  return defaultSpillDir;
};

export class OutputCollector {
  headChunks = [];
  headSize = 0;
  chunks = [];
  bytes = 0;
  dropped = false;
  spillFd;
  spillFile;
  spillDisabled;
  total = 0;

  constructor(maxBytes, maxSpillBytes, label, spillDir, headBytes = 0) {
    this.maxBytes = maxBytes;
    this.headBytes = Math.min(headBytes, maxBytes);
    this.maxSpillBytes = maxSpillBytes;
    this.label = label;
    this.spillDir = spillDir;
    this.spillDisabled = maxSpillBytes === undefined;
  }

  push(chunk) {
    this.total += chunk.length;
    const overflows = this.headSize + this.bytes + chunk.length > this.maxBytes;
    if (!this.spillDisabled && (overflows || this.spillFd !== undefined)) this.spillAll(chunk);
    let rest = chunk;
    if (this.headSize < this.headBytes) {
      const take = Math.min(this.headBytes - this.headSize, rest.length);
      this.headChunks.push(rest.subarray(0, take));
      this.headSize += take;
      rest = rest.subarray(take);
      if (rest.length === 0) return;
    }
    const tailMax = this.maxBytes - this.headBytes;
    this.chunks.push(rest);
    this.bytes += rest.length;
    while (this.bytes > tailMax) {
      const head = this.chunks[0];
      const excess = this.bytes - tailMax;
      if (head.length <= excess) {
        this.chunks.shift();
        this.bytes -= head.length;
      } else {
        this.chunks[0] = head.subarray(excess);
        this.bytes -= excess;
      }
      this.dropped = true;
    }
  }

  spillAll(chunk) {
    if (this.maxSpillBytes !== undefined && this.total > this.maxSpillBytes) {
      this.discardSpill();
      return;
    }
    if (this.spillFd === undefined) {
      this.spillFile = join(this.spillDir, `gm-subprocess-${process.pid}-${++spillCounter}-${randomBytes(6).toString('hex')}-${this.label}.log`);
      this.spillFd = openSync(this.spillFile, 'wx', 0o600);
      for (const prior of [...this.headChunks, ...this.chunks]) writeSync(this.spillFd, prior);
    }
    writeSync(this.spillFd, chunk);
  }

  discardSpill() {
    const fd = this.spillFd;
    const file = this.spillFile;
    this.spillFd = undefined;
    this.spillFile = undefined;
    this.spillDisabled = true;
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        this.spillFd = fd;
      }
    }
    if (file !== undefined) {
      try {
        unlinkSync(file);
      } catch {}
    }
  }

  readFrom(fromByte) {
    const tailStart = this.total - this.bytes;
    const head = Buffer.concat(this.headChunks);
    const tail = Buffer.concat(this.chunks);
    const gap = Math.max(fromByte, this.headSize) < tailStart;
    const parts = [];
    if (fromByte < this.headSize) parts.push(head.subarray(fromByte));
    parts.push(fromByte > tailStart ? tail.subarray(fromByte - tailStart) : tail);
    return {
      text: Buffer.concat(parts).toString('utf8'),
      nextOffset: this.total,
      lossy: gap,
      ...(this.spillFile !== undefined ? { spillPath: this.spillFile } : {}),
    };
  }

  seal() {
    if (this.spillFd === undefined) return;
    try {
      closeSync(this.spillFd);
    } catch {
      this.spillFile = undefined;
    }
    this.spillFd = undefined;
  }

  finalize() {
    this.seal();
    const head = Buffer.concat(this.headChunks).toString('utf8');
    const tail = Buffer.concat(this.chunks).toString('utf8');
    return {
      text: head + tail,
      head: this.dropped ? head.replace(/�+$/, '') : head,
      tail: this.dropped ? tail.replace(/^�+/, '') : tail,
      truncated: this.dropped,
      totalBytes: this.total,
      omittedBytes: this.total - this.headSize - this.bytes,
      ...(this.spillFile !== undefined ? { spillPath: this.spillFile } : {}),
    };
  }
}

export const boundedText = (result, { name = 'output' } = {}) => {
  if (!result.truncated) return result.text;
  const where = result.spillPath === undefined ? 'no full copy was kept' : `full ${name} saved to ${result.spillPath}`;
  return `${result.head}\n... ${result.omittedBytes} bytes omitted ...\n${result.tail}\n[${result.totalBytes} bytes of ${name}; ${where}]`;
};

const signalTree = (pid, sig, child) => {
  if (pid <= 0) return;
  try {
    if (process.platform === 'win32') killTree(pid, sig);
    else process.kill(-pid, sig);
  } catch {
    try {
      child.kill(sig);
    } catch {}
  }
};

export const spawnSubprocess = (spec, internals = {}) => {
  if (!Number.isFinite(spec.graceMs) || spec.graceMs <= 0 || spec.graceMs > MAX_TIMER_DELAY_MS) {
    throw new Error(`subprocess graceMs must be a positive finite number no greater than ${MAX_TIMER_DELAY_MS}`);
  }
  const drainMs = spec.drainMs ?? spec.graceMs;
  const spillDir = internals.spillDir ?? privateSpillDir();
  const platform = internals.platform ?? process.platform;
  const linuxGroupHasLiveMembers = internals.linuxProcessGroupHasLiveMembers ?? linuxProcessGroupHasLiveMembers;

  if (spec.signal?.aborted) throw new Error(`aborted before spawn: ${String(spec.signal.reason ?? 'aborted')}`);
  const [program, ...args] = spec.argv;
  if (program === undefined || program.length === 0) throw new Error('invalid argv: expected a non-empty program name at argv[0]');

  const stdio = spec.stdio ?? {};
  const outMode = stdio.stdout ?? 'pipe';
  const errMode = stdio.stderr ?? 'pipe';
  const stdinMode = stdio.stdin ?? 'ignore';
  const isCollect = (mode) => mode !== 'pipe' && mode !== 'inherit' && mode !== 'merge';

  const env = childEnv(spec.env, { parentEnv: spec.parentEnv, scrub: spec.scrubEnv !== false, dropPrefixes: spec.dropEnvPrefixes });
  const child = spawn(program, args, {
    cwd: spec.cwd,
    env,
    stdio: [stdinMode === 'ignore' ? 'ignore' : 'pipe', outMode === 'inherit' ? 'inherit' : 'pipe', errMode === 'inherit' ? 'inherit' : 'pipe'],
    detached: true,
  });

  const makeCollector = (mode, label) => new OutputCollector(mode.maxBytes, mode.spill?.maxBytes, label, spillDir, mode.headBytes ?? 0);
  const stdoutCollector = isCollect(outMode) && child.stdout !== null ? makeCollector(outMode, 'stdout') : undefined;
  if (stdoutCollector !== undefined) child.stdout.on('data', (chunk) => stdoutCollector.push(chunk));
  let stderrCollector;
  if (errMode === 'merge' && stdoutCollector !== undefined) {
    child.stderr?.on('data', (chunk) => stdoutCollector.push(chunk));
  } else if (isCollect(errMode) && child.stderr !== null) {
    stderrCollector = makeCollector(errMode, 'stderr');
    child.stderr.on('data', (chunk) => stderrCollector.push(chunk));
  }

  let graceTimer;
  let treeExitObserved = false;
  let treeExitObservation;
  let settled = false;

  const pid = child.pid ?? SPAWN_FAILED_PID;

  const treeAlive = () => {
    if (treeExitObserved) return false;
    if (pid <= 0) return false;
    try {
      process.kill(-pid, 0);
      if (settled && platform === 'linux' && linuxGroupHasLiveMembers(pid) === false) return false;
      return true;
    } catch (error) {
      if (error.code === 'ESRCH') return false;
      if (error.code === 'EPERM') return true;
      return child.exitCode === null && child.signalCode === null;
    }
  };

  const observeTreeExit = () => {
    treeExitObservation ??= (async () => {
      while (treeAlive()) await sleepMs(POLL_MS);
      treeExitObserved = true;
      if (graceTimer !== undefined) clearTimeout(graceTimer);
      graceTimer = undefined;
    })();
    return treeExitObservation;
  };

  const kill = (sig) => {
    if (!treeAlive()) return;
    signalTree(pid, sig, child);
  };

  const terminate = () => {
    if (treeExitObserved || graceTimer !== undefined) return;
    void observeTreeExit();
    if (treeExitObserved) return;
    kill('SIGTERM');
    graceTimer = setTimeout(() => kill('SIGKILL'), spec.graceMs);
  };

  const terminateForHostExit = () => kill('SIGKILL');

  const onAbort = () => terminate();
  spec.signal?.addEventListener('abort', onAbort, { once: true });

  if (typeof stdinMode === 'object' && child.stdin !== null) {
    child.stdin.on('error', () => {});
    child.stdin.end(stdinMode.data);
  }

  const done = new Promise((resolve, reject) => {
    let pipeDrainTimer;
    const cleanup = () => {
      if (pipeDrainTimer !== undefined) clearTimeout(pipeDrainTimer);
      spec.signal?.removeEventListener('abort', onAbort);
    };
    const settle = (exitCode, signal) => {
      if (settled) return;
      settled = true;
      if (stdoutCollector !== undefined) child.stdout?.destroy();
      if (stderrCollector !== undefined || errMode === 'merge') child.stderr?.destroy();
      stdoutCollector?.seal();
      stderrCollector?.seal();
      cleanup();
      resolve({ exitCode, signal });
    };
    child.on('error', (error) => {
      settled = true;
      cleanup();
      reject(error);
    });
    child.on('exit', (exitCode, signal) => {
      pipeDrainTimer = setTimeout(() => settle(exitCode, signal), drainMs);
    });
    child.on('close', settle);
  });

  const waitForExit = async (signal) => {
    const observed = observeTreeExit();
    if (treeExitObserved) return true;
    if (signal?.aborted) return false;
    if (signal === undefined) {
      await observed;
      return true;
    }
    const aborted = Promise.withResolvers();
    const onWaitAbort = () => aborted.resolve(false);
    signal.addEventListener('abort', onWaitAbort, { once: true });
    try {
      return await Promise.race([observed.then(() => true), aborted.promise]);
    } finally {
      signal.removeEventListener('abort', onWaitAbort);
    }
  };

  return {
    pid,
    stdin: stdinMode === 'pipe' ? child.stdin ?? undefined : undefined,
    stdout: outMode === 'pipe' ? child.stdout ?? undefined : undefined,
    stderr: errMode === 'pipe' ? child.stderr ?? undefined : undefined,
    collected: {
      ...(stdoutCollector !== undefined ? { stdout: stdoutCollector } : {}),
      ...(stderrCollector !== undefined ? { stderr: stderrCollector } : {}),
    },
    done,
    alive: treeAlive,
    terminate,
    terminateForHostExit,
    waitForExit,
  };
};
