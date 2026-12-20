import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
};

export const countFlag = (value, fallback, what) => {
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(String(value))) throw Object.assign(new Error(`${what} must be a whole number; got ${JSON.stringify(String(value))}`), { usage: true, exit: 2 });
  return Number(value);
};

export const readJson = (path, ...fallback) => {
  if (fallback.length > 0 && !existsSync(path)) return fallback[0];
  return JSON.parse(readFileSync(path, 'utf8'));
};

export const writeJsonAtomic = (path, value) => {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temp, path);
};

const deletePending = (error) => process.platform === 'win32' && (error.code === 'EPERM' || error.code === 'EACCES');

const holderOf = (lock) => {
  try {
    return Number.parseInt(readFileSync(lock, 'utf8'), 10);
  } catch {
    return Number.NaN;
  }
};

const breakStale = (lock, holder) => {
  const breaker = `${lock}.break`;
  try {
    closeSync(openSync(breaker, 'wx'));
  } catch (error) {
    if (error.code !== 'EEXIST' && !deletePending(error)) throw error;
    return false;
  }
  try {
    if (holderOf(lock) === holder) rmSync(lock, { force: true });
  } finally {
    rmSync(breaker, { force: true });
  }
  return true;
};

export const withLock = async (path, work, { pollMs = 20, timeoutMs = 10000 } = {}) => {
  const lock = `${path}.lock`;
  mkdirSync(dirname(lock), { recursive: true });
  const until = Date.now() + timeoutMs;
  for (;;) {
    try {
      closeSync(openSync(lock, 'wx'));
      writeFileSync(lock, String(process.pid));
      break;
    } catch (error) {
      if (deletePending(error)) {
        if (Date.now() >= until) throw error;
        await sleep(pollMs);
        continue;
      }
      if (error.code !== 'EEXIST') throw error;
      const holder = holderOf(lock);
      if (Number.isInteger(holder) && !alive(holder) && breakStale(lock, holder)) continue;
      if (Date.now() < until) await sleep(pollMs);
      else if (Number.isInteger(holder)) throw new Error(`lock ${lock} is held by pid ${holder}`);
      else rmSync(lock, { force: true });
    }
  }
  try {
    return await work();
  } finally {
    rmSync(lock, { force: true });
  }
};
