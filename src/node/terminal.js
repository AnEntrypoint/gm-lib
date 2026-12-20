import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { feedGmTui, resizeGmTui, runGmTui } from '../tui/tui.js';

const HISTORY_LIMIT = 500;

export const fileHistory = (path = join(homedir(), '.gm', 'history.json')) => ({
  load() {
    try {
      const value = JSON.parse(readFileSync(path, 'utf8'));
      return Array.isArray(value) ? value.filter((entry) => typeof entry === 'string') : [];
    } catch {
      return [];
    }
  },
  save(history) {
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(history.slice(-HISTORY_LIMIT)));
    } catch {}
  },
});

export const osc52Clipboard = (output) => (text) => output.write(`\x1b]52;c;${Buffer.from(String(text)).toString('base64')}\x07`);

export const createNodeTerminal = ({ input = process.stdin, output = process.stdout } = {}) => {
  let pending = null;
  const term = {
    get cols() {
      return output.columns || 80;
    },
    get rows() {
      return output.rows || 24;
    },
    write: (text) => output.write(text),
  };
  const answerKey = (data) => {
    for (const char of data) {
      if (char === '\r' || char === '\n') {
        const { buffer, resolve } = pending;
        pending = null;
        output.write('\r\n');
        resolve(buffer);
        return;
      }
      if (char === '\x03' || char === '\x1b') {
        const { resolve } = pending;
        pending = null;
        output.write('\r\n');
        resolve('');
        return;
      }
      if (char === '\x7f' || char === '\b') {
        if (pending.buffer) {
          pending.buffer = [...pending.buffer].slice(0, -1).join('');
          output.write('\b \b');
        }
        continue;
      }
      if (char >= ' ') {
        pending.buffer += char;
        output.write(char);
      }
    }
  };
  const decoder = new TextDecoder();
  const onData = (chunk) => {
    const data = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    if (data === '') return;
    if (pending) answerKey(data);
    else feedGmTui(data);
  };
  const onResize = () => resizeGmTui(term.cols, term.rows);
  return {
    term,
    ask: (question) => new Promise((resolve) => {
      output.write(`\r\n\x1b[1m${question}\x1b[0m\r\n> `);
      pending = { buffer: '', resolve };
    }),
    attach() {
      if (input.isTTY) input.setRawMode(true);
      input.resume();
      input.on('data', onData);
      output.on('resize', onResize);
    },
    detach() {
      input.off('data', onData);
      output.off('resize', onResize);
      if (input.isTTY) input.setRawMode(false);
      input.pause();
    },
  };
};

export const runNodeTui = async ({ host, terminal = createNodeTerminal(), settings, resume = null, initial = '', permissionMode, historyPath } = {}) => {
  terminal.attach();
  try {
    return await runGmTui(terminal.term, { settings, resume, initial, permissionMode, history: fileHistory(historyPath), clipboard: osc52Clipboard(process.stdout) }, host);
  } finally {
    terminal.detach();
  }
};
