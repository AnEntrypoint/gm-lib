import { createEphemeral } from './ephemeral.js';

export const MAX_FINISH_REFUSALS = 3;
const WRITE_TOOLS = new Set(['write_file', 'edit_file', 'fs_write', 'fs_copy', 'fs_rename', 'fs_remove']);
const RUN_ID = /^[A-Za-z0-9._-]{1,128}$/;

export const newRunId = (random = Math.random) => `run-${Date.now().toString(36)}-${random().toString(36).slice(2, 8)}`;

export const schemaHash = (text) => {
  let hash = 0x811c9dc5;
  for (const char of String(text)) {
    hash ^= char.codePointAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
};

export const createRun = ({ host, id = newRunId(), task = '' }) => {
  if (!RUN_ID.test(id)) throw new TypeError('run id must be 1 to 128 letters, digits, ., _ or -');
  const workspace = host.workspace ?? '/workspace';
  const logPath = `${host.sessionDir ?? `${workspace}/.gm/sessions`}/runs/${id}.jsonl`;
  const ephemeral = createEphemeral({ host, workspace, id });
  const rows = [];
  let seq = 0;
  let refusals = 0;
  let locked = null;
  let startedAt = 0;
  let steps = 0;
  const changed = new Set();
  const record = (event) => host.fsOp({ op: 'write', path: logPath, append: true, content: `${JSON.stringify({ seq: ++seq, run: id, ...event })}\n` });
  const blockersOf = async (schema) => {
    const found = rows.filter((row) => !row.done).map((row) => `open row ${row.id} (${row.text})`);
    if (schema !== undefined && locked !== null && schemaHash(schema) !== locked) found.push('the tool surface changed since the run began (schema drift)');
    for (const name of await ephemeral.unmarked()) found.push(`unmarked asset ${name}`);
    for (const path of changed) found.push(`changed file not verified after its last write: ${path}`);
    return found;
  };
  const run = {
    id,
    task,
    logPath,
    ephemeral,
    async begin(schema = '') {
      locked = schemaHash(schema);
      startedAt = Date.now();
      await record({ kind: 'begin', task, schema: locked });
      return run;
    },
    async rowAdd(text) {
      const row = { id: `row-${rows.length + 1}`, text: String(text), done: false };
      rows.push(row);
      await record({ kind: 'row-add', row: row.id, text: row.text });
      return { id: row.id, text: row.text };
    },
    async rowDone(id) {
      const row = rows.find((entry) => entry.id === id);
      if (!row) throw new Error(`no row ${id} in this run`);
      row.done = true;
      await record({ kind: 'row-done', row: id });
      return { id, done: true };
    },
    rows: () => rows.map(({ id, text, done }) => ({ id, text, done })),
    async quarantine(field, reason) {
      await record({ kind: 'quarantine', field: field ?? null, reason: String(reason) });
      return { quarantined: true };
    },
    async addAsset(input) {
      const asset = await ephemeral.add(input);
      await record({ kind: 'asset-add', path: asset.path, keep: asset.keep });
      return asset;
    },
    async beginAssets() {
      const area = await ephemeral.begin();
      await record({ kind: 'asset-begin', area: area.area, gitignoreUpdated: area.gitignoreUpdated });
      return area;
    },
    async runAssets() {
      const result = await ephemeral.run();
      if (result.ok) changed.clear();
      await record({ kind: 'asset-run', pass: result.pass ?? 0, fail: result.fail ?? 0 });
      return result;
    },
    async cleanAssets() {
      const removed = await ephemeral.clean();
      await record({ kind: 'asset-clean', removed });
      return removed;
    },
    async beforeEnd(schema) {
      const blockers = await blockersOf(schema);
      if (blockers.length === 0) return '';
      if (refusals >= MAX_FINISH_REFUSALS) {
        await record({ kind: 'finish-forced', blockers });
        return '';
      }
      refusals += 1;
      await record({ kind: 'finish-refused', refusal: refusals, blockers });
      return `Finish is refused: ${blockers.join('; ')}. Close each open row with row_done, and for each unmarked asset call tdd_clean or add it again with keep set; then answer again.`;
    },
    observe(name, input = {}, content = '', isError = false) {
      if (isError) return;
      if (WRITE_TOOLS.has(name)) changed.add(String(input.path ?? input.to ?? ''));
      if (name === 'Bash' && /"exit_code":\s*0/.test(String(content))) changed.clear();
    },
    async step(names) {
      steps += 1;
      await record({ kind: 'step', step: steps, tools: names });
      return steps;
    },
    async housekeep() {
      if (!(await ephemeral.dispose())) return false;
      await record({ kind: 'housekeep', removed: ['area'] });
      return true;
    },
    async finish(witness) {
      for (const pid of host.stopOrphans ? host.stopOrphans(startedAt) : []) await record({ kind: 'orphan-stopped', pid });
      const blockers = await blockersOf(undefined);
      if (blockers.length === 0 && (await ephemeral.assets()).length > 0) {
        const settled = await ephemeral.settle();
        await record({ kind: 'settle', moved: settled.moved, removed: settled.removed });
      }
      if (blockers.length === 0) await ephemeral.dispose();
      await record({ kind: 'finish', witness: String(witness ?? '').slice(0, 4000), blockers });
      return { finished: blockers.length === 0, blockers };
    },
  };
  return run;
};
