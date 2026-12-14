import { Buffer } from './buffer.js';

const sync = tjsSync;
const encoder = new TextEncoder();

const S_IFMT = 0o170000;
const KINDS = { file: 0o100000, directory: 0o040000, symlink: 0o120000, fifo: 0o010000, socket: 0o140000, char: 0o020000, block: 0o060000 };
const DIRENT_KINDS = [null, 'file', 'directory', 'symlink', 'fifo', 'socket', 'char', 'block'];

export const constants = { F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1, S_IFMT, S_IFREG: KINDS.file, S_IFDIR: KINDS.directory, S_IFLNK: KINDS.symlink };

const fail = (error, syscall, path) => {
  if (error && typeof error === 'object' && typeof error.code === 'string' && error.syscall === undefined) {
    error.syscall = syscall;
    if (path !== undefined) {
      error.path = path;
      error.message = `${error.message}, ${syscall} '${path}'`;
    }
  }
  return error;
};

const call = (syscall, path, run) => {
  try {
    return run();
  } catch (error) {
    throw fail(error, syscall, path);
  }
};

const missing = (path, syscall) => {
  const error = new Error(`ENOENT: no such file or directory, ${syscall} '${path}'`);
  error.code = 'ENOENT';
  error.syscall = syscall;
  error.path = path;
  return error;
};

const pathOf = (value) => (value instanceof URL ? decodeURIComponent(value.pathname).replace(/^\/([A-Za-z]:)/, '$1') : String(value));

const FLAGS = {
  r: sync.O_RDONLY,
  'r+': sync.O_RDWR,
  w: sync.O_WRONLY | sync.O_CREAT | sync.O_TRUNC,
  wx: sync.O_WRONLY | sync.O_CREAT | sync.O_TRUNC | sync.O_EXCL,
  'w+': sync.O_RDWR | sync.O_CREAT | sync.O_TRUNC,
  'wx+': sync.O_RDWR | sync.O_CREAT | sync.O_TRUNC | sync.O_EXCL,
  a: sync.O_WRONLY | sync.O_CREAT | sync.O_APPEND,
  ax: sync.O_WRONLY | sync.O_CREAT | sync.O_APPEND | sync.O_EXCL,
  'a+': sync.O_RDWR | sync.O_CREAT | sync.O_APPEND,
  'ax+': sync.O_RDWR | sync.O_CREAT | sync.O_APPEND | sync.O_EXCL,
};

const flagsOf = (flags = 'r') => {
  if (typeof flags === 'number') return flags;
  const value = FLAGS[flags];
  if (value === undefined) throw new TypeError(`The argument 'flags' is invalid. Received '${flags}'`);
  return value;
};

const encodingOf = (options) => (typeof options === 'string' ? options : options?.encoding ?? null);

