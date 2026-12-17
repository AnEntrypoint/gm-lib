export const matchesFilter = (filter, event) => !filter || Object.entries(filter).every(([field, expected]) => (typeof expected === 'string' ? String(event[field] ?? '').toLowerCase().includes(expected.toLowerCase()) : event[field] === expected));

export const matchesTrigger = ({ type, match }, event) => event.type === type && matchesFilter({ value: String(match ?? '') }, event);

export const sourceDefinition = (name, { about, extra = {}, types, example }) => ({
  name,
  description: `${about} Each event has a type and a value.`,
  fields: {
    type: { type: 'string', description: `one of ${Object.keys(types).join(', ')}` },
    value: { type: [...new Set(Object.values(types).map(([kind]) => kind))].join(' or '), description: Object.entries(types).map(([type, [, meaning]]) => `${type}: ${meaning}`).join('; ') },
    ...Object.fromEntries(Object.entries(extra).map(([field, [kind, meaning]]) => [field, { type: kind, description: meaning }])),
  },
  example: `events_on({ source: "${name}", filter: ${JSON.stringify(example.filter)}, action: { type: "prompt", prompt: ${JSON.stringify(example.prompt)} } })`,
});

export const defineSources = (table, { emit = () => {} } = {}) => {
  const row = (source) => {
    if (!Object.hasOwn(table, source)) throw new TypeError(`unknown host event source "${source}"; known: ${Object.keys(table).join(', ')}`);
    return table[source];
  };
  const sources = {
    names: () => Object.keys(table),
    definitions: (names = sources.names()) => names.map((name) => sourceDefinition(name, row(name))),
    define(name, spec) {
      if (Object.hasOwn(table, name)) throw new TypeError(`host event source "${name}" is already defined`);
      table[name] = spec;
      return sourceDefinition(name, spec);
    },
    check(source, type) {
      const { types } = row(source);
      if (!Object.hasOwn(types, type)) throw new TypeError(`host event source ${source} has no type "${type}"; types: ${Object.keys(types).join(', ')}`);
    },
    fire(source, type, value, extra = {}) {
      sources.check(source, type);
      return emit(source, { type, value, ...extra });
    },
  };
  return sources;
};
