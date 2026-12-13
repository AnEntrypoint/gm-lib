export const RESET = '\x1b[0m';

const palette = (marker, status, hint, noticeText, noticeLabel, accent, dim, subtitle, syntax) => ({
  marker, status, hint, noticeText, noticeLabel, accent, dim, subtitle, syntax,
  warning: accent,
  danger: accent,
  success: accent,
  stdout: '\x1b[38;5;245m',
  addedMarker: '',
  removedMarker: '',
});

const fg = (code) => `\x1b[38;5;${code}m`;

export const THEMES = {
  dark: palette(fg(255), fg(245), fg(255), fg(250), `\x1b[1;38;5;252m`, fg(252), fg(245), `\x1b[1;38;5;255m`, {
    keyword: fg(252), string: fg(250), number: fg(250), comment: fg(245), function: fg(252), variable: fg(252), operator: fg(252),
  }),
  light: palette(fg(235), fg(241), fg(235), fg(241), `\x1b[1;38;5;238m`, fg(238), fg(247), `\x1b[1;38;5;235m`, {
    keyword: fg(238), string: fg(241), number: fg(241), comment: fg(243), function: fg(238), variable: fg(238), operator: fg(238),
  }),
};

export const themeFor = (light) => (light ? THEMES.light : THEMES.dark);

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[\s\S]/y;
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const encoder = new TextEncoder();

const WIDE_RANGES = [
  [0x1100, 0x115f], [0x2e80, 0x303e], [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xa000, 0xa4cf],
  [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe30, 0xfe6f], [0xff00, 0xff60], [0xffe0, 0xffe6],
  [0x1f300, 0x1f64f], [0x1f680, 0x1f6ff], [0x1f900, 0x1f9ff], [0x20000, 0x3fffd],
];
const ZERO_WIDTH = /^[̀-ͯ​-‏⁠-⁤⃐-⃿︀-️︠-︯]+$/u;
const EMOJI_PRESENTATION = /\p{Emoji_Presentation}/u;
const PICTOGRAPHIC = /\p{Extended_Pictographic}/u;
const REGIONAL_PAIR = /^[\u{1f1e6}-\u{1f1ff}]{2}$/u;

const isControl = (cp) => cp < 0x20 || (cp >= 0x7f && cp <= 0x9f);
const isWideCodepoint = (cp) => WIDE_RANGES.some(([low, high]) => cp >= low && cp <= high);

export const graphemeWidth = (cluster) => {
  const cp = cluster.codePointAt(0);
  if (isControl(cp)) return 0;
  if (ZERO_WIDTH.test(cluster)) return 0;
  if (cluster.includes('️') || REGIONAL_PAIR.test(cluster)) return 2;
  if (cluster.includes('‍') && PICTOGRAPHIC.test(cluster)) return 2;
  if (isWideCodepoint(cp) || EMOJI_PRESENTATION.test(cluster)) return 2;
  return 1;
};

const classify = (cluster) => {
  if (cluster === '\n' || cluster === '\r' || cluster === '\r\n') return 'nl';
  if (cluster === ' ' || cluster === '\t') return 'space';
  if (isControl(cluster.codePointAt(0))) return 'ctrl';
  return 'char';
};

export const units = (text) => {
  const out = [];
  let offset = 0;
  while (offset < text.length) {
    ANSI.lastIndex = offset;
    const match = text[offset] === '\x1b' ? ANSI.exec(text) : null;
    if (match) {
      out.push({ t: 'ansi', s: match[0], w: 0 });
      offset += match[0].length;
      continue;
    }
    let end = text.indexOf('\x1b', offset + 1);
    if (end < 0) end = text.length;
    for (const { segment } of segmenter.segment(text.slice(offset, end))) {
      const t = classify(segment);
      out.push({ t, s: segment, w: t === 'char' ? graphemeWidth(segment) : t === 'space' && segment === ' ' ? 1 : 0 });
      offset += segment.length;
    }
  }
  return out;
};

const unitsText = (list, from, to) => list.slice(from, to).map((unit) => unit.s).join('');

export const stripAnsi = (text) => units(text).filter((unit) => unit.t !== 'ansi').map((unit) => unit.s).join('');

export const textWidth = (text) => units(text).reduce((sum, unit) => sum + unit.w, 0);

export const prefixByWidth = (text, max) => {
  const list = units(text);
  let width = 0;
  let index = 0;
  while (index < list.length) {
    const unit = list[index];
    if (width + unit.w > max) break;
    width += unit.w;
    index += 1;
  }
  return unitsText(list, 0, index);
};

