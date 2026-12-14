const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');
const HEX = '0123456789abcdef';
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const base64Of = (bytes, url) => {
  let out = '';
  for (let at = 0; at < bytes.length; at += 3) {
    const a = bytes[at];
    const b = bytes[at + 1];
    const c = bytes[at + 2];
    out += B64[a >> 2] + B64[((a & 3) << 4) | ((b ?? 0) >> 4)];
    out += b === undefined ? '=' : B64[((b & 15) << 2) | ((c ?? 0) >> 6)];
    out += c === undefined ? '=' : B64[c & 63];
  }
  return url ? out.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : out;
};

const bytesOfBase64 = (text) => {
  const clean = text.replace(/-/g, '+').replace(/_/g, '/').replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let at = 0;
  for (let index = 0; index < clean.length; index += 4) {
    const n = [0, 1, 2, 3].map((offset) => (index + offset < clean.length ? B64.indexOf(clean[index + offset]) : 0));
    const word = (n[0] << 18) | (n[1] << 12) | (n[2] << 6) | n[3];
    if (at < out.length) out[at++] = (word >> 16) & 255;
    if (at < out.length) out[at++] = (word >> 8) & 255;
    if (at < out.length) out[at++] = word & 255;
  }
  return out;
};

const bytesOfHex = (text) => {
  const out = new Uint8Array(text.length >> 1);
  for (let at = 0; at < out.length; at++) {
    const value = Number.parseInt(text.slice(at * 2, at * 2 + 2), 16);
    if (Number.isNaN(value)) return out.subarray(0, at);
    out[at] = value;
  }
  return out;
};

const latin1Of = (bytes) => {
  let out = '';
  for (let at = 0; at < bytes.length; at += 8192) out += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return out;
};

const bytesOfString = (text, encoding = 'utf8') => {
  switch (String(encoding).toLowerCase()) {
    case 'utf8':
    case 'utf-8':
      return encoder.encode(text);
    case 'hex':
      return bytesOfHex(text);
    case 'base64':
    case 'base64url':
      return bytesOfBase64(text);
    case 'latin1':
    case 'binary':
    case 'ascii': {
      const out = new Uint8Array(text.length);
      for (let at = 0; at < text.length; at++) out[at] = text.charCodeAt(at) & 255;
      return out;
    }
    default:
      throw new TypeError(`Unknown encoding: ${encoding}`);
  }
};

export class Buffer extends Uint8Array {
  static from(value, encodingOrOffset, length) {
    if (typeof value === 'string') {
      const bytes = bytesOfString(value, encodingOrOffset);
      return new Buffer(bytes.buffer, bytes.byteOffset, bytes.length);
    }
    if (value instanceof ArrayBuffer || (typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer)) {
      return new Buffer(value, encodingOrOffset ?? 0, length ?? value.byteLength - (encodingOrOffset ?? 0));
    }
    const copy = Uint8Array.from(ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : value);
    return new Buffer(copy.buffer, 0, copy.length);
  }

  static alloc(size, fill) {
    const out = new Buffer(size);
    if (fill !== undefined) out.fill(typeof fill === 'string' ? fill.charCodeAt(0) : fill);
    return out;
  }

  static allocUnsafe(size) {
    return new Buffer(size);
  }

  static isBuffer(value) {
    return value instanceof Buffer;
  }

  static byteLength(value, encoding) {
    return typeof value === 'string' ? bytesOfString(value, encoding).length : value.byteLength;
  }

  static concat(list, total) {
    const size = total ?? list.reduce((sum, part) => sum + part.length, 0);
    const out = new Buffer(size);
    let at = 0;
    for (const part of list) {
      if (at >= size) break;
      const take = part.subarray(0, size - at);
      out.set(take, at);
      at += take.length;
    }
    return out;
  }

  subarray(start, end) {
    const view = super.subarray(start, end);
    return new Buffer(view.buffer, view.byteOffset, view.length);
  }

  slice(start, end) {
    return this.subarray(start, end);
  }

  toString(encoding = 'utf8', start = 0, end = this.length) {
    const view = start === 0 && end === this.length ? this : super.subarray(start, end);
    switch (String(encoding).toLowerCase()) {
      case 'utf8':
      case 'utf-8':
        return decoder.decode(view);
      case 'hex': {
        let out = '';
        for (const byte of view) out += HEX[byte >> 4] + HEX[byte & 15];
        return out;
      }
      case 'base64':
        return base64Of(view, false);
      case 'base64url':
        return base64Of(view, true);
      case 'latin1':
      case 'binary':
      case 'ascii':
        return latin1Of(view);
      default:
        throw new TypeError(`Unknown encoding: ${encoding}`);
    }
  }

  toJSON() {
    return { type: 'Buffer', data: Array.from(this) };
  }

  equals(other) {
    return this.length === other.length && this.every((byte, at) => byte === other[at]);
  }

  write(text, offset = 0, length, encoding = 'utf8') {
    const bytes = bytesOfString(text, encoding);
    const take = Math.min(bytes.length, length ?? this.length - offset, this.length - offset);
    this.set(bytes.subarray(0, take), offset);
    return take;
  }
}
