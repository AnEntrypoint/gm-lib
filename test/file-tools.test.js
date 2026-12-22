import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as nodeFs from 'node:fs';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as nodePath from 'node:path';
import { join } from 'node:path';
import { absolutePath, createFileTools, shownPath } from '../src/core/file-tools.js';
import { createFsOps } from '../src/core/fs-ops.js';
import { createUndo } from '../src/core/undo.js';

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

test('walk names a closed folder without its content and gives the size and time of each file', (t) => {
  const { dir, host } = workspace(t);
  nodeFs.mkdirSync(join(dir, 'node_modules', 'pkg'), { recursive: true });
  nodeFs.mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'node_modules', 'pkg', 'index.js'), 'x');
  writeFileSync(join(dir, 'src', 'a.js'), 'hello');
  const { files, dirs, stats } = host.fsOp({ op: 'walk', path: dir, includeIgnored: true, includeDirs: true, includeStats: true, closed: ['node_modules'] });
  assert.deepEqual([files, dirs], [[join('src', 'a.js')], ['node_modules', 'src']]);
  assert.deepEqual(stats, [[5, nodeFs.statSync(join(dir, 'src', 'a.js')).mtimeMs]]);
  assert.equal('stats' in host.fsOp({ op: 'walk', path: dir }), false);
});

test('edit_file matches a multi-line old_string in a CRLF file and keeps the file CRLF', async (t) => {
  const { dir, tools } = workspace(t);
  writeFileSync(join(dir, 'crlf.txt'), 'one\r\ntwo\r\nthree\r\n');
  assert.match(await tools.edit_file.execute({ path: 'crlf.txt', old_string: 'one\ntwo', new_string: 'uno\ndos\nmas' }), /edited \S*crlf\.txt /);
  assert.equal(nodeFs.readFileSync(join(dir, 'crlf.txt'), 'utf8'), 'uno\r\ndos\r\nmas\r\nthree\r\n');
  await tools.edit_file.execute({ path: 'crlf.txt', old_string: 'three', new_string: 'tres\nfin' });
  assert.equal(nodeFs.readFileSync(join(dir, 'crlf.txt'), 'utf8'), 'uno\r\ndos\r\nmas\r\ntres\r\nfin\r\n');
  writeFileSync(join(dir, 'mixed.txt'), 'a\r\nb\nc\n');
  await tools.edit_file.execute({ path: 'mixed.txt', old_string: 'b\nc', new_string: 'B\nC' });
  assert.equal(nodeFs.readFileSync(join(dir, 'mixed.txt'), 'utf8'), 'a\r\nB\nC\n');
  await assert.rejects(tools.edit_file.execute({ path: 'mixed.txt', old_string: 'a\nB', new_string: 'x' }), /old_string not found/);
});

test('concurrent edits and appends to one file all land, and undo restores the content from before the first', async (t) => {
  const { dir, host } = workspace(t);
  const tools = Object.fromEntries(createUndo(host.fsOp).wrap(createFileTools(host)).map((tool) => [tool.name, tool]));
  writeFileSync(join(dir, 'f.txt'), 'alpha\nbeta\ngamma\n');
  await Promise.all([
    tools.edit_file.execute({ path: 'f.txt', old_string: 'alpha', new_string: 'ALPHA' }),
    tools.edit_file.execute({ path: './f.txt', old_string: 'gamma', new_string: 'GAMMA' }),
    tools.write_file.execute({ path: 'f.txt', content: 'delta\n', mode: 'append' }),
  ]);
  assert.equal(nodeFs.readFileSync(join(dir, 'f.txt'), 'utf8'), 'ALPHA\nbeta\nGAMMA\ndelta\n');
  const undo = createUndo(host.fsOp);
  const wrapped = Object.fromEntries(undo.wrap(createFileTools(host)).map((tool) => [tool.name, tool]));
  undo.begin();
  await Promise.all([wrapped.edit_file.execute({ path: 'f.txt', old_string: 'beta', new_string: 'BETA' }), wrapped.edit_file.execute({ path: 'f.txt', old_string: 'delta', new_string: 'DELTA' })]);
  assert.equal(nodeFs.readFileSync(join(dir, 'f.txt'), 'utf8'), 'ALPHA\nBETA\nGAMMA\nDELTA\n');
  await undo.undo();
  assert.equal(nodeFs.readFileSync(join(dir, 'f.txt'), 'utf8'), 'ALPHA\nbeta\nGAMMA\ndelta\n');
});

