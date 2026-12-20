import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGmHostTools } from '../src/core/tools.js';
import { createGmEngine, defineTool } from '../src/index.js';
import { scriptedProvider, toolMessages } from '../src/testing/fake-provider.js';
import {
  JsonSchemaError,
  assertObjectJsonSchema,
  assertSupportedJsonSchema,
  jsonSchemaIssues,
  jsonSchemaToPy,
  jsonSchemaToTs,
  renderToolsSdk,
  renderToolsSdkPy,
  schemaProblems,
  validateJsonSchemaValue,
} from 'gm-lib/schema';

const shape = {
  type: 'object',
  properties: {
    path: { type: 'string' },
    mode: { type: 'string', enum: ['overwrite', 'append'] },
    kind: { type: 'string', const: 'file' },
    count: { type: 'integer' },
    tags: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false } },
    value: { oneOf: [{ type: 'string' }, { type: 'integer' }] },
  },
  required: ['path'],
  additionalProperties: false,
};

test('a valid value yields no violations', () => {
  const value = { path: 'a', mode: 'append', kind: 'file', count: 3, tags: [{ name: 'x' }], value: 4 };
  assert.deepEqual(validateJsonSchemaValue(shape, value), []);
});

test('violations name the path of the property that broke', () => {
  assert.deepEqual(validateJsonSchemaValue(shape, {}), ['missing required property "value.path"']);
  assert.deepEqual(validateJsonSchemaValue(shape, { path: 5 }, 'args'), ['"args.path" must be a string']);
  assert.deepEqual(validateJsonSchemaValue(shape, { path: 'a', tags: [{ name: 'x' }, { name: 3 }] }, 'a'), ['"a.tags[1].name" must be a string']);
  assert.deepEqual(validateJsonSchemaValue(shape, { path: 'a', count: 1.5 }, 'a'), ['"a.count" must be an integer']);
});

test('enum, const, oneOf and additionalProperties false are enforced', () => {
  assert.deepEqual(validateJsonSchemaValue(shape, { path: 'a', mode: 'other' }, 'a'), ['"a.mode" must be one of ["overwrite","append"]']);
  assert.deepEqual(validateJsonSchemaValue(shape, { path: 'a', kind: 'dir' }, 'a'), ['"a.kind" must be "file"']);
  assert.deepEqual(validateJsonSchemaValue(shape, { path: 'a', value: true }, 'a'), ['"a.value" must match exactly one oneOf branch (matched 0)']);
  assert.deepEqual(validateJsonSchemaValue(shape, { path: 'a', extra: 1 }, 'a'), ['"a.extra" is not a declared property (additionalProperties: false)']);
  assert.deepEqual(validateJsonSchemaValue({ oneOf: [{ type: 'number' }, { type: 'integer' }] }, 2), ['"value" must match exactly one oneOf branch (matched 2)']);
});

test('a root violation is reported against "arguments" when no path is given', () => {
  assert.deepEqual(validateJsonSchemaValue({ type: 'object' }, 'x', ''), ['"arguments" must be an object']);
});

test('a value that is not lossless JSON is refused', () => {
  assert.deepEqual(validateJsonSchemaValue({ type: 'object' }, { a: undefined, b: new Date() }, 'x'), ['"x" must be a lossless JSON object']);
  assert.deepEqual(validateJsonSchemaValue({ type: 'number' }, Number.NaN, 'n'), ['"n" must be a finite JSON number']);
  assert.deepEqual(validateJsonSchemaValue({ type: 'array' }, [1, , 3], 'a'), ['"a" must be a dense lossless JSON array']);
  const loop = {};
  loop.self = loop;
  assert.deepEqual(validateJsonSchemaValue({}, loop, 'l'), ['"l" must be a lossless JSON value']);
});

