import { registerHooks, builtinModules } from 'node:module';

const builtins = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));
globalThis.__gmLoaded = [];

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('node:') || builtins.has(specifier)) throw new Error(`blocked Node built-in ${specifier} imported from ${context.parentURL}`);
    const resolved = nextResolve(specifier, context);
    globalThis.__gmLoaded.push(resolved.url);
    return resolved;
  },
});
