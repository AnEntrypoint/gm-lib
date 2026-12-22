import { posix } from './posix.js';
import { DEFAULT_SKIPPED_NAMES, ignoreDecision, parseIgnoreList } from './glob.js';

export const WORKSPACE = '/workspace';
const SNAPSHOT_BYTES = 10 * 1024 * 1024;
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const CANDIDATE_CAP = 100000;
const READ_CHUNK_BYTES = 1024 * 1024;

const strict = new TextDecoder('utf-8', { fatal: true });
const lenient = new TextDecoder('utf-8', { fatal: false });
const encoder = new TextEncoder();

const missing = (target) => new Error(`ENOENT: no such file or directory: ${target}`);

const toBase64 = (bytes) => {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
};

const fromBase64 = (value) => Uint8Array.from(atob(String(value ?? '')), (char) => char.charCodeAt(0));

const special = (info) => !info.isDirectory() && info.isFile?.() === false;

const notRegular = (target) => new Error(`ENOTREG: ${target} is not a regular file (a pipe, socket or device)`);

const specialEntry = (entry) => Boolean(entry.isFIFO?.() || entry.isSocket?.() || entry.isCharacterDevice?.() || entry.isBlockDevice?.());

const kindOf = (info) => (info.isDirectory() ? 'directory' : info.isSymbolicLink?.() ? 'symlink' : info.isFile?.() === false ? 'other' : 'file');