const utf8Length = (text) => encoder.encode(text).length;

const hex = (value, digits) => value.toString(16).padStart(digits, '0');

const isNonPrinting = (cp) => (cp >= 0x80 && cp <= 0x9f) || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0x2028 && cp <= 0x202e)
  || (cp >= 0x2060 && cp <= 0x206f) || cp === 0xfeff;

const escapeCodepoint = (char, keep) => {
  const cp = char.codePointAt(0);
  if (keep.includes(char)) return char;
  if (cp < 0x20 || cp === 0x7f) return `\\x${hex(cp, 2)}`;
  if (isNonPrinting(cp)) return `\\u{${hex(cp, 4)}}`;
  return char;
};

export const terminalSafe = (text, keep = '') => [...String(text)].map((char) => escapeCodepoint(char, keep)).join('');

export const terminalSafeLines = (text) => terminalSafe(String(text).replace(/\r\n/g, '\n'), '\n\t');

export const encodeTerminalSafe = (text, maxBytes) => {
  const tokens = [...String(text)].map((char) => escapeCodepoint(char, ''));
  const marker = '...'.slice(0, Math.min(3, maxBytes));
  const limit = maxBytes - marker.length;
  let bytes = 0;
  let boundary = 0;
  const kept = [];
  for (const token of tokens) {
    const next = bytes + utf8Length(token);
    if (next > maxBytes) return kept.slice(0, boundary).join('') + marker;
    kept.push(token);
    bytes = next;
    if (next <= limit) boundary = kept.length;
  }
  return kept.join('');
};

export const encodeTerminalSafeInline = (text, maxBytes) => encodeTerminalSafe(String(text).replace(/\s+/g, ' ').trim(), maxBytes);

const IDENT_START = /[A-Za-z_$]/;
const IDENT_CONTINUE = /[A-Za-z0-9_$]/;
const ALNUM = /[A-Za-z0-9]/;
const DIGIT = /[0-9]/;
const SPACE = /[ \t\n\v\f\r]/;
const OPERATORS = '&|;<>*';
const COMMAND_KEYWORDS = ['if', 'then', 'elif', 'else', 'while', 'until', 'do'];

const closingFor = () => '\x1b[39m';

const styled = (style, text, base) => `${style}${text}${closingFor(style)}${base ?? ''}`;

const isOperator = (char) => char !== undefined && OPERATORS.includes(char);

const quotedEnd = (source, start) => {
  const quote = source[start];
  let index = start + 1;
  while (index < source.length) {
    if (source[index] === '\n') return index;
    if (source[index] === '\\' && index + 1 < source.length) {
      index += 2;
      continue;
    }
    if (source[index] === quote) return index + 1;
    index += 1;
  }
  return source.length;
};

const isNumberStart = (source, index) => {
  if (!DIGIT.test(source[index])) return false;
  if (index === 0) return true;
  if (IDENT_CONTINUE.test(source[index - 1])) return false;
  return !(source[index - 1] === '-' && index >= 2 && IDENT_CONTINUE.test(source[index - 2]));
};

const numberEnd = (source, start) => {
  let index = start;
  while (index < source.length && (ALNUM.test(source[index]) || source[index] === '.' || source[index] === '_')) index += 1;
  return index;
};

const fdContext = (source, start, end) => {
  if (end < source.length && (source[end] === '>' || source[end] === '<')) return true;
  if (start > 0 && (source[start - 1] === '>' || source[start - 1] === '<')) return true;
  return start > 1 && source[start - 1] === '&' && (source[start - 2] === '>' || source[start - 2] === '<');
};

const dollarVarEnd = (source, start, limit = source.length) => {
  const next = start + 1;
  if (next >= limit) return null;
  const char = source[next];
  if (char === '{') {
    const close = source.indexOf('}', next + 1);
    return close >= 0 && close < limit ? close + 1 : null;
  }
  if (/[A-Za-z_]/.test(char)) {
    let end = next;
    while (end < limit && IDENT_CONTINUE.test(source[end])) end += 1;
    return end;
  }
  return DIGIT.test(char) || '?#@*!$'.includes(char) ? next + 1 : null;
};

const tildeStart = (source, index) => {
  if (index > 0) {
    const prev = source[index - 1];
    if (!SPACE.test(prev) && !isOperator(prev) && prev !== '(' && prev !== '`') return false;
  }
  const next = source[index + 1];
  return next !== undefined && (next === '/' || IDENT_START.test(next) || DIGIT.test(next));
};

