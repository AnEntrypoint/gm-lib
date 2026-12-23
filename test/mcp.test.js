import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BIN = fileURLToPath(new URL('../bin/gm.js', import.meta.url));
const REPLY_MS = 20000;

const session = async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-mcp-'));
  writeFileSync(join(dir, 'a.txt'), 'alpha\n');
  const child = spawn(process.execPath, [BIN, 'mcp'], { cwd: dir, env: { PATH: process.env.PATH, HOME: join(dir, 'home'), USERPROFILE: join(dir, 'home') }, stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  t.after(async () => {
    const exited = new Promise((done) => child.once('exit', done));
    child.kill();
    await exited;
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  const waiting = new Map();
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let at = buffer.indexOf('\n');
    while (at !== -1) {
      const message = JSON.parse(buffer.slice(0, at));
      buffer = buffer.slice(at + 1);
      waiting.get(message.id)?.(message);
      at = buffer.indexOf('\n');
    }
  });
  let serial = 0;
  const request = (method, params) => new Promise((done, fail) => {
    const id = ++serial;
    const timer = setTimeout(() => {
      waiting.delete(id);
      fail(new Error(`no reply to ${method} within ${REPLY_MS} ms; stderr: ${stderr}`));
    }, REPLY_MS);
    waiting.set(id, (message) => {
      clearTimeout(timer);
      waiting.delete(id);
      done(message);
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  const notify = (method) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`);
  return { request, notify };
};

test('gm mcp serves run_code, desktop and finish as a standard MCP server, and finish names what blocks it', async (t) => {
  const { request, notify } = await session(t);
  const init = await request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
  assert.equal(init.result.protocolVersion, '2024-11-05');
  assert.deepEqual(init.result.capabilities, { tools: {} });
  notify('notifications/initialized');
  const listed = await request('tools/list', {});
  assert.deepEqual(listed.result.tools.map((tool) => tool.name), ['run_code', 'desktop', 'finish']);
  const value = await request('tools/call', { name: 'run_code', arguments: { body: "return String(await read_file({ path: 'a.txt' })).includes('alpha');" } });
  assert.equal(value.result.content[0].text, 'true');
  await request('tools/call', { name: 'run_code', arguments: { body: "return await row_add({ text: 'write the note' });" } });
  const refused = await request('tools/call', { name: 'finish', arguments: { witness: 'done' } });
  assert.equal(refused.result.isError, true);
  assert.match(refused.result.content[0].text, /open row row-1 \(write the note\)/);
  await request('tools/call', { name: 'run_code', arguments: { body: "return await row_done({ id: 'row-1' });" } });
  const finished = await request('tools/call', { name: 'finish', arguments: { witness: 'done' } });
  assert.equal(finished.result.isError, undefined);
  const unknown = await request('nope/nope', {});
  assert.equal(unknown.error.code, -32601);
});
