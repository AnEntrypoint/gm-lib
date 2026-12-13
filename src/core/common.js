export const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

export const messageOf = (error) => error?.message ?? String(error);

export const defineTool = (name, description, properties, required, execute, extra = {}) => ({ name, description, inputSchema: object(properties, required), execute, ...extra });