const flagEnd = (source, start) => {
  if (start > 0 && !SPACE.test(source[start - 1]) && !isOperator(source[start - 1])) return null;
  const next = source[start + 1];
  if (next === undefined || (!ALNUM.test(next) && next !== '-')) return null;
  let end = start + 1;
  while (end < source.length && (ALNUM.test(source[end]) || source[end] === '-')) end += 1;
  return end;
};

const doubleQuoted = (text, syntax, base) => {
  const innerEnd = text.length - 1;
  let out = '';
  let chunk = 0;
  let index = 1;
  while (index < innerEnd) {
    const interpolates = text[index] === '$' && text[index - 1] !== '\\';
    const end = !interpolates ? null : text[index + 1] === '(' && index + 1 < innerEnd ? index + 2 : dollarVarEnd(text, index, innerEnd);
    if (end === null) {
      index += 1;
      continue;
    }
    if (chunk < index) out += styled(syntax.string, text.slice(chunk, index), base);
    out += styled(syntax.variable, text.slice(index, end), base);
    index = end;
    chunk = end;
  }
  if (chunk < innerEnd) out += styled(syntax.string, text.slice(chunk, innerEnd), base);
  return out + styled(syntax.string, text.slice(innerEnd), base);
};

const identifierEnd = (source, start) => {
  let index = start + 1;
  while (index < source.length && IDENT_CONTINUE.test(source[index])) index += 1;
  return index;
};

export const highlightShell = (source, syntax, base = null) => {
  let out = base ?? '';
  let commandPosition = true;
  let index = 0;
  const emit = (style, end, nextCommand = false) => {
    out += styled(style, source.slice(index, end), base);
    commandPosition = nextCommand;
    index = end;
  };
  const plain = (end, nextCommand = false) => {
    out += source.slice(index, end);
    commandPosition = nextCommand;
    index = end;
  };
  while (index < source.length) {
    const char = source[index];
    if (char === '\n') {
      plain(index + 1, true);
    } else if (char === '#') {
      const end = source.indexOf('\n', index);
      emit(syntax.comment, end < 0 ? source.length : end);
    } else if (char === '"' || char === "'") {
      const end = quotedEnd(source, index);
      if (char === '"') {
        out += doubleQuoted(source.slice(index, end), syntax, base);
        commandPosition = false;
        index = end;
      } else {
        emit(syntax.string, end);
      }
    } else if (isNumberStart(source, index)) {
      const end = numberEnd(source, index);
      if (fdContext(source, index, end)) emit(syntax.number, end);
      else plain(end);
    } else if (char === '$' && source[index + 1] === '(') {
      emit(syntax.operator, index + 2, true);
    } else if (char === '$' && dollarVarEnd(source, index) !== null) {
      emit(syntax.variable, dollarVarEnd(source, index));
    } else if (char === '~' && tildeStart(source, index)) {
      emit(syntax.variable, index + 1);
    } else if (char === '-' && flagEnd(source, index) !== null) {
      emit(syntax.number, flagEnd(source, index));
    } else if (isOperator(char)) {
      let end = index;
      while (isOperator(source[end])) end += 1;
      const run = source.slice(index, end);
      emit(syntax.operator, end, !run.includes('<') && !run.includes('>'));
    } else if (char === '`') {
      plain(index + 1, true);
    } else if (IDENT_START.test(char)) {
      const end = identifierEnd(source, index);
      const token = source.slice(index, end);
      if (commandPosition && source[index - 1] !== '/') {
        const keyword = COMMAND_KEYWORDS.includes(token);
        emit(keyword ? syntax.keyword : syntax.function, end, keyword);
      } else {
        plain(end);
      }
    } else {
      plain(index + 1, commandPosition && SPACE.test(char));
    }
  }
  return out;
};

const highlightedCommand = (command, theme, base) => {
  if (highlightShell(command, theme.syntax) === command) return command;
  return highlightShell(command, theme.syntax, base || null);
};

const GROUP_CATEGORIES = ['read', 'list', 'write', 'edit', 'open', 'command', 'subagent', 'browser', 'MCP call', 'superagent'];
const KIND_CATEGORY = { read: 0, list: 1, write: 2, edit: 3, open: 4, command: 5, subagent: 6, mcp: 8, superagent: 9 };
const PLURAL_CATEGORIES = { 5: 'commands', 6: 'subagents', 8: 'MCP calls', 9: 'superagents' };
const OUTCOME_SEGMENTS = [['unreported', 'unreported'], ['not_executed', 'not executed'], ['timed_out', 'timed out'], ['failed', 'failed'], ['denied', 'denied'], ['cancelled', 'cancelled']];

