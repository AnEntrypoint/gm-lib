const MANIFEST = '.manifest.json';
const NAME = /^[A-Za-z0-9._-]{1,128}$/;
const TEST_FILE = /\.test\.(m?js|cjs)$/;
const IGNORE_LINE = 'work/ephemeral/';

const quoted = (text) => `'${String(text).replace(/'/g, "'\\''")}'`;

const topLevelResults = (output) => String(output).split('\n').flatMap((line) => {
  const match = /^(not )?ok \d+ - (.*)$/.exec(line);
  return match ? [{ name: match[2].replace(/ # .*$/, '').trim(), ok: match[1] === undefined }] : [];
});

export const createEphemeral = ({ host, workspace, id }) => {
  const area = `${workspace}/work/ephemeral/${id}`;
  const manifestPath = `${area}/${MANIFEST}`;
  const exists = async (path) => (await host.fsOp({ op: 'exists', path })).exists;
  const manifest = async () => (await exists(manifestPath) ? JSON.parse((await host.fsOp({ op: 'read', path: manifestPath })).text) : { keep: {} });
  const save = (data) => host.fsOp({ op: 'write', path: manifestPath, content: `${JSON.stringify(data, null, 2)}\n` });
  const assets = async () => {
    if (!(await exists(area))) return [];
    const { entries } = await host.fsOp({ op: 'list', path: area });
    return entries.filter((entry) => !entry.endsWith('/') && entry !== MANIFEST);
  };
  const unmarked = async () => {
    const { keep } = await manifest();
    return (await assets()).filter((name) => !keep[name]);
  };
  const ignoreLine = async () => {
    const path = `${workspace}/.gitignore`;
    const current = (await exists(path)) ? (await host.fsOp({ op: 'read', path })).text : '';
    if (current.split('\n').includes(IGNORE_LINE)) return false;
    await host.fsOp({ op: 'write', path, content: `${current}${current === '' || current.endsWith('\n') ? '' : '\n'}${IGNORE_LINE}\n` });
    return true;
  };
  const begin = async () => {
    await host.fsOp({ op: 'mkdir', path: area, recursive: true });
    const ignored = await ignoreLine();
    if (!(await exists(manifestPath))) await save({ keep: {} });
    return { area, gitignoreUpdated: ignored };
  };
  return {
    area,
    begin,
    unmarked,
    assets,
    async add({ name, body = '', keep = false }) {
      if (!NAME.test(name) || name === MANIFEST) throw new Error(`asset name "${name}" must be 1 to 128 letters, digits, ., _ or -`);
      await begin();
      await host.fsOp({ op: 'write', path: `${area}/${name}`, content: String(body) });
      const data = await manifest();
      if (keep) data.keep[name] = true;
      else delete data.keep[name];
      await save(data);
      return { path: `${area}/${name}`, keep: keep === true };
    },
    async run() {
      const files = (await assets()).filter((name) => TEST_FILE.test(name));
      if (files.length === 0) return { ok: false, error: 'the run area has no test files' };
      const result = await host.bash(`env -u NODE_TEST_CONTEXT node --test --test-reporter=tap ${files.map((name) => quoted(`${area}/${name}`)).join(' ')}`);
      const tests = topLevelResults(result.output);
      return { ok: result.exitCode === 0, exitCode: result.exitCode, pass: tests.filter((test) => test.ok).length, fail: tests.filter((test) => !test.ok).length, tests };
    },
    async clean() {
      const { keep } = await manifest();
      const removed = [];
      for (const name of await assets()) {
        if (keep[name]) continue;
        await host.fsOp({ op: 'remove', path: `${area}/${name}` });
        removed.push(name);
      }
      return removed;
    },
    async dispose() {
      if ((await assets()).length > 0 || !(await exists(area))) return false;
      await host.fsOp({ op: 'remove', path: area, recursive: true, force: true });
      return true;
    },
  };
};
