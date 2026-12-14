import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { packArtifact } from './pack-artifact.mjs';

const root = join(import.meta.dirname, '..');
const out = resolve(root, process.argv[2] ?? 'artifacts');
const stage = join(out, 'gm-events');
rmSync(out, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });

copyFileSync(join(root, 'src/core/event-sources.js'), join(stage, 'event-sources.js'));
writeFileSync(join(stage, 'package.json'), '{ "sideEffects": false }\n');
await build({ entryPoints: [join(root, 'src/core/event-sources.js')], bundle: true, format: 'esm', target: 'es2022', minify: true, legalComments: 'none', outfile: join(stage, 'event-sources.min.js') });
const minified = readFileSync(join(stage, 'event-sources.min.js'));
writeFileSync(join(stage, 'event-sources.min.js.gz'), gzipSync(minified, { level: 9 }));
writeFileSync(join(stage, 'event-sources.min.js.br'), brotliCompressSync(minified, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: minified.length } }));

const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const manifest = packArtifact({ name: 'gm-events', dir: stage, out, commit, repository: 'AnEntrypoint/gm-lib' });
console.log(`gm-events at ${commit.slice(0, 7)}: ${manifest.files.map((file) => `${file.path} ${file.size}`).join(', ')}`);
