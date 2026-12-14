import { jsonSchemaIssues } from './json-schema.js';

export const schemaProblems = (schema, input) => {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return [];
  return jsonSchemaIssues(schema, input, { lenient: true }).map((entry) => ({ field: entry.path || 'arguments', reason: entry.reason }));
};
