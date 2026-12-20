const MANIFEST = '.manifest.json';
const NAME = /^[A-Za-z0-9._-]{1,128}$/;
const TEST_FILE = /\.test\.(m?js|cjs)$/;
const FAILURE_CHARS = 4000;
const IGNORE_LINE = 'work/ephemeral/';
const ROOT_FROM_AREA = /(['"`])\.\.\/\.\.\/\.\.\//g;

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
  let passing = new Set();
  return {
    area,
    begin,
    unmarked,
    assets,
    async add({ name, body = '', keep = false }) {
      if (!NAME.test(name) || name === MANIFEST) throw Object.assign(new Error(`asset name "${name}" must be 1 to 128 letters, digits, ., _ or -`), { code: 'EINVAL' });
      await begin();
      await host.fsOp({ op: 'write', path: `${area}/${name}`, content: String(body) });
      const data = await manifest();
      if (keep) data.keep[name] = true;
      else delete data.keep[name];
      await save(data);
      passing = new Set();
      return { path: `${area}/${name}`, keep: keep === true };
    },
    async run() {
      const files = (await assets()).filter((name) => TEST_FILE.test(name));
      if (files.length === 0) return { ok: false, error: 'the run area has no test files' };
      const runs = await Promise.all(files.map((name) => host.bash(`env -u NODE_TEST_CONTEXT node --test --test-reporter=tap ${quoted(`${area}/${name}`)}`).then((result) => ({ name, result }))));
      passing = new Set(runs.filter(({ result }) => result.exitCode === 0).map(({ name }) => name));
      const tests = runs.flatMap(({ name, result }) => topLevelResults(result.output).map((test) => ({ ...test, file: name })));
      const failures = runs.filter(({ name }) => !passing.has(name)).map(({ name, result }) => ({ file: name, exitCode: result.exitCode, output: String(result.output).slice(-FAILURE_CHARS) }));
      return { ok: passing.size === files.length, ...(failures.length > 0 ? { error: `${failures.length} of ${files.length} test files failed: ${failures.map((failed) => failed.file).join(', ')}` } : {}), passing: [...passing].sort(), pass: tests.filter((test) => test.ok).length, fail: tests.filter((test) => !test.ok).length, tests, ...(failures.length > 0 ? { failures } : {}) };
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
    async settle() {
      const { keep } = await manifest();
      const moved = [];
      const rewritten = [];
      const removed = [];
      for (const name of await assets()) {
        if (keep[name] && passing.has(name)) {
          const testDir = `${workspace}/test`;
          await host.fsOp({ op: 'mkdir', path: testDir, recursive: true });
          const target = (await exists(`${testDir}/${name}`)) ? `${testDir}/${id}-${name}` : `${testDir}/${name}`;
          const { text } = await host.fsOp({ op: 'read', path: `${area}/${name}` });
          const body = text.replace(ROOT_FROM_AREA, '$1../');
          if (body === text) await host.fsOp({ op: 'rename', from: `${area}/${name}`, to: target });
          else {
            await host.fsOp({ op: 'write', path: target, content: body });
            await host.fsOp({ op: 'remove', path: `${area}/${name}` });
            rewritten.push(target);
          }
          moved.push(target);
        } else {
          await host.fsOp({ op: 'remove', path: `${area}/${name}` });
          removed.push(name);
        }
      }
      return { moved, rewritten, removed };
    },
    async dispose() {
      if ((await assets()).length > 0 || !(await exists(area))) return false;
      await host.fsOp({ op: 'remove', path: area, recursive: true, force: true });
      return true;
    },
  };
};
