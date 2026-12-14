import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const IS_WIN = process.platform === 'win32';
const NPM = IS_WIN ? 'npm.cmd' : 'npm';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BIN = join(ROOT, 'bin', 'gm.js');

const shellCommands = () => {
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8').replace(/\r\n/g, '\n');
  const blocks = [...readme.matchAll(/```sh\n([\s\S]*?)```/g)].map((match) => match[1]);
  return blocks.flatMap((block) => block.split('\n').map((line) => line.replace(/\s+#.*$/, '').trim())).filter((line) => /^gm( |$)/.test(line) && !line.includes('<') && !line.includes('...'));
};

test('every gm command in a sh block of the README runs green in a clean directory', async (t) => {
  const commands = shellCommands();
  assert.ok(commands.includes('gm --version') && commands.includes('gm check'));
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-readme-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const workspace = join(dir, 'clean');
  mkdirSync(workspace);
  const env = { PATH: process.env.PATH, HOME: join(dir, 'home'), USERPROFILE: join(dir, 'home') };
  for (const command of commands) {
    const argv = command.split(/\s+/).slice(1);
    const { stdout } = await run(process.execPath, [BIN, ...argv], { cwd: workspace, env });
    if (argv[0] === '--version') assert.match(stdout, /^gm-lib \d+\.\d+\.\d+\n$/);
    if (argv[0] === 'check') assert.match(stdout, /key missing/);
  }
  assert.deepEqual(readdirSync(workspace), []);
});

test('the packed package installs from its tarball and its bin runs', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-pack-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const packed = await run(NPM, ['pack', '--pack-destination', dir, '--silent'], { cwd: ROOT, shell: IS_WIN });
  const tarball = join(dir, packed.stdout.trim().split('\n').at(-1));
  const prefix = join(dir, 'prefix');
  mkdirSync(prefix);
  await run(NPM, ['install', '--prefix', prefix, '--no-audit', '--no-fund', tarball], { cwd: dir, timeout: 120000, shell: IS_WIN });
  const { stdout } = await run(process.execPath, [join(prefix, 'node_modules', 'gm-lib', 'bin', 'gm.js'), '--version'], { cwd: dir });
  assert.match(stdout, /^gm-lib \d+\.\d+\.\d+\n$/);
});

test('the README states the CLI root default and the single-agent flag, and documents gm mcp', () => {
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(readme, /gm -p --scope full "summarize this directory"/);
  assert.match(readme, /superagent tools/);
  assert.match(readme, /`gm mcp`/);
  assert.match(readme, /Verified\./);
});

test('the README publishes the event registration API', () => {
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(readme, /## Event sources and triggers/);
  assert.match(readme, /eventSources: \[\.\.\.\]/);
  assert.match(readme, /session\.events\.emit\('tab-title'/);
  assert.match(readme, /createEventBus/);
});
