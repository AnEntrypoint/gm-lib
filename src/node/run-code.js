import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { consoleSink, plainValue, verbScope } from '../core/code-source.js';

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const LEADING_IMPORTS = /^(?:\s*import\s*(?:[\w$*{}\s,]+?\s*from\s*)?(['"])[^'"\n]+\1\s*;?)*/;
const runs = (globalThis.__gmLibRuns ??= new Map());
let serial = 0;

const shadowRequire = (root) => {
  const real = createRequire(join(root, 'gm-run-code.js'));
  return (spec) => real(spec);
};

const withGlobals = (scope, run) => {
  const saved = scope.names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  scope.names.forEach((name, index) => {
    globalThis[name] = scope.values[index];
  });
  return run().finally(() => {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
};

const runModule = async ({ body, scope }, sink, root) => {
  const key = `run${++serial}`;
  const dir = mkdtempSync(join(tmpdir(), 'gm-run-code-'));
  const bodyFile = join(dir, 'body.mjs');
  const imports = LEADING_IMPORTS.exec(body)[0];
  runs.set(key, { console: sink.api, require: shadowRequire(root) });
  try {
    writeFileSync(bodyFile, `${imports}\nconst __run = globalThis.__gmLibRuns.get(${JSON.stringify(key)});\nexport default await (async (console, require) => {\n${body.slice(imports.length)}\n})(__run.console, __run.require);\n`);
    return await withGlobals(scope, async () => (await import(pathToFileURL(bodyFile).href)).default);
  } finally {
    runs.delete(key);
    rmSync(dir, { recursive: true, force: true });
  }
};

export const createNodeRunCode = (root) => async ({ body, format, names }, dispatch, signal) => {
  const sink = consoleSink();
  const scope = verbScope(names, dispatch);
  const done = (fields) => ({ ...fields, console: sink.text(), console_dropped: sink.dropped() });
  try {
    if (signal?.aborted) throw new Error('cancelled');
    const value = format === 'esm'
      ? await runModule({ body, scope }, sink, root)
      : await new AsyncFunction(...scope.names, 'console', 'require', `${body}\n`)(...scope.values, sink.api, shadowRequire(root));
    return done({ ok: true, value: plainValue(value) });
  } catch (error) {
    return done({ ok: false, error: String(error?.message ?? error) });
  }
};
