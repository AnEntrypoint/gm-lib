const MAX_CONSOLE_LINES = 200;
const MAX_CONSOLE_LINE_BYTES = 512;
const MAX_CONSOLE_BYTES = 8192;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const LEADING_IMPORTS = /^(?:\s*import\s*(?:[\w$*{}\s,]+?\s*from\s*)?(['"])[^'"\n]+\1\s*;?)*/;

export const consoleSink = () => {
  const lines = [];
  let bytes = 0;
  let dropped = 0;
  const show = (value) => (typeof value === 'string' ? value : typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value));
  const write = (...parts) => {
    let line = parts.map(show).join(' ');
    const encoded = encoder.encode(line);
    if (encoded.length > MAX_CONSOLE_LINE_BYTES) line = decoder.decode(encoded.subarray(0, MAX_CONSOLE_LINE_BYTES)).replace(/�+$/, '');
    const size = encoder.encode(line).length + 1;
    if (lines.length >= MAX_CONSOLE_LINES || bytes + size > MAX_CONSOLE_BYTES) {
      dropped += 1;
      return;
    }
    lines.push(line);
    bytes += size;
  };
  return { api: { log: write, info: write, debug: write, warn: write, error: write }, text: () => lines.map((line) => `${line}\n`).join(''), dropped: () => dropped };
};

export const UNAWAITED = '[unawaited Promise: put await before the verb call]';

export const UNCALLED = '[function: not called; a verb is called as await name(args)]';

const settledOnly = (key, value) => {
  if (typeof value === 'function') return UNCALLED;
  return value !== null && typeof value === 'object' && typeof value.then === 'function' ? UNAWAITED : value;
};

export const plainValue = (value) => (value === undefined ? null : JSON.parse(JSON.stringify(value, settledOnly) ?? 'null'));

export const gmModuleId = (id) => `gm@${id}`;

export const gmRunId = (id) => `gmrun@${id}`;

export const wrapBody = ({ body, format, id }) => {
  const own = gmModuleId(id);
  const run = gmRunId(id);
  const bind = `const __gmrun = require(${JSON.stringify(run)});\n`;
  const call = (inner) => `((gm, console, require) => (async () => {\n${inner}\n})().then(__gmrun.done, __gmrun.fail))(require(${JSON.stringify(own)}), __gmrun.console, __gmrun.shadow(require));\n`;
  if (format !== 'esm') return `${bind}${call(body)}`;
  const imports = LEADING_IMPORTS.exec(body)[0];
  const rewritten = imports.replace(/(['"])gm(\/[^'"\n]*)?\1/g, (_, quote, rest = '') => `${quote}${own}${rest}${quote}`);
  return `${rewritten}\n${bind}${call(body.slice(imports.length))}`;
};

const RESERVED_SCOPE = new Set(['console', 'require', 'call']);
const IDENT = /^[A-Za-z_$][\w$]*$/;

export const verbScope = (names, dispatch) => {
  const scope = new Map();
  for (const name of names) if (IDENT.test(name) && !RESERVED_SCOPE.has(name)) scope.set(name, (args) => dispatch(name, args ?? {}));
  scope.set('call', (name, args) => dispatch(name, args ?? {}));
  return { names: [...scope.keys()], values: [...scope.values()] };
};
