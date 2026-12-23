import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';
import { createGmHostTools } from '../core/tools.js';
import { createRun } from '../core/run.js';
import { mcpServer } from '../core/mcp-server.js';
import { createNodeHost } from './host.js';

const VERSION = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;

export const runMcpServer = ({ root, home, env = process.env, input = process.stdin, output = process.stdout }) => {
  const host = createNodeHost({ root, home, env });
  let run = null;
  const open = async () => {
    run = createRun({ host, task: 'mcp session' });
    await run.begin();
  };
  const own = Object.fromEntries(createGmHostTools(host, [], { run: () => run }).map((tool) => [tool.name, tool]));
  const server = mcpServer({
    info: { name: 'gm-lib', version: VERSION },
    tools: {
      run_code: {
        description: 'Run a JavaScript body in the workspace and return its value. Verbs are plain functions in scope (read_file, write_file, Bash, row_add, tdd_add, ...); verbs() lists them and call(name, args) calls any of them.',
        input: { type: 'object', properties: { body: { type: 'string' } }, required: ['body'] },
        run: (args) => own.run_code.execute({ body: String(args.body ?? '') }, {}),
      },
      desktop: { description: own.desktop.description, input: own.desktop.inputSchema, run: (args) => own.desktop.execute(args, {}) },
      finish: {
        description: 'End the run with a witness that quotes the evidence. Refused while a row is open or a changed file is unverified; the refusal names each one.',
        input: { type: 'object', properties: { witness: { type: 'string' } }, required: ['witness'] },
        run: async (args) => {
          const finished = await run.finish(String(args.witness ?? ''));
          if (!finished.finished) throw Object.assign(new Error('finish refused'), { detail: { blockers: finished.blockers } });
          await open();
          return { ok: true, finished: true, output: String(args.witness ?? '') };
        },
      },
    },
  });
  const send = (message) => output.write(`${JSON.stringify(message)}\n`);

  return new Promise((done) => {
    open().then(() => {
      const lines = createInterface({ input });
      let queue = Promise.resolve();
      lines.on('line', (line) => {
        if (line.trim() === '') return;
        queue = queue.then(async () => {
          let message;
          try {
            message = JSON.parse(line);
          } catch {
            send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } });
            return;
          }
          const response = await server.handle(message);
          if (response !== null) send(response);
        });
      });
      lines.on('close', () => queue.then(() => done(0)));
    });
  });
};
