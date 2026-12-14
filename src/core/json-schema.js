export class JsonSchemaError extends Error {
  constructor(violations) {
    super(`unsupported JSON schema: ${violations.join('; ')}`);
    this.name = 'JsonSchemaError';
    this.code = 'UNSUPPORTED_SCHEMA';
    this.violations = violations;
  }
}

const assertNever = (value, context) => {
  let rendered;
  try {
    rendered = JSON.stringify(value) ?? String(value);
  } catch {
    rendered = String(value);
  }
  throw new Error(`unreachable variant${context ? ` in ${context}` : ''}: ${rendered}`);
};

const hasIntrinsicConstructor = (prototype, name) => {
  const constructor = Object.getOwnPropertyDescriptor(prototype, 'constructor')?.value;
  if (typeof constructor !== 'function') return false;
  try {
    return constructor.name === name
      && constructor.prototype === prototype
      && new RegExp('^function ' + name + '\\(\\) \\{\\s*\\[native code\\]\\s*\\}$').test(Function.prototype.toString.call(constructor));
  } catch {
    return false;
  }
};

const isIntrinsicObjectPrototype = (value) => Object.getPrototypeOf(value) === null && hasIntrinsicConstructor(value, 'Object');

const hasPlainArrayPrototype = (value) => {
  const prototype = Object.getPrototypeOf(value);
  if (!Array.isArray(prototype) || !hasIntrinsicConstructor(prototype, 'Array')) return false;
  const objectPrototype = Object.getPrototypeOf(prototype);
  return typeof objectPrototype === 'object' && objectPrototype !== null && isIntrinsicObjectPrototype(objectPrototype);
};

const isPlainRecord = (value) => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || (typeof prototype === 'object' && isIntrinsicObjectPrototype(prototype));
};

const isJsonValue = (root) => {
  const ancestors = new Set();
  const tasks = [{ kind: 'visit', value: root }];
  for (let task = tasks.pop(); task !== undefined; task = tasks.pop()) {
    if (task.kind === 'leave') {
      ancestors.delete(task.source);
      continue;
    }
    const current = task.value;
    if (current === null || typeof current === 'boolean' || typeof current === 'string') continue;
    if (typeof current === 'number') {
      if (!Number.isFinite(current) || Object.is(current, -0)) return false;
      continue;
    }
    if (typeof current !== 'object' || ancestors.has(current)) return false;
    if (Array.isArray(current)) {
      if (!hasPlainArrayPrototype(current) || Reflect.ownKeys(current).length !== current.length + 1) return false;
      ancestors.add(current);
      tasks.push({ kind: 'leave', source: current });
      for (let index = current.length - 1; index >= 0; index--) {
        if (!Object.hasOwn(current, index)) return false;
        tasks.push({ kind: 'visit', value: current[index] });
      }
      continue;
    }
    if (!isPlainRecord(current)) return false;
    const keys = Reflect.ownKeys(current);
    if (keys.some((key) => typeof key !== 'string' || !Object.prototype.propertyIsEnumerable.call(current, key))) return false;
    ancestors.add(current);
    tasks.push({ kind: 'leave', source: current });
    for (let index = keys.length - 1; index >= 0; index--) tasks.push({ kind: 'visit', value: current[keys[index]] });
  }
  return true;
};

const CONSTRAINT_KEYWORDS = new Set([
  'type',
  'oneOf',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'enum',
  'const',
]);
const ANNOTATION_KEYWORDS = new Set(['description', 'title', 'default', 'examples']);
const SCHEMA_TYPES = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'];

function hasOnlyEnumerableStringKeys(value) {
  try {
    return Reflect.ownKeys(value)
      .every(key => typeof key === 'string' && Object.prototype.propertyIsEnumerable.call(value, key));
  } catch {
    return false;
  }
}

export function isJsonSchemaRecord(value) {
  return isPlainRecord(value) && hasOnlyEnumerableStringKeys(value);
}

