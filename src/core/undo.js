const EDITING = ['write_file', 'edit_file'];
const CONTEXT = 2;
const CELL_LIMIT = 4_000_000;
const MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024;

const lines = (text) => (text === '' ? [] : text.replace(/\n$/, '').split('\n'));

const edits = (a, b) => {
  if (a.length * b.length > CELL_LIMIT) return [...a.map((line) => ['-', line]), ...b.map((line) => ['+', line])];
  const table = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  const out = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) out.push([' ', a[i++]]), j++;
    else if (j < b.length && (i === a.length || table[i][j + 1] > table[i + 1][j])) out.push(['+', b[j++]]);
    else out.push(['-', a[i++]]);
  }
  return out;
};

export const unifiedDiff = (path, before, after) => {
  const ops = edits(lines(before), lines(after));
  const changed = ops.flatMap(([mark], at) => (mark === ' ' ? [] : [at]));
  if (!changed.length) return '';
  const hunks = [];
  for (const at of changed) {
    const last = hunks.at(-1);
    if (last && at - last.end <= CONTEXT * 2) last.end = at;
    else hunks.push({ start: at, end: at });
  }
  const body = hunks.map(({ start, end }) => {
    const slice = ops.slice(Math.max(0, start - CONTEXT), end + CONTEXT + 1);
    return `@@\n${slice.map(([mark, line]) => mark + line).join('\n')}`;
  });
  return [`--- ${path}`, `+++ ${path}`, ...body].join('\n');
};

export const createUndo = (fsOp, { resolve = (path) => path } = {}) => {
  const turns = [];
  const read = async (path) => {
    try {
      const file = await fsOp({ op: 'read', path, maxBytes: MAX_SNAPSHOT_BYTES });
      return file.binary || file.capped ? undefined : file.text;
    } catch (error) {
      return /^ENOENT|no such file/i.test(String(error?.message ?? error)) ? null : undefined;
    }
  };
  return {
    begin: () => turns.push(new Map()),
    get depth() {
      return turns.length;
    },
    wrap: (tools) => {
      for (const tool of tools.filter(({ name }) => EDITING.includes(name))) {
        const run = tool.execute;
        tool.execute = async (input, context) => {
          const turn = turns.at(-1);
          const key = typeof input?.path === 'string' ? resolve(input.path) : null;
          if (turn && key !== null && !turn.has(key)) turn.set(key, { path: input.path, before: read(input.path) });
          if (turn && key !== null) await turn.get(key).before;
          return run(input, context);
        };
      }
      return tools;
    },
    async undo() {
      const turn = turns.pop() ?? new Map();
      for (const { path, before: pending } of turn.values()) {
        const before = await pending;
        if (before === undefined) continue;
        if (before === null) await fsOp({ op: 'remove', path, force: true });
        else await fsOp({ op: 'write', path, content: before });
      }
      return [...turn.values()].map(({ path }) => path);
    },
    async diff() {
      const out = [];
      for (const { path, before: pending } of (turns.at(-1) ?? new Map()).values()) {
        const before = await pending;
        const after = await read(path);
        if (typeof before !== 'string' && before !== null) continue;
        const patch = unifiedDiff(path, before ?? '', after ?? '');
        if (patch) out.push(patch);
      }
      return out.join('\n');
    },
  };
};