test('assertSupportedJsonSchema accepts the subset and names each violation outside it', () => {
  assert.doesNotThrow(() => assertSupportedJsonSchema(shape));
  const rejected = (schema) => {
    try {
      assertSupportedJsonSchema(schema);
    } catch (error) {
      assert.ok(error instanceof JsonSchemaError);
      assert.ok(error instanceof Error);
      assert.equal(error.code, 'UNSUPPORTED_SCHEMA');
      return error.violations;
    }
    return assert.fail('schema was accepted');
  };
  assert.deepEqual(rejected({ type: ['string', 'null'] }), ['schema.type must be a single type string (type arrays are not supported)']);
  assert.match(rejected({ type: 'array', minItems: 1, items: { type: 'string' } })[0], /^schema\.minItems is not a supported keyword/);
  assert.deepEqual(rejected({ type: 'object', properties: { a: { type: 'string' } }, required: ['b'] }), ['schema.required names "b" which is not in properties']);
  assert.deepEqual(rejected({ type: 'object', properties: { a: { type: 'wat' } } }), ['schema.properties.a.type must be one of object/array/string/number/integer/boolean/null']);
  assert.deepEqual(rejected({ type: 'string', oneOf: [{ type: 'string' }, { type: 'null' }] }), ['schema cannot declare both type and oneOf']);
  assert.deepEqual(rejected({ type: 'string', enum: ['a'], const: 'b' }), ['schema.const must be one of schema.enum when both are declared']);
  assert.deepEqual(rejected({ type: 'string', enum: [1] }), ['schema.enum must be a non-empty array of string values']);
  const circular = { type: 'object', properties: {} };
  circular.properties.me = circular;
  assert.deepEqual(rejected(circular), ['schema.properties.me is circular']);
  assert.throws(() => assertObjectJsonSchema({ type: 'string' }), /structured output is object-rooted/);
});

test('schemaProblems keeps the field-naming text the engine and quarantine read', () => {
  assert.deepEqual(schemaProblems(shape, { path: 5, count: 'many' }), [
    { field: 'path', reason: 'must be a string' },
    { field: 'count', reason: 'must be an integer' },
  ]);
  assert.deepEqual(schemaProblems(shape, {}), [{ field: 'path', reason: 'is required' }]);
  assert.deepEqual(schemaProblems(shape, 'text'), []);
  assert.deepEqual(schemaProblems(shape, [1]), []);
});

test('schemaProblems checks nested values, enums, consts and oneOf, and names the nested path', () => {
  assert.deepEqual(schemaProblems(shape, { path: 'a', tags: [{ name: 3 }] }), [{ field: 'tags[0].name', reason: 'must be a string' }]);
  assert.deepEqual(schemaProblems(shape, { path: 'a', tags: [{}] }), [{ field: 'tags[0].name', reason: 'is required' }]);
  assert.deepEqual(schemaProblems(shape, { path: 'a', mode: 'x' }), [{ field: 'mode', reason: 'must be one of ["overwrite","append"]' }]);
  assert.deepEqual(schemaProblems(shape, { path: 'a', kind: 'dir' }), [{ field: 'kind', reason: 'must be "file"' }]);
  assert.deepEqual(schemaProblems(shape, { path: 'a', value: false }), [{ field: 'value', reason: 'must match exactly one oneOf branch (matched 0)' }]);
});

test('schemaProblems stays tolerant where a model call is: null optionals, type arrays, unknown types, extra keys, foreign keywords', () => {
  assert.deepEqual(schemaProblems(shape, { path: 'a', count: null }), []);
  assert.deepEqual(schemaProblems(shape, { path: 'a', extra: 1 }), []);
  const loose = { type: 'object', properties: { a: { type: ['string', 'number'] }, b: { type: 'string or number' }, c: { type: 'string', minLength: 2 }, d: {} }, required: [] };
  assert.deepEqual(schemaProblems(loose, { a: 1, b: {}, c: 'x', d: { anything: new Date() } }), []);
  assert.deepEqual(schemaProblems(loose, { a: true }), [{ field: 'a', reason: 'must be a string or a number' }]);
  assert.deepEqual(schemaProblems({ properties: { a: { type: 'string' } }, required: ['a'] }, {}), [{ field: 'a', reason: 'is required' }]);
  assert.deepEqual(schemaProblems(undefined, { a: 1 }), []);
  assert.deepEqual(schemaProblems(shape, { path: 'a', count: -0 }), []);
});

test('jsonSchemaIssues returns structured entries with kind and path', () => {
  assert.deepEqual(jsonSchemaIssues(shape, { count: 'x' }, { path: 'p' }), [
    { path: 'p.path', reason: 'is required', kind: 'required' },
    { path: 'p.count', reason: 'must be an integer', kind: 'value' },
  ]);
});

test('the engine refuses a nested violation before the tool runs and names the nested field', async () => {
  const ran = { count: 0 };
  const tool = defineTool('tag', 'tag things', { tags: shape.properties.tags, mode: shape.properties.mode }, ['tags'], async () => {
    ran.count += 1;
    return 'done';
  });
  const provider = scriptedProvider([{ tools: [{ name: 'tag', args: { tags: [{ name: 1 }], mode: 'x' } }] }, { text: 'ok' }]);
  const engine = createGmEngine({ model: 'fake/model', provider: { name: 'fake', baseUrl: 'https://fake.invalid/v1' }, apiKey: 'k', tools: [tool], fetch: provider.fetch });
  const turn = engine.prompt('go');
  for await (const event of turn) void event;
  assert.equal(ran.count, 0);
  assert.match(toolMessages(provider.requests[1].body)[0].content, /field "tags\[0\]\.name" must be a string; field "mode" must be one of \["overwrite","append"\]/);
});