export function isPlainJsonArray(value) {
  if (!Array.isArray(value)) return false;
  try {
    if (!hasPlainArrayPrototype(value) || Reflect.ownKeys(value).length !== value.length + 1) return false;
    for (let index = 0; index < value.length; index++) {
      if (!Object.hasOwn(value, index)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function isJsonNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && !Object.is(value, -0);
}

function scalarMatches(type, value) {
  switch (type) {
    case 'string': return typeof value === 'string';
    case 'number': return isJsonNumber(value);
    case 'integer': return isJsonNumber(value) && Number.isInteger(value);
    case 'boolean': return typeof value === 'boolean';
    case 'null': return value === null;
    default: return assertNever(type, 'JsonSchemaType');
  }
}

const ONE_OF_SIBLING_KEYWORDS = ['properties', 'required', 'additionalProperties', 'items', 'enum', 'const'];

function checkObjectSchemaTail(node, path, properties, violations) {
  const hasRequired = Object.hasOwn(node, 'required');
  const required = hasRequired ? node.required : undefined;
  if (hasRequired) {
    if (!isPlainJsonArray(required) || required.some(entry => typeof entry !== 'string')) {
      violations.push(`${path}.required must be an array of strings`);
    } else {
      const declared = isJsonSchemaRecord(properties) ? properties : {};
      for (const key of required) {
        if (!Object.hasOwn(declared, key)) violations.push(`${path}.required names "${key}" which is not in properties`);
      }
    }
  }
  if (Object.hasOwn(node, 'additionalProperties') && typeof node.additionalProperties !== 'boolean') {
    violations.push(`${path}.additionalProperties must be a boolean`);
  }
}

function checkSchemaNode(root, rootPath, violations, seen) {
  const tasks = [{ kind: 'enter', node: root, path: rootPath }];
  for (let task = tasks.pop(); task !== undefined; task = tasks.pop()) {
    if (task.kind === 'leave') {
      seen.delete(task.node);
      continue;
    }
    if (task.kind === 'one-of-tail') {
      for (const key of ONE_OF_SIBLING_KEYWORDS) {
        if (Object.hasOwn(task.node, key)) violations.push(`${task.path}.${key} is not supported beside oneOf`);
      }
      continue;
    }
    if (task.kind === 'object-tail') {
      checkObjectSchemaTail(task.node, task.path, task.properties, violations);
      continue;
    }

    const { node, path } = task;
    if (!isJsonSchemaRecord(node)) {
      violations.push(`${path} must be a schema object`);
      continue;
    }
    if (seen.has(node)) {
      violations.push(`${path} is circular`);
      continue;
    }
    seen.add(node);
    tasks.push({ kind: 'leave', node });

    for (const key of Object.keys(node)) {
      if (CONSTRAINT_KEYWORDS.has(key)) continue;
      if (ANNOTATION_KEYWORDS.has(key)) {
        try {
          if (!isJsonValue(node[key])) violations.push(`${path}.${key} annotation must be lossless JSON data`);
        } catch {
          violations.push(`${path}.${key} annotation must be lossless JSON data`);
        }
        continue;
      }
      violations.push(`${path}.${key} is not a supported keyword (subset: type/oneOf/properties/required/additionalProperties/items/enum/const + annotations)`);
    }
    if (Object.hasOwn(node, 'description') && typeof node.description !== 'string') {
      violations.push(`${path}.description must be a string`);
    }
    if (Object.hasOwn(node, 'title') && typeof node.title !== 'string') {
      violations.push(`${path}.title must be a string`);
    }

    const hasType = Object.hasOwn(node, 'type');
    const hasOneOf = Object.hasOwn(node, 'oneOf');
    if (hasType && hasOneOf) {
      violations.push(`${path} cannot declare both type and oneOf`);
      continue;
    }
    if (!hasType && !hasOneOf) {
      for (const key of ONE_OF_SIBLING_KEYWORDS) {
        if (Object.hasOwn(node, key)) violations.push(`${path}.${key} requires type or oneOf`);
      }
      continue;
    }

    if (hasOneOf) {
      const oneOf = node.oneOf;
      tasks.push({ kind: 'one-of-tail', node, path });
      if (!isPlainJsonArray(oneOf) || oneOf.length < 2) {
        violations.push(`${path}.oneOf must be an array of at least two schemas`);
      } else {
        for (let index = oneOf.length - 1; index >= 0; index--) {
          tasks.push({ kind: 'enter', node: oneOf[index], path: `${path}.oneOf[${index}]` });
        }
      }
      continue;
    }

    const type = node.type;
    if (typeof type !== 'string' || !SCHEMA_TYPES.includes(type)) {
      violations.push(Array.isArray(type)
        ? `${path}.type must be a single type string (type arrays are not supported)`
        : `${path}.type must be one of ${SCHEMA_TYPES.join('/')}`);
      continue;
    }
    const schemaType = type;
    const allowedFor = {
      properties: ['object'],
      required: ['object'],
      additionalProperties: ['object'],
      items: ['array'],
      enum: ['string', 'number', 'integer', 'boolean', 'null'],
      const: ['string', 'number', 'integer', 'boolean', 'null'],
    };
    for (const [key, types] of Object.entries(allowedFor)) {
      if (Object.hasOwn(node, key) && !types.includes(schemaType)) {
        violations.push(`${path}.${key} is not supported on type "${schemaType}"`);
      }
    }

    switch (schemaType) {
      case 'object': {
        const properties = Object.hasOwn(node, 'properties') ? node.properties : undefined;
        tasks.push({ kind: 'object-tail', node, path, properties });
        if (Object.hasOwn(node, 'properties')) {
          if (!isJsonSchemaRecord(properties)) {
            violations.push(`${path}.properties must be an object of schemas`);
          } else {
            const entries = Object.entries(properties);
            for (let index = entries.length - 1; index >= 0; index--) {
              const entry = entries[index];
              if (entry === undefined) continue;
              tasks.push({ kind: 'enter', node: entry[1], path: `${path}.properties.${entry[0]}` });
            }
          }
        }
        break;
      }
      case 'array': {
        if (Object.hasOwn(node, 'items')) tasks.push({ kind: 'enter', node: node.items, path: `${path}.items` });
        break;
      }
      case 'string':
      case 'number':
      case 'integer':
      case 'boolean':
      case 'null': {
        const hasEnum = Object.hasOwn(node, 'enum');
        const allowed = hasEnum ? node.enum : undefined;
        const enumValid = isPlainJsonArray(allowed)
          && allowed.length > 0
          && allowed.every(entry => scalarMatches(schemaType, entry));
        if (hasEnum && !enumValid) {
          violations.push(`${path}.enum must be a non-empty array of ${schemaType} values`);
        }
        const hasConst = Object.hasOwn(node, 'const');
        const declaredConst = hasConst ? node.const : undefined;
        const constValid = scalarMatches(schemaType, declaredConst);
        if (hasConst) {
          if (!constValid) {
            violations.push(`${path}.const must be a ${schemaType} value`);
          } else if (enumValid && !allowed.includes(declaredConst)) {
            violations.push(`${path}.const must be one of ${path}.enum when both are declared`);
          }
        }
        break;
      }
      default: assertNever(schemaType, 'JsonSchemaType');
    }
  }
}

export function assertSupportedJsonSchema(schema) {
  const violations = [];
  checkSchemaNode(schema, 'schema', violations, new Set());
  if (violations.length > 0) throw new JsonSchemaError(violations);
}

export function assertObjectJsonSchema(schema) {
  const violations = [];
  checkSchemaNode(schema, 'schema', violations, new Set());
  if (violations.length === 0
    && (!isJsonSchemaRecord(schema) || !Object.hasOwn(schema, 'type') || schema.type !== 'object')) {
    violations.push('schema.type must be "object" (structured output is object-rooted)');
  }
  if (violations.length > 0) throw new JsonSchemaError(violations);
}

function safelyIsJsonValue(value) {
  try {
    return isJsonValue(value);
  } catch {
    return false;
  }
}

function diagnosticPath(path) {
  return path === '' ? 'arguments' : path;
}

function propertyPath(path, key) {
  return path === '' ? key : `${path}.${key}`;
}

function issue(path, reason, kind = 'value') {
  return { path, reason, kind };
}

function issueMessage(entry) {
  return entry.kind === 'required'
    ? `missing required property "${diagnosticPath(entry.path)}"`
    : `"${diagnosticPath(entry.path)}" ${entry.reason}`;
}

function appendViolations(target, source) {
  for (const violation of source) target.push(violation);
}

function valueFrame(node, value, path) {
  return {
    node,
    value,
    path,
    catches: false,
    phase: 'start',
    children: [],
    childIndex: 0,
    violations: [],
    tailViolations: [],
    matches: 0,
  };
}

function numberReason(value, lenient) {
  if (typeof value !== 'number') return 'must be a number';
  if (lenient ? !Number.isFinite(value) : !isJsonNumber(value)) return 'must be a finite JSON number';
  return undefined;
}

function typeName(type) {
  return type === 'integer' ? 'an integer' : type === 'object' ? 'an object' : `a ${type}`;
}

function lenientTypeMatches(type, value) {
  switch (type) {
    case 'string': return typeof value === 'string';
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'integer': return Number.isInteger(value);
    case 'boolean': return typeof value === 'boolean';
    case 'null': return value === null;
    case 'object': return typeof value === 'object' && value !== null && !Array.isArray(value);
    case 'array': return Array.isArray(value);
    default: return true;
  }
}

function checkScalarValue(node, value, path) {
  const allowed = Object.hasOwn(node, 'enum') ? node.enum : undefined;
  if (allowed !== undefined && !allowed.includes(value)) {
    return [issue(path, `must be one of ${JSON.stringify(allowed)}`)];
  }
  if (Object.hasOwn(node, 'const') && value !== node.const) {
    return [issue(path, `must be ${JSON.stringify(node.const)}`)];
  }
  return [];
}

function lenientNodeType(node) {
  if (Object.hasOwn(node, 'type')) return node.type;
  if (Object.hasOwn(node, 'properties') || Object.hasOwn(node, 'required')) return 'object';
  return undefined;
}

function checkValue(schema, value, path, lenient) {
  const lossless = (target, reason) => (lenient || safelyIsJsonValue(target) ? [] : [issue(path, reason)]);
  const frames = [valueFrame(schema, value, path)];
  let rootResult;

  const receive = (result) => {
    const parent = frames.at(-1);
    if (parent === undefined) {
      rootResult = result;
      return;
    }
    if (parent.kind === 'oneOf') {
      if (result.length === 0) parent.matches++;
    } else {
      appendViolations(parent.violations, result);
    }
  };
  const finish = (result) => {
    frames.pop();
    receive(result);
  };

  while (frames.length > 0) {
    const frame = frames.at(-1);
    if (frame === undefined) break;
    try {
      if (frame.phase === 'children') {
        if (frame.childIndex < frame.children.length) {
          const child = frame.children[frame.childIndex];
          if (child === undefined) throw new Error('missing schema-value child frame');
          frame.childIndex++;
          frames.push(valueFrame(child.node, child.value, child.path));
          continue;
        }
        if (frame.kind === 'oneOf') {
          finish(frame.matches === 1 ? [] : [issue(frame.path, `must match exactly one oneOf branch (matched ${frame.matches})`)]);
          continue;
        }
        appendViolations(frame.violations, frame.tailViolations);
        if (frame.violations.length > 0) {
          finish(frame.violations);
        } else if (frame.kind === 'object') {
          finish(lenient || safelyIsJsonValue(frame.value) ? [] : [issue(frame.path, 'must be a lossless JSON object')]);
        } else {
          finish(lenient || safelyIsJsonValue(frame.value) ? [] : [issue(frame.path, 'must be a dense lossless JSON array')]);
        }
        continue;
      }

      if (lenient && (frame.node === null || typeof frame.node !== 'object' || Array.isArray(frame.node))) {
        finish([]);
        continue;
      }
      const nodeType = lenient ? lenientNodeType(frame.node) : Object.hasOwn(frame.node, 'type') ? frame.node.type : undefined;
      frame.catches = !(nodeType !== undefined && !SCHEMA_TYPES.includes(nodeType));
      const oneOf = Object.hasOwn(frame.node, 'oneOf') ? frame.node.oneOf : undefined;
      if (oneOf !== undefined) {
        frame.kind = 'oneOf';
        frame.children = Array.from(oneOf, branch => ({ node: branch, value: frame.value, path: frame.path }));
        frame.childIndex = 0;
        frame.matches = 0;
        frame.phase = 'children';
        continue;
      }
      if (nodeType === undefined) {
        finish(lossless(frame.value, 'must be a lossless JSON value'));
        continue;
      }
      if (lenient && Array.isArray(nodeType)) {
        finish(nodeType.some((type) => lenientTypeMatches(type, frame.value)) ? [] : [issue(frame.path, `must be ${nodeType.map(typeName).join(' or ')}`)]);
        continue;
      }
      if (lenient && !SCHEMA_TYPES.includes(nodeType)) {
        finish([]);
        continue;
      }

      switch (nodeType) {
        case 'object': {
          if (lenient ? !lenientTypeMatches('object', frame.value) : !isPlainRecord(frame.value)) {
            finish([issue(frame.path, 'must be an object')]);
            break;
          }
          const properties = Object.hasOwn(frame.node, 'properties') ? frame.node.properties ?? {} : {};
          const violations = [];
          const required = Object.hasOwn(frame.node, 'required') ? frame.node.required ?? [] : [];
          for (const key of required) {
            if (!Object.hasOwn(frame.value, key) || frame.value[key] === undefined) {
              violations.push(issue(propertyPath(frame.path, key), 'is required', 'required'));
            }
          }
          const children = [];
          for (const [key, child] of Object.entries(properties)) {
            if (!Object.hasOwn(frame.value, key) || frame.value[key] === undefined) continue;
            if (lenient && frame.value[key] === null) continue;
            children.push({ node: child, value: frame.value[key], path: propertyPath(frame.path, key) });
          }
          const tailViolations = [];
          if (!lenient && Object.hasOwn(frame.node, 'additionalProperties') && frame.node.additionalProperties === false) {
            for (const key of Object.keys(frame.value)) {
              if (!Object.hasOwn(properties, key)) {
                tailViolations.push(issue(propertyPath(frame.path, key), 'is not a declared property (additionalProperties: false)'));
              }
            }
          }
          frame.kind = 'object';
          frame.children = children;
          frame.childIndex = 0;
          frame.violations = violations;
          frame.tailViolations = tailViolations;
          frame.phase = 'children';
          break;
        }
        case 'array': {
          if (!Array.isArray(frame.value)) {
            finish([issue(frame.path, 'must be an array')]);
            break;
          }
          const items = Object.hasOwn(frame.node, 'items') ? frame.node.items : undefined;
          const children = items === undefined
            ? []
            : frame.value.flatMap((entry, index) => [{ node: items, value: entry, path: `${frame.path}[${index}]` }]);
          frame.kind = 'array';
          frame.children = children;
          frame.childIndex = 0;
          frame.violations = [];
          frame.phase = 'children';
          break;
        }
        case 'string':
          finish(typeof frame.value === 'string'
            ? checkScalarValue(frame.node, frame.value, frame.path)
            : [issue(frame.path, 'must be a string')]);
          break;
        case 'number': {
          const reason = numberReason(frame.value, lenient);
          finish(reason === undefined ? checkScalarValue(frame.node, frame.value, frame.path) : [issue(frame.path, reason)]);
          break;
        }
        case 'integer':
          finish((lenient ? !Number.isInteger(frame.value) : !isJsonNumber(frame.value) || !Number.isInteger(frame.value))
            ? [issue(frame.path, 'must be an integer')]
            : checkScalarValue(frame.node, frame.value, frame.path));
          break;
        case 'boolean':
          finish(typeof frame.value === 'boolean'
            ? checkScalarValue(frame.node, frame.value, frame.path)
            : [issue(frame.path, 'must be a boolean')]);
          break;
        case 'null':
          finish(frame.value === null
            ? checkScalarValue(frame.node, frame.value, frame.path)
            : [issue(frame.path, 'must be null')]);
          break;
        default:
          finish(assertNever(nodeType, 'JsonSchemaType'));
      }
    } catch (error) {
      let failed = frames.pop();
      while (failed !== undefined && !failed.catches) failed = frames.pop();
      if (failed === undefined) throw error;
      receive([issue(failed.path, 'must be a lossless JSON value')]);
    }
  }

  return rootResult ?? [issue(path, 'must be a lossless JSON value')];
}

export function jsonSchemaIssues(schema, value, { path = '', lenient = false } = {}) {
  return checkValue(schema, value, path, lenient);
}

export function validateJsonSchemaValue(schema, value, path = 'value') {
  return checkValue(schema, value, path, false).map(issueMessage);
}
