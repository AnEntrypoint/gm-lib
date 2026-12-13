import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { consoleSink, plainValue } from '../core/code-source.js';

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const LEADING_IMPORTS = /^(?:\s*import\s*(?:[\w$*{}\s,]+?\s*from\s*)?(['"])[^'"\n]+\1\s*;?)*/;
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const runs = (globalThis.__gmLibRuns ??= new Map());
let serial = 0;

const verbProxy = (dispatch) => new Proxy({}, { get: (_, key) => (typeof key === 'string' && key !== 'then' ? (args) => dispatch(key, args ?? {}) : undefined) });

const shadowRequire = (root, gm) => {
  const real = createRequire(join(root, 'gm-run-code.js'));
  return (spec) => {
    if (spec === 'gm') return gm;
    if (typeof spec === 'string' && spec.startsWith('gm/')) return gm[spec.slice(3)];
    return real(spec);
  };
};

const gmModuleSource = (key, names) => [
  `const gm = globalThis.__gmLibRuns.get(${JSON.stringify(key)}).gm;`,
  'export default gm;',
  ...names.filter((name) => IDENTIFIER.test(name)).map((name) => `export const ${name} = gm.${name};`),
].join('\n');

const runModule = async ({ body, names }, gm, sink, root) => {
  const key = `run${++serial}`;
  const dir = mkdtempSync(join(tmpdir(), 'gm-run-code-'));
  const gmFile = join(dir, 'gm.mjs');
  const bodyFile = join(dir, 'body.mjs');
  const imports = LEADING_IMPORTS.exec(body)[0];
  const rewritten = imports.replace(/(['"])gm(\/[^'"\n]*)?\1/g, (_, quote) => `${quote}${pathToFileURL(gmFile).href}${quote}`);
  const record = { gm, console: sink.api, require: shadowRequire(root, gm) };
  runs.set(key, record);
  try {
    writeFileSync(gmFile, gmModuleSource(key, names));
    writeFileSync(bodyFile, `${rewritten}\nconst __run = globalThis.__gmLibRuns.get(${JSON.stringify(key)});\nexport default await (async (gm, console, require) => {\n${body.slice(imports.length)}\n})(__run.gm, __run.console, __run.require);\n`);
    return (await import(pathToFileURL(bodyFile).href)).default;
  } finally {
    runs.delete(key);
    rmSync(dir, { recursive: true, force: true });
  }
};

export const createNodeRunCode = (root) => async ({ body, format, names }, dispatch, signal) => {
  const sink = consoleSink();
  const gm = verbProxy(dispatch);
  const done = (fields) => ({ ...fields, console: sink.text(), console_dropped: sink.dropped() });
  try {
    if (signal?.aborted) throw new Error('cancelled');
    const value = format === 'esm' ? await runModule({ body, names }, gm, sink, root) : await new AsyncFunction('gm', 'console', 'require', `${body}\n`)(gm, sink.api, shadowRequire(root, gm));
    return done({ ok: true, value: plainValue(value) });
  } catch (error) {
    return done({ ok: false, error: String(error?.message ?? error) });
  }
};
