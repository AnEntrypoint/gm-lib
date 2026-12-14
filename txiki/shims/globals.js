import './intl.js';
import { process } from './process.js';
import { Buffer } from './buffer.js';

globalThis.process = process;
globalThis.Buffer = Buffer;
globalThis.global ??= globalThis;
globalThis.setImmediate ??= (callback, ...args) => setTimeout(callback, 0, ...args);
globalThis.clearImmediate ??= (handle) => clearTimeout(handle);
