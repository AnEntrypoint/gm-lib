# gm as a single binary with txiki.js

`node txiki/build.mjs --tjs <tjs executable> --out <file>` bundles `bin/gm.js` with esbuild (a build-time tool, never a dependency: `npm install --no-save esbuild`, or point `ESBUILD_DIR` at a directory that has it), maps every `node:*` import to a shim in `txiki/shims/`, and runs `tjs compile`, which appends the QuickJS bytecode to the runtime. The result is one file; it starts in about 10 ms.

## Why a patch and shims

txiki.js has no `node:` modules, no `process`, no `Buffer`, and its fs and spawn APIs are Promise based. gm-lib's Node adapter is synchronous (`readFileSync`, `statSync`, `spawnSync`, `openSync`...), so the choice was between rewriting the adapter on the async browser host (`createBrowserHost`) and giving txiki synchronous primitives. The second keeps `src/` untouched and covers every command (`-p`, sessions, the TUI, `mcp`, `gate`, `superagent`), so it won. FFI-calling libc was rejected because it does not exist on Windows; libuv does the work instead, which is portable to every target.

`patches/0001-sync-spawn-and-detached.patch` applies with `git apply` to txiki.js commit `f6108b332c2305e6c6e21b42531c81113af9d02b` (v26.11.0) and touches:

- `src/mod_sync.c` (new, built into the `tjs` library): the global `tjsSync` object. `open`, `close`, `read`, `write`, `stat`, `lstat`, `fstat`, `readDir`, `mkdir`, `rmdir`, `unlink`, `rename`, `symlink`, `realPath`, `readLink`, `chmod`, `makeTempDir`, `sleep`, `isatty`, `uname`, `freeMemory`, `totalMemory`, `platform` and the `O_*` flags are libuv `uv_fs_*` requests with a NULL callback. `spawn(argv, { cwd, env, input, timeout, maxBuffer, detached, stdin, stdout, stderr })` runs `uv_spawn` on a private `uv_loop_t`, so it blocks without touching the main loop and works on Windows. `tjs` itself is frozen at the end of bootstrap, which is why this is a separate global.
- `src/vm.c`, `src/private.h`, `CMakeLists.txt`: install the object after bootstrap and compile the file.
- `src/mod_process.c`: `tjs.spawn` accepts `detached: true` (`UV_PROCESS_DETACHED`, a new session so `kill(-pid)` signals the whole group), and `tjs.kill` accepts a numeric signal, so `kill(pid, 0)` works as the liveness probe.

No JS bundle is touched, so `make js` and pnpm are not needed.

## Shims

`globals.js` installs `process` and `Buffer`; `fs`, `path` (txiki's own `tjs:path`), `os`, `child_process`, `url`, `crypto` (`randomBytes`), `timers/promises`, `readline`, `module` (`createRequire`, built-ins only), `events` and `http` (throws) mirror the subset gm-lib uses. `import.meta.url` is rewritten to `file:///__gm__/<repo path>`, and `package.json` is embedded, so `--version` and the `__gm__/bin/gm.js` self-spawn used by `gate` and `superagent` resolve inside the binary. Standard output and error are written with `tjsSync.write`, so they are ordered and flushed before exit.

## Test

`GM_TJS=<tjs> node --test test/txiki.test.js` builds the binary and drives it against the scripted provider on loopback. Without `GM_TJS` the file skips.