const spec = (active, done, arg, fallback, kind) => ({ active, done, arg, fallback, kind });

const TOOL_SPECS = {
  glob_files: spec('Matching', 'Matched', 'pattern', 'pattern', 'list'),
  grep_files: spec('Searching', 'Searched', 'pattern', 'pattern', 'read'),
  read_file: spec('Reading', 'Read', 'path', 'file', 'read'),
  write_file: spec('Writing', 'Wrote', 'path', 'file', 'write'),
  edit_file: spec('Editing', 'Edited', 'path', 'file', 'edit'),
  Bash: spec('Running', 'Ran', 'command', 'command', 'command'),
  run_code: spec('Running', 'Ran', 'body', 'code', 'command'),
  Agent: spec('Delegating', 'Delegated', 'description', 'task', 'subagent'),
  ask_user_question: spec('Asking', 'Asked', null, '', 'ask'),
};

const MCP_SPEC = spec('Running MCP', 'Ran MCP', null, '', 'mcp');
const UNKNOWN_SPEC = spec('Working', 'Completed', null, '', 'command');

const isMcpName = (name) => name.startsWith('mcp_') || name.startsWith('thebird_');

export const specFor = (name) => TOOL_SPECS[name] ?? (isMcpName(String(name)) ? MCP_SPEC : UNKNOWN_SPEC);

const WORKSPACE_ROOT = '/workspace';
const COMMAND_CAP = 120;
const PATH_CAP = 200;
const DETAIL_CAP = 256;

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const stripRoot = (text, root) => text.replace(new RegExp(`${escapeRegExp(root)}(?![\\w-])`, 'g'), '.');

export const commandDisplay = (command, root = WORKSPACE_ROOT) => {
  const rooted = stripRoot(String(command), root).replace(/^\s*cd \. &&\s*/, '');
  return encodeTerminalSafe(rooted.replace(/\r?\n[ \t]*/g, ' ').trim(), COMMAND_CAP);
};

const pathDisplay = (path, root = WORKSPACE_ROOT) => {
  const text = String(path);
  const relative = text.startsWith(`${root}/`) ? text.slice(root.length + 1) : text;
  return encodeTerminalSafeInline(relative, PATH_CAP);
};

const firstBodyLine = (body) => {
  const line = String(body).split('\n').map((entry) => entry.trim()).find((entry) => entry !== '') ?? '';
  return encodeTerminalSafeInline(line.slice(0, 80), 80);
};

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const nonEmptyString = (value) => (typeof value === 'string' && value.trim() !== '' ? value : null);

const valueFor = (name, input, root) => {
  const tool = specFor(name);
  if (name === 'run_code') return { value: firstBodyLine(input.body ?? '') || tool.fallback, command: false };
  if (!tool.arg) return { value: tool.kind === 'ask' ? 'question' : String(name), command: false };
  const raw = nonEmptyString(input[tool.arg]);
  if (raw === null) return { value: tool.fallback, command: false };
  if (tool.arg === 'path') return { value: pathDisplay(raw, root), command: false };
  if (name === 'Bash') return { value: commandDisplay(raw, root), command: true };
  return { value: encodeTerminalSafeInline(raw, PATH_CAP), command: false };
};

export const describeCall = ({ name, input }, { root = WORKSPACE_ROOT } = {}) => {
  const tool = specFor(name);
  if (!isObject(input)) return { name, kind: tool.kind, label: 'Working…', doneLabel: 'Completed', value: '', command: false, invalid: true };
  const { value, command } = valueFor(name, input, root);
  const mcp = tool === MCP_SPEC;
  const unknown = tool === UNKNOWN_SPEC;
  return { name, kind: tool.kind, label: tool.active, doneLabel: tool.done, value: mcp || unknown ? String(name) : value, command, invalid: false };
};

const lineCount = (text) => {
  const value = String(text ?? '');
  return value === '' ? 0 : value.replace(/\n$/, '').split('\n').length;
};

const trimCommon = (before, after) => {
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head += 1;
  let tail = 0;
  while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  return [before.length - head - tail, after.length - head - tail];
};

export const diffStats = (name, input) => {
  if (!isObject(input)) return null;
  if (name === 'write_file') {
    const added = lineCount(input.content);
    return added > 0 ? { added, removed: 0 } : null;
  }
  if (name !== 'edit_file') return null;
  const split = (text) => (lineCount(text) === 0 ? [] : String(text).replace(/\n$/, '').split('\n'));
  const [removed, added] = trimCommon(split(input.old_string), split(input.new_string));
  return added > 0 || removed > 0 ? { added, removed } : null;
};

