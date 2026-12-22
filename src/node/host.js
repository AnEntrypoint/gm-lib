import * as nodeFs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { availableParallelism, homedir, platform, release, tmpdir } from 'node:os';
import * as nodePath from 'node:path';
import { delimiter, join, resolve } from 'node:path';
import { createFsOps } from '../core/fs-ops.js';
import { createNodeDesktop } from './freefall.js';
import { createNodeRunCode } from './run-code.js';
import { loadNodeSettings } from './settings.js';
import { withLock } from './state.js';
import { boundedText, spawnSubprocess } from './subprocess.js';

const EXIT_GRACE_MS = 200;
const KILL_GRACE_MS = 3000;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const MAX_SPILL_BYTES = 64 * 1024 * 1024;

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
  const result = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, encoding: 'utf8', windowsHide: true });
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
  '- The guidance above about background tasks and WaitFor does not apply here: the Bash tool has no run_in_background, WaitFor, TaskOutput or TaskStop. Run a build or test suite in the foreground with a `timeout` in seconds sized to it, and read its exit code and output from the result.',
  '- A long-running process (a server, a watcher) must be started detached with its output sent to a log file, for example `node server.js > server.log 2>&1 & echo $!`, and stopped by its PID before you finish; never leave one running unless the user asks.',
  '- run_code bodies run in this Node process: require resolves packages from the workspace, and format esm allows import statements.',
].join('\n');

export const nodeSuperagentEnvironmentPrompt = (root) => [
  '# Environment',
  '',
  `- You run in a terminal on the user's computer through gm, a Node CLI, as the superagent dispatcher. Your workspace is \`${root}\`; specs/, specs/queue/ and specs/decisions.md are read from it.`,
  '- Your only tools are list_projects, start, status, instruct, journal, stop and cycle. There is no Bash, run_code, file, git, gate or subagent tool here, so every such step is an instruct to a peer.',
  '- The guidance above about background tasks, WaitFor, edits, shell text and checks is for the peers, which have those tools. There is no WaitFor here: you wait for a peer with its instruct call, which returns when its turn ends.',
  `- list_projects returns workspace (this folder), projectsDir (its parent) and projects, the names of the folders in projectsDir that hold an AGENTS.md or a .git. A task that names no project is about this workspace: start a peer on \`${root}\` for it.`,
  '- Each peer is its own `gm -p --scope full` process in its folder, with every tool, on the model and provider this dispatcher was started with. A peer starts gate tickets from its own shell with `gm gate run`, and cycle shows them.',
].join('\n');

export const createNodeBash = ({ root, shell = 'bash', env = process.env, scrubEnv = true, maxOutputBytes = MAX_OUTPUT_BYTES, maxSpillBytes = MAX_SPILL_BYTES }) => {
  const spawned = new Map();
  const running = new Set();
  const bash = async (command, { signal } = {}) => {
    let handle;
    try {
      handle = spawnSubprocess({
        argv: [shell, '-c', command],
        cwd: root,
        parentEnv: env,
        scrubEnv,
        graceMs: KILL_GRACE_MS,
        drainMs: EXIT_GRACE_MS,
        stdio: { stdin: 'ignore', stdout: { maxBytes: maxOutputBytes, headBytes: Math.floor(maxOutputBytes / 2), spill: { maxBytes: maxSpillBytes } }, stderr: 'merge' },
      });
    } catch (error) {
      return { output: String(error?.message ?? error), exitCode: 127 };
    }
    running.add(handle);
    spawned.set(handle.pid, { startedAt: Date.now(), handle });
    const stop = () => handle.terminate();
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
    try {
      const { exitCode, signal } = await handle.done;
      return { output: boundedText(handle.collected.stdout.finalize()), exitCode: exitCode ?? (signal ? 128 + (signal === 'SIGKILL' ? 9 : 15) : 130) };
    } catch (error) {
      return { output: boundedText(handle.collected.stdout.finalize()) + String(error?.message ?? error), exitCode: 127 };
    } finally {
      signal?.removeEventListener('abort', stop);
      running.delete(handle);
      if (!handle.alive()) spawned.delete(handle.pid);
    }
  };
  const cancelBash = () => {
    for (const handle of running) handle.terminate();
  };
  const stopOrphans = (since) => {
    const stopped = [];
    for (const [pid, { startedAt, handle }] of spawned) {
      if (startedAt < since) continue;
      if (handle.alive()) {
        handle.terminate();
        stopped.push(pid);
      }
      spawned.delete(pid);
    }
    return stopped;
  };
  return { bash, cancelBash, stopOrphans };
};

export const createNodeHost = ({ root = process.cwd(), home = homedir(), shell = 'bash', ask, sessionDir, env = process.env, scrubEnv = true, version = 'gm (gm-lib, node)', environmentPrompt, fetch, settings = null, ...overrides } = {}) => {
  const workspace = resolve(root);
  const { bash, cancelBash, stopOrphans } = createNodeBash({ root: workspace, shell, env, scrubEnv });
  const runtime = nodeRuntime(workspace, shell);
  return {
    workspace,
    home,
    sessionDir: sessionDir ?? nodeSessionDir(workspace, home),
    environmentPrompt: environmentPrompt ?? nodeEnvironmentPrompt(workspace),
    superagentEnvironmentPrompt: nodeSuperagentEnvironmentPrompt(workspace),
    runtime,
    version,
    fsOp: createFsOps(nodeFs, { root: workspace, path: nodePath }),
    withLock: (key, work) => withLock(key, work),
    bash,
    bashCancelsBySignal: !Object.hasOwn(overrides, 'bash'),
    cancelBash,
    stopOrphans,
    runCode: createNodeRunCode(workspace),
    ask,
    desktop: createNodeDesktop({ home, env, settings: () => settings ?? loadNodeSettings({ env }) }),
    localState: () => ({ run: { cwd: workspace } }),
    ...(fetch ? { fetch } : {}),
    ...overrides,
    processInfo: () => ({ cwd: workspace, execPath: process.execPath, pid: process.pid, platform: platform(), version: process.version, release: release(), homedir: home, tmpdir: tmpdir(), parallelism: availableParallelism() }),
  };
};
