import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { modelLabel, resolveProvider } from '../core/provider.js';
import { PERMISSION_MODES } from '../core/permissions.js';
import { loadNodeSettings, peerEnvironment } from './settings.js';

const SURFACES = ['code', 'all'];
const VERIFICATIONS = ['run', 'readback', 'off'];

const VERSION = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;

export const USAGE = `usage: gm [options] [prompt]
       gm -p <prompt>          run one turn, print the answer and exit
       gm sessions             list saved sessions for this directory
       gm check                show the provider, model and tools
       gm mcp                  serve run_code and finish over stdio as a standard MCP server
       gm superagent <verb>    dispatch peers: list, start, status, resume, instruct, journal, stop, cycle, decisions, house, watch
       gm desktop <op>         see and operate the graphical programs of this computer through Freefall: observe, act, run_task, task_status, tasks, stop, set_mode
       gm events watch [--once]  wake saved sessions when their schedules and event subscriptions fire; --once runs what is due and exits

options:
  -p, --print <prompt>        non-interactive: one turn, then exit (reads stdin when no prompt is given)
  -c, --continue              continue the latest session in this directory
  -r, --resume <id>           continue a named session
  -m, --model <id>            model id (default GM_MODEL, else auto)
      --base-url <url>        provider base URL (default GM_BASE_URL, else OpenRouter)
      --env-file <path>       read OPENROUTER_API_KEY and GM_* settings from a .env file
      --cwd <dir>             workspace directory (default the current directory)
      --permission-mode <m>   ${PERMISSION_MODES.join(', ')} (default yolo)
      --surface <s>           code: run_code is the only tool offered, every other tool is a run_code verb (default); all: every tool is offered
      --verification <v>      how a changed file is verified before a turn may finish: readback (default: read it back, or run a command that exits 0), run (a command that exits 0 or a passing test run), off
      --session <id>          with -p: start a new session with this id; refused when it exists
      --scope <s>             superagent (default): the root offers only the superagent tools; full: the root offers every tool
      --trace                 with -p, print each tool call to stderr
  -v, --version
  -h, --help`;

const VALUED = { '-p': 'print', '--print': 'print', '-r': 'resume', '--resume': 'resume', '-m': 'model', '--model': 'model', '--base-url': 'baseUrl', '--env-file': 'envFile', '--cwd': 'cwd', '--permission-mode': 'permissionMode', '--surface': 'surface', '--verification': 'verification', '--session': 'sessionId', '--scope': 'scope' };
const FLAGS = { '--once': 'once', '-c': 'continue', '--continue': 'continue', '--trace': 'trace', '-v': 'version', '--version': 'version', '-h': 'help', '--help': 'help' };

export const parseArgs = (argv, { valued = VALUED, flags = FLAGS, usage = USAGE } = {}) => {
  const options = { words: [] };
  for (let at = 0; at < argv.length; at++) {
    const arg = argv[at];
    const [name, inline] = arg.startsWith('--') && arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, undefined];
    if (valued[name]) {
      const value = inline ?? argv[at + 1];
      if (inline === undefined) at += 1;
      if (name === '-p' || name === '--print') {
        options.print = true;
        if (value !== undefined && (inline !== undefined || !value.startsWith('-'))) options.words.push(value);
        else if (value !== undefined) at -= 1;
        continue;
      }
      if (value === undefined) throw new Error(`gm: ${name} needs a value\n${usage}`);
      options[valued[name]] = value;
    } else if (flags[name]) options[flags[name]] = true;
    else if (arg.startsWith('-') && arg !== '-') throw new Error(`gm: unknown option '${arg}'\n${usage}`);
    else options.words.push(arg);
  }
  return options;
};

const readStdin = async (stdin) => {
  const decoder = new TextDecoder();
  let text = '';
  for await (const chunk of stdin) text += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
  return text + decoder.decode();
};

