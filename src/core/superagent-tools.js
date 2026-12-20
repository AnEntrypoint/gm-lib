import { defineTool } from './common.js';

export const PEER_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

const READ_ONLY = { idempotent: true, readOnly: true };

export const SUPERAGENT_TOOLS = Object.freeze([
  { name: 'list_projects', description: 'List the registered peers and the project folders beside the workspace.', properties: {}, required: [], extra: READ_ONLY, run: (backend) => backend.list() },
  { name: 'start', description: 'Register a peer: a project folder that its own saved session belongs to.', properties: { name: { type: 'string' }, dir: { type: 'string' } }, required: ['name', 'dir'], extra: { gatedIn: ['ask'] }, run: (backend, { name, dir }) => backend.start(name, dir) },
  { name: 'cycle', description: 'Read the whole dispatch state in one call: peers, gate tickets, spec and queue files, decisions and host memory.', properties: {}, required: [], extra: READ_ONLY, run: (backend) => backend.cycle() },
  { name: 'stop', description: 'Stop the running turn of a peer by its recorded process.', properties: { name: { type: 'string' } }, required: ['name'], extra: { gatedIn: ['ask'] }, run: (backend, { name }) => backend.stop(name) },
  { name: 'status', description: 'Report every peer, or one peer: folder, saved session, busy state and last turn.', properties: { name: { type: 'string' } }, required: [], extra: READ_ONLY, run: (backend, { name }) => backend.status(name) },
  { name: 'instruct', description: 'Send a prompt to a peer, resume its saved session and wait for the turn to end; the reply is the turn text.', properties: { name: { type: 'string' }, prompt: { type: 'string' } }, required: ['name', 'prompt'], extra: { writes: false, gatedIn: ['auto', 'ask'] }, run: (backend, { name, prompt }) => backend.instruct(name, prompt) },
  { name: 'journal', description: 'Read the last entries of a peer journal.', properties: { name: { type: 'string' }, count: { type: 'integer' } }, required: ['name'], extra: READ_ONLY, run: (backend, { name, count }) => backend.journal(name, count ?? 10) },
]);

export const createSuperagentTools = (backend) => SUPERAGENT_TOOLS.map((tool) => defineTool(tool.name, tool.description, tool.properties, tool.required, async (args) => tool.run(backend, args), tool.extra));