const EXIT_MARKER = /\n?Command exited with code (\d+)\s*$/;

const contentLines = (text) => String(text).split('\n').map((line) => line.trim()).filter((line) => line !== '');

const lastLine = (text) => contentLines(text).at(-1) ?? '';

const firstLine = (text) => contentLines(text)[0] ?? '';

const parseEnvelope = (content) => {
  const text = String(content ?? '');
  if (text[0] !== '{') return null;
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
};

const envelopeMessage = (envelope) => {
  if (typeof envelope.error === 'string') return envelope.error;
  if (envelope.error && typeof envelope.error.message === 'string') return envelope.error.message;
  if (typeof envelope.output_delta === 'string' && envelope.output_delta.trim() !== '') return envelope.output_delta;
  if (typeof envelope.message === 'string') return envelope.message;
  return '';
};

const failureText = (content) => {
  const envelope = parseEnvelope(content);
  const message = envelope ? envelopeMessage(envelope) : '';
  return message === '' ? String(content ?? '') : message;
};

const failureDetail = (name, content) => {
  const text = failureText(content);
  const body = text.replace(EXIT_MARKER, '');
  const single = body.trim().split('\n').length === 1;
  const stripped = single && (name === 'write_file' || name === 'edit_file') ? body.replace(new RegExp(`^\\s*${name} failed:\\s*`), '') : body;
  return encodeTerminalSafeInline(name === 'Bash' ? lastLine(stripped) : firstLine(stripped), DETAIL_CAP);
};

const failureOutcome = (name, content) => {
  const envelope = name === 'Bash' ? parseEnvelope(content) : null;
  if (envelope && envelope.error === 'TimeoutExpired') return { outcome: 'timed_out', label: 'Timed out' };
  if (envelope && Number.isInteger(envelope.exit_code)) return { outcome: 'failed', label: `Exited ${envelope.exit_code}` };
  const text = String(content ?? '');
  if (name === 'Bash' && /^Bash was abandoned after/.test(text)) return { outcome: 'timed_out', label: 'Timed out' };
  const exit = name === 'Bash' ? EXIT_MARKER.exec(text) : null;
  return { outcome: 'failed', label: exit ? `Exited ${exit[1]}` : 'Failed' };
};

export const describeResult = ({ name, input, content, isError }, options = {}) => {
  const call = describeCall({ name, input }, options);
  if (!isError) {
    const label = call.invalid ? 'Completed' : call.doneLabel;
    return { ...call, label, value: call.invalid ? 'tool call' : call.value, outcome: 'completed', detail: '', stats: call.invalid ? null : diffStats(name, input) };
  }
  const failure = failureOutcome(name, content);
  return { ...call, label: failure.label, value: call.invalid ? 'tool call' : call.value, outcome: failure.outcome, detail: failureDetail(name, content), stats: null };
};

const statsText = (stats) => {
  if (!stats) return '';
  if (stats.added > 0 && stats.removed > 0) return ` +${stats.added} / -${stats.removed}`;
  return stats.added > 0 ? ` +${stats.added}` : ` -${stats.removed}`;
};

const styledStats = (stats, theme) => {
  if (!stats) return '';
  const added = theme.addedMarker || theme.accent;
  const removed = theme.removedMarker || theme.accent;
  if (stats.added > 0 && stats.removed > 0) return ` ${added}+${stats.added}${RESET} ${theme.dim}/${RESET} ${removed}-${stats.removed}${RESET}`;
  return stats.added > 0 ? ` ${added}+${stats.added}${RESET}` : ` ${removed}-${stats.removed}${RESET}`;
};

const valueWithDetail = (desc) => (desc.detail ? `${desc.value}: ${desc.detail}` : desc.value);

export const formatToolActionValue = (label, value, theme = THEMES.dark) => `● ${label}${RESET} ${theme.stdout}${value}${RESET}`;

const commandActionValue = (desc, theme) => `● ${desc.label}${RESET} ${highlightedCommand(desc.value, theme, theme.stdout)}${desc.detail ? `: ${desc.detail}` : ''}${RESET}`;

export const statusLine = (desc, theme = THEMES.dark) => {
  if (desc.invalid && desc.label === 'Working…') return `● ${desc.label}${RESET}`;
  const base = desc.command ? commandActionValue(desc, theme) : formatToolActionValue(desc.label, valueWithDetail(desc), theme);
  return `${base}${styledStats(desc.stats, theme)}`;
};

