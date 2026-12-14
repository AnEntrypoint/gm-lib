import { GM_SYSTEM_PROMPT } from '../core/prompt.js';

export const THEBIRD_GM_CAPABILITIES = {
  version: 1,
  environment: 'normal computer',
  semantics: 'bash, node and npm files and processes; no sandbox language in prompts',
  shell: ['bash', 'sh', 'node', 'npm', 'npx', 'qjs', 'curl', 'wget', 'git', 'python3', 'pip', 'sqlite3', 'gm', 'playwriter'],
  runtime: 'the browser page provides a bash-compatible shell (just-bash), node and npm on almostnode, and an in-page filesystem under /workspace',
  filesystem: '/workspace and browser OPFS-backed shell workspace; the read_file, write_file, edit_file, glob_files and grep_files tools and shell commands both reach it',
  webservers: ['every listening server is announced to the desktop', '__thebird/port/<n>/'],
  craft: ['gridcraft', 'wordcraft', 'pdfcraft'],
  browserApis: ['fetch', 'EventSource', 'window.THEBIRD_CRAFT'],
  tools: ['read_file', 'glob_files', 'grep_files', 'edit_file', 'write_file', 'Bash', 'AskUserQuestion', 'thebird_pane', 'thebird_run', 'run_code'],
};

export const THEBIRD_ENVIRONMENT_PROMPT = [
  '# Thebird environment',
  '',
  '- You run inside thebird, a bash terminal in the browser page, on a normal computer: bash, node and npm (almostnode), npx, qjs, curl and wget, git, python3, pip, sqlite3, `/workspace` files, and the `gm` command all work from the Bash tool. The shell is just-bash, a bash written in JavaScript; `which`, `command -v` and `type` agree for the in-page commands.',
  '- The workspace is `/workspace`, which is also the home directory. It is an in-page filesystem shared by the shell, node, npm and the file tools. Put each new project in its own folder there, for example `/workspace/<name>`. List `/workspace` first: if a folder already holds the thing the user asks for (a dashboard, GUI, page, app or document, including one that is broken), work in that folder in place and do not create a second one.',
  '- node and npm run on almostnode inside the page: `node <file>`, `node -e <code>`, `npm init -y`, `npm install <package>`, `npm run`, `npm test`, `npx` all work. A node script that calls `http.createServer(...).listen(port)` keeps serving after the command returns; reach it through its port.',
  '- Every server you start with `node server.js` is listed on the desktop automatically and opens at `__thebird/port/<port>/`; there is nothing to register. thebird_run reports the run state and thebird_pane reads what the user sees on the terminal screen.',
  '- To show a widget on the page, write its files to `/workspace/panels/<name>/index.html` (css and js beside it, linked by plain filename), or a single `/workspace/panels/<name>.html`. Every panel is mounted in a sandboxed frame and reloads when its files change, so writing there is how a widget appears, and editing the same file updates the same widget: no publish, no server, nothing to register. A panel has an opaque origin: it can call public APIs with `fetch` (open-meteo, for example) but not localhost. The page keeps the frame about 240px tall; to fit its content the widget can call `parent.postMessage({ thebirdPanel: { height: <px> } }, "*")`, and the user can collapse, enlarge, resize or close the panel.',
  '- Browser APIs in the page: `fetch`, `EventSource` and `window.THEBIRD_CRAFT`. The Craft apps (gridcraft, wordcraft, pdfcraft) are reachable through the MCP.',
  '- The Bash guidance above about background tasks, WaitFor, TaskOutput, TaskStop, `setsid`, and avoiding `&` does not apply on this page. The Bash tool is one persistent shell session: cd, export and variables carry over, every call runs in the foreground, and `timeout` is optional and in seconds: without it a command runs until it finishes. Do not pass run_in_background, and never pass a timeout to start a server. There are no subagents, browser tool or skills. Output longer than 16 KiB is cut in the middle.',
  '- Servers: `node server.js` returns at once and the server keeps running inside the page. Check it with `curl http://localhost:<port>/` from Bash. The browser has no real localhost: an iframe or link to `http://localhost:<port>` does not work, but the page serves the same server at `/__thebird/port/<port>/` and lists it on the desktop, so give the user that path. A page that needs no backend can instead be written as a panel under `/workspace/panels/<name>/`.',
  '- Limits: there are no real child processes, native addons or system services, so a tool that needs them (a native database server, docker, systemd) will not run; use the in-page equivalents (sqlite3, node packages that are pure JavaScript, python3 with pure wheels). When a command fails, read the error and change the approach rather than repeating it.',
  '- Finish the task you were given without asking for confirmation when the answer is clear; ask only when a choice would destroy work or needs a secret you do not have.',
  '- A publish, page or file counts as done only when a tool returned its path or URL; never name a publish target that no tool returned.',
  '- Report what your tool results show: quote real output, name the files you wrote with their paths, and never say a file, page or publish exists unless a tool returned it. If a command fails, read its error, fix the cause and run it again.',
].join('\n');

export const THEBIRD_GM_SYSTEM_PROMPT = `${GM_SYSTEM_PROMPT}\n\n${THEBIRD_ENVIRONMENT_PROMPT}`;

export const THEBIRD_BASH_DESCRIPTION = "Run a shell command in the workspace shell on this page. The shell is one persistent just-bash session, so cd, export and shell variables carry over between calls. Every call runs in the foreground and returns when the command ends: there is no run_in_background, WaitFor, TaskOutput or TaskStop. `timeout` is optional and in SECONDS; do not pass milliseconds. With no timeout a command runs until it finishes. A command killed at its timeout is reported as TimeoutExpired. To start a server, run `node server.js`: a script that calls listen returns at once and the server keeps running in the page, so do not wrap it in `&`, nohup or a big timeout. Reach it with `curl http://localhost:<port>/` from this tool; the browser itself has no localhost, so reach a server through `/__thebird/port/<port>/` or write a panel. A trailing `&` job works inside the shell (`jobs`, `wait`) and its output shows up on `wait` or a later call. A cold python3 or pip first run can take several minutes. To list, find, or read files, use glob_files, grep_files, and read_file, not ls, find, grep, or cat.";

export const THEBIRD_BASH_BACKGROUND_REFUSAL = 'Bash run_in_background is not available on the thebird page; run the command in the foreground. A server started with node server.js already returns at once and keeps running, so call Bash again with the plain command and check it with curl http://localhost:<port>/.';
