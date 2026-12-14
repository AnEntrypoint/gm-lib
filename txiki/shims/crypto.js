import { Buffer } from './buffer.js';

export const randomBytes = (size) => {
  const out = Buffer.alloc(size);
  for (let at = 0; at < size; at += 65536) crypto.getRandomValues(out.subarray(at, Math.min(size, at + 65536)));
  return out;
};

export const randomUUID = () => crypto.randomUUID();

export const randomInt = (min, max) => {
  const [low, high] = max === undefined ? [0, min] : [min, max];
  return low + Math.floor((crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296) * (high - low));
};

export default { randomBytes, randomUUID, randomInt };
