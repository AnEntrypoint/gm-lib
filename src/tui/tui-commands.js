import { messageOf } from '../core/common.js';
import { EFFORTS, modelLabel } from '../core/provider.js';
import { PERMISSION_MODES } from '../core/permissions.js';

const LIST_LIMIT = 20;
const CORE_TOOLS = new Set(['read_file', 'glob_files', 'grep_files', 'edit_file', 'write_file', 'Bash', 'AskUserQuestion', 'run_code', 'Agent']);
const INIT_PROMPT = 'Look at this workspace and write or update AGENTS.md at its root: what the project is, how to run and check it, and the conventions you can see. Keep it short and factual.';

const onOff = (value) => (value ? 'on' : 'off');

export const createHandlers = ({ session: current, say, newSession, prompt, host, helpText, quit, clipboard = () => {} }) => {
  const sessions = async () => {
    const records = await current().store.list();
    say(records.length ? records.slice(0, LIST_LIMIT).map((record, at) => `${String(at + 1).padStart(2)}  ${record.id}  ${record.turns} turns  ${record.title}`).join('\n') : 'no saved sessions');
    return records;
  };
  const setMode = (mode) => {
    current().permissions.mode = mode;
    say(`permissions: ${mode}`, 'success');
  };
  const attempt = (run) => async (args) => {
    try {
      await run(args);
    } catch (error) {
      say(messageOf(error), 'error');
    }
  };
  const handlers = {
    help: () => say(helpText()),
    new_session: newSession,
    reset_session: newSession,
    quit,
    resume_session: async (args) => {
      if (!args) return void (await sessions());
      const records = await current().store.list();
      const target = /^\d+$/.test(args) ? records[Number(args) - 1]?.id : args;
      if (!target) return say('usage: /resume <id|n> (see the list above)', 'warning');
      await current().resumeSession(target);
      say(`resumed ${target} (${current().messageCount()} messages)`, 'success');
    },
    model: (args) => {
      const session = current();
      if (!args) return say(`model: ${modelLabel(session.model())}\neffort: ${session.effort()}`);
      if (args === 'list') {
        const known = Object.keys(session.model().models ?? {});
        return say(known.length ? known.join('\n') : 'this provider lists no models; use /model <id>');
      }
      session.setModel(args);
      say(`model: ${modelLabel(session.model())}`, 'success');
    },
    effort: (args) => {
      if (!EFFORTS.includes(args)) return say(`effort is ${current().effort()}; choose ${EFFORTS.join(', ')}`);
      current().setEffort(args);
      say(`effort: ${args}`, 'success');
    },
    status: () => {
      const session = current();
      say([`session ${session.id}${session.title() ? ` "${session.title()}"` : ''}`, `model: ${modelLabel(session.model())}`, `effort: ${session.effort()}`, `permissions: ${session.permissions.mode}`, `plan mode: ${onOff(session.planMode())}`, `messages: ${session.messageCount()}`].join('\n'));
    },
    version: () => say(host.version ?? 'gm'),
    usage: () => {
      const { turns, inputTokens, outputTokens, lastInputTokens } = current().usage;
      say(`turns: ${turns}\ninput tokens: ${inputTokens}\noutput tokens: ${outputTokens}\ncontext now: ${lastInputTokens} tokens`);
    },
    context: () => say(`${current().messageCount()} messages, ${current().usage.lastInputTokens} tokens in the last request`),
    copy: () => {
      const last = [...current().engine.messages].reverse().find((message) => message.role === 'assistant' && message.text);
      if (!last) return say('there is no assistant response to copy', 'warning');
      clipboard(last.text);
      say('copied the last assistant response', 'success');
    },
    permissions: (args) => (PERMISSION_MODES.includes(args) ? setMode(args) : say(`permissions: ${current().permissions.mode}\nchoose ${PERMISSION_MODES.join(', ')} with /permissions <mode>`)),
    auto_mode: () => setMode('auto'),
    yolo_mode: () => setMode('yolo'),
    allowlist: (args) => {
      const { allow } = current().permissions;
      if (args === 'clear') allow.clear();
      say(allow.size ? `always allowed: ${[...allow].join(', ')}` : 'nothing is always allowed');
    },
    undo: attempt(async () => {
      const files = await current().undoFiles();
      say(files.length ? `restored ${files.join(', ')}` : 'the last turn changed no file through write_file or edit_file', files.length ? 'success' : 'warning');
    }),
    rewind: attempt(async (args) => {
      const { turns, files } = await current().rewind(Number(args) || 1);
      say(turns ? `rewound ${turns} turn${turns === 1 ? '' : 's'}${files.length ? `, restored ${files.join(', ')}` : ''}` : 'nothing to rewind', turns ? 'success' : 'warning');
    }),
    diff: attempt(async () => say((await current().undo.diff()) || 'the last turn changed no file through write_file or edit_file')),
    init: () => prompt(INIT_PROMPT),
    compact: attempt(async () => {
      const { before, after } = await current().compact();
      say(`compacted ${before} messages into ${after}`, 'success');
    }),
    export_md: attempt(async () => say(`wrote ${await current().exportMarkdown()}`, 'success')),
    rename_session: attempt(async (args) => {
      if (!args) return say(`title: ${current().title() ?? '(none)'}; use /rename <title>`);
      await current().rename(args);
      say(`title: ${args}`, 'success');
    }),
    fork_session: () => say(`forked into ${current().fork()}`, 'success'),
    plan: (args) => {
      const next = args ? args === 'on' : !current().planMode();
      current().setPlan(next);
      say(`plan mode: ${onOff(next)}`, 'success');
    },
    memory: attempt(async () => {
      const root = host.workspace ?? '/workspace';
      const file = await host.fsOp({ op: 'read', path: `${root}/AGENTS.md` }).catch(() => null);
      say(file ? file.text : `no AGENTS.md in ${root} yet; /init writes one`);
    }),
    shell: attempt(async (args) => {
      if (!args) return say('usage: /shell <command>');
      const { output, exitCode } = await host.bash(args);
      say(`${String(output ?? '').trimEnd()}\n[exit ${exitCode}]`);
    }),
    mcp: () => {
      const names = current().tools().map((tool) => tool.name).filter((name) => !CORE_TOOLS.has(name));
      say(names.length ? `host tools: ${names.join(', ')}\nthey are offered to the model and to run_code as gm.<name>` : 'this host adds no tools beyond the core set');
    },
    doctor: () => {
      const session = current();
      const tools = session.tools().map((tool) => tool.name);
      say([`provider: ${modelLabel(session.model())}`, `tools: ${tools.length} (${tools.join(', ')})`, `file access: ${host.fsOp ? 'yes' : 'no'}`, `shell: ${host.bash ? 'yes' : 'no'}`, `can ask you: ${host.ask ? 'yes' : 'no'}`].join('\n'));
    },
  };
  return { handlers, sessions };
};
