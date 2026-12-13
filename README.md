# gm-lib

The gm coding agent as a library, and `gm`, a terminal CLI for Node 22 or newer.

gm-lib is the agent from [thebird](https://github.com/AnEntrypoint/thebird) without the browser page around it. It contains the provider client (OpenAI-compatible chat completions and Anthropic messages, both streamed), sessions, the tool loop, permissions, AGENTS.md instructions, subagents, undo and rewind, and the terminal TUI. File access, the shell, `fetch` and terminal I/O come from a host adapter. The package ships a Node adapter and the browser adapter that thebird uses.

## CLI

```sh
npm install -g github:AnEntrypoint/gm-lib
export OPENROUTER_API_KEY=...        # or: gm --env-file path/to/.env
gm                                   # interactive TUI in the current directory
gm -p "summarize this repo"          # one turn, print the answer, exit
gm -c                                # continue the latest session here
gm check                             # provider, model, workspace and tools
```

| Setting | Flag | Environment | Default |
| --- | --- | --- | --- |
| API key | `--env-file` | `OPENROUTER_API_KEY`, `OPENROUTER_KEY`, `GM_API_KEY` | none |
| Model | `-m` | `GM_MODEL` | `auto`: the strongest model the key can call |
| Base URL | `--base-url` | `GM_BASE_URL` | `https://openrouter.ai/api/v1` |
| Protocol | | `GM_PROTOCOL` | `openai-chat-completions` |
| Permission mode | `--permission-mode` | | `yolo` (`auto` and `ask` ask before shell or writes) |
| Tool surface | `--surface` | `surface` (host) | `code`: `run_code` is the only tool offered and every other tool is a verb; `all`: every tool is offered at top level |

Sessions are saved under `~/.gm/projects/<directory>/sessions`. gm never prints the key.

## Library

```js
import { createGm } from 'gm-lib';
import { createNodeHost, loadNodeSettings } from 'gm-lib/node';

const gm = await createGm({ provider: loadNodeSettings(), host: createNodeHost({ root: process.cwd() }) });
console.log(await gm.run('list the TODOs in src'));
gm.close();
```

A host is a plain object. Only `fsOp` and `bash` are needed for the tools to work:

| Field | Meaning |
| --- | --- |
| `fsOp(payload)` | file operations; `createFsOps(fs, { root })` builds one from any `node:fs`-shaped object |
| `bash(command)` -> `{ output, exitCode }`, `cancelBash()` | the shell |
| `fetch` | the transport for model requests (default `globalThis.fetch`) |
| `ask(question)` | answers permission prompts and `AskUserQuestion` |
| `workspace`, `home`, `sessionDir` | where the agent works, reads global rules, and saves sessions |
| `environmentPrompt`, `runtime`, `bashDescription` | what the model is told about the host |
| `runCode(payload, dispatch, signal)` | optional runner for `run_code` bodies |
| `extraTools` | more tools, or `(host) => tools`; `gatedIn: ['ask']` and `readOnly: true` set how they are gated and shared |
| `localState()`, `journal(entry)`, `processInfo()`, `version` | optional |

`runGmTui(term, options, host)` draws the TUI on anything with `cols`, `rows` and `write`, and takes keys through `feedGmTui(data)`. `gm-lib/node` wires it to `process.stdin` and `process.stdout`; `gm-lib/browser` wires the page (xterm) host, settings from `window.THEBIRD_GM`, and the thebird prompts.

## Entry points

- `gm-lib`: the portable core and TUI; imports no Node built-ins.
- `gm-lib/node`: `createNodeHost`, `loadNodeSettings`, `runNodeTui`, `runNodePrint`, `main`.
- `gm-lib/browser`: `createBrowserHost`, `createPageAsk`, `handleGmRequest`, `pageSettings`, `runPageTui` and the thebird prompts; imports no Node built-ins.

## Development

```sh
npm test                                         # node --test with a scripted fake provider
npm run check                                    # syntax, no comments, portable imports
node scripts/witness-live.mjs path/to/.env       # live gm -p and TUI run against OpenRouter
```
