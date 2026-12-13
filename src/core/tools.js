import { createFileTools } from './file-tools.js';
import { createAskTool, createBashTool } from './shell-tools.js';
import { createRunCodeTool } from './run-code.js';

export const createGmHostTools = (host = {}, extraTools = [], { run } = {}) => {
  const tools = [...createFileTools(host), createBashTool(host), createAskTool(host), ...extraTools];
  tools.push(createRunCodeTool(host, () => tools, { run }));
  return tools;
};

export { applyEdit } from './file-tools.js';

export const GM_TOOL_NAMES = createGmHostTools().map((tool) => tool.name);
