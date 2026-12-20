const SENSITIVE_ENV_PATTERN = /KEY|PASSWORD|SECRET|TOKEN/i;
const GIT_CONFIG_ENV = /^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+)$/i;

export const scrubbedParentEnv = (parent = globalThis.process?.env ?? {}, { dropPrefixes = [] } = {}) => {
  const prefixes = dropPrefixes.map((prefix) => prefix.toUpperCase());
  const env = {};
  for (const [key, value] of Object.entries(parent)) {
    if (value !== undefined && !SENSITIVE_ENV_PATTERN.test(key) && !GIT_CONFIG_ENV.test(key) && !prefixes.some((prefix) => key.toUpperCase().startsWith(prefix))) env[key] = value;
  }
  return env;
};

export const childEnv = (extra, { parentEnv = globalThis.process?.env ?? {}, scrub = true, dropPrefixes = [] } = {}) => ({ ...(scrub ? scrubbedParentEnv(parentEnv, { dropPrefixes }) : parentEnv), ...extra });
