import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const WINDOWS = process.platform === 'win32';
export const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 1, 0xff, 0xc0, 0, 11, 8, 0x02, 0x58, 0x03, 0x20, 1, 1, 0x11, 0, 0xff, 0xd9]).toString('base64');
const PORT = 8765;

export const homeOf = (t) => {
  const home = mkdtempSync(join(tmpdir(), 'gm-ff-'));
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  mkdirSync(join(home, '.freefall'), { mode: 0o700 });
  return home;
};

export const brain = async (t, home, answers, { token: wanted = WINDOWS ? 'secret' : undefined } = {}) => {
  const calls = [];
  if (!WINDOWS && wanted) writeFileSync(join(home, '.freefall', `control-${PORT}.token`), `${wanted}\n`, { mode: 0o600 });
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    let text = '';
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      text += chunk;
      if (!text.endsWith('\n')) return;
      const { op, token, ...args } = JSON.parse(text);
      calls.push({ op, ...args });
      const answer = wanted && token !== wanted ? { error: 'unauthorized' } : answers[op]?.(args, calls) ?? { value: [] };
      Promise.resolve(answer).then((value) => socket.end(`${JSON.stringify(value)}\n`));
    });
  });
  await new Promise((resolve) => (WINDOWS ? server.listen(0, '127.0.0.1', resolve) : server.listen(join(home, '.freefall', `control-${PORT}.sock`), resolve)));
  if (WINDOWS) writeFileSync(join(home, '.freefall', `control-${PORT}.json`), JSON.stringify({ port: server.address().port, token: wanted }));
  t.after(() => server.close());
  return calls;
};

export const SCREEN = { observe: () => ({ value: { jpeg: JPEG, seq: 7, label: 'Listening', mode: 'dry-run', tasks: [] } }) };
