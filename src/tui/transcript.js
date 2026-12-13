import { createMarkdownStream } from './markdown.js';
import {
  blockGapRows, describeCall, describeResult, footerGapRows, formatCancellation, formatNotice, formatThinking,
  formatToolGroup, formatUserBlock, formatWelcome, noticeKind, specFor,
} from './transcript-format.js';

const LIVE_ROW_LIMIT = 20;
const TRAILING_SGR = /(?:\x1b\[[0-9;]*m)+$/;

const up = (rows) => (rows > 0 ? `\x1b[${rows}A` : '');

const newlineTail = (text) => {
  const body = text.replace(TRAILING_SGR, '').replace(/\r/g, '');
  const count = /\n*$/.exec(body)[0].length;
  return { count, whole: count === body.length };
};

const cancelledChild = (child) => ({ ...child, desc: { ...child.desc, label: 'Cancelled', outcome: 'cancelled' }, running: false });

const childView = (child) => ({ ...child.desc, outcome: child.running ? 'running' : child.desc.outcome });

export const createTranscript = ({ write, cols = 80, light = false, root }) => {
  let width = cols;
  let prevKind = null;
  let trailing = 0;
  let blocks = 0;
  let assistant = null;
  let head = '';
  let group = null;
  let thinking = null;

  const raw = (text) => write(text);

  const emit = (text) => {
    if (text === '') return;
    const tail = newlineTail(text);
    trailing = tail.whole ? trailing + tail.count : tail.count;
    write(text.replace(/\r?\n/g, '\r\n'));
  };

  const separatorFor = (kind) => (prevKind === null ? 0 : Math.max(0, 1 + blockGapRows(prevKind, kind) - trailing));

  const begin = (kind) => {
    emit('\n'.repeat(separatorFor(kind)));
    prevKind = kind;
    blocks += 1;
  };

  const clearThinking = () => {
    if (!thinking) return;
    raw(`\r\x1b[2K${up(thinking.lines)}`);
    ({ prevKind, trailing } = thinking.before);
    thinking = null;
  };

  const showThinking = () => {
    if (thinking || group || assistant) return;
    const lines = separatorFor('tool_status');
    thinking = { lines, before: { prevKind, trailing } };
    emit(`${'\n'.repeat(lines)}${formatThinking({ light })}`);
  };

  const drawGroup = () => {
    const text = formatToolGroup(group.children.map(childView), { cols: width, light });
    if (group.rows > 0) raw(`\r${up(group.rows - 1)}\x1b[J`);
    emit(text);
    group.rows = text.split('\n').length;
  };

  const freezeGroup = () => {
    if (!group) return;
    if (group.children.some((child) => child.running)) {
      group.children = group.children.map((child) => (child.running ? cancelledChild(child) : child));
      drawGroup();
    }
    group = null;
  };

  const openGroup = () => {
    if (group && group.rows >= LIVE_ROW_LIMIT) freezeGroup();
    if (group) return;
    begin('tool_status');
    group = { children: [], rows: 0 };
  };

  const endAssistant = () => {
    head = '';
    if (!assistant) return;
    assistant.end();
    assistant = null;
  };

  const closeOpen = () => {
    clearThinking();
    endAssistant();
    freezeGroup();
  };

  const startAssistant = (text) => {
    closeOpen();
    begin('assistant_turn');
    assistant = createMarkdownStream({ cols: width, light, write: emit });
    assistant.push(text);
  };

  const assistantDelta = (text) => {
    if (typeof text !== 'string' || text === '') return;
    if (assistant) {
      assistant.push(text);
      return;
    }
    head += text;
    const trimmed = head.replace(/^[\r\n]+/, '');
    if (trimmed.trim() !== '') startAssistant(trimmed);
  };

  const toolStart = ({ id, name, input }) => {
    if (specFor(name).kind === 'ask') return;
    clearThinking();
    endAssistant();
    openGroup();
    group.children.push({ id, desc: describeCall({ name, input }, { root }), running: true });
    drawGroup();
  };

  const toolEnd = ({ id, name, input, content, isError }) => {
    if (specFor(name).kind === 'ask') return;
    clearThinking();
    endAssistant();
    openGroup();
    const desc = describeResult({ name, input, content, isError }, { root });
    const known = group.children.find((child) => child.id === id);
    if (known) Object.assign(known, { desc, running: false });
    else group.children.push({ id, desc, running: false });
    drawGroup();
  };

  const block = (kind, text) => {
    closeOpen();
    if (text === '') return;
    begin(kind);
    emit(text);
  };

  const finish = () => {
    closeOpen();
    if (prevKind === null) return;
    emit('\n'.repeat(Math.max(0, 1 + footerGapRows(prevKind) - trailing)));
  };

  const reset = () => {
    assistant = null;
    head = '';
    group = null;
    thinking = null;
    prevKind = null;
    trailing = 0;
  };

  const setCols = (next) => {
    width = next;
    assistant?.setCols(next);
  };

  return {
    userMessage: (text) => block('user_turn', formatUserBlock(String(text ?? ''), { cols: width, light })),
    assistantDelta,
    assistantEnd: endAssistant,
    thinking: showThinking,
    reasoningDelta: (text) => {
      if (typeof text === 'string' && text !== '') showThinking();
    },
    toolStart,
    toolEnd,
    notice: (tone, text, topic = '') => block(noticeKind(tone), formatNotice(tone, String(text ?? ''), { cols: width, light, topic })),
    error: (text) => block('error_notice', formatNotice('error', String(text ?? ''), { cols: width, light })),
    cancelled: () => block('cancel_notice', formatCancellation({ light })),
    welcome: (options = {}) => block('welcome', formatWelcome({ ...options, light })),
    finish,
    reset,
    setCols,
    blockCount: () => blocks,
  };
};
