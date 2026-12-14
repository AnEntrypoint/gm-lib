import path from 'tjs:path';

const WINDOWS = tjsSync.platform === 'windows';

export const fileURLToPath = (value) => {
  const url = typeof value === 'string' ? new URL(value) : value;
  if (url.protocol !== 'file:') throw new TypeError('The URL must be of scheme file');
  const pathname = decodeURIComponent(url.pathname);
  return WINDOWS ? pathname.replace(/^\/([A-Za-z]:)/, '$1').replace(/\//g, '\\') : pathname;
};

export const pathToFileURL = (file) => {
  const resolved = path.resolve(String(file));
  const slashed = WINDOWS ? `/${resolved.replace(/\\/g, '/')}` : resolved;
  return new URL(`file://${slashed.split('/').map((part) => encodeURIComponent(part).replace(/%3A/g, ':')).join('/')}`);
};

const { URL: NativeURL, URLSearchParams: NativeSearchParams } = globalThis;

export { NativeURL as URL, NativeSearchParams as URLSearchParams };

export default { fileURLToPath, pathToFileURL, URL: NativeURL, URLSearchParams: NativeSearchParams };
