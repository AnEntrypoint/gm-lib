import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';
import { createGmHostTools } from '../core/tools.js';
import { createRun } from '../core/run.js';
import { createNodeHost } from './host.js';

const PROTOCOL = '2024-11-05';
const VERSION = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;

const TOOLS = [
  {
    name: 'run_code',
    description: 'Run a JavaScript body in the workspace and return its value. Verbs are plain functions in scope (read_file, write_file, Bash, row_add, tdd_add, ...); verbs() lists them and call(name, args) calls any of them.',
    inputSchema: { type: 'object', properties: { body: { type: 'string' } }, required: ['body'] },
  },
  {
    name: 'finish',
    description: 'End the run with a witness that quotes the evidence. Refused while a row is open or a changed file is unverified; the refusal names each one.',
    inputSchema: { type: 'object', properties: { witness: { type: 'string' } }, required: ['witness'] },
  },
];

const text = (value, isError = false) => ({ content: [{ type: 'text', text: value }], ...(isError ? { isError: true } : {}) });

export const runMcpServer = ({ root, home, env = process.env, input = process.stdin, output = process.stdout }) => {
  const host = createNodeHost({ root, home, env });
  let run = null;
  const open = async () => {
    run = createRun({ host, task: 'mcp session' });
    await run.begin();
  };
  const tools = createGmHostTools(host, [], { run: () => run });
  const runCode = tools.find((tool) => tool.name === 'run_code');
  const send = (message) => output.write(`${JSON.stringify(message)}\n`);

  const callTool = async (name, args) => {
    if (name === 'run_code') {
      try {
        return text(await runCode.execute({ body: String(args.body ?? '') }, {}));
      } catch (error) {
        return text(String(error?.message ?? error), true);
      }
    }
    if (name === 'finish') {
      const finished = await run.finish(String(args.witness ?? ''));
      if (!finished.finished) return text(JSON.stringify({ error: 'finish refused', blockers: finished.blockers }), true);
      await open();
      return text(JSON.stringify({ ok: true, finished: true, output: String(args.witness ?? '') }));
    }
    return null;
  };

  const handle = async (request) => {
    const { id, method, params = {} } = request;
    if (method === 'initialize') return { protocolVersion: PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: 'gm-lib', version: VERSION } };
    if (method === 'ping') return {};
    if (method === 'tools/list') return { tools: TOOLS };
    if (method === 'tools/call') {
      const result = await callTool(params.name, params.arguments ?? {});
      if (result === null) throw Object.assign(new Error(`unknown tool: ${params.name}`), { code: -32602 });
      return result;
    }
    throw Object.assign(new Error(`method not found: ${method}`), { code: -32601, id });
  };

  return new Promise((done) => {
    open().then(() => {
      const lines = createInterface({ input });
      let queue = Promise.resolve();
      lines.on('line', (line) => {
        if (line.trim() === '') return;
        queue = queue.then(async () => {
          let request;
          try {
            request = JSON.parse(line);
          } catch {
            send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } });
            return;
          }
          if (request.id === undefined) return;
          try {
            send({ jsonrpc: '2.0', id: request.id, result: await handle(request) });
          } catch (error) {
            send({ jsonrpc: '2.0', id: request.id, error: { code: error.code ?? -32603, message: String(error?.message ?? error) } });
          }
        });
      });
      lines.on('close', () => queue.then(() => done(0)));
    });
  });
};
