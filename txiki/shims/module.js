import * as fs from './fs.js';
import * as path from './path.js';
import * as os from './os.js';
import * as url from './url.js';
import * as crypto from './crypto.js';
import * as events from './events.js';
import * as childProcess from './child_process.js';
import * as timersPromises from './timers-promises.js';
import * as buffer from './buffer.js';

const BUILTINS = { fs, path, os, url, crypto, events, child_process: childProcess, 'timers/promises': timersPromises, buffer };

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

export default { createRequire };
