import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as nodeFs from 'node:fs';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as nodePath from 'node:path';
import { join } from 'node:path';
import { createFileTools } from '../src/core/file-tools.js';
import { createFsOps } from '../src/core/fs-ops.js';

const workspace = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-file-tools-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const host = { workspace: dir, fsOp: createFsOps(nodeFs, { root: dir, path: nodePath }) };
  return { dir, host, tools: Object.fromEntries(createFileTools(host).map((tool) => [tool.name, tool])) };
};

test('a named pipe in the workspace is refused or skipped instead of blocking the process on open', { skip: process.platform === 'win32' && 'named pipes are a POSIX feature' }, async (t) => {
  const { dir, host, tools } = workspace(t);
  writeFileSync(join(dir, 'a.txt'), 'hello\n');
  execFileSync('mkfifo', [join(dir, 'pipe')]);
  assert.match(await tools.grep_files.execute({ pattern: 'hello' }), /1 matches for hello\n - a\.txt:1: hello/);
  await assert.rejects(tools.read_file.execute({ path: 'pipe' }), /read_file requires a regular file.*NotRegularFile/);
  await assert.rejects(tools.edit_file.execute({ path: 'pipe', old_string: 'a', new_string: 'b' }), /target is not a regular file/);
  await assert.rejects(tools.write_file.execute({ path: 'pipe', content: 'x' }), /ENOTREG/);
  assert.throws(() => host.fsOp({ op: 'readBase64', path: 'pipe' }), /ENOTREG/);
  assert.throws(() => host.fsOp({ op: 'copy', from: 'pipe', to: 'copy' }), /ENOTREG/);
  assert.deepEqual(host.fsOp({ op: 'walk', path: dir }).files, ['a.txt']);
});
