import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'acorn';

const root = fileURLToPath(new URL('..', import.meta.url));
const DIRS = ['bin', 'src', 'test', 'scripts', 'txiki'];
const CODE = /\.(m?js|cjs)$/;

const walk = (dir) => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? walk(path) : CODE.test(name) ? [path] : [];
});

const sourcesOf = (ast) => {
  const found = [];
  const visit = (node) => {
    if (!node || typeof node.type !== 'string') return;
    if (['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration', 'ImportExpression'].includes(node.type) && node.source?.type === 'Literal') found.push(node.source.value);
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === 'object') visit(value);
    }
  };
  visit(ast);
  return found;
};

const SPAWNERS = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']);
const hidesWindow = (node) => node.arguments.some((argument) => argument.type === 'ObjectExpression' && argument.properties.some((property) => property.key?.name === 'windowsHide'));

const unhiddenSpawns = (ast) => {
  const found = [];
  const visit = (node) => {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && SPAWNERS.has(node.callee.name) && !hidesWindow(node)) found.push(node.loc.start.line);
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === 'object') visit(value);
    }
  };
  visit(ast);
  return found;
};

const specifiers = new Map();
const files = DIRS.flatMap((dir) => walk(join(root, dir)));
const problems = [];
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (error) {
    problems.push(`${relative(root, file)}: ${String(error.stderr).trim().split('\n')[0]}`);
  }
  const ast = parse(text, {
    ecmaVersion: 'latest',
    sourceType: 'module',
    allowHashBang: true,
    allowAwaitOutsideFunction: true,
    locations: true,
    onComment: (block, value, start) => (start === 0 && text.startsWith('#!')) || problems.push(`${relative(root, file)}:${text.slice(0, start).split('\n').length}: comment ${block ? '/*' : '//'}${value.slice(0, 60)}`),
  });
  specifiers.set(file, sourcesOf(ast));
  if (/\/(src|bin)\//.test(file)) for (const line of unhiddenSpawns(ast)) problems.push(`${relative(root, file)}:${line}: a spawned process must set windowsHide so Windows opens no console window`);
}
const portable = files.filter((file) => /\/src\/(core|tui|browser)\//.test(file) || file.endsWith('/src/index.js'));
for (const file of portable) {
  for (const spec of specifiers.get(file)) if (!spec.startsWith('.')) problems.push(`${relative(root, file)}: imports '${spec}', but portable code imports only relative modules`);
}
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`check: ${files.length} files parse, no comments, ${portable.length} portable files import only relative modules`);
