import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

const walk = (dir) => readdirSync(dir).sort().flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? walk(path) : [path];
});

export const packArtifact = ({ name, dir, out, commit, repository }) => {
  const root = resolve(dir);
  const files = walk(root).map((path) => {
    const bytes = readFileSync(path);
    return { path: relative(root, path).split('\\').join('/'), size: bytes.length, sha256: sha256(bytes) };
  });
  if (!files.length) throw new Error(`${dir} holds no files to pack`);
  mkdirSync(out, { recursive: true });
  const tar = join(resolve(out), `${name}.tar`);
  execFileSync('tar', ['--sort=name', '--mtime=@0', '--owner=0', '--group=0', '--numeric-owner', '-cf', tar, '-C', root, '.']);
  const bytes = readFileSync(tar);
  const gz = gzipSync(bytes, { level: 9 });
  const br = brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_LGWIN]: 24, [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length } });
  writeFileSync(join(out, `${name}.tar.gz`), gz);
  writeFileSync(join(out, `${name}.tar.br`), br);
  const manifest = {
    name,
    repository,
    commit,
    files,
    archive: {
      gz: { file: `${name}.tar.gz`, size: gz.length, sha256: sha256(gz) },
      br: { file: `${name}.tar.br`, size: br.length, sha256: sha256(br) },
    },
  };
  writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  execFileSync('rm', ['-f', tar]);
  return manifest;
};

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const option = (flag) => {
    const at = args.indexOf(`--${flag}`);
    if (at < 0 || !args[at + 1]) throw new Error(`usage: node scripts/pack-artifact.mjs --name <name> --dir <dir> --out <dir> --commit <sha> --repository <owner/repo>`);
    return args[at + 1];
  };
  const manifest = packArtifact({ name: option('name'), dir: option('dir'), out: option('out'), commit: option('commit'), repository: option('repository') });
  console.log(`${manifest.name}: ${manifest.files.length} files, ${manifest.archive.gz.size} bytes gz, ${manifest.archive.br.size} bytes br`);
}
