export const failure = (message) => {
  throw new Error(message);
};

export const decodeArgs = (tool, input, accepted) => {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) failure(`${tool} arguments must be an object`);
  for (const key of Object.keys(input)) if (!accepted.includes(key)) failure(`${tool} does not take argument "${key}"; accepted fields: ${accepted.join(', ')}`);
  const present = (key) => input[key] !== undefined && input[key] !== null;
  const isInteger = (value) => typeof value === 'number' && Number.isInteger(value);
  return {
    has: present,
    raw: (key) => input[key],
    requiredString(key) {
      if (input[key] === undefined) failure(`${tool} requires string field "${key}"`);
      if (typeof input[key] !== 'string') failure(`${tool} field "${key}" must be a string`);
      return input[key];
    },
    optionalString(key) {
      if (!present(key)) return null;
      if (typeof input[key] !== 'string') failure(`${tool} field "${key}" must be a string`);
      return input[key];
    },
    optionalEnum(key, values, accepted = values) {
      const value = this.optionalString(key);
      if (value === null) return null;
      if (!accepted.includes(value)) failure(`${tool} field "${key}" must be one of ${values.join(', ')}`);
      return value;
    },
    optionalBool(key) {
      if (!present(key)) return null;
      if (typeof input[key] !== 'boolean') failure(`${tool} field "${key}" must be a boolean`);
      return input[key];
    },
    optionalCount(key, fallback) {
      if (!present(key)) return fallback;
      if (!isInteger(input[key]) || input[key] < 0) failure(`${tool} field "${key}" must be a non-negative integer`);
      return input[key];
    },
    optionalPositive(key) {
      if (input[key] === undefined) return null;
      if (!isInteger(input[key]) || input[key] < 1) failure(`${tool} field "${key}" must be a positive integer`);
      return input[key];
    },
  };
};

const CARRIED = '(scoped-rules|gm-context-update|gm-skill-used)';

export const escapeCarried = (text) => String(text).replace(new RegExp(`<(/?)${CARRIED}`, 'gi'), '&lt;$1$2');

export const unescapeCarried = (text) => String(text).replace(new RegExp(`&lt;(/?)${CARRIED}`, 'gi'), '<$1$2');

export const escapeScalar = (text) => {
  let out = '';
  for (const char of String(text)) {
    const code = char.codePointAt(0);
    if (char === '&') out += '&amp;';
    else if (char === '<') out += '&lt;';
    else if (char === '>') out += '&gt;';
    else if (char === '"') out += '&quot;';
    else if (code <= 0x1f || code === 0x7f) out += `&#x${code.toString(16).padStart(2, '0')};`;
    else if (code === 0x85 || code === 0x2028 || code === 0x2029) out += `&#x${code.toString(16)};`;
    else out += char;
  }
  return out;
};
