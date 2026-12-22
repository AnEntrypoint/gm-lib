import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const shims = join(here, 'shims');

const VIRTUAL_ROOT = 'file:///__gm__/';
const BUILTINS = {
  fs: 'fs.js',
  path: 'path.js',
  os: 'os.js',
  url: 'url.js',
  crypto: 'crypto.js',
  child_process: 'child_process.js',
  'timers/promises': 'timers-promises.js',
  readline: 'readline.js',
  module: 'module.js',
  http: 'http.js',
  net: 'net.js',
  events: 'events.js',
  buffer: 'buffer.js',
};

const DYNAMIC_BODY_IMPORT = '(await import(pathToFileURL(bodyFile).href)';

const usage = 'usage: node txiki/build.mjs --tjs <path to a tjs executable> --out <output file> [--keep-bundle <file>]';

const parseArgs = (argv) => {
  const options = {};
  for (let at = 0; at < argv.length; at += 2) {
    const name = argv[at];
    const value = argv[at + 1];
    if (!['--tjs', '--out', '--keep-bundle'].includes(name) || value === undefined) throw new Error(`unknown or incomplete option '${name}'\n${usage}`);
    options[name.slice(2)] = value;
  }
  if (!options.tjs || !options.out) throw new Error(usage);
  return options;
};

const loadEsbuild = async () => {
  const bases = [join(root, 'package.json'), join(process.cwd(), 'package.json'), ...(process.env.ESBUILD_DIR ? [join(process.env.ESBUILD_DIR, 'package.json')] : []), '/opt/node-tools/package.json'];
  for (const base of bases) {
    try {
      return createRequire(base)('esbuild');
    } catch (error) {
      if (error?.code !== 'MODULE_NOT_FOUND') throw error;
    }
  }
  throw new Error('esbuild is not installed: run `npm install --no-save esbuild` in the repository (a build-time tool only, never a dependency)');
};

const shimPlugin = {
  name: 'gm-txiki',
  setup(build) {
    build.onResolve({ filter: /^node:/ }, (args) => {
      const name = args.path.slice('node:'.length);
      return BUILTINS[name] ? { path: join(shims, BUILTINS[name]) } : { errors: [{ text: `${args.path} has no txiki shim` }] };
    });
    build.onResolve({ filter: /^tjs:/ }, (args) => ({ path: args.path, external: true }));
    build.onLoad({ filter: /\.js$/ }, (args) => {
      if (args.path.startsWith(shims)) return undefined;
      let text = readFileSync(args.path, 'utf8');
      const virtual = `${VIRTUAL_ROOT}${relative(root, args.path).split(sep).join('/')}`;
      text = text.replaceAll('import.meta.url', JSON.stringify(virtual));
      if (args.path.endsWith(`${sep}run-code.js`) && args.path.includes(`${sep}node${sep}`)) {
        if (!text.includes(DYNAMIC_BODY_IMPORT)) throw new Error(`${args.path}: the run_code body import changed; update txiki/build.mjs`);
        text = text.replace(DYNAMIC_BODY_IMPORT, `(await (await import('node:module')).importModule(pathToFileURL(bodyFile).href)`);
      }
      return { contents: text, loader: 'js' };
    });
  },
};

const compile = (tjs, bundle, out) => {
  const target = process.platform === 'win32' && !out.endsWith('.exe') ? `${out}.exe` : out;
  const result = spawnSync(tjs, ['compile', bundle, target], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`tjs compile exited with ${result.status}`);
  if (process.platform !== 'win32') chmodSync(target, 0o755);
  return target;
};

const main = async () => {
  const options = parseArgs(process.argv.slice(2));
  const tjs = resolve(options.tjs);
  if (!existsSync(tjs)) throw new Error(`no tjs executable at ${tjs}`);
  const esbuild = await loadEsbuild();
  const work = mkdtempSync(join(tmpdir(), 'gm-txiki-'));
  const bundle = options['keep-bundle'] ? resolve(options['keep-bundle']) : join(work, 'gm.js');
  try {
    const embedded = { 'package.json': readFileSync(join(root, 'package.json'), 'utf8') };
    await esbuild.build({
      entryPoints: [join(here, 'entry.js')],
      outfile: bundle,
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      target: 'es2023',
      minifyWhitespace: true,
      minifySyntax: true,
      legalComments: 'none',
      ignoreAnnotations: true,
      logLevel: 'warning',
      define: { __GM_EMBEDDED__: JSON.stringify(embedded) },
      plugins: [shimPlugin],
    });
    const out = compile(tjs, bundle, resolve(options.out));
    const size = statSync(out).size;
    console.log(`${out}: ${(size / 1048576).toFixed(2)} MiB`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
};

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