const toolStatusUnits = (text) => units(text);

const skipWhitespace = (list, from) => {
  let index = from;
  while (index < list.length && list[index].t === 'space') index += 1;
  return index;
};

const tokenExceeds = (list, from, max) => {
  if (max === 0) return false;
  let width = 0;
  for (let index = from; index < list.length; index += 1) {
    const unit = list[index];
    if (unit.t === 'space' || unit.t === 'nl') return false;
    if (unit.t === 'ansi' || unit.t === 'ctrl') continue;
    if (width + unit.w > max) return true;
    width += unit.w;
  }
  return false;
};

const scanStatusLine = (list, start, max) => {
  if (start >= list.length || max === 0) return { end: start, next: start };
  let width = 0;
  let wrapEnd = null;
  let wrapNext = start;
  for (let index = start; index < list.length; index += 1) {
    const unit = list[index];
    if (unit.t === 'ansi' || unit.t === 'ctrl') continue;
    if (unit.t === 'nl') return { end: index, next: index + 1, hard: true };
    if (unit.t === 'space') {
      const next = skipWhitespace(list, index);
      if (width + unit.w > max) return { end: index, next };
      wrapEnd = index;
      wrapNext = next;
      width += unit.w;
      continue;
    }
    if (width + unit.w > max) {
      if (wrapEnd !== null) return tokenExceeds(list, wrapNext, max) ? { end: index, next: index } : { end: wrapEnd, next: wrapNext };
      return width === 0 ? { end: index, next: index + 1, omitted: true } : { end: index, next: index };
    }
    width += unit.w;
  }
  return { end: list.length, next: list.length };
};

const leavesContent = (list, line) => line.next < list.length || Boolean(line.omitted);

