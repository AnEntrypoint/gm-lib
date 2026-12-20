# gm-lib

The gm agent extracted from thebird-almostnode (`web/gm-*.js`) so it runs on a Node terminal and stays the library thebird consumes.

## Design constraint

Buildless to iterate, built to distribute: source runs as written under plain `node` or the browser (no transpile, bundle or generate step between an edit and a run), while every distributed artifact (Pages site, package, binary) is produced by a separate CI build that bundles, tree-shakes, minifies and precompresses it, and no checkout ever needs that build to run.

## Layout

- `src/core/`: provider, engine (tool loop), agent session, session store, permissions, undo, instructions, file, shell, `run_code` and subagent tools, prompts. Portable: imports only relative modules.
- `src/tui/`: the terminal TUI (editor, footer, transcript, markdown). Portable.
- `src/browser/`: the thebird page adapter (`createBrowserHost`, page ask dialog, `handleGmRequest`, thebird prompts). Portable.
- `src/node/`: the Node adapter (real fs, `bash -c` per call, `run_code` in-process, raw-mode TTY) and the CLI behind `bin/gm.js`.
- `npm run check` fails on a comment, a syntax error, or a non-relative import under `src/core`, `src/tui`, `src/browser` or `src/index.js`. `test/browser-boundary.test.js` imports `src/index.js` and `src/browser/index.js` with every Node built-in blocked by a resolve hook.

## Host contract

- The workspace root is `host.workspace` (default `/workspace`, the thebird page). Relative tool paths, `shownPath`, the session store, AGENTS.md lookup, `/memory` and exports all use it. The Node host sets it to the real directory, so the model's paths and the shell agree.
- `host.environmentPrompt` is appended to `GM_SYSTEM_PROMPT`; `host.systemPrompt` replaces the base. The thebird text lives in `src/browser/prompt.js`.
- `host.runtime` fills `<gm-turn-context>` (operating system, shell, git). Without it the browser values are used (`emscripten`, `just-bash`, no git).
- Extra tools come in through `host.extraTools` (an array, or a function of the tool host that returns one) or the `extraTools` option of `createGmSession`. A tool with `gatedIn: ['ask']` asks before running in that permission mode; a tool with `readOnly: true` is offered to the explore and plan subagents. thebird's `thebird_register`/`thebird_unregister` need `gatedIn: ['ask']`, and `thebird_pane`/`thebird_ports` need `readOnly: true`, to keep their old behaviour.
- `surface` (`code` or `all`, from `createGmSession({ surface })`, the Node `--surface` flag or `host.surface`) decides what the model is offered. `code` (the default) offers `run_code` alone; every other host tool, extra tool and `Agent` is a verb called as a plain function in scope (`<name>(args)`, or `call(name, args)` for any name; there is no `gm` namespace), and permissions still gate each verb. Plan mode offers `run_code` with the read-only profile's verbs. Subagents are always code-only. thebird's tools are verbs under the default surface.
- `gmSettings(value)` has no global default; the browser adapter's `pageSettings()` reads `window.THEBIRD_GM`, and `runPageTui` passes it to the TUI.

## Node specifics

