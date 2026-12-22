# gm as a single binary with txiki.js

`node txiki/build.mjs --tjs <tjs executable> --out <file>` bundles `bin/gm.js` with esbuild (a build-time tool, never a dependency: `npm install --no-save esbuild`, or point `ESBUILD_DIR` at a directory that has it), maps every `node:*` import to a shim in `txiki/shims/`, and runs `tjs compile`, which appends the QuickJS bytecode to the runtime. The result is one file; it starts in about 10 ms.

## Why a patch and shims

txiki.js has no `node:` modules, no `process`, no `Buffer`, and its fs and spawn APIs are Promise based. gm-lib's Node adapter is synchronous (`readFileSync`, `statSync`, `spawnSync`, `openSync`...), so the choice was between rewriting the adapter on the async browser host (`createBrowserHost`) and giving txiki synchronous primitives. The second keeps `src/` untouched and covers every command (`-p`, sessions, the TUI, `mcp`, `gate`, `superagent`), so it won. FFI-calling libc was rejected because it does not exist on Windows; libuv does the work instead, which is portable to every target.

`patches/0001-sync-spawn-and-detached.patch` applies with `git apply` to txiki.js commit `f6108b332c2305e6c6e21b42531c81113af9d02b` (v26.11.0) and touches:

- `src/mod_sync.c` (new, built into the `tjs` library): the global `tjsSync` object. `open`, `close`, `read`, `write`, `stat`, `lstat`, `fstat`, `readDir`, `mkdir`, `rmdir`, `unlink`, `rename`, `symlink`, `realPath`, `readLink`, `chmod`, `makeTempDir`, `sleep`, `isatty`, `uname`, `freeMemory`, `totalMemory`, `platform` and the `O_*` flags are libuv `uv_fs_*` requests with a NULL callback. `spawn(argv, { cwd, env, input, timeout, maxBuffer, detached, stdin, stdout, stderr })` runs `uv_spawn` on a private `uv_loop_t`, so it blocks without touching the main loop and works on Windows. `tjs` itself is frozen at the end of bootstrap, which is why this is a separate global.
- `src/vm.c`, `src/private.h`, `CMakeLists.txt`: install the object after bootstrap and compile the file.
- `src/mod_process.c`: `tjs.spawn` accepts `detached: true` (`UV_PROCESS_DETACHED`, a new session so `kill(-pid)` signals the whole group) and a numeric file descriptor for `stdin`, `stdout` or `stderr` (inherited as that fd, which `gate --detach` needs); `tjs.kill` accepts a numeric signal, so `kill(pid, 0)` works as the liveness probe.

No JS bundle is touched, so `make js` and pnpm are not needed.

## Shims

`globals.js` installs `process` and `Buffer`; `fs`, `path` (txiki's own `tjs:path`), `os`, `child_process`, `url`, `crypto` (`randomBytes`), `timers/promises`, `readline`, `module` (`createRequire`, built-ins only), `events`, `net` (`connect` for one request and its answer) and `http` (throws) mirror the subset gm-lib uses. `import.meta.url` is rewritten to `file:///__gm__/<repo path>`, and `package.json` is embedded, so `--version` and the `__gm__/bin/gm.js` self-spawn used by `gate` and `superagent` resolve inside the binary. `intl.js` supplies the two `Intl` pieces QuickJS lacks (`Segmenter` for graphemes, `DateTimeFormat().resolvedOptions()`). A `run_code` body with `format: esm` is loaded by txiki's own module loader, which does not know `node:`, so `module.js` rewrites its `node:` specifiers to small stub modules written next to the body file (the build swaps the single `import()` in `src/node/run-code.js` for that loader and fails if the line changes). Standard output and error are written with `tjsSync.write`, so they are ordered and flushed before exit.

## Test

`GM_TJS=<tjs> node --test test/txiki.test.js` builds the binary and drives it against the scripted provider on loopback. Without `GM_TJS` the file skips.

## What works, what does not

Verified from the compiled binary, on Linux x64 (dynamic and static glibc builds): `--version`, `--help`, `-p` with file, shell and `run_code` tools (both surfaces, ESM and CommonJS bodies, Bash timeouts kill the process group), prompts from piped stdin, sessions with `--session`, `-r` and `-c`, `sessions`, `check`, `mcp`, `events watch --once`, `gate run` (also `--detach`), `superagent list`, `desktop` against Freefall, and the interactive TUI under a pty (raw mode, a turn, `/exit`; resize is wired to SIGWINCH but was not exercised).

Not working or not verified:

- `node:http` (only the test provider uses it; the build never includes it) and anything outside the shim list, including npm packages loaded by `run_code` through `require` (built-ins only).
- `process.env` is a snapshot taken at start; assignments are not seen by `tjs` itself, though gm passes explicit environments to every child.
- `process.stdin.pause()` does not release the read handle; the binary exits through `process.exit`, which ends the loop regardless.
- No `Intl` beyond the two pieces above, so locale formatting is absent.
- `tjs.spawn` on Windows is hard-wired by txiki to the exact file name, so the shim resolves `PATH` and `.exe`/`.cmd`/`.bat` itself; Windows, macOS and musl builds are covered only by the CI matrix, not by hand.
- `superagent start` spawns the binary itself (the `__gm__/bin/gm.js` argument is dropped) but was not run end to end.
- `spawnSync` rejects numeric file-descriptor stdio; `spawn` accepts it.

## Building the runtime

The CMake options that matter (see `CMakeLists.txt`): `BUILD_WITH_FFI` (libffi, `tjs:ffi`), `BUILD_WITH_WASM` (WAMR), `BUILD_WITH_SQLITE` (`tjs:sqlite`), `BUILD_WITH_MIMALLOC`, `BUILD_WITH_STRIP`, `BUILD_WITH_LTO`, `BUILD_WITH_GC_SECTIONS`. gm uses none of FFI, WASM or SQLite (SQLite is small and left on), so a static build is `cmake -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_WITH_FFI=OFF -DBUILD_WITH_WASM=OFF -DBUILD_WITH_STRIP=ON -DCMAKE_EXE_LINKER_FLAGS=-static` (the dynamic build links libffi, libstdc++ for ada, libm and libc; with FFI off and `-static` there is no dynamic dependency, checked here with a static glibc build, `ldd`: not a dynamic executable). That is what `.github/workflows/binaries.yml` does on Alpine.
