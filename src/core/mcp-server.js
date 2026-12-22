import { messageOf } from './common.js';

const NONE = { type: 'object', properties: {}, additionalProperties: false };

const reply = (id, result) => ({ jsonrpc: '2.0', id, result });
const fault = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
const blockOf = (block) => (block.type === 'image' ? { type: 'image', data: block.data, mimeType: block.mediaType } : { type: 'text', text: block.text });
const text = (value, isError = false) => ({ content: value?.type === 'gm.tool-content' ? value.blocks.map(blockOf) : [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }], ...(isError ? { isError: true } : {}) });

export const mcpServer = ({ info, tools, protocolVersion = '2024-11-05' }) => {
  const list = Object.entries(tools).map(([name, { description, input = NONE }]) => ({ name, description, inputSchema: input }));
  const dispatch = async (message) => {
    if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return fault(null, -32600, 'invalid request');
    const id = message.id ?? null;
    if (message.method.startsWith('notifications/')) return null;
    if (message.method === 'initialize') return reply(id, { protocolVersion, serverInfo: info, capabilities: { tools: {} } });
    if (message.method === 'ping') return reply(id, {});
    if (message.method === 'tools/list') return reply(id, { tools: list });
    if (message.method === 'tools/call') {
      const name = message.params?.name;
      if (typeof name !== 'string' || !Object.hasOwn(tools, name)) return fault(id, -32602, `unknown tool: ${name}`);
      try {
        return reply(id, text(await tools[name].run(message.params.arguments ?? {})));
      } catch (error) {
        return reply(id, text({ error: messageOf(error), ...error?.detail }, true));
      }
    }
    return fault(id, -32601, `method not found: ${message.method}`);
  };
  const handle = async (body) => {
    if (!Array.isArray(body)) return dispatch(body);
    const replies = (await Promise.all(body.map(dispatch))).filter((one) => one !== null);
    return replies.length ? replies : null;
  };
  return { list, summary: list.map(({ name, description }) => ({ name, description })), dispatch, handle };
};