test('read_file raw returns the exact text, or the chosen lines, with no numbers or wrapper, every time it is asked', async (t) => {
  const { dir, tools } = workspace(t);
  const text = '{ "name": "calc" }\nsecond\tline\nthird\n';
  writeFileSync(join(dir, 'p.json'), text);
  const context = { sessionId: 's', step: 1 };
  assert.equal(await tools.read_file.execute({ path: 'p.json', raw: true }, context), text);
  assert.equal(await tools.read_file.execute({ path: 'p.json', raw: true }, context), text);
  assert.equal(await tools.read_file.execute({ path: 'p.json', raw: true, start_line: 2, line_count: 1 }, context), 'second\tline');
  assert.equal(await tools.read_file.execute({ path: 'p.json', raw: true, line_offset: -1 }, context), 'third\n');
  await assert.rejects(tools.read_file.execute({ path: 'p.json', raw: true, max_chars: 10 }, context), /raw takes start_line, line_offset and line_count, not column_offset or max_chars/);
  writeFileSync(join(dir, 'b.bin'), Buffer.from([0, 255, 254, 0, 1]));
  await assert.rejects(tools.read_file.execute({ path: 'b.bin', raw: true }, context), /b\.bin is binary or not UTF-8; read its bytes with fs_read/);
  assert.match(await tools.read_file.execute({ path: 'p.json' }, context), /^<path>p\.json<\/path>\n<content>\n\[file: /);
});

test('a cut line ends with the continuation note column_offset describes, and that offset continues it', async (t) => {
  const { dir, tools } = workspace(t);
  writeFileSync(join(dir, 'long.txt'), `${'a'.repeat(3000)}b\n`);
  const description = tools.read_file.inputSchema.properties.column_offset.description;
  assert.match(description, /ends with "\(line truncated; pass start_line=N, column_offset=M to continue it\)"/);
  const first = await tools.read_file.execute({ path: 'long.txt' }, {});
  const [, line, column] = /\(line truncated; pass start_line=(\d+), column_offset=(\d+) to continue it\)/.exec(first);
  const rest = await tools.read_file.execute({ path: 'long.txt', start_line: Number(line), column_offset: Number(column), force: true }, {});
  assert.match(rest, /\n1\ta{1000}b\n/);
});

test('a Windows workspace shows paths relative to its drive root and resolves them back to that drive', async () => {
  const root = 'C:\\Users\\dev\\proj';
  const inside = absolutePath('src\\a.js', root);
  assert.equal(inside, '/C:/Users/dev/proj/src\\a.js');
  assert.equal(shownPath(absolutePath('p.json', root), root), 'p.json');
  assert.equal(shownPath(absolutePath('C:\\Users\\dev\\proj\\q\\r.txt', root), root), 'q/r.txt');
  assert.equal(shownPath(`${root}/AGENTS.md`, root), 'AGENTS.md');
  assert.equal(shownPath(absolutePath('.', root), root), '.');
  assert.equal(shownPath('D:\\other\\f.txt', root), 'D:\\other\\f.txt');
  assert.equal(shownPath(absolutePath('a/b'), undefined), 'a/b');
  const seen = [];
  const fs = { statSync: (target) => { seen.push(target); return undefined; } };
  await createFsOps(fs, { root, path: nodePath.win32 })({ op: 'stat', path: absolutePath('p.json', root) });
  await createFsOps(fs, { root: '/home/dev', path: nodePath.posix })({ op: 'stat', path: '/C:/x' });
  assert.deepEqual(seen, ['C:\\Users\\dev\\proj\\p.json', '/C:/x']);
});
