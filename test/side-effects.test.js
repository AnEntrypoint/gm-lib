import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'acorn';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const walk = (dir) => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? walk(path) : name.endsWith('.js') ? [path] : [];
});

const mutates = (node) => {
  if (!node || typeof node.type !== 'string') return false;
  if (node.type === 'AssignmentExpression' || node.type === 'UpdateExpression') return true;
  if (/Function/.test(node.type)) return false;
  return Object.values(node).some((value) => (Array.isArray(value) ? value.some(mutates) : value && typeof value === 'object' && mutates(value)));
};

const effectful = (file) => {
  const ast = parse(readFileSync(file, 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' });
  const declarations = ast.body.flatMap((node) => (node.type === 'ExportNamedDeclaration' && node.declaration ? [node.declaration] : [node]));
  const own = new Set(declarations.flatMap((node) => (node.type === 'VariableDeclaration' ? node.declarations.map((entry) => entry.id.name) : [])));
  return declarations.some((node) => {
    if (node.type === 'ExpressionStatement') {
      const left = node.expression.type === 'AssignmentExpression' ? node.expression.left : null;
      return !(left?.type === 'MemberExpression' && own.has(left.object.name));
    }
    if (node.type === 'VariableDeclaration') return node.declarations.some((entry) => mutates(entry.init));
    return false;
  });
};

test('sideEffects names exactly the modules whose top level changes something outside themselves', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const found = ['src'].flatMap((dir) => walk(join(ROOT, dir))).filter(effectful).map((file) => `./${relative(ROOT, file).split(sep).join('/')}`).sort();
  const declared = pkg.sideEffects === false ? [] : [...pkg.sideEffects].sort();
  assert.deepEqual(declared, found);
});

test('no module the browser core entry can reach has a top-level effect', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const declared = Array.isArray(pkg.sideEffects) ? pkg.sideEffects : [];
  assert.deepEqual(declared.filter((file) => !file.startsWith('./src/node/')), []);
});