const sgrReplay = (list, upTo) => {
  const sequences = list.slice(0, upTo).filter((unit) => unit.t === 'ansi' && /^\x1b\[[0-9;]*m$/.test(unit.s)).map((unit) => unit.s);
  return sequences.length ? RESET + sequences.join('') : '';
};

const omissionMarker = (cols) => '...'.slice(0, Math.min(cols, 3));

export const formatToolStatusPreview = (text, cols) => {
  if (cols <= 0 || text.length === 0) return '';
  const list = toolStatusUnits(text);
  const first = scanStatusLine(list, 0, cols);
  const head = unitsText(list, 0, first.end);
  if (!leavesContent(list, first)) return first.hard ? `${head}\n` : head;
  const indent = cols >= 6 ? 2 : 0;
  const lead = `${head}\n${sgrReplay(list, first.end)}${' '.repeat(indent)}`;
  const width = cols - indent;
  const full = scanStatusLine(list, first.next, width);
  if (!first.omitted && !leavesContent(list, full)) return `${lead}${unitsText(list, first.next, full.end)}${full.hard ? '\n' : ''}`;
  const marker = omissionMarker(cols);
  const clipped = scanStatusLine(list, first.next, width - marker.length);
  const tail = text.includes('\x1b') ? RESET : '';
  return `${lead}${unitsText(list, first.next, clipped.end)}${marker}${tail}`;
};

export const clipSummary = (text, cols) => {
  if (textWidth(text) <= cols) return text;
  if (cols <= 0) return '';
  if (cols === 1) return '…';
  const clipped = `${prefixByWidth(text, cols - 1)}…`;
  return clipped.includes('\x1b') && !clipped.endsWith(RESET) ? clipped + RESET : clipped;
};

const clipKeepingStats = (text, suffix, cols) => {
  if (textWidth(text + suffix) <= cols) return text + suffix;
  const suffixWidth = textWidth(suffix);
  if (suffix === '' || suffixWidth * 2 > cols) return clipSummary(text + suffix, cols);
  return clipSummary(text, cols - suffixWidth) + suffix;
};

export const formatToolCall = ({ name, input }, { cols = 80, light = false, root } = {}) => {
  const desc = describeCall({ name, input }, { root });
  return formatToolStatusPreview(statusLine(desc, themeFor(light)), cols);
};

export const formatToolResult = ({ name, input, content, isError }, { cols = 80, light = false, root } = {}) => {
  const desc = describeResult({ name, input, content, isError }, { root });
  return formatToolStatusPreview(statusLine(desc, themeFor(light)), cols);
};

const categoryCounts = (children) => {
  const counts = new Array(GROUP_CATEGORIES.length).fill(0);
  for (const child of children) {
    const index = KIND_CATEGORY[child.kind];
    if (index !== undefined) counts[index] += 1;
  }
  return counts;
};

const categorySegments = (counts) => counts
  .map((count, index) => ({ count, index }))
  .filter((entry) => entry.count > 0)
  .sort((left, right) => right.count - left.count || left.index - right.index)
  .map(({ count, index }) => ` · ${count} ${count === 1 ? GROUP_CATEGORIES[index] : PLURAL_CATEGORIES[index] ?? GROUP_CATEGORIES[index]}`);

const outcomeSegments = (children) => OUTCOME_SEGMENTS
  .map(([key, label]) => ({ count: children.filter((child) => child.outcome === key).length, label }))
  .filter((entry) => entry.count > 0)
  .map(({ count, label }) => ` · ${count} ${label}`);

export const groupSummaryText = (children) => {
  const grouped = children.filter((child) => child.kind !== 'ask');
  const total = grouped.length;
  return `● ${total} tool call${total === 1 ? '' : 's'}${categorySegments(categoryCounts(grouped)).join('')}${outcomeSegments(grouped).join('')}`;
};

export const formatGroupHeader = (children, { cols = 80, light = false } = {}) => {
  const theme = themeFor(light);
  const clipped = clipSummary(groupSummaryText(children), cols);
  if (!clipped.startsWith('●')) return clipped;
  const body = clipped.slice(1);
  const separated = body.startsWith(' ');
  const content = separated ? body.slice(1) : body;
  const rest = content === '' ? '' : `${separated ? ' ' : ''}${theme.status}${content}${RESET}`;
  return `${theme.marker}●${RESET}${rest}`;
};

const childPhrase = (child, theme) => {
  const value = child.command ? highlightedCommand(child.value, theme, theme.status) : child.value;
  return `${child.label} ${value}${child.detail ? `: ${child.detail}` : ''}`;
};

export const formatGroupRow = (child, connector, { cols = 80, light = false } = {}) => {
  const theme = themeFor(light);
  const lead = `${connector} `;
  const suffix = statsText(child.stats);
  const clipped = clipKeepingStats(`${lead}${childPhrase(child, theme)}`, suffix, cols);
  return `${theme.status}${clipped}${RESET}`;
};

export const formatToolGroup = (children, { cols = 80, light = false } = {}) => {
  const rows = children.filter((child) => child.kind !== 'ask');
  if (rows.length === 0) return '';
  const lines = rows.map((child, index) => formatGroupRow(child, index === rows.length - 1 ? '└' : '├', { cols, light }));
  return [formatGroupHeader(rows, { cols, light }), ...lines].join('\n');
};

export const formatUserBlock = (text, { cols = 80, light = false } = {}) => {
  const window = cols - 2;
  const safe = terminalSafeLines(text).replace(/\n+$/, '');
  if (window <= 0 || safe === '') return '';
  const theme = themeFor(light);
  return safe.split('\n').flatMap((line) => userRows(line, window, theme)).join('\n');
};

const userRow = (fragment, theme) => (fragment === '' ? `${theme.marker}┃${RESET}` : `${theme.marker}┃${RESET} \x1b[1m${fragment}${RESET}`);

const userCut = (rest, window) => {
  if (textWidth(rest) <= window) return { fragment: rest, rest: '' };
  const prefix = prefixByWidth(rest, window);
  if (prefix === '') {
    const first = units(rest)[0].s;
    return { fragment: first, rest: rest.slice(first.length) };
  }
  const space = Math.max(prefix.lastIndexOf(' '), prefix.lastIndexOf('\t'));
  if (space >= 0) return { fragment: prefix.slice(0, space), rest: rest.slice(space + 1) };
  return { fragment: prefix, rest: rest.slice(prefix.length) };
};

const userRows = (line, window, theme) => {
  if (line === '') return [userRow('', theme)];
  const rows = [];
  let rest = line;
  while (rest !== '') {
    const cut = userCut(rest, window);
    rows.push(userRow(cut.fragment, theme));
    rest = cut.rest;
  }
  return rows;
};

export const NOTICE_GLYPHS = { information: 'i', success: '✓', warning: '!', error: '✗', cancelled: '⊘', neutral: '*' };

const noticeLabelStyle = (tone, theme) => ({
  information: theme.noticeLabel,
  success: theme.success,
  warning: theme.warning,
  error: theme.danger,
  cancelled: theme.dim,
  neutral: theme.noticeText,
})[tone] ?? theme.noticeText;

const scanNoticeLine = (list, start, max) => {
  if (start >= list.length) return { end: start, next: start };
  let width = 0;
  let wrapEnd = null;
  let wrapNext = start;
  for (let index = start; index < list.length; index += 1) {
    const unit = list[index];
    if (unit.t === 'nl') return { end: index, next: index + 1 };
    if (unit.t === 'space') {
      const next = skipWhitespace(list, index);
      if (width + 1 > max) return { end: index, next };
      wrapEnd = index;
      wrapNext = next;
      width += 1;
      continue;
    }
    if (width + unit.w > max) {
      if (wrapEnd !== null && wrapEnd > start) return { end: wrapEnd, next: wrapNext };
      return index === start ? { end: index + 1, next: index + 1 } : { end: index, next: index };
    }
    width += unit.w;
    if (unit.s === '/' || unit.s === '\\') {
      wrapEnd = index + 1;
      wrapNext = index + 1;
    }
  }
  return { end: list.length, next: list.length };
};

const noticeIndent = (list, cursor, cols) => {
  if (cols <= 2 || cursor >= list.length) return 0;
  const lineStart = cursor > 0 && list[cursor - 1].t === 'nl';
  const here = list[cursor];
  if (lineStart && (here.s === '├' || here.s === '└') && list[cursor + 1]?.s === ' ') return 0;
  if (here.t === 'nl') return 2;
  return here.w <= cols - 2 ? 2 : 0;
};

const noticeRow = (list, labelUnits, start, end, indent, label, theme) => {
  const head = unitsText(list, start, Math.min(end, labelUnits));
  const body = end > labelUnits ? unitsText(list, Math.max(start, labelUnits), end) : '';
  const labelPart = start < Math.min(end, labelUnits) ? `${label}${head}${RESET}` : '';
  const bodyPart = end > labelUnits ? `${theme.noticeText}${body}${RESET}` : '';
  return `${' '.repeat(indent)}${labelPart}${bodyPart}${start === end ? RESET : ''}`;
};

export const formatNotice = (tone, text, { cols = 80, light = false, topic = '', theme = themeFor(light) } = {}) => {
  const glyph = NOTICE_GLYPHS[tone] ?? NOTICE_GLYPHS.neutral;
  const head = `${glyph} ${topic ? `${topic}:` : ''}`;
  const body = terminalSafeLines(text).replace(/[\r\n]+$/, '');
  const logical = body ? `${head}${topic ? ' ' : ''}${body}` : head;
  const list = units(logical);
  const labelUnits = units(head).length;
  const label = noticeLabelStyle(tone, theme);
  const rows = [];
  let cursor = 0;
  while (cursor < list.length) {
    const indent = rows.length > 0 ? noticeIndent(list, cursor, cols) : 0;
    const line = scanNoticeLine(list, cursor, Math.max(cols - indent, 1));
    rows.push(noticeRow(list, labelUnits, cursor, line.end, indent, label, theme));
    cursor = line.next > cursor ? line.next : cursor + 1;
  }
  return rows.join('\n');
};

export const formatCancellation = ({ light = false } = {}) => {
  const theme = themeFor(light);
  return `${theme.warning}▪${RESET} ${theme.hint}Cancelled${RESET} · What can gm do differently?`;
};

export const formatThinking = ({ light = false } = {}) => {
  const theme = themeFor(light);
  return `${theme.accent}•${RESET}${theme.accent} Thinking${RESET}`;
};

export const formatWelcome = ({ name = 'gm', version = '', light = false } = {}) => {
  const theme = themeFor(light);
  const tail = [version ? `v${version}` : '', 'Run /help for commands'].filter(Boolean).join(' · ');
  return `${theme.subtitle}${name}${RESET}${theme.dim} ${tail}${RESET}\n\n`;
};

const GAP_ZERO = new Set(['tool_status>command_output', 'command_output>command_output', 'subagent_status>subagent_status']);

export const blockGapRows = (prevKind, nextKind) => (GAP_ZERO.has(`${prevKind}>${nextKind}`) ? 0 : 1);

const FOOTER_GAP_KINDS = new Set(['assistant_turn', 'turn_summary', 'tool_status', 'system_notice', 'error_notice', 'cancel_notice', 'subagent_status']);

export const footerGapRows = (kind) => (FOOTER_GAP_KINDS.has(kind) ? 1 : 0);

export const noticeKind = (tone) => (tone === 'error' ? 'error_notice' : tone === 'cancelled' ? 'cancel_notice' : 'system_notice');
