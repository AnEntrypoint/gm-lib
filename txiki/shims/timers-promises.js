export const setTimeout = (ms, value) => new Promise((done) => globalThis.setTimeout(done, ms, value));

export const setImmediate = (value) => new Promise((done) => globalThis.setTimeout(done, 0, value));

export default { setTimeout, setImmediate };
