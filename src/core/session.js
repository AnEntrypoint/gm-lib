const uuid = () => {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  const bytes = Array.from({ length: 16 }, () => Math.floor(Math.random() * 256));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

export const newId = () => `session_${uuid()}`;

export const validateSessionId = (id) => {
  const text = String(id ?? '');
  if (text.length === 0 || text.length > 255 || text === '.' || text === '..' || text.toLowerCase() === 'v2' || !/^[A-Za-z0-9._-]+$/.test(text)) throw new Error(`gm: invalid session id "${text}"`);
  return text;
};

const LEGACY_REFUSAL = /^Finish is refused: /;

export const isTurnStart = (message) => message?.role === 'user' && message.refusal !== true && !(typeof message.content === 'string' && LEGACY_REFUSAL.test(message.content));

const jsonOf = (value) => JSON.stringify(value);

export const sessionDirOf = (host = {}) => host.sessionDir ?? `${host.workspace ?? '/workspace'}/.gm/sessions`;

export const createSessionStore = (host, dir = sessionDirOf(host)) => {
  const path = (id) => `${dir}/${validateSessionId(id)}.json`;
  return {
    newId,
    async save({ id, model, messages, title }) {
      await host.fsOp({ op: 'write', path: path(id), content: jsonOf({ version: 1, id, model, title, updatedAt: new Date().toISOString(), messages }) });
    },
    async load(id) {
      if (!(await host.fsOp({ op: 'exists', path: path(id) })).exists) return null;
      const { text } = await host.fsOp({ op: 'read', path: path(id) });
      const record = JSON.parse(text);
      if (!Array.isArray(record.messages)) throw new Error(`gm: session ${id} is damaged`);
      return record;
    },
    async list() {
      const exists = await host.fsOp({ op: 'exists', path: dir });
      if (!exists.exists) return [];
      const { entries } = await host.fsOp({ op: 'list', path: dir });
      const names = entries.filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5));
      const records = [];
      for (const id of names) {
        try {
          const record = await this.load(id);
          const first = record.messages.find((message) => message.role === 'user');
          const text = typeof first?.content === 'string' ? first.content : first?.content?.find((part) => part.type === 'text')?.text ?? '';
          records.push({ id, updatedAt: record.updatedAt, model: record.model, turns: record.messages.filter(isTurnStart).length, title: record.title ?? text.replace(/\s+/g, ' ').slice(0, 60) });
        } catch {}
      }
      return records.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)) || (a.id < b.id ? 1 : -1));
    },
    async latest() {
      return (await this.list())[0] ?? null;
    },
  };
};