const corpus = () => createGmHostTools({}).map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.inputSchema, output: { type: 'string' } }));

test('gm tool schemas render as TypeScript declarations', () => {
  const sdk = renderToolsSdk(corpus());
  assert.match(sdk, /^## Writing code for run_code/);
  assert.match(sdk, /interface ToolArgsMap \{/);
  assert.match(sdk, /  write_file: \{\n    \/\*\* Relative to the workspace, or absolute\. \*\/\n    path: string;\n    \/\*\* The complete content of the file[^\n]*\n    content: string;\n    \/\*\* overwrite[^\n]*\n    mode\?: "overwrite" \| "append";\n  \};/);
  assert.match(sdk, /  Bash: string;\n  edit_file: string;/);
  assert.match(sdk, /declare const tools: \{\n  \[K in ToolName\]: \(args: ToolArgsMap\[K\]\) => Promise<ToolOutputMap\[K\]>;\n\}/);
  assert.ok(sdk.indexOf('  AskUserQuestion: unknown;') > 0, 'a schema outside the subset renders as unknown');
  assert.equal(renderToolsSdk(corpus()), renderToolsSdk(corpus().reverse()), 'output is sorted by tool name');
});

test('renderToolsSdk takes the instruction text as an option', () => {
  assert.match(renderToolsSdk([], { instructions: 'HEAD' }), /^HEAD\n\n```ts\ntype JsonValue/);
  assert.match(renderToolsSdkPy([], { instructions: 'HEAD' }), /^HEAD\n\n```python\n/);
});

test('jsonSchemaToTs renders scalars, unions, arrays and open or closed objects', () => {
  assert.equal(jsonSchemaToTs({ type: 'integer' }), 'number');
  assert.equal(jsonSchemaToTs({ type: 'string', enum: ['a', 'b'] }), '"a" | "b"');
  assert.equal(jsonSchemaToTs({ type: 'array', items: { oneOf: [{ type: 'string' }, { type: 'null' }] } }), '(string | null)[]');
  assert.equal(jsonSchemaToTs({ type: 'object', additionalProperties: false }), 'Record<string, never>');
  assert.equal(jsonSchemaToTs({ type: 'object' }), 'Record<string, JsonValue>');
  assert.equal(jsonSchemaToTs({ type: 'object', properties: { 'a-b': { type: 'string' } } }), '{\n  "a-b"?: string;\n} & Record<string, JsonValue>');
  assert.equal(jsonSchemaToTs({ type: ['string'] }), 'unknown');
});

test('gm tool schemas render as Python stubs', () => {
  const sdk = renderToolsSdkPy(corpus());
  assert.match(sdk, /^## Writing code for run_code/);
  assert.match(sdk, /```python\nfrom typing import Any, Literal, NotRequired, Protocol, TypedDict\n\nclass ToolCallError\(Exception\):\n    toolName: str\n/);
  assert.match(sdk, /class EditFileArgs\(TypedDict\):\n    # Relative to the workspace, or absolute\.\n    path: str\n    # The exact text to replace\.\n    old_string: str\n    # The replacement text\.\n    new_string: str\n/);
  assert.match(sdk, /    mode: NotRequired\[Literal\["matches", "count"\]\]/);
  assert.match(sdk, /async def write_file\(self, args: WriteFileArgs\) -> str:/);
  assert.match(sdk, /async def AskUserQuestion\(self, args: Any\) -> str:/);
  assert.match(sdk, /\ntools: Tools\n```$/);
});

test('jsonSchemaToPy renders scalars, literals, lists and TypedDicts', () => {
  assert.equal(jsonSchemaToPy({ type: 'integer' }), 'int');
  assert.equal(jsonSchemaToPy({ type: 'string', enum: ['a', 'b'] }), 'Literal["a", "b"]');
  assert.equal(jsonSchemaToPy({ type: 'array', items: { type: 'number' } }), 'list[float]');
  assert.equal(jsonSchemaToPy({ oneOf: [{ type: 'string' }, { type: 'null' }] }), 'str | None');
  assert.equal(jsonSchemaToPy({ type: 'object', properties: { a: { type: 'string' } } }), 'dict[str, Any]');
  assert.equal(jsonSchemaToPy({ type: 'string', minLength: 1 }), 'Any');
});