export const main = async (argv = process.argv.slice(2), { stdin = process.stdin, stdout = process.stdout, stderr = process.stderr, env = process.env } = {}) => {
  if (argv[0] === 'gate') return (await import('./gate.js')).runGateCommand(argv.slice(1), { root: process.cwd(), home: homedir(), env, stdout, stderr });
  if (argv[0] === 'mcp') return (await import('./mcp.js')).runMcpServer({ root: process.cwd(), home: homedir(), env, input: stdin, output: stdout });
  if (argv[0] === 'desktop') return (await import('./desktop.js')).runDesktopCommand(argv.slice(1), { env, home: homedir(), stdout, stderr });
  if (argv[0] === 'superagent') return (await import('./superagent.js')).runSuperagentCommand(argv.slice(1), { root: process.cwd(), home: homedir(), env, stdout, stderr });
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    stderr.write(`${error.message}\n`);
    return 2;
  }
  if (options.help || options.version) {
    stdout.write(options.help ? `${USAGE}\n` : `gm-lib ${VERSION}\n`);
    return 0;
  }
  if (options.permissionMode && !PERMISSION_MODES.includes(options.permissionMode)) {
    stderr.write(`gm: --permission-mode must be one of ${PERMISSION_MODES.join(', ')}\n`);
    return 2;
  }
  if (options.scope && !['full', 'superagent'].includes(options.scope)) {
    stderr.write('gm: --scope must be full or superagent\n');
    return 2;
  }
  if (options.sessionId && options.resume) {
    stderr.write('gm: --session and --resume cannot be used together\n');
    return 2;
  }
  if (options.surface && !SURFACES.includes(options.surface)) {
    stderr.write(`gm: --surface must be one of ${SURFACES.join(', ')}\n`);
    return 2;
  }
  if (options.verification && !VERIFICATIONS.includes(options.verification)) {
    stderr.write(`gm: --verification must be one of ${VERIFICATIONS.join(', ')}\n`);
    return 2;
  }
  const [{ createSessionStore }, { createGmSession }, { createNodeHost }, { runNodePrint }, { createSuperagent, createSuperagentTools }] = await Promise.all([import('../core/session.js'), import('../core/agent.js'), import('./host.js'), import('./print.js'), import('./superagent.js')]);
  const hostRoot = options.cwd ?? process.cwd();
  const settings = loadNodeSettings({ env, envFile: options.envFile ?? env.GM_ENV_FILE, overrides: { ...(options.model ? { GM_MODEL: options.model } : {}), ...(options.baseUrl ? { GM_BASE_URL: options.baseUrl } : {}) } });
  const hostOptions = { root: hostRoot, env, settings, superagentTools: () => createSuperagentTools(createSuperagent({ root: hostRoot, home: homedir(), env: peerEnvironment(env, options) })), ...(options.surface ? { surface: options.surface } : {}), ...(options.verification ? { verification: options.verification } : {}), scope: options.scope ?? 'superagent' };
  const resume = options.continue ? 'latest' : options.resume ?? null;
  const root = options.cwd ?? process.cwd();
  const [command] = options.words;
  try {
    if (!options.print && command === 'sessions' && options.words.length === 1) {
      const records = await createSessionStore(createNodeHost({ root, env })).list();
      stdout.write(records.length ? `${records.map((record) => `${record.id}  ${record.turns} turns  ${record.title}`).join('\n')}\n` : 'no saved sessions\n');
      return 0;
    }
    if (!options.print && command === 'events' && options.words.length === 2 && options.words[1] === 'watch') {
      return await (await import('./watch.js')).runEventsWatch({ host: createNodeHost({ ...hostOptions, scope: options.scope ?? 'full' }), settings, once: options.once === true, stdout, stderr });
    }
    if (!options.print && command === 'check' && options.words.length === 1) {
      const provider = resolveProvider(settings);
      const session = await createGmSession({ host: createNodeHost(hostOptions), settings, interactive: false });
      const names = session.offered();
      session.close();
      stdout.write(`gm ready: ${modelLabel(provider)} (${provider.protocol}); key ${settings.apiKey ? 'set' : 'missing'}; workspace ${session.workspace}; tools ${names.join(', ')}\n`);
      return 0;
    }
    if (options.print || !stdin.isTTY || !stdout.isTTY) {
      const prompt = options.words.join(' ').trim() || (stdin.isTTY ? '' : (await readStdin(stdin)).trim());
      if (!prompt) {
        stderr.write(`gm: no prompt given\n${USAGE}\n`);
        return 2;
      }
      const host = createNodeHost(hostOptions);
      return (await runNodePrint({ host, prompt, settings, resume, trace: options.trace === true, sessionId: options.sessionId ?? null, stdout, stderr, ...(options.permissionMode ? { permissionMode: options.permissionMode } : {}) })).exitCode;
    }
    const { createNodeTerminal, runNodeTui } = await import('./terminal.js');
    const terminal = createNodeTerminal({ input: stdin, output: stdout });
    const host = createNodeHost({ ...hostOptions, ask: terminal.ask });
    return await runNodeTui({ host, terminal, settings, resume, initial: options.words.join(' ').trim(), permissionMode: options.permissionMode });
  } catch (error) {
    if (error?.cancelled) {
      stderr.write('gm: cancelled\n');
      return 130;
    }
    stderr.write(`gm: ${error?.message ?? error}\n`);
    return 1;
  }
};
