import { THEBIRD_ENVIRONMENT_PROMPT, THEBIRD_RUNTIME } from './prompt.js';

export const pageJournal = (entry) => {
  (globalThis.THEBIRD_GM_JOURNAL ??= []).push(entry);
};

export const pageHostDefaults = () => ({
  workspace: '/workspace',
  home: '/workspace',
  runtime: THEBIRD_RUNTIME,
  environmentPrompt: THEBIRD_ENVIRONMENT_PROMPT,
  journal: pageJournal,
  version: 'gm (in-page engine)',
});

export const pageLock = (key, work) => {
  const locks = globalThis.navigator?.locks;
  return locks ? locks.request(`gm-store:${key}`, work) : work();
};

export const createBrowserHost = ({ client, ask, localState, ...overrides }) => {
  const dispatchers = new Map();
  let serial = 0;
  client.serve({ verb: (id, name, args) => dispatchers.get(id)(name, args) });
  return {
    ...pageHostDefaults(),
    bash: (command, { signal } = {}) => client.tool(command, signal),
    bashCancelsBySignal: true,
    cancelBash: () => client.cancelTool(),
    fsOp: (payload) => client.fsOp(payload),
    withLock: pageLock,
    publish: (payload) => client.publish(payload),
    async runCode(payload, dispatch, signal) {
      const id = ++serial;
      dispatchers.set(id, dispatch);
      try {
        return await client.runCode({ ...payload, id }, signal);
      } finally {
        dispatchers.delete(id);
      }
    },
    ask,
    localState,
    ...overrides,
  };
};

export const createGmHost = createBrowserHost;
