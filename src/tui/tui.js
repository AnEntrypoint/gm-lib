import { runEvents, degenerate } from '../core/run-events.js';
import { messageOf } from '../core/common.js';
import { createGmSession } from '../core/agent.js';
import { helpText, resolveSubmission } from './commands.js';
import { renderFrame } from './footer.js';
import { createEditor } from './input.js';
import { gmSettings, modelLabel } from '../core/provider.js';
import { createHandlers } from './tui-commands.js';
import { publishGmStatus } from '../core/status.js';
import { createTranscript } from './transcript.js';
import { expandFileRefs, workspaceFiles } from '../core/refs.js';

const HISTORY_KEY = 'thebird.gm.history';
const HISTORY_LIMIT = 500;

export const storageHistory = (storage = globalThis.localStorage, key = HISTORY_KEY) => ({
  load() {
    try {
      const value = JSON.parse(storage?.getItem(key) ?? '[]');
      return Array.isArray(value) ? value.filter((entry) => typeof entry === 'string') : [];
    } catch {
      return [];
    }
  },
  save(history) {
    try {
      storage?.setItem(key, JSON.stringify(history.slice(-HISTORY_LIMIT)));
    } catch {}
  },
});

const navigatorClipboard = (text) => globalThis.navigator?.clipboard?.writeText?.(text).catch(() => {});

let active = null;

export const feedGmTui = (data) => {
  if (!active) return false;
  active.feed(data);
  return true;
};

export const interruptGmTui = () => {
  if (!active) return false;
  active.feed('\x03');
  return true;
};

export const resizeGmTui = (cols, rows) => {
  if (!active) return false;
  active.resize(cols, rows);
  return true;
};

