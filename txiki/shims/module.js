import * as fs from './fs.js';
import { fileURLToPath } from './url.js';
import { readFileSync, writeFileSync } from './fs.js';
import * as path from './path.js';
import * as os from './os.js';
import * as url from './url.js';
import * as crypto from './crypto.js';
import * as events from './events.js';
import * as childProcess from './child_process.js';
import * as timersPromises from './timers-promises.js';
import * as buffer from './buffer.js';
import * as readline from './readline.js';

const BUILTINS = { fs, path, os, url, crypto, events, child_process: childProcess, 'timers/promises': timersPromises, buffer, readline };

export const createRequire = () => {
  const require = (name) => {
    const key = String(name).replace(/^node:/, '');
    const found = key === 'process' ? { default: globalThis.process } : BUILTINS[key];
    if (!found) {
      const error = new Error(`Cannot find module '${name}': only node built-ins are available in the txiki build`);
      error.code = 'MODULE_NOT_FOUND';
      throw error;
    }
    return found.default ?? found;
  };
  require.resolve = (name) => name;
  return require;
};

const NODE_SPECIFIER = /(\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)(['"])node:([\w/]+)\2/g;

const stubOf = (name) => {
  const names = Object.keys(BUILTINS[name]).filter((key) => key !== 'default' && /^[A-Za-z_$][\w$]*$/.test(key));
  const exports = names.map((key) => `export const ${key} = module.${key};`).join('\n');
  return `const module = globalThis.__gmNodeModules[${JSON.stringify(name)}];\n${exports}\nexport default module.default ?? module;\n`;
};

export const importModule = async (href) => {
  globalThis.__gmNodeModules = BUILTINS;
  const file = fileURLToPath(href);
  const dir = file.replace(/[\\/][^\\/]*$/, '');
  const used = new Set();
  const text = readFileSync(file, 'utf8').replace(NODE_SPECIFIER, (match, lead, quote, name) => {
    if (!BUILTINS[name]) return match;
    used.add(name);
    return `${lead}${quote}./__gm_node_${name.replace('/', '_')}.mjs${quote}`;
  });
  for (const name of used) writeFileSync(`${dir}/__gm_node_${name.replace('/', '_')}.mjs`, stubOf(name));
  if (used.size > 0) writeFileSync(file, text);
  return import(href);
};

export default { createRequire, importModule };
