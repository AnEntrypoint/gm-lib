import { Buffer } from './buffer.js';

export const connect = ({ path, host, port, signal }) => {
  const opened = (path ? tjs.connect('pipe', path, undefined, { signal }) : tjs.connect('tcp', host, port, { signal })).then((socket) => socket.opened);
  let sent = opened;
  return {
    end(data) {
      sent = opened.then(async ({ writable }) => {
        const writer = writable.getWriter();
        await writer.write(new TextEncoder().encode(data));
        await writer.close();
      });
      sent.catch(() => {});
    },
    async *[Symbol.asyncIterator]() {
      await sent;
      const reader = (await opened).readable.getReader();
      const stop = () => reader.cancel();
      signal?.addEventListener('abort', stop, { once: true });
      try {
        for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) yield Buffer.from(chunk.value);
        signal?.throwIfAborted();
      } finally {
        signal?.removeEventListener('abort', stop);
        await stop();
      }
    },
  };
};

export default { connect };
