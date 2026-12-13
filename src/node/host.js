import * as nodeFs from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { availableParallelism, homedir, platform, release, tmpdir } from 'node:os';
import * as nodePath from 'node:path';
import { delimiter, join, resolve } from 'node:path';
import { createFsOps } from '../core/fs-ops.js';
import { createNodeRunCode } from './run-code.js';
import { killTree as killProcessTree } from './process-tree.js';

const EXIT_GRACE_MS = 200;

export const projectSlug = (path) => resolve(path).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'root';

export const nodeSessionDir = (root, home = homedir()) => join(home, '.gm', 'projects', projectSlug(root), 'sessions');

const which = (name, env = process.env) => {
  const exts = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
  for (const dir of (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const path = join(dir, `${name}${ext}`);
      if (nodeFs.existsSync(path)) return path;
    }
  }
  return '';
};

const gitWorktree = (root) => {
  const result = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : 'unavailable';
};

export const nodeRuntime = (root, shell) => {
  const gitPath = which('git');
  return {
    operatingSystem: `${platform()} ${release()}`,
    shellPath: which(shell) || shell,
    gitAvailable: gitPath !== '',
    gitWorktree: gitPath ? gitWorktree(root) : 'unavailable',
  };
};

export const nodeEnvironmentPrompt = (root) => [
  '# Environment',
  '',
  `- You run in a terminal on the user's computer through gm, a Node CLI. The workspace is \`${root}\`, a real directory: the file tools and the Bash tool both act on the real filesystem, and relative paths resolve against the workspace.`,
  '- The Bash tool starts a fresh bash process for each call in the workspace (or in cwd when given); cd and exported variables do not carry over, so chain dependent steps with && in one command.',
  '- A long-running process (a server, a watcher) must be started detached with its output sent to a log file, and stopped by its PID before you finish; never leave one running unless the user asks.',
  '- run_code bodies run in this Node process: require resolves packages from the workspace, and format esm allows import statements.',
].join('\n');

const killTree = (child, signal = 'SIGTERM') => {
  try {
    killProcessTree(child.pid, signal);
  } catch {
    child.kill(signal);
  }
};

export const createNodeBash = ({ root, shell = 'bash', env = process.env }) => {
  const spawned = new Map();
  const running = new Set();
  const bash = (command) => new Promise((done) => {
    const child = spawn(shell, ['-c', command], { cwd: root, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    running.add(child);
    spawned.set(child.pid, Date.now());
    let output = '';
    let settled = false;
    let exitCode = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      running.delete(child);
      child.stdout.destroy();
      child.stderr.destroy();
      done({ output, exitCode: exitCode ?? 130 });
    };
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('error', (error) => {
      output += String(error?.message ?? error);
      exitCode = 127;
      finish();
    });
    child.on('exit', (code, signal) => {
      exitCode = code ?? (signal ? 128 + (signal === 'SIGKILL' ? 9 : 15) : null);
      setTimeout(finish, EXIT_GRACE_MS).unref?.();
    });
    child.on('close', finish);
  });
  const cancelBash = () => {
    for (const child of running) killTree(child);
  };
  const groupAlive = (pid) => {
    try {
      process.kill(-pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const stopOrphans = (since) => {
    const stopped = [];
    for (const [pid, startedAt] of spawned) {
      if (startedAt < since) continue;
      if (groupAlive(pid)) {
        try {
          process.kill(-pid, 'SIGTERM');
        } catch {}
        stopped.push(pid);
      }
      spawned.delete(pid);
    }
    return stopped;
  };
  return { bash, cancelBash, stopOrphans };
};

export const createNodeHost = ({ root = process.cwd(), home = homedir(), shell = 'bash', ask, sessionDir, env = process.env, version = 'gm (gm-lib, node)', environmentPrompt, fetch, ...overrides } = {}) => {
  const workspace = resolve(root);
  const { bash, cancelBash, stopOrphans } = createNodeBash({ root: workspace, shell, env });
  const runtime = nodeRuntime(workspace, shell);
  return {
    workspace,
    home,
    sessionDir: sessionDir ?? nodeSessionDir(workspace, home),
    environmentPrompt: environmentPrompt ?? nodeEnvironmentPrompt(workspace),
    runtime,
    version,
    fsOp: createFsOps(nodeFs, { root: workspace, path: nodePath }),
    bash,
    cancelBash,
    stopOrphans,
    runCode: createNodeRunCode(workspace),
    ask,
    localState: () => ({ run: { cwd: workspace } }),
    ...(fetch ? { fetch } : {}),
    ...overrides,
    processInfo: () => ({ cwd: workspace, execPath: process.execPath, pid: process.pid, platform: platform(), version: process.version, release: release(), homedir: home, tmpdir: tmpdir(), parallelism: availableParallelism() }),
  };
};