export async function runGmTui(term, { settings = gmSettings(), resume = null, initial = '', onSession = () => {}, history = storageHistory(), clipboard = navigatorClipboard, permissionMode, extraTools, profiles, light = false } = {}, host) {
  const root = host?.workspace ?? '/workspace';
  const write = (text) => term.write(text);
  let session = null;
  let running = false;
  let frame = null;
  let cols = term.cols;
  let rows = term.rows;
  let finish = () => {};
  const finished = new Promise((resolve) => {
    finish = resolve;
  });
  const transcript = createTranscript({ write, cols, light, root });
  const editor = createEditor({ history: history.load(), cols });
  const startedTools = new Map();
  const streamingCalls = new Set();

  const refreshFiles = () => workspaceFiles(host.fsOp, root).then((files) => editor.setFiles(files), () => {});

  const eraseCode = () => (frame ? `\r${frame.cursorRow ? `\x1b[${frame.cursorRow}A` : ''}\x1b[J` : '');

  const erase = () => {
    write(eraseCode());
    frame = null;
  };

  const paint = () => {
    if (running || !session) return;
    const provider = session.model();
    const next = renderFrame({
      input: editor.render({ cols }),
      cols,
      rows,
      model: provider.model,
      effort: session.effort(),
      modelSupportsEffort: true,
      mode: session.permissions.mode,
      planMode: session.planMode(),
      sessionTitle: session.title(),
      usage: { used: session.usage.lastInputTokens },
      budget: runEvents.snapshot().budget,
      editorState: editor.state(Date.now()),
    });
    const up = next.rows.length - 1 - next.cursorRow;
    write(`\x1b[?2026h\x1b[?25l${eraseCode()}${next.rows.join('\r\n')}${up > 0 ? `\x1b[${up}A` : ''}\r\x1b[${next.cursorCol}G\x1b[?25h\x1b[?2026l`);
    frame = { cursorRow: next.cursorRow };
  };

  const say = (text, tone = 'information') => {
    erase();
    transcript.notice(tone, text);
    transcript.finish();
    paint();
  };

  let turnText = '';
  let halted = false;
  const onEvent = (event) => {
    runEvents.record(event);
    if (halted && event.type === 'text_delta') return;
    if (event.type === 'transport.budget') {
      runEvents.setBudget(event.budget);
      paint();
    }
    if (event.type === 'text_delta') {
      turnText += event.delta;
      transcript.assistantDelta(event.delta);
      if (degenerate(turnText)) {
        halted = true;
        session.abort();
        transcript.notice('warning', 'the model repeated itself, so the turn was stopped');
        runEvents.record({ type: 'warning', text: 'degenerate output: the turn was stopped' });
      }
    } else if (event.type === 'reasoning_delta') transcript.reasoningDelta(event.delta);
    else if (event.type === 'tool_args_delta') {
      const key = event.id ?? `index-${event.index}`;
      if (!streamingCalls.has(key)) {
        streamingCalls.add(key);
        transcript.notice('information', `writing ${event.name ?? 'a tool'} arguments`);
      }
    } else if (event.type === 'tool_start') {
      startedTools.set(event.id, event.input);
      transcript.toolStart({ id: event.id, name: event.name, input: event.input });
    } else if (event.type === 'tool_end') {
      transcript.toolEnd({ id: event.id, name: event.name, input: startedTools.get(event.id), content: event.content, isError: event.isError });
      startedTools.delete(event.id);
    } else if (event.type === 'user_message') transcript.userMessage(event.text);
    else if (event.type === 'transport.start') {
      turnText = '';
      halted = false;
    }
    else if (event.type === 'transport.retry') transcript.notice('information', `${event.error}: waiting ${Math.round((event.waitMs ?? 0) / 100) / 10}s`);
    else if (event.type === 'transport.fallback') transcript.notice('warning', `model ${event.from} failed, trying ${event.to}`);
    else if (event.type === 'model.selected') transcript.notice('information', `model ${event.model}: ${event.reason}`);
    else if (event.type === 'turn_end') {
      turnText = '';
      transcript.assistantEnd();
    }
  };

  const newSession = () => {
    session.reset();
    onSession(session.id);
    erase();
    write('\x1b[2J\x1b[3J\x1b[H');
    transcript.reset();
    transcript.welcome({ name: 'gm' });
    transcript.finish();
    paint();
  };

  const commands = createHandlers({
    session: () => session,
    say,
    newSession,
    prompt: (text) => runPrompt(text),
    host,
    clipboard,
    helpText: () => helpText({ cols, supportedOnly: true }),
    quit: () => {
      erase();
      finish(0);
    },
  });
  const handlers = commands.handlers;

  const runCommand = async (submission) => {
    const handler = handlers[submission.command.handler];
    if (!handler) {
      say(`${submission.name} is not available in this gm`, 'warning');
      return;
    }
    await handler(submission.args ?? '');
  };

  const runPrompt = async (text) => {
    erase();
    running = true;
    editor.setBusy(true);
    publishGmStatus({ state: 'running', activity: 'thinking' });
    transcript.userMessage(text);
    transcript.thinking();
    try {
      await session.prompt(await expandFileRefs(text, host.fsOp));
    } catch (error) {
      if (error?.cancelled) transcript.cancelled();
      else transcript.error(messageOf(error));
    }
    running = false;
    editor.setBusy(false);
    refreshFiles();
    transcript.finish();
    paint();
  };

  const submit = async (action) => {
    const submission = action.submission ?? resolveSubmission(action.text);
    history.save(editor.state().history);
    if (submission.kind === 'command') await runCommand(submission);
    else if (submission.kind === 'unknown-command') say(`unknown command ${submission.name}; /help lists them`, 'warning');
    else await runPrompt(action.text);
  };

  const act = (action) => {
    if (action.type === 'submit') submit(action).catch((error) => say(messageOf(error), 'error'));
    else if (action.type === 'steer') session.steer(action.text);
    else if (action.type === 'interrupt') session.abort();
    else if (action.type === 'exit') {
      erase();
      finish(0);
    } else if (action.type === 'notice') say(action.text);
    else if (action.type === 'redraw') {
      erase();
      write('\x1b[2J\x1b[H');
      paint();
    } else if (action.type === 'open-model-picker') handlers.model('list');
    else if (action.type === 'open-effort-picker') handlers.effort('');
    else if (action.type === 'open-sessions') commands.sessions();
    else if (action.type === 'copy' || action.type === 'cut') clipboard(action.text);
  };

  const feed = (data) => {
    const { actions, changed } = editor.feed(data, Date.now());
    actions.forEach(act);
    if (changed && !running) paint();
  };

  const resize = (nextCols, nextRows) => {
    cols = nextCols;
    rows = nextRows;
    editor.resize(nextCols);
    transcript.setCols(nextCols);
    if (!running) paint();
  };

  try {
    session = await createGmSession({ host, settings, resume, onEvent, ...(permissionMode ? { permissionMode } : {}), ...(extraTools ? { extraTools } : {}), ...(profiles ? { profiles } : {}) });
  } catch (error) {
    erase();
    transcript.error(`gm: ${error?.message ?? error}`);
    transcript.finish();
    return 1;
  }
  onSession(session.id);
  refreshFiles();
  active = { feed, resize };
  publishGmStatus({ cols: term.cols, rows: term.rows, exitCode: null });
  write('\x1b[?2004h');
  transcript.welcome({ name: 'gm' });
  transcript.notice('information', `${modelLabel(session.model())} · session ${session.id}${session.resumed ? ' (resumed)' : ''}`);
  transcript.finish();
  paint();
  if (initial) {
    editor.setText(initial);
    feed('\r');
  }
  try {
    return await finished;
  } finally {
    onSession(null);
    active = null;
    write('\x1b[?2004l\r\n');
    session.close();
    publishGmStatus({ state: 'idle', activity: null, exitCode: 0 });
  }
}
