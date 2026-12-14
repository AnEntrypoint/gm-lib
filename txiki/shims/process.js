import { EventEmitter } from './events.js';
import { Buffer } from './buffer.js';
import { arch, platform, release } from './os.js';

const sync = tjsSync;
const encoder = new TextEncoder();
const SIGNAL = /^SIG[A-Z0-9]+$/;

const writeFully = (fd, bytes) => {
  let done = 0;
  while (done < bytes.length) {
    try {
      done += sync.write(fd, bytes, done, bytes.length - done, -1);
    } catch (error) {
      if (error?.code !== 'EAGAIN') throw error;
      sync.sleep(2);
    }
  }
};

class Output extends EventEmitter {
  constructor(fd) {
    super();
    this.fd = fd;
    this.isTTY = sync.isatty(fd);
    this.writable = true;
  }

  get columns() {
    return this.isTTY ? stream(this.fd).width : undefined;
  }

  get rows() {
    return this.isTTY ? stream(this.fd).height : undefined;
  }

  write(chunk, encoding, done) {
    const bytes = typeof chunk === 'string' ? encoder.encode(chunk) : chunk;
    try {
      writeFully(this.fd, bytes);
    } catch (error) {
      if (error?.code !== 'EPIPE') throw error;
    }
    const callback = typeof encoding === 'function' ? encoding : done;
    if (callback) queueMicrotask(callback);
    return true;
  }

  end(chunk) {
    if (chunk !== undefined) this.write(chunk);
  }

  onListener(name) {
    if (name === 'resize' && this.isTTY && this.listenerCount('resize') === 1 && sync.platform !== 'windows') {
      this.resizeHandler = () => this.emit('resize');
      tjs.addSignalListener('SIGWINCH', this.resizeHandler);
    }
  }

  offListener(name) {
    if (name === 'resize' && this.listenerCount('resize') === 0 && this.resizeHandler) {
      tjs.removeSignalListener('SIGWINCH', this.resizeHandler);
      this.resizeHandler = undefined;
    }
  }
}

const stream = (number) => (number === 1 ? tjs.stdout : tjs.stderr);

class Input extends EventEmitter {
  isTTY = sync.isatty(0);
  #flowing = false;
  #started = false;
  #queue = [];
  #raw = false;

  setEncoding() {
    return this;
  }

  setRawMode(on) {
    tjs.stdin.setRawMode(on);
    this.#raw = on;
    return this;
  }

  get isRaw() {
    return this.#raw;
  }

  ref() {
    return this;
  }

  unref() {
    return this;
  }

  resume() {
    this.#flowing = true;
    this.#start();
    this.#flush();
    return this;
  }

  pause() {
    this.#flowing = false;
    return this;
  }

  onListener(name) {
    if (name === 'data') this.resume();
  }

  #flush() {
    while (this.#flowing && this.#queue.length > 0) {
      const item = this.#queue.shift();
      if (item === null) this.emit('end');
      else this.emit('data', item);
    }
  }

  #start() {
    if (this.#started) return;
    this.#started = true;
    const decoder = new TextDecoder();
    (async () => {
      const reader = tjs.stdin.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        if (text !== '') this.#queue.push(text);
        this.#flush();
      }
      this.#queue.push(null);
      this.#flush();
    })().catch((error) => this.emit('error', error));
  }

  async *[Symbol.asyncIterator]() {
    const decoder = new TextDecoder();
    const reader = tjs.stdin.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      const text = decoder.decode(value, { stream: true });
      if (text !== '') yield text;
    }
  }
}

class Process extends EventEmitter {
  #signals = new Map();

  argv = [tjs.exePath, tjs.exePath, ...tjs.args.slice(1)];
  argv0 = 'gm';
  execPath = tjs.exePath;
  env = { ...tjs.env };
  pid = tjs.pid;
  ppid = tjs.ppid;
  platform = platform();
  arch = arch();
  version = `v${tjs.version}`;
  versions = { tjs: tjs.version };
  release = { name: 'txiki', lts: release() };
  title = 'gm';
  exitCode = undefined;
  stdout = new Output(1);
  stderr = new Output(2);
  stdin = new Input();

  cwd() {
    return tjs.cwd;
  }

  chdir(dir) {
    tjs.chdir(dir);
  }

  kill(pid, signal = 'SIGTERM') {
    tjs.kill(pid, signal === 0 ? 0 : signal);
    return true;
  }

  exit(code = this.exitCode ?? 0) {
    this.exitCode = code;
    try {
      this.emit('exit', code);
    } finally {
      tjs.exit(code);
    }
  }

  hrtime = Object.assign((previous) => {
    const now = performance.now();
    const seconds = Math.floor(now / 1000);
    const nanos = Math.floor((now % 1000) * 1e6);
    return previous ? [seconds - previous[0], nanos - previous[1]] : [seconds, nanos];
  }, { bigint: () => BigInt(Math.floor(performance.now() * 1e6)) });

  uptime() {
    return performance.now() / 1000;
  }

  memoryUsage() {
    return { rss: 0, heapTotal: 0, heapUsed: 0, external: 0, arrayBuffers: 0 };
  }

  nextTick(callback, ...args) {
    queueMicrotask(() => callback(...args));
  }

  emitWarning() {}

  onListener(name) {
    if (!SIGNAL.test(name) || this.#signals.has(name)) return;
    const handler = () => this.emit(name, name);
    this.#signals.set(name, handler);
    tjs.addSignalListener(name, handler);
  }

  offListener(name) {
    const handler = this.#signals.get(name);
    if (!handler || this.listenerCount(name) > 0) return;
    this.#signals.delete(name);
    tjs.removeSignalListener(name, handler);
  }
}

export const process = new Process();

export { Buffer };

export default process;
