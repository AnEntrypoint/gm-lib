import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gmSettings } from '../core/provider.js';

export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

export const parseEnvFile = (text) => {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    const raw = match[2];
    const quoted = /^(['"])(.*?)\1(?:\s+#.*)?$/.exec(raw);
    out[match[1]] = quoted ? quoted[2] : raw.replace(/\s+#.*$/, '');
  }
  return out;
};

export const readEnvFile = (path) => parseEnvFile(readFileSync(path, 'utf8'));

export const loadNodeSettings = ({ env = process.env, envFile = env.GM_ENV_FILE, overrides = {} } = {}) => {
  const file = envFile ? readEnvFile(envFile) : {};
  const pick = (...names) => names.map((name) => overrides[name] ?? env[name] ?? file[name]).find((value) => typeof value === 'string' && value !== '');
  const baseUrl = pick('GM_BASE_URL') ?? OPENROUTER_BASE_URL;
  const desktopModel = pick('GM_DESKTOP_MODEL');
  return { ...(desktopModel ? { desktopModel } : {}), ...gmSettings({
    apiKey: pick('GM_API_KEY', 'OPENROUTER_API_KEY', 'OPENROUTER_KEY') ?? '',
    model: pick('GM_MODEL') ?? 'auto',
    baseUrl,
    provider: pick('GM_PROVIDER') ?? (baseUrl.replace(/\/+$/, '') === OPENROUTER_BASE_URL ? 'openrouter' : ''),
    protocol: pick('GM_PROTOCOL') ?? 'openai-chat-completions',
    effort: pick('GM_EFFORT') ?? '',
    maxTokens: pick('GM_MAX_TOKENS'),
    fallbackModels: pick('GM_FALLBACK_MODELS') ?? '',
  }) };
};

export const peerEnvironment = (env, { envFile, model, baseUrl } = {}, cwd = process.cwd()) => ({
  ...env,
  ...(envFile ? { GM_ENV_FILE: resolve(cwd, envFile) } : {}),
  ...(model ? { GM_MODEL: model } : {}),
  ...(baseUrl ? { GM_BASE_URL: baseUrl } : {}),
});