export const createFsOps = (fs, { root = WORKSPACE, path: pathApi = posix } = {}) => {
  const resolve = (path) => pathApi.resolve(root, pathApi.sep === '\\' ? String(path ?? '').replace(/^\/(?=[A-Za-z]:[\\/])/, '') : String(path ?? ''));
  const { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } = fs;
  const bytesOf = (target) => {
    const data = readFileSync(target);
    return data instanceof Uint8Array ? data : encoder.encode(String(data));
  };
  const headOf = (target, limit) => {
    if (typeof fs.openSync !== 'function' || typeof fs.readSync !== 'function' || typeof fs.closeSync !== 'function') return bytesOf(target);
    const fd = fs.openSync(target, 'r');
    try {
      const chunks = [];
      let total = 0;
      while (total < limit) {
        const chunk = new Uint8Array(Math.min(READ_CHUNK_BYTES, limit - total));
        const read = fs.readSync(fd, chunk, 0, chunk.length, null);
        if (read === 0) break;
        chunks.push(chunk.subarray(0, read));
        total += read;
      }
      const out = new Uint8Array(total);
      let at = 0;
      for (const chunk of chunks) {
        out.set(chunk, at);
        at += chunk.length;
      }
      return out;
    } finally {
      fs.closeSync(fd);
    }
  };

  const readOp = (target, { maxBytes = SNAPSHOT_BYTES } = {}) => {
    const info = statSync(target, { throwIfNoEntry: false });
    if (!info) throw missing(target);
    if (info.isDirectory()) throw new Error(`EISDIR: ${target} is a directory`);
    if (special(info)) throw notRegular(target);
    if (info.size > MAX_FILE_BYTES && maxBytes > SNAPSHOT_BYTES) throw new Error(`E2BIG: ${target} is ${info.size} bytes, larger than the 16 MiB limit`);
    const bytes = headOf(target, maxBytes + 1);
    const capped = bytes.length > maxBytes;
    const slice = capped ? bytes.subarray(0, maxBytes) : bytes;
    let text = '';
    let binary = slice.includes(0);
    if (!binary) {
      try {
        text = strict.decode(slice);
      } catch {
        if (capped) text = lenient.decode(slice.subarray(0, slice.length - 3)).replace(/�+$/, '');
        else binary = true;
      }
    }
    return { path: target, text: binary ? '' : text, size: info.size, mtimeMs: info.mtimeMs, binary, capped };
  };

  const loadIgnoreLists = (root, base) => {
    const lists = [];
    const chain = [];
    let cursor = base;
    while (cursor.startsWith(root) && cursor.length >= root.length) {
      chain.unshift(cursor);
      if (cursor === root) break;
      cursor = pathApi.dirname(cursor);
    }
    for (const dir of chain) {
      const file = pathApi.join(dir, '.gitignore');
      if (existsSync(file)) lists.push(parseIgnoreList(lenient.decode(bytesOf(file)), pathApi.relative(root, dir)));
    }
    return lists;
  };

  const walkOp = (target, { includeIgnored, includeHidden, includeDirs, includeStats, closed }) => {
    const ignoreRoot = target.startsWith(`${root}/`) || target === root ? root : target;
    const skipped = includeIgnored ? new Set() : new Set(DEFAULT_SKIPPED_NAMES);
    const keepHidden = includeHidden || includeIgnored;
    const files = [];
    const dirs = [];
    const stats = [];
    let capReached = false;
    const visit = (dir, lists) => {
      const entries = readdirSync(dir, { withFileTypes: true });
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const entry of entries) {
        if (capReached) return;
        if (skipped.has(entry.name) || specialEntry(entry)) continue;
        const full = pathApi.join(dir, entry.name);
        const rel = pathApi.relative(ignoreRoot, full);
        const isDir = entry.isDirectory();
        if (isDir && !keepHidden && entry.name.length > 1 && entry.name.startsWith('.')) continue;
        if (!includeIgnored && ignoreDecision(lists, rel, isDir)) continue;
        if (isDir) {
          if (includeDirs) dirs.push(pathApi.relative(target, full));
          if (closed.has(entry.name)) continue;
          const own = pathApi.join(full, '.gitignore');
          visit(full, !includeIgnored && existsSync(own) ? [...lists, parseIgnoreList(lenient.decode(bytesOf(own)), rel)] : lists);
        } else {
          if (files.length >= CANDIDATE_CAP) {
            capReached = true;
            return;
          }
          files.push(pathApi.relative(target, full));
          if (includeStats) {
            const info = statSync(full, { throwIfNoEntry: false });
            stats.push([info?.size ?? 0, info?.mtimeMs ?? 0]);
          }
        }
      }
    };
    visit(target, includeIgnored ? [] : loadIgnoreLists(ignoreRoot, target));
    return { files, dirs, capReached, ...(includeStats ? { stats } : {}) };
  };

  const copyTree = (from, to, recursive) => {
    const info = statSync(from, { throwIfNoEntry: false });
    if (!info) throw missing(from);
    if (info.isDirectory()) {
      if (!recursive) throw new Error('EISDIR: is a directory; pass recursive to copy it');
      mkdirSync(to, { recursive: true });
      for (const name of readdirSync(from)) copyTree(pathApi.join(from, name), pathApi.join(to, name), true);
      return;
    }
    if (special(info)) throw notRegular(from);
    mkdirSync(pathApi.dirname(to), { recursive: true });
    writeFileSync(to, bytesOf(from));
  };

  const fsOp = ({ op, path, content, offset, limit, includeIgnored, includeHidden, includeDirs, includeStats, closed = [], append, base64, recursive, force, from, to, maxBytes }) => {
    if (op === 'rename') {
      const source = resolve(from);
      if (!existsSync(source)) throw missing(source);
      renameSync(source, resolve(to));
      return { path: resolve(to) };
    }
    if (op === 'copy') {
      copyTree(resolve(from), resolve(to), recursive === true);
      return { path: resolve(to) };
    }
    const target = resolve(path);
    if (op === 'read') return readOp(target, { maxBytes: maxBytes ?? SNAPSHOT_BYTES });
    if (op === 'readBase64') {
      const info = statSync(target, { throwIfNoEntry: false });
      if (!info) throw missing(target);
      if (info.isDirectory()) throw new Error(`EISDIR: ${target} is a directory`);
      if (special(info)) throw notRegular(target);
      return { path: target, base64: toBase64(bytesOf(target)) };
    }
    if (op === 'write') {
      mkdirSync(pathApi.dirname(target), { recursive: true });
      const info = statSync(target, { throwIfNoEntry: false });
      const created = !info;
      if (info?.isDirectory()) throw new Error(`EISDIR: ${target} is a directory`);
      if (info && special(info)) throw notRegular(target);
      const incoming = base64 === undefined ? encoder.encode(String(content ?? '')) : fromBase64(base64);
      const previous = created ? new Uint8Array(0) : bytesOf(target);
      const unchanged = !created && append !== true && previous.length === incoming.length && previous.every((byte, at) => byte === incoming[at]);
      if (unchanged) return { path: target, created: false, unchanged: true, bytes: incoming.length, previousBytes: previous.length };
      let next = incoming;
      if (append === true && !created) {
        next = new Uint8Array(previous.length + incoming.length);
        next.set(previous);
        next.set(incoming, previous.length);
      }
      writeFileSync(target, next);
      return { path: target, created, unchanged: false, bytes: next.length, previousBytes: previous.length };
    }
    if (op === 'mkdir') {
      mkdirSync(target, { recursive: recursive === true });
      return { path: target };
    }
    if (op === 'remove') {
      const info = statSync(target, { throwIfNoEntry: false });
      if (!info) {
        if (force === true) return { path: target };
        throw missing(target);
      }
      if (info.isDirectory() && recursive !== true) throw new Error('EISDIR: is a directory; pass recursive to remove it');
      rmSync(target, { recursive: recursive === true, force: true });
      return { path: target };
    }
    if (op === 'list') {
      const info = statSync(target, { throwIfNoEntry: false });
      if (!info) throw missing(target);
      if (!info.isDirectory()) return { path: target, entries: [pathApi.basename(target)], kinds: ['file'], total: 1 };
      const found = readdirSync(target, { withFileTypes: true }).map((entry) => ({ name: entry.name, kind: entry.isDirectory() ? 'directory' : 'file' }));
      found.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      const slice = found.slice(offset ?? 0, limit === undefined ? undefined : (offset ?? 0) + limit);
      return { path: target, entries: slice.map((entry) => (entry.kind === 'directory' ? `${entry.name}/` : entry.name)), kinds: slice.map((entry) => entry.kind), total: found.length };
    }
    if (op === 'walk') {
      const info = statSync(target, { throwIfNoEntry: false });
      if (!info) throw missing(target);
      if (!info.isDirectory()) return { path: target, directory: false, files: [pathApi.basename(target)], dirs: [], base: pathApi.dirname(target), size: info.size, mtimeMs: info.mtimeMs };
      return { path: target, directory: true, base: target, ...walkOp(target, { includeIgnored: includeIgnored === true, includeHidden: includeHidden === true, includeDirs: includeDirs === true, includeStats: includeStats === true, closed: new Set(closed) }) };
    }
    if (op === 'stat') {
      const info = statSync(target, { throwIfNoEntry: false });
      return { path: target, exists: Boolean(info), directory: info ? info.isDirectory() : false, type: info ? kindOf(info) : null, size: info ? info.size : 0, mtimeMs: info ? info.mtimeMs : 0, mode: info ? info.mode ?? 0 : 0 };
    }
    if (op === 'exists') return { path: target, exists: existsSync(target) };
    throw new Error(`unknown file operation: ${op}`);
  };
  return fsOp;
};