- Each Bash call is a fresh `bash -c` in its own process group, run through `spawnSubprocess` (`src/node/subprocess.js`, also `gm-lib/node/subprocess`, ported from Freddie's `subprocess-local`). A timeout, Ctrl-C or `cancelBash` sends SIGTERM to the group and SIGKILL 3 s later if any member is still alive (liveness reads `/proc` on Linux, so a group of zombies counts as dead); `stopOrphans` does the same for groups a run left behind. A call resolves 200 ms after the shell exits even if a background child still holds stdout.
- Environment (decided, a behaviour change): a model-run command no longer inherits a variable whose name contains `KEY`, `TOKEN`, `SECRET` or `PASSWORD` (case-insensitive; `scrubbedParentEnv`), so `GM_API_KEY` and `OPENROUTER_API_KEY` do not show in `env`. The base is `process.env` or the `env` given to `createNodeBash` / `createNodeHost`, scrubbed either way; `scrubEnv: false` keeps it whole. A `PATH` or `HOME` passes unchanged. Witness: `test/subprocess.test.js`.
- Output (decided, a behaviour change): a call keeps the first 512 KiB and the last 512 KiB of the combined stdout and stderr (`maxOutputBytes`, default 1 MiB) instead of the whole string. When bytes were dropped the text reads `head`, `... N bytes omitted ...`, `tail`, then a last line `[T bytes of output; full output saved to <path>]`; the file is in a private `gm-subprocess-*` directory under the OS temp directory (mode 0600, capped at `maxSpillBytes`, 64 MiB; past the cap the last line reads `no full copy was kept`) and is removed when the process exits. The note is last on purpose: the Bash tool's own 16 KiB inline envelope keeps the tail, so the model still sees where the full output is. stdout and stderr arrive in two pipes, so their relative order is as it was (not guaranteed).
- `src/node/process-inspector.js` (also exported from `gm-lib/node/subprocess`) is Freddie's `/proc` and `ps` inspector (`createProcessInspector`: process tree, session, foreground group, stdin-wait detection by syscall, liveness by start time; `linuxProcessGroupHasLiveMembers`). The Bash tool does not use it; it is there for hosts that run terminals. `src/node/process-tree.js` stays: the gate and the superagent kill by pid through it.
- Bytes from a child or a stream are decoded with a streaming `TextDecoder` per stream (the gate's ticket output, a superagent peer's reply and stderr, `gm -p`'s piped prompt, raw terminal input), and `startProviderServer` sets the request encoding, so a multi-byte character split across two chunks is kept whole instead of becoming two U+FFFD. `TextDecoder` rather than `setEncoding` because the txiki shim's `setEncoding` does nothing.
- Settings: `GM_API_KEY`, `OPENROUTER_API_KEY` or `OPENROUTER_KEY`, then `GM_MODEL` (default `auto`), `GM_BASE_URL` (default OpenRouter). `--env-file` is read explicitly; a `.env` in the working directory is not read on its own.
- `auto` lists `/models` and `/key`: a key with no credit gets free models only. `scripts/witness-live.mjs` uses it.
- The tests drive everything through `gm-lib/testing` (`src/testing/fake-provider.js`), a scripted SSE provider usable as `host.fetch` or as a local HTTP server; consumers import it from there, so it never depends on them.
- `createFsOps` reads at most `maxBytes + 1` bytes of a file (10 MiB by default) through `openSync`/`readSync` when the given fs has them, so `read_file` on a multi-GiB log returns a capped view instead of loading or failing on the whole file; an fs without them falls back to `readFileSync`.
- `createFsOps` refuses a path that is not a regular file or a directory (a named pipe, socket or device) with `ENOTREG` on `read`, `readBase64`, `write` and `copy`, and `walk` leaves such entries out, so `grep_files` over a folder that holds a FIFO no longer blocks the process forever on the synchronous open (`test/file-tools.test.js`). It decides by `stat().isFile()` when the given fs has it.
- `edit_file` in a file whose every line ends in CRLF: an `old_string` with LF line breaks that is not found as given is matched with CRLF breaks, and the `new_string`'s line breaks are written as CRLF, so the file keeps one line ending (models send LF; on Windows checkouts the edit used to fail as not found). A file with mixed endings is matched exactly as given. Witness: `test/file-tools.test.js`.
- File reads are de-duplicated per session: a second `read_file` of an unchanged file returns a short "unchanged" note, so tests that read twice must read different files.

## Reply shapes

A run_code reply is the verb's value alone: a success is its JSON value, `console` appears only when the body printed, `console_dropped` only when lines were dropped, and `notice` only on the batch notice. A failure is `{"error": "..."}`. A host verb returns its fields without an `ok` wrapper; a failed verb returns `{ok: false, error}` and does not stop the body.

Sizes in characters of the reply text, measured by calling the run_code tool directly on the Node host (before: the nested `{ok, value: {ok, ...}, console, console_dropped}` envelope; after: the value alone):

| Shape | Before | After |
| --- | --- | --- |
| `fs_stat` | 131 | 68 |
| `fs_exists` | 78 | 4 |
| `fs_readdir` | 1121 | 1056 |
| `value_object` | 70 | 17 |
| `console_line` | 58 | 28 |
| `error_case` | 60 | 16 |
| `unknown_verb` | 74 | 30 |

The third single-call body in a row adds the batch notice, so `fs_readdir` in the measurement carries it. This is the ceiling: a new reply shape must not exceed its recorded size.

## Git call sites

Every git call in the library, checked against the code. The library has no git verb; the model reaches git through Bash, and the runtime facts only describe the checkout.

| Site | Call | Needs git | Outside a repository |
| --- | --- | --- | --- |
| `src/node/host.js` `nodeRuntime` | `which git` | no | `git_available` is false when git is not on PATH, and nothing else runs |
| `src/node/host.js` `gitWorktree` | `git rev-parse --show-toplevel` in the workspace | no | the status is non-zero, so the runtime reports `git_worktree: unavailable` and no error reaches a run |
| `src/core/instructions.js` | renders `git_available` and `git_worktree` | no | prints the values it was given |
| `src/core/subagent.js` | text in the explore prompt that names `git status` | no | no call; the model runs it only through Bash |
| `src/browser/prompt.js`, `src/browser/host.js` | browser facts (`gitAvailable: false`) | no | no call |

Red check (a git call that fails the run outside a repository): none. Witnesses: the session and `gm check` tests in `test/core-loop.test.js` and `test/cli.test.js` run in a temporary directory that is not a repository.

## Run ledger

A turn is a run (`src/core/run.js`). It opens with `begin` (which locks a hash of the offered tool surface), records every event in an append-only JSONL log under `<sessionDir>/runs/<run>.jsonl`, and ends with `finish(witness)`, where the witness is the last assistant text.

- Rows: `row_add`, `row_done`, `rows`. The engine ends a turn only when no row is open; otherwise the refusal names each open row and the model answers again. After 3 refusals the turn ends and the log records `finish-forced`.
- Drift: a changed tool surface is a blocker at finish (`schema drift`).
- Quarantine: a failed tool call whose message names an argument or field is logged with that name; `quarantine({ field, reason })` records an item from a batch, so the body continues with the valid items.
- Schema: a tool call is checked against its input schema before the tool runs (`src/core/schema.js`): a missing required field or a wrong type is refused, and the error names each field, which quarantine then records. Streamed arguments set the activity to `writing <tool>`.
- Steps: each tool step appends a `step` event with its tool names, so a run's step count is in its log.
- Housekeeping: after each step the empty test area of the run is removed and logged.
- Test area: `tdd_begin`, `tdd_add({ name, body, keep })`, `tdd_run`, `tdd_clean` work in `work/ephemeral/<run>/`, which `tdd_begin` adds to `.gitignore`. Finish refuses an unmarked asset and names it. Then it settles the area (decided: a test that is kept and passed in the last run moves into `test/`, with the run id prefixed on a name clash; every other kept asset is removed; the settle is logged), and the empty area is removed.
- Orphans (decided: a process this run spawned that is still alive when the run ends is stopped by its pid): `finish` sends SIGTERM to each Bash call's process group since the run began that still has a member, and logs `orphan-stopped`. Only the host's own Bash calls are tracked; a process the run did not spawn is never touched.
- Verified (decided, changing the earlier "any Bash exit 0 only" rule: `verification` is `readback`, `run` or `off`, from `createGmSession({ verification })`, `host.verification` or the CLI's `--verification`, default `readback`). A write from a top-level tool or from a `run_code` verb (`write_file`, `edit_file`, `fs_write`, `fs_copy`, `fs_rename`, `fs_remove`) marks its path changed, keyed by the path resolved against the workspace; finish refuses while a changed path is unverified and names it, and the refusal text says how to clear it for the mode. Clearing: a Bash call that succeeds (the tool throws on a non-zero exit, so success is structural, not a match on the `exit_code` text) or a passing test-area run clears every path; under `readback` a successful `read_file` or `fs_read` of the path after its last write clears that path, and `fs_remove` clears its own path; under `run` only the first kind clears, and a run whose tool surface has no Bash falls back to `readback` (strict would refuse forever). `off` skips the blocker. Reversible per session, per host and per CLI call. Witness: `test/verification.test.js`.
- Start: `session.stream` refuses a second turn while one is starting or running (wakes and subagent results steer or queue instead), and a turn that fails before the engine accepts it (an empty prompt, a `run.begin` that throws) still clears the starting state and finishes its run, so queued wakes are not stranded; its undo step is opened only once the engine has the turn.
- Background runs are not part of the ledger: Bash refuses `run_in_background`, so no background run can be open.
- Subagents have no run: their verbs that need one answer `no run is open`.
- Audit discipline: every host runs `AUDITOR_PROMPT` by default (decided, for the core, the Node host and the browser host alike; thebird-almostnode follows this change, so its prompt no longer has to stay byte-identical). `host.auditor = false` turns it off.
- Process lesson: `node --test` sets `NODE_TEST_CONTEXT` for its children, and a nested `node --test` then prints no TAP. The test area runs with `env -u NODE_TEST_CONTEXT`.

## Gate

`gm gate run <label> [--tree T] [--force] [--detach] -- <command>` runs a ticket in the workspace. A label starts with the project name and a dash, and a label that already passed on its tree prints `CACHED` and runs nothing (`--force` reruns). Every ticket ends with a `<PART>_DONE <exit code>` line. `GM_GATE_SLOTS` (default 1) bounds the tickets that run at once; a waiting ticket holds no slot. `--detach` returns the ticket id; `gm gate wait <id> [--timeout ms]` exits 124 when the wait times out (not success), `gm gate stop <id>` kills the ticket's process group and records it cancelled, and `gm gate list` and `gm gate history [n]` read `~/.gm/gate`. A failed ticket is never recorded as passed. `gm gate wake [--timeout ms]` returns the first open ticket that leaves the gate and exits 124 when none does in time. A `--timeout` or count that is not a whole number is a usage error (exit 2; `countFlag` in `src/node/state.js`, shared with `gm superagent watch` and `journal`): `Number('abc')` used to make the deadline `NaN`, so the wait never ended, and `history 0` listed everything. Positional arguments skip the values of `--root`, `--home`, `--timeout` and `--tree`, and an unknown ticket id reads `no ticket <id>` instead of a raw `ENOENT`. The tree defaults to the short git HEAD, or `untracked` outside a repository. A ticket runs under `bash`, the Bash tool's shell; a shell that cannot start finishes the ticket with exit 127 (it used to wait forever on Windows, where `sh` is absent, so the gate and the superagent now settle on a spawn `error` too). Gate and superagent share `src/node/state.js` (`alive`, `readJson`, `writeJsonAtomic`, `withLock`): `passed.json` is updated under `withLock`, which removes a lock left by a dead pid only while holding `<lock>.break` and only if the lock still names that pid, so waiters that saw the same stale lock cannot delete each other's fresh one (`test/state.test.js`; a breaker left by a process killed inside that synchronous step makes waiters time out naming the dead pid), and `gm superagent house` prunes gate tickets and results older than a day. On Windows, opening a lock file that another process is still deleting fails with `EPERM` (or `EACCES`) instead of `EEXIST`, so `withLock` waits on those as contention and rethrows only at its timeout; the breaker treats them as another process breaking.

## Superagent

`gm superagent` is the native dispatch layer, in `src/node/superagent.js`. It keeps a registry of peers in `~/.gm/superagent/peers.json` (a peer is a project folder and its saved session), a journal per peer under `journal/`, and a busy lock under `busy/` while a turn runs.

- A peer's `gm -p` child gets the root's `--env-file` (as an absolute `GM_ENV_FILE`), `-m` and `--base-url` through its environment (`peerEnvironment`, `src/node/settings.js`); before, a root started with `--env-file` left its peers without a key and they failed with HTTP 401 (found by `scripts/witness-live.mjs`, 2026-12-14).
- `start <name> <dir>` registers a peer. The first `instruct` starts its session with `--session <id>`; every later one resumes it with `-r`. A missing saved session is refused with exit 4 and no session is written (`createGmSession` refuses a missing `resume` id too).
- `instruct <name> <prompt>` runs one turn as a child `gm -p` in the peer folder and records the reply in the journal. A busy peer is refused (exit 3); `stop <name>` kills the turn's process group. The busy check, the spawn and the busy-file write run under `withLock` on the busy file (`busy/<name>.json.lock`), so instructs racing from separate processes start one turn and the rest get exit 3 (before, about one race in three started two concurrent turns on the same saved session); `instruct` is now `async`, so its refusals reject instead of throwing synchronously, and `house` reads only the `busy/*.json` files.
- `cycle` reads the peers, the gate tickets, `specs/*.md`, the queue files `specs/queue/<peer>.md` (numbered lines) and `specs/decisions.md` (lines `- D<n> ...`), and the host memory, in one call. `decisions` lists the ledger.
- `watch [--timeout ms]` returns the first turn or stop entry that any peer journals after it starts.
- `house [--dry-run]` removes stale busy locks and gate results older than a day, and names each one.
- The CLI's root scope is `superagent` by default (decided); `--scope full` gives the root every tool. `--scope superagent` makes the root agent offer only `list_projects`, `start`, `cycle`, `stop`, `status`, `instruct` and `journal`, with `ORCHESTRATE_RULES` (`src/core/orchestrate.js`) as its system prompt. Peers are ordinary gm sessions, so they offer run_code alone.
- The seven tools are one portable table in `src/core/superagent-tools.js` (`SUPERAGENT_TOOLS`: name, description, schema and the call each makes on a backend; `createSuperagentTools(backend)` builds gm-lib tools from it; `PEER_NAME` is the peer-name rule), exported from `src/index.js`. The Node `createSuperagent` is one backend (peers are child `gm -p` processes); a host whose peers are its own sessions implements the same seven calls (`list`, `start`, `cycle`, `stop`, `status`, `instruct`, `journal`) and builds its tools from the table, so the names, schemas and descriptions stay one text. Freddie's superagent does this (peers are Freddie sessions).
- The root's `cycle` tool is an addition to the six named in the spec: the orchestrate rules begin with the one-call state read, so the root needs it.
- `reconcile` compares the `D<n>` numbers cited in the queue and spec files with `specs/decisions.md`: cited but missing, cited and waiting, and ledger lines nothing cites.
- Nothing under `src` names the other dispatcher; `test/superagent.test.js` checks it.

## JSON schema

`src/core/json-schema.js`, `ts-types.js` and `py-types.js` are ported from Freddie's `core/tools` (zero dependencies, no `node:`, a plain `Error` subclass `JsonSchemaError` with `code: 'UNSUPPORTED_SCHEMA'` and `violations` in place of its `HarnessError`); `gm-lib/schema` (`src/core/schema-entry.js`) exports them. The supported subset is `type` (one string), `oneOf`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `const` and annotations; `assertSupportedJsonSchema` names every keyword outside it, and the renderers fall back to `unknown` (TypeScript) or `Any` (Python) for such a schema, so `AskUserQuestion` (`minItems`, `maxItems`) renders untyped. `renderToolsSdk(schemas, { instructions })` and `renderToolsSdkPy` take the instruction text as an option because the default text describes Freddie's `run_code`; schemas are `{ name, description, parameters, output }`.

`validateJsonSchemaValue(schema, value, path)` is the strict validator (Freddie's, with its message text). `jsonSchemaIssues(schema, value, { path, lenient })` returns `{ path, reason, kind }` entries and is what both modes share. `schemaProblems` (the engine's argument check before a tool runs) is the lenient mode: a null optional is skipped, a type array or an unknown type string passes by its members or at all, `additionalProperties` is not enforced (a tool's own decoder names an unknown argument), a typeless node with `properties` or `required` counts as an object, and no losslessness check runs. It now also checks nested objects, array items, `enum`, `const` and `oneOf`, and names a nested field by its path (`field "tags[0].name" must be a string`), which quarantine records as the field.

## Provider events

A model's tool-call arguments stream as `tool_args_delta` events (`{ id, name, index, delta }`; `id` is the call id, null until the provider sends it), one per chunk the provider sends, before the `tool_start` that carries the parsed input. The chunks join to the full JSON arguments. A chat chunk with no `index` belongs to the call with its `id` (a new id starts a new call; no id continues the last one), and a `function.name` that repeats or extends the name so far replaces it instead of being appended, for gateways that resend the whole name.

Usage: `inputTokens` excludes cached input, which is reported as `cacheReadTokens`; a session's context count adds the cache reads and writes back. Anthropic's `message_delta` reports only the fields it carries, so its `inputTokens` from `message_start` survives. A chat model's reasoning is returned as `reasoning`, stored on the assistant message, and sent back as `reasoning_content` on later requests (Anthropic thinking blocks are not replayed: they need signatures the library does not keep). A tool may return `{ type: 'gm.tool-content', blocks }` with `text` and `image` (`mediaType`, `data` base64) blocks; each protocol encodes them. `auto` with no model list uses the configured fallbacks. A key-limit refusal (402, or a 403 that names a limit) moves to the next model at once; a transport failure, a 429 or a 5xx is retried on the same model with exponential backoff: `retry` (`{ attempts: 5, baseMs: 500, maxMs: 16000 }` by default, also `settings.retry`), `Retry-After` (seconds or an HTTP date) honoured for 429 and 5xx up to `maxMs`, the bound on every wait, budget pacing included, so a header asking for a day cannot stall a turn. When the attempts run out on a transport failure or a 5xx, the error reads `network or provider outage: ... did not answer after N attempts` (`1 attempt` when N is one); a 429 keeps its own message (`test/retry.test.js`). A stream whose read fails mid-reply (`terminated`, a reset) is retried like a clean early close: on the same model while nothing has been streamed, else it moves to the next fallback; an `error` event inside the stream is still thrown at once. The stream parser reads SSE line by line, so `\r\n`, `\r` and `\n` line endings (mixed too) end lines in any chunking, a `\r` at a chunk's end waits for a possible `\n`, and the last event is dispatched without its blank line. Auto ranks the callable models and, for a key with no credit, uses free models that offer tools only. Discovery is shared by every caller on the same endpoint and key, so it runs without any one caller's signal; a caller's cancel ends its own wait at once and drops the shared discovery from the cache, so a hung `/key` or `/models` request does not hold every later turn. `test/provider.test.js` witnesses each path.

`callModel({ provider, apiKey, system, messages, tools, effort, fetch, signal, onDelta, onEvent })` takes `onEvent` (default a no-op), which receives every transport event synchronously: `transport.start` (`attempt`, `method`, `endpoint`, `model`), `transport.error` (`attempt`, `elapsedMs`, `error`), `transport.retry` (`attempt`, `nextAttempt`, `waitMs`, `elapsedMs`, `error`; also `attempt: 0` for budget pacing), `transport.response` (`attempt`, `status`, `elapsedMs`, `requestId`, `model`, `provider`), `transport.budget`, `transport.fallback` (`from`, `to`, `reason`) and `model.selected` (`model`, `reason`), each with a `timestamp`. A host that owns retry itself passes `retry: { attempts: 1 }` in `settings.retry` or on the provider (`gmSettings` keeps it, `resolveProvider` carries it, and the unset `baseMs` and `maxMs` keep their defaults): the first failure is returned at once and no `transport.retry` event is emitted; the host bridges `onEvent` to its own log. Such a host also passes `retry.priorAttempts` (default 0), the attempts it already made for this request, so the outage error counts all of them instead of `1`. `usageOf(raw)` (exported from every entry) turns an OpenAI or Anthropic usage object into `{ inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens }` with the absent fields left out. Witness: `test/provider-retry-events.test.js`.

## Capabilities

`src/core/capabilities.js`: `CAPABILITIES_PROMPT` is appended to the system prompt of every full-scope session, listing each capability with its call shape: `run_code` and `call`, the schedule verbs, rows, the test area, quarantine, `verify_claim`, the verification gate and the outage rule. The superagent root keeps its orchestrate prompt instead. `test/capabilities.test.js` asks the live session for `verbs({ names: true })` and fails when a listed verb is missing, so the list cannot drift from the code.

## Event bus

`src/core/events.js`: one bus per session (`session.events`), persisted in `<sessionDir>/events.json` through the host's `fsOp`, with each firing appended to `events.json.log`, which rotates to `events.json.log.1` at 1 MB (`limits.logBytes`). Subscriptions are `{ source, filter, every | at, action }`; actions are `prompt`, `run_code` and `notify`. Sources are the built-in registry (`timer` with `every`, `at` or `daily`; `idle` with `after`, re-armed by `eventBus.touch()` on each agent event and turn start; `turn-end`, `tool-failure`, `rate-limit`, `model-change`, `subagent-done`) plus host definitions (`eventSources`), and `sourceInstructions` generates the instruction text from the registry on every turn, so `session.addEventSource(def)` takes effect at the next turn; `events_sources()` lists the registry. Rate limits: 10 firings a minute per subscription and 60 in all; identical events inside 1 s fire once. A tick never overlaps the one before it, and a one-shot `at` that is rate-limited retries on the next tick. Witnesses: `test/events.test.js`, `test/agent-events.test.js` (including a Node CLI run).

## Event hub

`src/core/event-hub.js`: `createEventHub({ host, settings, ... })` owns the one bus and source registry for a session folder, so a host can register sources and fire them (`hub.emit`) with no session open, and a due or fired subscription wakes the agent (`README.md`, "Hosts: firing sources and waking the agent"). Subscriptions record their owner (`sub.session`, set by `events_on` and `schedule_add`). `createGmSession({ hub })` (or `host.eventHub`) uses the hub's bus and registry, attaches `{ prompt, runCode, notify }` handlers under its current id, and detaches on `close`. A prompt or `run_code` action never awaits the turn (the bus tick and a host's `emit` stay free): the hub tracks the work (`hub.idle()`), delivers to the owning attached session (steering a running turn; a steer that arrives in the window before the turn is active is queued), else opens it through `openSession` or the host's `wake`, serialising only the open so concurrent events share one session, and closes a session it opened when its last wake ends (`keepOpen` leaves it). A failed wake is a `wake-failed` log line plus `onError`/`host.notify`. Without a hub a session keeps its own bus with the same non-blocking actions (`session.eventsIdle()`). The Node CLI's `gm events watch [--once]` (`src/node/watch.js`) is a hub on the node host with the default wake (scope `full`). Witness: `test/event-hub.test.js`, which includes the 10 minute schedule with a fake clock across a closed session.

## Scheduler

`src/core/schedule.js`: the schedule verbs are a layer over the bus, so a scheduled follow-up is an interval or event subscription with a prompt action. `schedule_add({ every: '10m', prompt })` fires on an interval (`30s`, `10m`, `2h`, `7d`, `2w`; at least one second); `schedule_add({ event: { type, match }, prompt })` fires on each `session.schedule.emit({ type, value })` whose value contains `match`. `schedule_list()` and `schedule_remove({ id })` manage the jobs. A due job runs as a new turn, or steers the running one, wrapped in `<scheduled-follow-up job reason>`. A one-second timer, unref'd and cleared on close, runs due jobs; `session.schedule.tick(time)` runs them on demand. Witness: `test/schedule.test.js`.

## Older sessions

A session file is `{ version: 1, id, model, title?, updatedAt, messages }` under the host's session folder. The thebird copy of gm (`web/gm-session.js` before the extraction, commit 161894d^ in thebird-almostnode) wrote the same shape, so its files load unchanged: `test/fixtures/old-thebird-session.json` was written by that code (its engine, agent and node host run from the git history against a scripted provider) and `test/old-sessions.test.js` lists, resumes, continues and rewinds it. Finish refusals were saved as plain user messages before the engine marked them `refusal: true`; `isTurnStart` (`src/core/session.js`) also treats a user message that starts with `Finish is refused: ` as a refusal, so rewind and the session list count turns the same for old and new files.

## Claim verification

`verifyClaim({ claim, checkers, refuteAt, minValid, check })` in `src/core/verify.js` runs the checkers (`check({ claim, index })` returns `refuted` or `holds`; a throw casts no vote). Two refutations kill the claim; fewer than two valid votes leave it unverified; otherwise it is verified. The run_code verb `verify_claim({ claim, checkers })` runs the checkers as explore subagents at once (`CHECKER <n>` in each prompt; a checker that errors casts no vote), then applies `verifyClaim`. The library function takes any `check` the host supplies.

## Relayed from thebird

- `fs_read` returns the bare base64 string, not `{ base64 }`. This is the reply-shape rule (a verb returns its value alone), and consumers read the string. Decided 2026-12-14 (owner delegated the choice): kept. No thebird caller reads `.base64` from the verb (searched `web/gm-*.js` and `sdk/gm/*.js`), and the wrapper would break the one-rule reply shape for a single verb. A host that needs the old shape wraps it in its own `extraTools`.
- A wrong argument type returns `{ ok: false, code: 'EINVAL', error: 'field "x" must be a string' }` as the verb's value. That is the schema check; the body continues. Decided 2026-12-14 (owner delegated the choice): kept as an object. It is the shape every failed host verb already returns (`{ ok: false, error }`), a tuple would be the only exception, and thebird has no code that checks for the old tuple.
- `createGmSession` offers `run_code` alone unless the host sets `surface: 'all'`. thebird's page sets it.
- `gm-lib/browser-core` (`src/browser/core.js`) is the browser surface without the TUI. `package.json` declares `sideEffects: ["./src/node/run-code.js"]`: that Node-only module registers `globalThis.__gmLibRuns` when imported; every other module's top level only builds values local to itself (`test/side-effects.test.js` parses `src` and fails when the list and the code disagree). Measured with esbuild 0.28.2 (`--bundle --minify --platform=browser --format=esm`, whole entry): `src/browser/core.js` 172269 bytes, `src/browser/index.js` 367615, `src/index.js` 358092. A consumer that imports only `createGmSession` bundles 151002 bytes from `core.js` and 151023 from `browser/index.js`; with `sideEffects` removed from a copy of the package the same consumer bundles 157910 from `core.js` and 217682 from `browser/index.js`, so the declaration is what lets a bundler drop the TUI from a `browser/index.js` import, and `browser-core` is the entry that carries no TUI even when it cannot. `gm-lib/browser` is unchanged.

## MCP server

`gm mcp` (`src/node/mcp.js`: the stdio transport and the two tools; the JSON-RPC core is the portable `mcpServer` in `src/core/mcp-server.js`) is the standard stdio MCP server (protocol 2024-11-05): `initialize`, `ping`, `tools/list` and `tools/call` for `run_code` and `finish`. One run lives for the server's life; a successful `finish` starts the next. Witness: `test/mcp.test.js`. Decided: this is the MCP surface; the parity witness against the gm MCP server is not run here, because that server is not connected.

## Parity with gm

`npm run parity -- <path to gm>` (default `/config/.gmnew/current/gm`) starts gm's own server (`gm serve --workspace <dir>`) and `gm mcp` on the same four-step task list: read gm's skill (gm only), write `note.txt`, edit it with the same arguments, check it with a shell command, then finish with the same witness. It exits 1 on any mismatch: the file on disk, a failed task, a refused finish, or a finish that does not echo its witness. Both servers and gm's worker are stopped by pid when it ends. It runs live, so it is not in the suite. `edit_file` accepts gm's `old`, `new` and `replaceAll` names as aliases (decided in the parity run).

## Test timeouts

`npm test` runs with `--test-timeout=180000`, so a hung test fails by name. CI sets `timeout-minutes` on the job (20) and on the test step (15). A Windows hang in the suite was traced to a spawn of a missing shell that never settled.

Windows rules for tests and the Node adapter: `os.homedir()` reads `USERPROFILE`, not `HOME`, so a test that sets `HOME` for a child process sets `USERPROFILE` too. `npm` is `npm.cmd` and runs through a shell. README files are read with CRLF normalised. POSIX process-group and `$!` checks are skipped on win32. `which` searches `PATH` itself and does not spawn `sh`.

## Install witness

`npm install --prefix <scratch> github:AnEntrypoint/gm-lib` installed the package from `main` (one package added), and `<scratch>/node_modules/.bin/gm --version` printed `gm-lib 0.1.0`. It needs network, so the suite does not run it; `test/readme.test.js` checks the packed tarball instead.

## Single binary (txiki)

`node txiki/build.mjs --tjs <tjs> --out <file>` bundles `bin/gm.js` with esbuild (build-time only, installed on demand, never in package.json), aliases every `node:*` import to `txiki/shims/`, and runs `tjs compile`. txiki.js is built from a pinned ref with `txiki/patches/*.patch` applied (synchronous fs and `spawn` as the global `tjsSync`, `detached` and numeric fds in `tjs.spawn`, numeric signals in `tjs.kill`). The Node adapter stays unchanged: new `node:*` imports under `src/node` need a shim and a `BUILTINS` row in `txiki/build.mjs`, and new fs, process or child_process options need the shim to honour them. `GM_TJS=<tjs> node --test test/txiki.test.js` builds the binary and runs `-p`, sessions, `mcp`, a pty TUI and `run_code` modules against the scripted provider; without `GM_TJS` it skips. Details, patch scope and what does not work: `txiki/README.md`.

## Rules

- No comments in code; explanations go here.
- Commits are authored by lanmower; `.git/hooks/post-commit` pushes `HEAD:main`.

## Consumers reference gm-lib

Shared code flows gm-lib to consumers and never back; gm-lib has no dependency on Freddie, thebird, web-xfce or Birdman. Freddie's `agent-gm` and `@freddie/freddie-llm-gm`, thebird and web-xfce's gm-events manifest pin one gm-lib commit and move together; thebird and Freddie tests use `gm-lib/testing` instead of their own fake provider. Freddie keeps its own file-edit guards, session log, permissions, subagents and compaction (different contracts); the reasoning is in Freddie's Agent Note `2026-12-14-gm-lib-owns-the-turn-and-the-wire.md`.
