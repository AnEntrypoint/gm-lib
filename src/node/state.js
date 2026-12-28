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

const deletePending = (error) => process.platform === 'win32' && (error.code === 'EPERM' || error.code === 'EACCES');

const nap = new Int32Array(new SharedArrayBuffer(4));

const HELD = { EPERM: 10000, EACCES: 10000 };
const HELD_OR_MOVING = { ...HELD, ENOENT: 100 };

const whenFree = (work, patience) => {
  const started = Date.now();
  for (;;) {
    try {
      return work();
    } catch (error) {
      if (process.platform !== 'win32' || Date.now() - started >= (patience[error.code] ?? 0)) throw error;
      Atomics.wait(nap, 0, 0, 5);
    }
  }
};

export const readJson = (path, ...fallback) => {
  let text;
  try {
    text = whenFree(() => readFileSync(path, 'utf8'), HELD_OR_MOVING);
  } catch (error) {
    if (error.code === 'ENOENT' && fallback.length > 0) return fallback[0];
    throw error;
  }
  return JSON.parse(text);
};

export const writeJsonAtomic = (path, value) => {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`);
  whenFree(() => renameSync(temp, path), HELD);
};

let taken = 0;

const textOf = (lock) => {
  try {
    return readFileSync(lock, 'utf8');
  } catch {
    return '';
  }
};

const breakStale = (lock, text) => {
  const breaker = `${lock}.break`;
  try {
    closeSync(openSync(breaker, 'wx'));
  } catch (error) {
    if (error.code !== 'EEXIST' && !deletePending(error)) throw error;
    return false;
  }
  try {
    if (textOf(lock) === text) rmSync(lock, { force: true });
  } finally {
    rmSync(breaker, { force: true });
  }
  return true;
};

export const withLock = async (path, work, { pollMs = 20, timeoutMs = 10000 } = {}) => {
  const lock = `${path}.lock`;
  mkdirSync(dirname(lock), { recursive: true });
  let seen = null;
  let until = Date.now() + timeoutMs;
  for (;;) {
    try {
      closeSync(openSync(lock, 'wx'));
      writeFileSync(lock, `${process.pid} ${taken += 1}`);
      break;
    } catch (error) {
      if (deletePending(error)) {
        if (Date.now() >= until) throw error;
        await sleep(pollMs);
        continue;
      }
      if (error.code !== 'EEXIST') throw error;
      const text = textOf(lock);
      const holder = Number.parseInt(text, 10);
      if (Number.isInteger(holder) && !alive(holder) && breakStale(lock, text)) continue;
      if (text !== seen) {
        seen = text;
        until = Date.now() + timeoutMs;
      }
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