const bytesOf = (data, encoding) => {
  if (typeof data === 'string') return encoder.encode(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return encoder.encode(String(data));
};

class Stats {
  constructor(raw) {
    Object.assign(this, raw);
    this.atime = new Date(raw.atimeMs);
    this.mtime = new Date(raw.mtimeMs);
    this.ctime = new Date(raw.ctimeMs);
    this.birthtime = new Date(raw.birthtimeMs);
  }

  isFile() {
    return (this.mode & S_IFMT) === KINDS.file;
  }

  isDirectory() {
    return (this.mode & S_IFMT) === KINDS.directory;
  }

  isSymbolicLink() {
    return (this.mode & S_IFMT) === KINDS.symlink;
  }

  isFIFO() {
    return (this.mode & S_IFMT) === KINDS.fifo;
  }

  isSocket() {
    return (this.mode & S_IFMT) === KINDS.socket;
  }

  isCharacterDevice() {
    return (this.mode & S_IFMT) === KINDS.char;
  }

  isBlockDevice() {
    return (this.mode & S_IFMT) === KINDS.block;
  }
}

export { Stats };

class Dirent {
  constructor(name, kind, parentPath) {
    this.name = name;
    this.parentPath = parentPath;
    this.path = parentPath;
    this.kind = kind;
  }

  isFile() {
    return this.kind === 'file';
  }

  isDirectory() {
    return this.kind === 'directory';
  }

  isSymbolicLink() {
    return this.kind === 'symlink';
  }

  isFIFO() {
    return this.kind === 'fifo';
  }

  isSocket() {
    return this.kind === 'socket';
  }

  isCharacterDevice() {
    return this.kind === 'char';
  }

  isBlockDevice() {
    return this.kind === 'block';
  }
}

const kindOfEntry = (parent, name, type) => {
  if (DIRENT_KINDS[type]) return DIRENT_KINDS[type];
  const mode = sync.lstat(`${parent}/${name}`).mode & S_IFMT;
  return Object.keys(KINDS).find((kind) => KINDS[kind] === mode) ?? 'file';
};

export const openSync = (path, flags = 'r', mode = 0o666) => call('open', pathOf(path), () => sync.open(pathOf(path), flagsOf(flags), mode));

export const closeSync = (fd) => call('close', undefined, () => sync.close(fd));

const writeAll = (fd, bytes, position) => {
  let done = 0;
  while (done < bytes.length) {
    try {
      done += sync.write(fd, bytes, done, bytes.length - done, position === undefined || position === null ? -1 : position + done);
    } catch (error) {
      if (error?.code !== 'EAGAIN') throw error;
      sync.sleep(2);
    }
  }
  return done;
};

export const writeSync = (fd, data, offsetOrPosition, length, position) => {
  if (typeof data === 'string') return call('write', undefined, () => writeAll(fd, encoder.encode(data), offsetOrPosition));
  const view = bytesOf(data);
  const offset = typeof offsetOrPosition === 'number' ? offsetOrPosition : 0;
  const slice = view.subarray(offset, length === undefined ? view.length : offset + length);
  return call('write', undefined, () => writeAll(fd, slice, position));
};

export const readSync = (fd, buffer, offset = 0, length = buffer.length - offset, position = null) => {
  const view = bytesOf(buffer);
  return call('read', undefined, () => sync.read(fd, view, offset, length, position === null ? -1 : position));
};

const readAll = (fd) => {
  const chunks = [];
  let total = 0;
  for (;;) {
    const chunk = new Uint8Array(65536);
    const read = sync.read(fd, chunk, 0, chunk.length, -1);
    if (read === 0) break;
    chunks.push(chunk.subarray(0, read));
    total += read;
  }
  const out = Buffer.alloc(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
};

const EMBEDDED_ROOT = /^[\\/]__gm__[\\/](.+)$/;

const embeddedOf = (target) => {
  if (typeof __GM_EMBEDDED__ === 'undefined') return undefined;
  const key = EMBEDDED_ROOT.exec(target ?? '')?.[1]?.replace(/\\/g, '/');
  return key === undefined ? undefined : __GM_EMBEDDED__[key];
};

export const readFileSync = (path, options) => {
  const encoding = encodingOf(options);
  const target = typeof path === 'number' ? null : pathOf(path);
  const embedded = embeddedOf(target);
  if (embedded !== undefined) return encoding ? embedded : Buffer.from(embedded);
  return call('open', target ?? undefined, () => {
    const fd = target === null ? path : sync.open(target, sync.O_RDONLY, 0o666);
    try {
      const bytes = readAll(fd);
      return encoding ? bytes.toString(encoding) : bytes;
    } finally {
      if (target !== null) sync.close(fd);
    }
  });
};

const writeFileWith = (path, data, options, defaultFlags) => {
  const flags = flagsOf(typeof options === 'object' && options?.flag ? options.flag : defaultFlags);
  const mode = typeof options === 'object' && options?.mode !== undefined ? options.mode : 0o666;
  const bytes = bytesOf(data);
  if (typeof path === 'number') return void writeAll(path, bytes);
  const target = pathOf(path);
  call('open', target, () => {
    const fd = sync.open(target, flags, mode);
    try {
      writeAll(fd, bytes);
    } finally {
      sync.close(fd);
    }
  });
};

export const writeFileSync = (path, data, options) => writeFileWith(path, data, options, 'w');

export const appendFileSync = (path, data, options) => writeFileWith(path, data, options, 'a');

const statOf = (syscall, run, path, options) => {
  try {
    return new Stats(run(pathOf(path)));
  } catch (error) {
    if (options?.throwIfNoEntry === false && (error?.code === 'ENOENT' || error?.code === 'ENOTDIR')) return undefined;
    throw fail(error, syscall, pathOf(path));
  }
};

export const statSync = (path, options) => statOf('stat', sync.stat, path, options);

export const lstatSync = (path, options) => statOf('lstat', sync.lstat, path, options);

export const fstatSync = (fd) => new Stats(sync.fstat(fd));

export const existsSync = (path) => {
  try {
    sync.stat(pathOf(path));
    return true;
  } catch {
    return false;
  }
};

export const accessSync = (path) => {
  call('access', pathOf(path), () => sync.stat(pathOf(path)));
};

export const readdirSync = (path, options) => {
  const target = pathOf(path);
  const entries = call('scandir', target, () => sync.readDir(target));
  if (options?.withFileTypes) return entries.map(([name, type]) => new Dirent(name, kindOfEntry(target, name, type), target));
  return entries.map(([name]) => name);
};

export const mkdirSync = (path, options) => {
  const target = pathOf(path);
  const recursive = typeof options === 'object' && options?.recursive === true;
  const mode = typeof options === 'number' ? options : options?.mode ?? 0o777;
  if (!recursive) return void call('mkdir', target, () => sync.mkdir(target, mode));
  const create = (dir) => {
    try {
      sync.mkdir(dir, mode);
      return dir;
    } catch (error) {
      if (error?.code === 'EEXIST') {
        if (sync.stat(dir).mode & KINDS.directory) return undefined;
        throw fail(error, 'mkdir', dir);
      }
      if (error?.code !== 'ENOENT') throw fail(error, 'mkdir', dir);
      const parent = dir.replace(/[\\/]+[^\\/]*$/, '');
      if (parent === dir || parent === '') throw fail(error, 'mkdir', dir);
      const first = create(parent);
      sync.mkdir(dir, mode);
      return first ?? dir;
    }
  };
  return create(target.length > 1 ? target.replace(/[\\/]+$/, '') : target);
};

export const rmdirSync = (path) => call('rmdir', pathOf(path), () => sync.rmdir(pathOf(path)));

export const unlinkSync = (path) => call('unlink', pathOf(path), () => sync.unlink(pathOf(path)));

export const rmSync = (path, options = {}) => {
  const target = pathOf(path);
  let info;
  try {
    info = sync.lstat(target);
  } catch (error) {
    if (options.force && (error?.code === 'ENOENT' || error?.code === 'ENOTDIR')) return;
    throw fail(error, 'rm', target);
  }
  if ((info.mode & S_IFMT) !== KINDS.directory) return unlinkSync(target);
  if (!options.recursive) {
    const error = new Error(`Path is a directory: rm returned EISDIR (is a directory) ${target}`);
    error.code = 'ERR_FS_EISDIR';
    throw error;
  }
  for (const [name] of sync.readDir(target)) rmSync(`${target}/${name}`, options);
  sync.rmdir(target);
};

export const renameSync = (from, to) => call('rename', pathOf(from), () => sync.rename(pathOf(from), pathOf(to)));

export const mkdtempSync = (prefix) => call('mkdtemp', `${prefix}XXXXXX`, () => sync.makeTempDir(`${prefix}XXXXXX`));

export const realpathSync = (path) => call('realpath', pathOf(path), () => sync.realPath(pathOf(path)));

export const readlinkSync = (path) => call('readlink', pathOf(path), () => sync.readLink(pathOf(path)));

export const symlinkSync = (target, path) => call('symlink', pathOf(path), () => sync.symlink(pathOf(target), pathOf(path)));

export const chmodSync = (path, mode) => call('chmod', pathOf(path), () => sync.chmod(pathOf(path), typeof mode === 'string' ? Number.parseInt(mode, 8) : mode));

export const copyFileSync = (from, to) => {
  const source = pathOf(from);
  if (!existsSync(source)) throw missing(source, 'copyfile');
  writeFileSync(to, readFileSync(source));
};

export const fsyncSync = () => {};

export const utimesSync = () => {};

const lift = (run) => async (...args) => run(...args);

export const promises = {
  readFile: lift(readFileSync),
  writeFile: lift(writeFileSync),
  appendFile: lift(appendFileSync),
  stat: lift(statSync),
  lstat: lift(lstatSync),
  readdir: lift(readdirSync),
  mkdir: lift(mkdirSync),
  rm: lift(rmSync),
  rmdir: lift(rmdirSync),
  unlink: lift(unlinkSync),
  rename: lift(renameSync),
  access: lift(accessSync),
  mkdtemp: lift(mkdtempSync),
  realpath: lift(realpathSync),
  copyFile: lift(copyFileSync),
};

export default { constants, Stats, openSync, closeSync, writeSync, readSync, readFileSync, writeFileSync, appendFileSync, statSync, lstatSync, fstatSync, existsSync, accessSync, readdirSync, mkdirSync, rmdirSync, unlinkSync, rmSync, renameSync, mkdtempSync, realpathSync, readlinkSync, symlinkSync, chmodSync, copyFileSync, fsyncSync, utimesSync, promises };
