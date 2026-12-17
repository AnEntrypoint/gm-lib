import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSourceRegistry, defineSources, matchesFilter, matchesTrigger, sourceInstructions } from '../src/index.js';
import { defineSources as fromBrowserCore } from '../src/browser/core.js';

const table = () => ({
  files: {
    about: 'A file was written or removed.',
    extra: { tab: ['string', 'the tab'] },
    types: { write: ['string', 'the path'], remove: ['string', 'the path'] },
    example: { type: 'write', filter: { type: 'write', value: '/notes/' }, prompt: 'read the note' },
  },
  servers: {
    about: 'A server started.',
    types: { listen: ['number', 'the port'], close: ['number', 'the port'], name: ['string', 'its name'] },
    example: { type: 'listen', filter: { type: 'listen' }, prompt: 'check it' },
  },
});

test('one table gives registry definitions, generated instructions and a type-checked fire', () => {
  const fired = [];
  const sources = defineSources(table(), { emit: (source, event) => fired.push([source, event]) });
  assert.equal(fromBrowserCore, defineSources);
  assert.deepEqual(sources.names(), ['files', 'servers']);
  const [files, servers] = sources.definitions();
  assert.equal(files.description, 'A file was written or removed. Each event has a type and a value.');
  assert.deepEqual(files.fields.type, { type: 'string', description: 'one of write, remove' });
  assert.deepEqual(files.fields.value, { type: 'string', description: 'write: the path; remove: the path' });
  assert.deepEqual(files.fields.tab, { type: 'string', description: 'the tab' });
  assert.equal(servers.fields.value.type, 'number or string');
  assert.equal(files.example, 'events_on({ source: "files", filter: {"type":"write","value":"/notes/"}, action: { type: "prompt", prompt: "read the note" } })');
  assert.deepEqual(sources.definitions(['servers']).map(({ name }) => name), ['servers']);
  const instructions = sourceInstructions(createSourceRegistry(sources.definitions()));
  assert.match(instructions, /- files: A file was written or removed\. Each event has a type and a value\. Fields: type \(string: one of write, remove\); value \(string: write: the path; remove: the path\); tab \(string: the tab\)\./);
  sources.fire('files', 'write', '/notes/a.md', { tab: 'one' });
  sources.fire('servers', 'listen', 8080);
  assert.deepEqual(fired, [['files', { type: 'write', value: '/notes/a.md', tab: 'one' }], ['servers', { type: 'listen', value: 8080 }]]);
});

test('a typo in a source or a type throws, and a source added later is checked and defined like the rest', () => {
  const sources = defineSources(table());
  assert.throws(() => sources.fire('wifi', 'x', 1), /unknown host event source "wifi"; known: files, servers/);
  assert.throws(() => sources.fire('files', 'rename', '/a'), /files has no type "rename"; types: write, remove/);
  assert.throws(() => sources.definitions(['wifi']), /unknown host event source "wifi"/);
  const definition = sources.define('tabs', { about: 'A tab changed.', types: { title: ['string', 'the title'] }, example: { type: 'title', filter: {}, prompt: 'p' } });
  assert.equal(definition.name, 'tabs');
  assert.deepEqual(sources.names(), ['files', 'servers', 'tabs']);
  assert.equal(sources.fire('tabs', 'title', 'x'), undefined);
  assert.throws(() => sources.define('tabs', {}), /host event source "tabs" is already defined/);
});

test('fire returns what emit returns, and a source with only types still type-checks', () => {
  const sources = defineSources({ desktop: { types: { 'window.opened': ['string', 'title'] } } }, { emit: (source, event) => ({ source, ...event }) });
  assert.deepEqual(sources.fire('desktop', 'window.opened', 'WordCraft'), { source: 'desktop', type: 'window.opened', value: 'WordCraft' });
  assert.doesNotThrow(() => sources.check('desktop', 'window.opened'));
  assert.throws(() => sources.check('desktop', 'window.closed'), /has no type "window\.closed"/);
});

test('matchesFilter is the hub matcher and matchesTrigger is its { type, match } form', () => {
  const event = { type: 'write', value: '/notes/a.md', tab: 2 };
  assert.equal(matchesFilter(null, event), true);
  assert.equal(matchesFilter({ type: 'write', value: '/notes/' }, event), true);
  assert.equal(matchesFilter({ value: '/other/' }, event), false);
  assert.equal(matchesFilter({ value: '/NOTES/' }, event), true);
  assert.equal(matchesFilter({ tab: 2 }, event), true);
  assert.equal(matchesFilter({ tab: 3 }, event), false);
  assert.equal(matchesTrigger({ type: 'write', match: 'notes' }, event), true);
  assert.equal(matchesTrigger({ type: 'write' }, event), true);
  assert.equal(matchesTrigger({ type: 'write', match: null }, event), true);
  assert.equal(matchesTrigger({ type: 'writ', match: '' }, event), false);
  assert.equal(matchesTrigger({ type: 'write', match: 'other' }, event), false);
});
