const TYPES = {
  string: (value) => typeof value === 'string',
  number: (value) => typeof value === 'number' && Number.isFinite(value),
  integer: (value) => Number.isInteger(value),
  boolean: (value) => typeof value === 'boolean',
  object: (value) => value !== null && typeof value === 'object' && !Array.isArray(value),
  array: (value) => Array.isArray(value),
};

const typeOk = (spec, value) => {
  const types = [].concat(spec.type);
  return types.some((type) => (TYPES[type] ? TYPES[type](value) : true));
};

export const schemaProblems = (schema, input) => {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return [];
  const problems = [];
  for (const name of schema?.required ?? []) if (input[name] === undefined) problems.push({ field: name, reason: 'is required' });
  for (const [name, spec] of Object.entries(schema?.properties ?? {})) {
    const value = input[name];
    if (value === undefined || value === null || !spec?.type) continue;
    if (!typeOk(spec, value)) problems.push({ field: name, reason: `must be ${[].concat(spec.type).map((type) => (type === 'integer' ? 'an integer' : `a ${type}`)).join(' or ')}` });
  }
  return problems;
};
