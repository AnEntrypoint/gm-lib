# gm-lib

gm is a coding agent for your terminal: it reads and edits files, runs shell commands and answers in one turn or in a full-screen session, with any OpenAI-compatible or Anthropic model. gm-lib is the library behind it, so the same agent runs inside your own Node code.

## Install

Node 22 or newer. Linux, macOS and Windows use the same command:

```sh
npm install -g github:AnEntrypoint/gm-lib
gm --version
```

`gm --version` prints `gm-lib` and the version. On Windows, run the command in PowerShell or cmd after installing Node from nodejs.org.

## First run

```sh
export OPENROUTER_API_KEY=...        # or keep it in a .env file and pass --env-file
gm check                             # provider, model, key state and the tools offered
```

The CLI root is a dispatcher by default: `gm` and `gm -p` offer the superagent tools, which start and instruct peer folders, each with its own saved session (see below). For one agent with every tool, pass `--scope full`:

```console
$ gm --scope full                          # full-screen session in the current directory
$ gm -p --scope full "summarize this directory"   # one turn: print the answer and exit
```

gm works in any directory. A directory with no git repository is fine: the runtime facts say `git_worktree: unavailable` and no run fails. The key is read from the environment or the file you pass, and gm never prints it.

## Choosing a model

`auto` is the default. It lists the models the key can call and uses the strongest one that offers tools. A key with no credit gets free models only. Set a model with `-m` or `GM_MODEL`, for example `-m vendor/model-name`. Model ids that end in `:free` on OpenRouter cost nothing. Set `GM_FALLBACK_MODELS` to a comma-separated list to try the next model when one is refused.

## Another provider

OpenRouter is the default. Any OpenAI-compatible endpoint (`/chat/completions` with streaming) or an Anthropic Messages endpoint works through the same settings, from the environment or an `--env-file`:

| Setting | Meaning |
| --- | --- |
| `GM_BASE_URL` (or `--base-url`) | the API root, for example `https://api.example.com/v1`; https, or http on localhost |
| `GM_API_KEY` | sent as `Authorization: Bearer` (`x-api-key` for Anthropic); `OPENROUTER_API_KEY` is read when it is unset |
| `GM_MODEL` (or `-m`) | the model id as the provider spells it; `auto` needs a `/models` list |
| `GM_PROVIDER` | the name errors and `gm check` show; defaults to the base URL's host (`openrouter` for OpenRouter) |
| `GM_PROTOCOL` | `openai-chat-completions` (default) or `anthropic-messages` |
| `GM_DESKTOP_MODEL` | the model Freefall plans [whole desktop tasks](#graphical-programs) with, when gm starts it; `GM_MODEL` when unset |
| `GM_EFFORT` | `low`, `medium`, `high` or `xhigh`, sent as `reasoning_effort`; unset sends none |
| `GM_MAX_TOKENS` | the most tokens one reply may use, reasoning included, sent as `max_tokens` with either protocol; default 16384. A provider that caps a model lower answers HTTP 400, and the error says to set this |

```console
$ cat provider.env
GM_BASE_URL=https://api.example.com/v1
GM_API_KEY=...
GM_MODEL=vendor/model-name
$ gm check --env-file provider.env
gm ready: api.example.com/vendor/model-name (openai-chat-completions); key set; ...
$ gm -p --scope full --env-file provider.env "summarize this directory"
```

Every request streams (`stream: true`), so a model that only answers streamed requests works, and a provider's refusal is shown with its own message, for example `api.example.com answered HTTP 402: ...`.

## How a session works

- With `--scope full` the model is offered one tool, `run_code`. Every other tool is a verb inside it: `await read_file({ path: 'src/index.js' })`, `await Bash({ command: 'npm test' })`. `--surface all` offers each tool at top level instead.
- Inside `run_code` a host verb (`fs_*`, `row_*`, `tdd_*`, `process_info`, `verify_claim`) never throws: it resolves to `{ ok: true, ...fields }`, or `{ ok: false, code, error }`. A tool verb (`Bash`, `read_file`, `edit_file`, ...) resolves to its result text and throws when the tool fails; `Bash`'s text is JSON with `state` (`completed`, `failed` for a nonzero exit, `stopped` at a timeout) and `exit_code`. `read_file({ path, raw: true })` resolves to the file's exact text, without line numbers.
- The permission mode decides what asks first: `yolo` (default) runs everything, `auto` asks before shell and code and before the superagent root's `instruct` (a peer runs shell and code), `ask` also asks before writes and before `start` and `stop`. Questions are asked one at a time. `gm -p` cannot ask, so a gated call is denied, and when any call was denied it names them on stderr and exits 77.
- Each turn is saved. `gm -c` continues the latest session in this directory, `gm -r <id>` continues a named one, `gm sessions` lists them. Sessions are kept under `~/.gm/projects/`.
- Subagents (`Agent`) take a coder, explore or plan profile, and report back to the main session.

## What every run does on its own

- **Rows.** A turn cannot finish while a row it opened is still open. `row_add({ text })` opens one and `row_done({ id })` closes it; the refusal names each open row.
- **Test area.** `tdd_begin`, `tdd_add({ name, body, keep })`, `tdd_run` and `tdd_clean` work in `.gm-ephemeral-<run>/` in the project root, which is added to `.gitignore` as `.gm-ephemeral-*/`. It is a hidden folder, so a bare `node --test` does not run its files. `tdd_run` names each failing file with the tail of its output. A test imports project code as `../<path>`, as one in `test/` does, and a kept test that passed moves into `test/` unchanged at finish. A turn cannot finish while an unmarked file is left there, and the refusal names it; files written in the area never need the changed-file check.
- **Verified.** A changed file must be checked after its last write, or the turn cannot finish and the refusal names it and says how to clear it. By default (`readback`) either a successful read of that file after its last write (`read_file`, `fs_read`) or any Bash call that succeeds (exit 0) or a passing test run after it counts; a removal needs no check. So a note or a config file with nothing to run costs one read, not three refusals. `--verification run` (the Node CLI), `verification: 'run'` (`createGmSession` option) or `host.verification = 'run'` restores the strict rule where a read does not count; a host with no Bash tool falls back to `readback`. `off` never blocks a finish on a changed file. After 3 refusals the turn ends and the log records `finish-forced`.
- **Orphans.** When the run ends, any process its Bash calls left running is stopped by its pid, and the stop is logged.
- **Audit prompt.** Every session runs under the audit prompt; `host.auditor = false` turns it off.
- **Run log.** Every turn appends its events to a JSON-lines file under `~/.gm/projects/<dir>/sessions/runs/`: the task, steps, rows, refusals, quarantined items, the settled test area, stopped orphans and the final answer, which is the turn's witness.
- **Quarantine.** A failed argument or a failed batch item is recorded by name, and the other items still complete.
- **Housekeeping.** An empty test area is removed after each step, and the removal is logged.

## Gate and dispatch

- `gm gate run <label> -- <command>` runs a command as a ticket. The label starts with the project's folder name. A label that already passed with the same command, in the same project folder, on the same tree (the commit plus any uncommitted or untracked changes) prints `CACHED` and runs nothing; outside git, with no `--tree`, nothing is cached. `--detach`, `gm gate wait` (which prints the ticket's output, then `<id> <status> <exit>`), `gm gate stop`, `gm gate list` and `gm gate history` (both with a header line and each ticket's id) manage tickets, foreground or detached; `gm gate --help` prints the usage, and `GM_GATE_SLOTS` bounds how many run at once.
- `gm superagent` dispatches peer folders, each with its own saved session: `start`, `instruct`, `status`, `journal`, `stop`, `cycle`, `watch`, `house`. A peer whose saved session is missing is refused, never restarted fresh. The root agent (`gm`, `gm -p`, the default `--scope superagent`) is offered seven tools, `list_projects`, `start`, `status`, `instruct`, `journal`, `stop` and `cycle`, and no shell or file tool: it does every file, git and gate step through a peer, and its rules and environment prompt say so. Instructs to different peers in one step run at the same time.

## Graphical programs

`desktop` is a `run_code` verb that sees and operates the graphical programs of the computer through [Freefall](https://github.com/walidboulanouar/freefall), an open-source program for macOS, Windows and Linux that checks every action and asks the user before it sends, deletes or pays.

```js
await desktop({ op: 'observe' });                                      // the size and mode of the screen; the model gets the picture
await desktop({ op: 'act', lines: ['click 412 88', 'type "hello"'] });  // what became of each line, and the new picture
await desktop({ op: 'run_task', text: 'close the update window' });    // Freefall's own model does it
```

Each answer is JSON text, so a body that uses it calls `JSON.parse`. Where Freefall can read the program, `observe` and `act` also list its `elements`, such as `#3 button "Save"`, which `press #3`, `type #3 "text"` and `focus #3` act on. The other ops are `task_status`, `tasks`, `stop` and `set_mode`. Any agent with a shell has the same as commands: `gm desktop observe` writes the picture to a file and prints its place and size, `gm desktop act 'click 412 88'` runs lines, and `gm desktop` alone lists the rest. `gm mcp` returns the picture as MCP image content.

On a Mac, open the Freefall app. On Linux, gm needs `freefall` and a `freefall-linux` that can stay connected on PATH, which the released programs do not: [thebird](https://github.com/AnEntrypoint/thebird-almostnode)'s `node scripts/freefall.mjs install` builds them from a pinned version. `GM_DESKTOP_APP` names the one program that the client it starts may act on (Freefall's background mode, which acts on elements only); without it the screen is only looked at (dry run). The Windows preview connects only while it runs a task typed into it, so gm finds no screen there.

The Freefall app that is open is used as it is, with its own model, mode and safety settings. When nothing answers, gm runs `freefall serve` from PATH, and on Linux `freefall-linux` with it, and waits up to 120 s for the two to connect. The brain it starts plans whole tasks with gm's model: set `GM_DESKTOP_MODEL` to use another model of the same provider, one that can see pictures. A task may take 25 answers of up to 8000 tokens each, because a model that thinks first ends without a word at Freefall's own limit of 600; `FREEFALL_MAX_TURNS` and `FREEFALL_MAX_TOKENS` change that. The key is only in the environment of that program, and its output is in `~/.gm/freefall-<port>.log`. `FREEFALL_PORT` names another port than 8765. With the model `auto`, Freefall uses its own model settings.

The screen goes to the model of the session, and for `run_task` to the model of Freefall. A model that takes no pictures is told that one was left out; it can still use `run_task`.

`gm-lib/node/freefall` exports the client for other programs: `createFreefall({ home, port, start, startMs, clientMs })` returns `call(op, args, { signal })`, and `runDesktop(call, input, { signal, waitMs })` runs one op of the tool. The package root exports `runDesktop`, `createDesktopTool`, `DESKTOP_TOOL` and `DESKTOP_MODES` too, for a web page that reaches Freefall through a program on the computer.

## Using it from Node

```js
import { createGm } from 'gm-lib';
import { createNodeHost, loadNodeSettings } from 'gm-lib/node';

const gm = await createGm({ provider: loadNodeSettings(), host: createNodeHost({ root: process.cwd() }) });
console.log(await gm.run('list the TODOs in src'));
gm.close();
```

A host supplies the file, shell and model transport. `createNodeHost` uses the real filesystem and `bash`; a browser host uses its own. `extraTools` adds tools, which the model reaches as `run_code` verbs under the default surface.

## Event sources and triggers

A session has one event bus (`session.events`). The agent subscribes with `events_on`, cancels with `events_off` and lists with `events_list`; its instructions list every registered source with its fields and an example, so the agent can wire its own triggers.

```js
await events_on({ source: 'timer', every: '10m', action: { type: 'prompt', prompt: 'check the tab again' } });
await events_on({ source: 'tool-failure', filter: { tool: 'Bash' }, action: { type: 'notify', message: 'a shell command failed' } });
```

An action is `{ type: 'prompt', prompt }` (the prompt runs as a new turn, or steers the running one), `{ type: 'run_code', body }` or `{ type: 'notify', message }`. A filter matches event fields: a string is a substring, anything else must be equal.

Built-in sources: `timer` (`every`, `at` or `daily: 'HH:MM'` in local time), `idle` (`after`: once, after that long with no agent activity), `turn-end`, `tool-failure`, `rate-limit`, `model-change` and `subagent-done`.

A host registers its own sources with a definition, and gives them to the session either as `createGmSession({ eventSources: [...] })` or as `host.eventSources`:

```js
const source = {
  name: 'tab-title',                              // lowercase letters, digits and dashes
  description: 'A browser tab title changed.',    // shown to the agent
  fields: { value: { type: 'string', description: 'the new title' } },
  example: 'events_on({ source: "tab-title", filter: { value: "Marrow" }, action: { type: "prompt", prompt: "read the tab" } })',
};
const session = await createGmSession({ host, settings, eventSources: [source] });
session.addEventSource(source); // or register one later, when a panel or tab appears
session.events.emit('tab-title', { value: 'Marrow chat' }); // the host fires its source
```

A source registered later is in the agent's instructions from the next turn, and `events_sources()` lists what is registered now. A host with no session in hand, or that must fire between sessions, uses the event hub below.

Subscriptions persist in `<session folder>/events.json`, through the host's `fsOp`, and survive a reload. Every firing is appended to `events.json.log`, which rotates to `events.json.log.1` at 1 MB. A source fires at most 10 times a minute per subscription and 60 times a minute in all, and an identical event within a second is fired once. The bus is also exported for hosts that run their own loop: `createEventBus`, `createSourceRegistry`, `sourceInstructions`.

The file is a store shared by every bus and window over the same folder, so no instance saves its own list:

- Every change (`events_on`, `events_off`, a tick's fire counts, a one-shot completing) is a transaction: take the host's `withLock(key, work)` when it has one (the Node host uses a lock file next to `events.json`; the browser host a Web Lock named `gm-store:<path>`) and an in-process queue, re-read the file, merge this instance's pending changes into it, and write. Entries this instance did not explicitly remove are never dropped. Per entry, `fired`, `lastFiredAt` and `nextAt` take the larger value (a stale instance cannot rewind progress), the rest comes from the higher `rev`.
- The write is atomic: a temp file `events.json.tmp-<n>` renamed over `events.json`; the previous contents are copied to `events.json.bak` first. A write cut off by an unload leaves the old file whole.
- `events_off` is the only removal path (a one-shot timer is removed after it fires). Each removal is a tombstone in the file's `removed` list (the last 200) and a line `{"kind":"removed","sub":"<id>","reason":"events_off"}` (or `"one-shot fired"`) in `events.json.log`. Another instance that still holds the entry drops it at its next transaction instead of saving it back.
- A file that cannot be read fails loud and saves nothing: a read or filesystem error rejects the call and the next call tries again. A file that does not parse after three reads is copied to `events.json.corrupt-<ms>`, logged as `corrupt`, announced through `host.notify`, and replaced by `events.json.bak` when that parses (else by an empty list, with the copy kept); `bus.status().corruptCopy` holds the copy's path.
- Integrity: ids this instance saw on disk that are missing at its next transaction, and (when a bus loads or `hub.start()` reloads) ids in `events.json.bak` that are missing now, with no tombstone and no `removed` line in the log (and, for a one-shot, no `fired` line), are logged as `{"kind":"lost-entry","sub":"<id>","restoredFrom":"memory"|"events.json.bak"}` and put back. A removal by a build without these tombstones looks the same and is undone; that is the price of never losing a timer.
- `list()`, a tick that has something due, and a tick more than `limits.syncMs` (5 s) after the last read re-read the file, so the window that runs the clock sees what another window added and a window that is queued lists what the ticking one advanced. `fsOp` calls for these files carry `fresh: true`; a host whose filesystem is cached per window must serve those reads from durable storage (thebird's page does).

## Hosts: firing sources and waking the agent

A host is the page or program around the session. It has three jobs, all through one object, the event hub (`createEventHub`): register its own sources, push occurrences into them from anywhere (a terminal exit, a file change, a page event in a browser), and decide how a due or fired subscription wakes the agent when no session is open.

```js
import { createEventHub, createGmSession } from 'gm-lib';

const hub = createEventHub({
  host,                          // the same host the sessions use; subscriptions live in <session folder>/events.json
  settings,                      // used to resume a saved session when an event wakes it
  eventSources: [source],        // or hub.addSource(source) at any time; hub.removeSource(name) when a panel closes
  sessionOptions: { interactive: false },
  // openSession: async ({ sessionId, hub }) => session,  // optional: how a closed session is opened
  // wake: async (request) => {},                         // optional: replaces the whole wake (see below)
  // onError: (error, request) => {},                     // a wake that failed; the default calls host.notify
});
host.eventHub = hub;             // sessions take it from the host, or pass createGmSession({ hub })
await hub.start();               // ticks every second (intervalMs), unref'd; hub.stop() / await hub.close()

await hub.emit('terminal-exit', { code: 1 });   // fire a source from outside any turn
```

- `hub.emit(source, event)` returns the ids of the subscriptions that fired. It works with no session open, throws for a source nobody registered (a typo is not silently dropped), and returns as soon as the actions are started: a `prompt` action does not hold the caller for the model turn. `await hub.idle()` waits for the wakes in flight. `session.emitEvent(source, event)` is the same call for a session without a hub, and `await session.eventsIdle()` its `idle`.
- A subscription remembers the session that created it. When it is due or fired: an open session that owns it takes the prompt (a turn already running is steered with it, one that is starting queues it); otherwise the hub opens that session, runs the prompt as a new turn, and closes it again. A wake for a session that no longer exists fails loud (`onError`, `host.notify`, a `wake-failed` line in `events.json.log`) and never starts a fresh session. A subscription from an older file with no owner goes to any open session, else the latest saved one, else a fresh one. `notify` actions never open a session: they call `host.notify`.
- The default wake calls `openSession({ sessionId, hub })`, which by default is `createGmSession({ host, settings, hub, resume: sessionId ?? 'latest', ...sessionOptions })`. A Node host uses that as it is. A browser host that has its own UI session passes `wake(request)` instead: `request` is `{ kind: 'prompt' | 'run_code', session, sub, source, event, text | body, open }` (`open()` opens the session the default way), and it is called only when no open session owns the subscription.
- The 10 minute schedule: `schedule_add({ every: '10m', prompt })` is a timer subscription. With the hub started, the prompt runs as a new turn of the session that scheduled it every 10 minutes, whether or not that session is open. A schedule that came due while nothing ran fires once on `start()`, not once per missed interval, then continues on its cadence from that moment. `start()` first re-reads `events.json`, so a hub that waited behind another process (a second window) begins from what the other one saved. A tick whose action throws still saves the advanced `nextAt` and fire count, runs the other due subscriptions, logs `action-failed` in `events.json.log` and then rethrows (a one-shot `at` timer stays armed and retries on the next tick). Several hubs or windows over one folder are safe (see the store rules above); still run the clock in one of them: `hub.queued()` marks a hub that waits behind another, and `events_list` rows carry `ticker` (`this-window`, `another-window` or `stopped`) so the agent can tell an armed timer that nobody is ticking from one that fires.
- `idle` subscriptions use one activity clock for the whole hub.
- On the Node host, `gm events watch` in a project folder runs a hub for it until Ctrl-C (`--once` runs what is due and exits, for cron), waking the saved sessions that own the due subscriptions; `runEventsWatch` from `gm-lib/node` is the same thing for code.

### One table for a host's sources

`defineSources(table, { emit })` (also from `gm-lib/browser-core`; one dependency-free file, `src/core/event-sources.js`) turns one table of sources into everything a host needs. A row is `{ about, extra, types, example }`: `types` maps each event type to `[kind, meaning]`, `extra` maps each extra field to `[kind, meaning]`, `example` is `{ type, filter, prompt }`.

```js
const sources = defineSources({
  files: { about: 'A file was written or removed.', extra: {}, types: { write: ['string', 'the path'], remove: ['string', 'the path'] }, example: { type: 'write', filter: { type: 'write', value: '/notes/' }, prompt: 'read the note' } },
}, { emit: (source, event) => hub.emit(source, event) });
createEventHub({ host, settings, eventSources: sources.definitions() });   // or sources.definitions(['files'])
sources.fire('files', 'write', '/notes/a.md', { tab: 'one' });            // emits { type, value, ...extra } after checking source and type
hub.addSource(sources.define('tabs', row));                                // a source added later; throws when the name exists
```

- `definitions(names?)` are registry definitions (`sourceInstructions(createSourceRegistry(definitions))` lists them for the model); `names()` lists the sources; `check(source, type)` throws for an unknown source or a type the source does not have; `fire(source, type, value, extra)` checks, then returns what `emit(source, { type, value, ...extra })` returns.
- `matchesFilter(filter, event)` is the hub's filter (a string is a substring of the field, anything else must be equal) and `matchesTrigger({ type, match }, event)` is the form a desktop rule takes: the same type and `match` a substring of `value`.

## From an MCP client

`gm mcp` serves three tools over stdio as a standard MCP server: `run_code` (a JavaScript body with the verbs in scope), `desktop` ([the graphical programs](#graphical-programs), with the screen as a picture) and `finish` (ends the run with a witness; refused while a row is open or a changed file is unverified, and the refusal names each one). Add it to a client as a stdio server whose command is `gm` with the argument `mcp`, run from the project directory.

`mcpServer({ info, tools, protocolVersion })` (from `gm-lib` and `gm-lib/browser-core`; one portable file, `src/core/mcp-server.js`) is the JSON-RPC core behind `gm mcp`, for any host that owns its own transport. `tools` maps a name to `{ description, input, run(args) }`; a string result is the tool's text and anything else is sent as JSON, and a throw becomes an `isError` result `{ error, ...error.detail }`. It returns `{ list, summary, dispatch, handle }`: `dispatch(message)` answers `initialize`, `ping`, `tools/list` and `tools/call` (`null` for a `notifications/*` message), and `handle(body)` also takes a JSON-RPC batch.

## Updating and uninstalling

```sh
npm install -g github:AnEntrypoint/gm-lib   # update: run the install again
npm uninstall -g gm-lib                     # uninstall
rm -rf ~/.gm                                # also remove saved sessions, runs, gate and superagent state
```

## Troubleshooting

- `gm: no prompt given`: pass the prompt after `-p`, or pipe it on stdin.
- `answered HTTP 401` or `answered HTTP 403` without a limit message: the key is wrong or lacks access. `gm check` shows whether a key is set; it never prints it.
- `Key limit exceeded`: the key has no credit for that model. gm moves to the next fallback model, or to a free model under `auto`.
- `answered HTTP 429`: the provider is rate limiting. gm waits and retries the same model a bounded number of times.
- `saved session <id> not found; refusing a fresh start`: the session file was removed. Start a new session with `--session <id>` or continue another with `-r`.
- `gm gate: label must start with <folder>-`: rename the label to start with the project folder's name.

## Testing with a scripted provider

`gm-lib/testing` (Node only, `src/testing/fake-provider.js`) is the scripted OpenAI-compatible SSE provider the tests use. `scriptedProvider(steps)` returns `{ fetch, requests }`, a `fetch` to give a host; `startProviderServer(steps)` serves the same script over local HTTP (CORS open) and returns `{ url, requests, close }`. `steps` is an array with one step per request, or a function `(body, index) => step` that answers every request. A step is `{ text, tools: [{ name, args, id }], usage }` (`usage` defaults to a count that grows with the request), `{ status, error }` for a failure, or a function of the request body. A request with no step gets `out of script`. Each recorded request is `{ url, body, headers }`; `requestView({ body, headers })` (`headers` optional, so a step function can pass `{ body }`) reduces a request to `{ authorization, model, tools, messages: [{ role, text, toolCalls }] }`. `fakeSettings(overrides)` is a matching settings object and `toolMessages(body)` lists a body's tool messages.

## Development

```sh
npm test                                   # node --test: scripted provider, CLI, gate, superagent, run ledger
npm run check                              # syntax, no comments, portable imports
node scripts/witness-live.mjs path/to/.env # live run against OpenRouter; the proxy and CA variables of the caller reach the run
```
