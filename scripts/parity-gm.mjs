import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const GM_BIN = process.argv[2] ?? '/config/.gmnew/current/gm';
const LIB_BIN = fileURLToPath(new URL('../bin/gm.js', import.meta.url));
const WITNESS = 'note.txt reads alpha gamma after the edit';
const TASKS = [
  { id: 'skill', gm: "await gm.read_file({ path: 'skill://gm/SKILL.md' }); return 'skill read';", lib: "return 'no skill to read';" },
  { id: 'write', gm: "await gm.write_file({ path: 'note.txt', content: 'alpha beta' }); return 'written';", lib: "await write_file({ path: 'note.txt', content: 'alpha beta' }); return 'written';" },
  { id: 'edit', gm: "await gm.edit_file({ path: 'note.txt', old: 'beta', new: 'gamma' }); return 'edited';", lib: "await edit_file({ path: 'note.txt', old: 'beta', new: 'gamma' }); return 'edited';" },
  { id: 'check', gm: "return String(await gm.run_shell({ command: 'cat note.txt' }));", lib: "return String(await Bash({ command: 'cat note.txt' }));" },
];

const openServer = (command, args, cwd) => {
  const child = spawn(command, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  const waiting = new Map();
  let buffer = '';
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let at = buffer.indexOf('\n');
    while (at !== -1) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (line.startsWith('{')) {
        const message = JSON.parse(line);
        if (message.id !== undefined) waiting.get(message.id)?.(message);
      }
      at = buffer.indexOf('\n');
    }
  });
  let serial = 0;
  const request = (method, params, ms) => new Promise((done, fail) => {
    const id = ++serial;
    const timer = setTimeout(() => fail(new Error(`timeout: ${method}`)), ms);
    waiting.set(id, (message) => {
      clearTimeout(timer);
      waiting.delete(id);
      done(message);
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  const notify = (method) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`);
  return { pid: child.pid, request, notify, stderr: () => stderr, stop: () => child.kill('SIGTERM') };
};

const textOf = (reply) => (reply.result?.content ?? []).map((block) => block.text ?? '').join('\n');

const runSide = async ({ label, command, args, dir, gm }) => {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const server = openServer(command, args, dir);
  const side = { label, serverPid: server.pid, workerPids: [], tasks: {}, finish: null, file: null };
  try {
    await server.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'parity', version: '0' } }, 60000);
    server.notify('notifications/initialized');
    side.tools = (await server.request('tools/list', {}, 60000)).result.tools.map((tool) => tool.name);
    if (gm) await server.request('tools/call', { name: 'next_context', arguments: { task: 'parity task list' } }, 60000);
    for (const task of TASKS) {
      const reply = await server.request('tools/call', { name: 'run_code', arguments: { body: gm ? task.gm : task.lib } }, 120000);
      side.tasks[task.id] = { isError: reply.result?.isError === true, text: textOf(reply) };
    }
    const finish = await server.request('tools/call', { name: 'finish', arguments: { witness: WITNESS } }, 120000);
    side.finish = { isError: finish.result?.isError === true, text: textOf(finish) };
    side.file = existsSync(join(dir, 'note.txt')) ? readFileSync(join(dir, 'note.txt'), 'utf8') : null;
  } finally {
    side.workerPids = [...server.stderr().matchAll(/worker running \(pid (\d+)\)/g)].map((match) => Number(match[1]));
    server.stop();
    for (const pid of side.workerPids) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {}
    }
  }
  return side;
};

const base = join(tmpdir(), 'gm-lib-parity');
const gmSide = await runSide({ label: 'gm', command: GM_BIN, args: ['serve', '--workspace', join(base, 'gm')], dir: join(base, 'gm'), gm: true });
const libSide = await runSide({ label: 'gm-lib', command: process.execPath, args: [LIB_BIN, 'mcp'], dir: join(base, 'gm-lib'), gm: false });

const mismatches = [];
if (gmSide.file !== libSide.file) mismatches.push(`file: ${JSON.stringify(gmSide.file)} vs ${JSON.stringify(libSide.file)}`);
for (const task of TASKS) {
  if (gmSide.tasks[task.id].isError || libSide.tasks[task.id].isError) mismatches.push(`task ${task.id} failed`);
}
for (const side of [gmSide, libSide]) {
  if (side.finish.isError) mismatches.push(`${side.label} finish refused`);
  if (!side.finish.text.includes(WITNESS)) mismatches.push(`${side.label} finish did not echo the witness`);
}
const report = { witness: WITNESS, file: gmSide.file, mismatches, sides: [gmSide, libSide] };
console.log(JSON.stringify(report, null, 1));
process.exitCode = mismatches.length === 0 ? 0 : 1;
