const lazy = (build) => {
  let value;
  let built = false;
  return () => {
    if (!built) {
      value = build();
      built = true;
    }
    return value;
  };
};

const decodeRanges = (data) => {
  const numbers = data.split(',').map((item) => parseInt(item, 36));
  const ranges = [];
  let previous = 0;
  for (let index = 0; index < numbers.length; index += 2) {
    const first = previous + numbers[index];
    previous = first + numbers[index + 1];
    ranges.push([first, previous]);
  }
  return ranges;
};

const rangeTables = lazy(() => ({
  wide: decodeRanges(WIDE_DATA),
  emojiPresentation: decodeRanges(EMOJI_PRESENTATION_DATA),
  emojiModifier: decodeRanges(EMOJI_MODIFIER_DATA),
  variationBase: decodeRanges(VARIATION_BASE_DATA),
  space: decodeRanges(SPACE_DATA),
  punctuation: decodeRanges(PUNCTUATION_DATA),
}));

const inRanges = (codepoint, ranges) => {
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const [first, last] = ranges[middle];
    if (codepoint < first) high = middle;
    else if (codepoint > last) low = middle + 1;
    else return true;
  }
  return false;
};

const rgiTrie = lazy(() => {
  const codepoints = RGI_CODEPOINT_DATA.split(',').map((item) => parseInt(item, 36));
  const edgeCodepoints = [];
  for (let index = 0; index < RGI_EDGE_DATA.length; index += 2) {
    edgeCodepoints.push(codepoints[parseInt(RGI_EDGE_DATA.slice(index, index + 2), 36)]);
  }
  const edgeStart = [];
  const edgeLength = [];
  const terminal = [];
  let start = 0;
  for (let index = 0; index < RGI_NODE_DATA.length; index += 2) {
    const packed = parseInt(RGI_NODE_DATA.slice(index, index + 2), 36);
    edgeStart.push(start);
    edgeLength.push(packed >> 1);
    terminal.push((packed & 1) === 1);
    start += packed >> 1;
  }
  return { edgeCodepoints, edgeStart, edgeLength, terminal };
});

const findTrieChild = (trie, node, codepoint) => {
  let low = trie.edgeStart[node];
  let high = low + trie.edgeLength[node];
  while (low < high) {
    const middle = (low + high) >> 1;
    const edge = trie.edgeCodepoints[middle];
    if (codepoint < edge) high = middle;
    else if (codepoint > edge) low = middle + 1;
    else return middle + 1;
  }
  return -1;
};

const MAX_RGI_CODEPOINTS = 10;

const matchRgiSequence = (text, index) => {
  const trie = rgiTrie();
  let node = 0;
  let cursor = index;
  let longest = 0;
  for (let depth = 0; cursor < text.length && depth < MAX_RGI_CODEPOINTS; depth += 1) {
    const codepoint = text.codePointAt(cursor);
    node = findTrieChild(trie, node, codepoint);
    if (node === -1) break;
    cursor += codepoint > 0xffff ? 2 : 1;
    if (trie.terminal[node]) longest = cursor - index;
  }
  return longest;
};

const between = (value, low, high) => value >= low && value <= high;

const isCombining = (cp) =>
  between(cp, 0x300, 0x36f) ||
  between(cp, 0x1ab0, 0x1aff) ||
  between(cp, 0x1dc0, 0x1dff) ||
  between(cp, 0x20d0, 0x20ff) ||
  between(cp, 0xfe20, 0xfe2f) ||
  between(cp, 0xfe00, 0xfe0f);

const isZeroWidthContinuation = (cp) =>
  isCombining(cp) ||
  inRanges(cp, rangeTables().emojiModifier) ||
  between(cp, 0x200b, 0x200f) ||
  between(cp, 0x202a, 0x202e) ||
  between(cp, 0x2060, 0x206f) ||
  cp === 0xfeff ||
  between(cp, 0xe0001, 0xe007f) ||
  between(cp, 0xe0100, 0xe01ef);

const runeWidth = (cp) => {
  if (cp === 0 || cp < 32 || between(cp, 0x7f, 0x9f)) return 0;
  if (isZeroWidthContinuation(cp)) return 0;
  const tables = rangeTables();
  if (inRanges(cp, tables.wide) || inRanges(cp, tables.emojiPresentation)) return 2;
  return 1;
};

const hasKeycapSuffix = (text, start) => {
  const index = text.charCodeAt(start) === 0xfe0f ? start + 1 : start;
  return text.charCodeAt(index) === 0x20e3;
};

const isKeycapBase = (code) => code === 0x23 || code === 0x2a || (code >= 0x30 && code <= 0x39);

const codepointLength = (codepoint) => (codepoint > 0xffff ? 2 : 1);

const displayUnitAt = (text, index) => {
  if (index >= text.length) return { len: 0, width: 0 };
  const code = text.charCodeAt(index);
  const keycap = isKeycapBase(code) && hasKeycapSuffix(text, index + 1);
  if (code < 0x80 && !keycap) return { len: 1, width: code < 32 || code === 0x7f ? 0 : 1 };
  const rgi = matchRgiSequence(text, index);
  if (rgi !== 0) return { len: rgi, width: 2 };
  const first = text.codePointAt(index);
  const firstLength = codepointLength(first);
  const next = index + firstLength;
  if (next < text.length && inRanges(first, rangeTables().variationBase)) {
    const selector = text.codePointAt(next);
    if (selector === 0xfe0e) {
      return { len: firstLength + 1, width: inRanges(first, rangeTables().wide) ? 2 : 1 };
    }
    if (selector === 0xfe0f) return { len: firstLength + 1, width: 2 };
  }
  return { len: firstLength, width: runeWidth(first) };
};

export const ansiSequenceEnd = (text, index) => {
  if (index >= text.length || text.charCodeAt(index) !== 0x1b) return index;
  if (index + 1 >= text.length) return text.length;
  const kind = text[index + 1];
  if (kind === '[') {
    for (let cursor = index + 2; cursor < text.length; cursor += 1) {
      const code = text.charCodeAt(cursor);
      if (code >= 0x40 && code <= 0x7e) return cursor + 1;
    }
    return text.length;
  }
  if (kind === ']') {
    for (let cursor = index + 2; cursor < text.length; cursor += 1) {
      if (text.charCodeAt(cursor) === 0x07) return cursor + 1;
      if (text.charCodeAt(cursor) === 0x1b && text[cursor + 1] === '\\') return cursor + 2;
    }
    return text.length;
  }
  return Math.min(index + 2, text.length);
};

const measure = (text, skipAnsi) => {
  let width = 0;
  let index = 0;
  while (index < text.length) {
    if (skipAnsi && text.charCodeAt(index) === 0x1b) {
      index = ansiSequenceEnd(text, index);
      continue;
    }
    const unit = displayUnitAt(text, index);
    width += unit.width;
    index += unit.len;
  }
  return width;
};

export const visibleWidth = (text) => measure(text, false);

export const visibleWidthIgnoringAnsi = (text) => measure(text, true);

const prefixLength = (text, maxWidth, skipAnsi) => {
  if (maxWidth === 0) return 0;
  let width = 0;
  let index = 0;
  while (index < text.length) {
    if (skipAnsi && text.charCodeAt(index) === 0x1b) {
      index = ansiSequenceEnd(text, index);
      continue;
    }
    const unit = displayUnitAt(text, index);
    if (unit.width > maxWidth - width) break;
    width += unit.width;
    index += unit.len;
  }
  return index;
};

export const prefixByWidth = (text, maxWidth) => text.slice(0, prefixLength(text, maxWidth, false));

export const prefixByWidthIgnoringAnsi = (text, maxWidth) => text.slice(0, prefixLength(text, maxWidth, true));

const wrapCutIgnoringAnsi = (text, maxWidth) => {
  const prefix = prefixByWidthIgnoringAnsi(text, maxWidth);
  if (prefix.length === text.length) return prefix;
  let lastSpace = null;
  let index = 0;
  while (index < prefix.length) {
    if (prefix.charCodeAt(index) === 0x1b) {
      index = ansiSequenceEnd(prefix, index);
      continue;
    }
    const unit = displayUnitAt(prefix, index);
    if (prefix[index] === ' ' || prefix[index] === '\t') lastSpace = index;
    index += unit.len;
  }
  if (lastSpace !== null && lastSpace > 0) return text.slice(0, lastSpace);
  return prefix;
};

const shouldWrapAt = (col, width, cols) => col + width - 1 > cols;

const nextTabStopColumn = (col, cols) => {
  if (col >= cols) return cols;
  return Math.min((Math.floor((col - 1) / 8) + 1) * 8 + 1, cols);
};

export const wrapAnsi = (text, cols) => wrapProse(text, cols, 0);

const DARK_THEME = {
  light: false,
  inlineCodeOpen: '\x1b[38;5;255m',
  taskCompletedOpen: '\x1b[38;5;252m',
  linkStyle: '\x1b[38;5;75m',
  syntax: {
    keyword: '\x1b[38;5;252m',
    string: '\x1b[38;5;250m',
    number: '\x1b[38;5;250m',
    comment: '\x1b[38;5;245m',
    function: '\x1b[38;5;252m',
    variable: '\x1b[38;5;252m',
    operator: '\x1b[38;5;252m',
  },
};

const LIGHT_THEME = {
  light: true,
  inlineCodeOpen: '\x1b[38;5;235m',
  taskCompletedOpen: '\x1b[38;5;238m',
  linkStyle: '\x1b[38;5;25m',
  syntax: {
    keyword: '\x1b[38;5;238m',
    string: '\x1b[38;5;241m',
    number: '\x1b[38;5;241m',
    comment: '\x1b[38;5;243m',
    function: '\x1b[38;5;238m',
    variable: '\x1b[38;5;238m',
    operator: '\x1b[38;5;238m',
  },
};

let activeTheme = DARK_THEME;

const withTheme = (light, run) => {
  const previous = activeTheme;
  activeTheme = light ? LIGHT_THEME : DARK_THEME;
  try {
    return run();
  } finally {
    activeTheme = previous;
  }
};

const BOLD_OPEN = '\x1b[1m';
const BOLD_CLOSE = '\x1b[22m';
const ITALIC_OPEN = '\x1b[3m';
const ITALIC_CLOSE = '\x1b[23m';
const DIM_OPEN = '\x1b[2m';
const DIM_CLOSE = '\x1b[22m';
const UNDERLINE_OPEN = '\x1b[4m';
const UNDERLINE_CLOSE = '\x1b[24m';
const STRIKE_OPEN = '\x1b[9m';
const STRIKE_CLOSE = '\x1b[29m';
const OSC8_CLOSE = '\x1b]8;;\x1b\\';
const RULE_CHAR = '─';
const HORIZONTAL_RULE_WIDTH = 60;
const MAX_PIPE_BUFFER_BYTES = 32 * 1024;
const MAX_LINK_URL_BYTES = 2083;

const sgrHasParam = (open, param) => {
  let rest = open;
  for (let start = rest.indexOf('\x1b['); start !== -1; start = rest.indexOf('\x1b[')) {
    const after = rest.slice(start + 2);
    const end = after.indexOf('m');
    if (end === -1) return false;
    if (paramsContain(after.slice(0, end).split(';'), param)) return true;
    rest = after.slice(end + 1);
  }
  return false;
};

const paramsContain = (parts, param) => {
  let skip = 0;
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (skip > 0) {
      skip -= 1;
      continue;
    }
    if (part === '38' || part === '48') {
      if (part === param) return true;
      index += 1;
      if (index >= parts.length) return false;
      if (parts[index] === '2') skip = 3;
      else if (parts[index] === '5') skip = 1;
      continue;
    }
    if (part === param) return true;
  }
  return false;
};

const closingFor = (open) => {
  const hasBackground = sgrHasParam(open, '48');
  const hasBold = sgrHasParam(open, '1');
  const hasItalic = sgrHasParam(open, '3');
  const background = hasBackground ? '\x1b[49m' : '';
  if (hasBold && hasItalic) return `\x1b[39m${background}\x1b[22m\x1b[23m`;
  if (hasBold) return `\x1b[39m${background}\x1b[22m`;
  if (hasItalic) return `\x1b[39m${background}\x1b[23m`;
  return `\x1b[39m${background}`;
};

const FOREGROUND_BUFFER_BYTES = 24;

const hasForegroundColor = (body) =>
  body.split(';').some((param) => {
    if (param === '38') return true;
    if (!/^\d+$/.test(param) || Number(param) > 255) return false;
    const value = Number(param);
    return (value >= 30 && value <= 37) || (value >= 90 && value <= 97);
  });

const STYLE_FLAGS = new Map([['1', 'bold'], ['2', 'dim'], ['3', 'italic'], ['4', 'underline'], ['9', 'strike']]);

class SgrState {
  constructor() {
    this.bold = false;
    this.dim = false;
    this.italic = false;
    this.underline = false;
    this.strike = false;
    this.fg = 'none';
    this.fgSequence = '';
  }

  clone() {
    return Object.assign(new SgrState(), this);
  }

  reset() {
    Object.assign(this, new SgrState());
  }

  isActive() {
    return this.bold || this.dim || this.italic || this.underline || this.strike || this.fg !== 'none';
  }

  apply(sequence) {
    if (sequence.length < 3 || sequence[0] !== '\x1b' || sequence[1] !== '[') return;
    if (sequence[sequence.length - 1] !== 'm') return;
    const body = sequence.slice(2, -1);
    if (body === '' || body === '0') this.reset();
    else if (STYLE_FLAGS.has(body)) this[STYLE_FLAGS.get(body)] = true;
    else if (body === '22') this.clearIntensity();
    else if (body === '23') this.italic = false;
    else if (body === '24') this.underline = false;
    else if (body === '29') this.strike = false;
    else if (body === '39') this.fg = 'none';
    else this.applyCompound(sequence, body);
  }

  clearIntensity() {
    this.bold = false;
    this.dim = false;
  }

  applyCompound(sequence, body) {
    if (body.includes(';')) this.applyParams(body.split(';'));
    if (!hasForegroundColor(body)) return;
    if (sequence === activeTheme.inlineCodeOpen) this.fg = 'inline_code';
    else if (sequence === activeTheme.linkStyle) this.fg = 'link';
    else if (sequence.length <= FOREGROUND_BUFFER_BYTES) {
      this.fgSequence = sequence;
      this.fg = 'other';
    }
  }

  applyParams(params) {
    for (let index = 0; index < params.length; index += 1) {
      const param = params[index];
      if (param === '38' || param === '48') {
        index += 1;
        if (index < params.length) index += params[index] === '2' ? 3 : 1;
        continue;
      }
      if (STYLE_FLAGS.has(param)) this[STYLE_FLAGS.get(param)] = true;
    }
  }

  opens() {
    let out = '';
    if (this.bold) out += BOLD_OPEN;
    if (this.dim) out += DIM_OPEN;
    if (this.italic) out += ITALIC_OPEN;
    if (this.underline) out += UNDERLINE_OPEN;
    if (this.strike) out += STRIKE_OPEN;
    if (this.fg === 'inline_code') out += activeTheme.inlineCodeOpen;
    else if (this.fg === 'link') out += activeTheme.linkStyle;
    else if (this.fg === 'other') out += this.fgSequence;
    return out;
  }
}

const isSpace = (char) => char === ' ' || char === '\t';

const leftTrim = (line) => {
  let index = 0;
  while (index < line.length && isSpace(line[index])) index += 1;
  return line.slice(index);
};

const trimBoth = (text, chars) => {
  let start = 0;
  let end = text.length;
  while (start < end && chars.includes(text[start])) start += 1;
  while (end > start && chars.includes(text[end - 1])) end -= 1;
  return text.slice(start, end);
};

const trimEnd = (text, chars) => {
  let end = text.length;
  while (end > 0 && chars.includes(text[end - 1])) end -= 1;
  return text.slice(0, end);
};

const isBlankLine = (line) => trimBoth(line, ' \t').length === 0;

const isAsciiAlpha = (char) => /^[A-Za-z]$/.test(char);

const isAsciiAlphaNumeric = (char) => /^[A-Za-z0-9]$/.test(char);

const isAsciiWordChar = (char) => isAsciiAlphaNumeric(char) || char === '_';

const isAsciiWhitespace = (char) => char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === '\x0b' || char === '\x0c';

const isTrailingUrlPunctuation = (char) => '.,;:!?'.includes(char);

const ESCAPABLE_PUNCTUATION = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~';

const isEscapedPunctuationAt = (text, index) => {
  if (index === 0 || index >= text.length || !ESCAPABLE_PUNCTUATION.includes(text[index])) return false;
  let slashes = 0;
  for (let cursor = index; cursor > 0 && text[cursor - 1] === '\\'; cursor -= 1) slashes += 1;
  return slashes % 2 === 1;
};

const unescapePunctuation = (text) => {
  let out = '';
  let index = 0;
  while (index < text.length) {
    if (text[index] === '\\' && index + 1 < text.length && isEscapedPunctuationAt(text, index + 1)) {
      out += text[index + 1];
      index += 2;
    } else {
      out += text[index];
      index += 1;
    }
  }
  return out;
};

const withoutHardBreakMarker = (line, hasLineFeed) => {
  if (!hasLineFeed || line.length === 0 || line[line.length - 1] !== '\\') return line;
  let slashStart = line.length;
  while (slashStart > 0 && line[slashStart - 1] === '\\') slashStart -= 1;
  if ((line.length - slashStart) % 2 === 0) return line;
  return line.slice(0, -1);
};

const hexEscape = (code, width, prefix, open, close) => `${prefix}${open}${code.toString(16).padStart(width, '0')}${close}`;

const terminalSafeText = (raw) => {
  let out = '';
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index];
    const code = raw.charCodeAt(index);
    if (char === '\n' || char === '\t') out += char;
    else if (char === '\r' && raw[index + 1] === '\n') continue;
    else if (code < 0x20 || code === 0x7f) out += hexEscape(code, 2, '\\x', '', '');
    else if (code >= 0x80 && code <= 0x9f) out += hexEscape(code, 4, '\\u', '{', '}');
    else out += char;
  }
  return out;
};

const parseCodeFence = (line) => {
  let index = 0;
  while (index < line.length && isSpace(line[index])) index += 1;
  const indent = index;
  if (index >= line.length) return null;
  const marker = line[index];
  if (marker !== '`' && marker !== '~') return null;
  let run = 0;
  while (index < line.length && line[index] === marker) {
    index += 1;
    run += 1;
  }
  if (run < 3) return null;
  return { marker, run, indent };
};

const closesCodeFence = (line, open) => {
  const fence = parseCodeFence(line);
  if (fence === null || fence.marker !== open.marker || fence.run < open.run) return false;
  return isBlankLine(line.slice(fence.indent + fence.run));
};

const codeFenceLanguage = (line) => {
  const fence = parseCodeFence(line);
  if (fence === null) return '';
  const info = trimBoth(line.slice(fence.indent + fence.run), ' \t');
  const end = info.search(/[ \t]/);
  return end === -1 ? info : info.slice(0, end);
};

const stripFenceIndent = (line, indent) => {
  let index = 0;
  while (index < line.length && index < indent && isSpace(line[index])) index += 1;
  return line.slice(index);
};

const hasIndentedCodePrefix = (line) => line.length > 0 && (line[0] === '\t' || line.startsWith('    '));

const deindentCodeLine = (line) => (line[0] === '\t' ? line.slice(1) : line.slice(4));

const withoutClosingHashes = (content) => {
  const trimmed = trimEnd(content, ' \t');
  let end = trimmed.length;
  while (end > 0 && trimmed[end - 1] === '#') end -= 1;
  if (end === trimmed.length) return content;
  if (end === 0) return '';
  if (!isSpace(trimmed[end - 1])) return content;
  return trimEnd(trimmed.slice(0, end), ' \t');
};

const parseHeader = (line) => {
  let start = 0;
  while (start < 3 && start < line.length && line[start] === ' ') start += 1;
  let level = 0;
  while (level < 6 && start + level < line.length && line[start + level] === '#') level += 1;
  if (level === 0) return null;
  const markerEnd = start + level;
  if (markerEnd >= line.length || line[markerEnd] !== ' ') return null;
  return { level, content: withoutClosingHashes(line.slice(markerEnd + 1)) };
};

const parseSetextUnderline = (line) => {
  let level = null;
  for (const char of line) {
    if (isSpace(char)) continue;
    let next;
    if (char === '=') next = 1;
    else if (char === '-') next = 2;
    else return null;
    if (level !== null && level !== next) return null;
    level = next;
  }
  return level;
};

const definitionMarkerBody = (line) => {
  if (line.length < 2 || line[0] !== ':') return null;
  let bodyStart = 1;
  while (bodyStart < line.length && isSpace(line[bodyStart])) bodyStart += 1;
  if (bodyStart === 1 || bodyStart === line.length) return null;
  return line.slice(bodyStart);
};

const parseFootnoteDefinition = (line) => {
  if (line.length < 6 || line[0] !== '[' || line[1] !== '^') return null;
  const close = line.indexOf(']', 2);
  if (close === -1 || close === 2 || close + 1 >= line.length || line[close + 1] !== ':') return null;
  let bodyStart = close + 2;
  while (bodyStart < line.length && isSpace(line[bodyStart])) bodyStart += 1;
  if (bodyStart === line.length) return null;
  return { label: line.slice(2, close), body: line.slice(bodyStart) };
};

const footnoteContinuationBody = (line) => {
  if (line.length > 0 && line[0] === '\t') return line.slice(1);
  if (line.length >= 2 && line[0] === ' ' && line[1] === ' ') return line.slice(2);
  return null;
};

const parseBlockquote = (line) => {
  let index = 0;
  while (index < line.length && line[index] === ' ') index += 1;
  const indentEnd = index;
  if (index === line.length || line[index] !== '>') return null;
  index += 1;
  if (index === line.length) return { indent: line.slice(0, indentEnd), depth: 1, content: '' };
  if (line[index] !== ' ') return null;
  index += 1;
  let depth = 1;
  while (index < line.length && line[index] === '>') {
    const afterMarker = index + 1;
    if (afterMarker < line.length && line[afterMarker] !== ' ') break;
    depth += 1;
    index = afterMarker;
    if (index === line.length) break;
    index += 1;
  }
  return { indent: line.slice(0, indentEnd), depth, content: line.slice(index) };
};

const BULLET = '•';

const parseUnorderedList = (line) => {
  let index = 0;
  while (index < line.length && isSpace(line[index])) index += 1;
  const rest = line.slice(index);
  let markerLength;
  if (rest.length > 0 && '-*+'.includes(rest[0])) markerLength = 1;
  else if (rest.startsWith(BULLET)) markerLength = BULLET.length;
  else return null;
  if (markerLength >= rest.length || !isSpace(rest[markerLength])) return null;
  return { indent: line.slice(0, index), content: rest.slice(markerLength + 1) };
};

const parseOrderedList = (line) => {
  let index = 0;
  while (index < line.length && isSpace(line[index])) index += 1;
  const indentEnd = index;
  while (index < line.length && line[index] >= '0' && line[index] <= '9') index += 1;
  if (index === indentEnd || index - indentEnd > 9) return null;
  if (index + 1 >= line.length) return null;
  if (line[index] !== '.' && line[index] !== ')') return null;
  if (!isSpace(line[index + 1])) return null;
  return { indent: line.slice(0, indentEnd), marker: line.slice(indentEnd, index + 1), content: line.slice(index + 2) };
};

const parseTaskListItem = (content) => {
  if (content.length < 3 || content[0] !== '[' || content[2] !== ']') return null;
  let completed;
  if (content[1] === ' ') completed = false;
  else if (content[1] === 'x' || content[1] === 'X') completed = true;
  else return null;
  if (content.length === 3) return { completed, hasSeparator: false, content: '' };
  if (content[3] !== ' ') return null;
  return { completed, hasSeparator: true, content: content.slice(4) };
};

const isHorizontalRule = (line) => {
  const trimmed = leftTrim(line);
  if (trimmed.length < 3) return false;
  const ruleChar = trimmed[0];
  if (ruleChar !== '-' && ruleChar !== '*' && ruleChar !== '_') return false;
  let count = 0;
  for (const char of trimmed) {
    if (char === ruleChar) count += 1;
    else if (!isSpace(char)) return false;
  }
  return count >= 3;
};

const isPipeLine = (line) => {
  const trimmed = leftTrim(line);
  for (let index = 0; index < trimmed.length; index += 1) {
    if (trimmed[index] === '|' && !isEscapedPunctuationAt(trimmed, index)) return true;
  }
  return false;
};

const isSeparatorLine = (line) => {
  const trimmed = leftTrim(line);
  if (trimmed.length === 0) return false;
  let seenDash = false;
  let seenPipe = false;
  for (const char of trimmed) {
    if (char === '|') seenPipe = true;
    else if (char === '-') seenDash = true;
    else if (char !== ':' && !isSpace(char)) return false;
  }
  return seenDash && seenPipe;
};

const isValidTable = (buffer) => {
  const lines = buffer.endsWith('\n') ? buffer.slice(0, -1).split('\n') : buffer.split('\n');
  return lines.length >= 2 && isSeparatorLine(lines[1]);
};

const isLazyBlockquoteContinuation = (line) => {
  if (trimBoth(line, ' \t').length === 0) return false;
  if (parseBlockquote(line) !== null || parseHeader(line) !== null) return false;
  if (parseUnorderedList(line) !== null || parseOrderedList(line) !== null) return false;
  return parseCodeFence(leftTrim(line)) === null && !isPipeLine(line) && !isHorizontalRule(line);
};

const isSetextCandidate = (line) => {
  if (line.length === 0 || line[0] === ' ' || line[0] === '\t' || line[0] === ':') return false;
  if (parseHeader(line) !== null || parseBlockquote(line) !== null) return false;
  if (parseUnorderedList(line) !== null || parseOrderedList(line) !== null) return false;
  return parseCodeFence(line) === null && !isPipeLine(line) && !isHorizontalRule(line) && parseSetextUnderline(line) === null;
};

let linkIdCounter = 1;

export const resetLinkIds = (next = 1) => {
  linkIdCounter = next;
};

const takeLinkId = () => {
  const id = linkIdCounter;
  linkIdCounter += 1;
  return id;
};

const utf8Length = (text) => new TextEncoder().encode(text).length;

const codepointBefore = (text, index) => {
  if (index === 0) return 0x20;
  const low = text.charCodeAt(index - 1);
  if (low >= 0xdc00 && low <= 0xdfff && index >= 2) return text.codePointAt(index - 2);
  return low;
};

const codepointAt = (text, index) => (index >= text.length ? 0x20 : text.codePointAt(index));

const isFlankingWhitespace = (cp) => {
  if (cp < 0x80) return cp === 0x20 || cp === 0x09 || cp === 0x0a || cp === 0x0c || cp === 0x0d;
  return inRanges(cp, rangeTables().space);
};

const isFlankingPunctuation = (cp) => {
  if (cp < 0x80) return cp > 0x20 && cp < 0x7f && !/[A-Za-z0-9]/.test(String.fromCharCode(cp));
  return inRanges(cp, rangeTables().punctuation);
};

const markerRunEnd = (text, start) => {
  let end = start;
  while (end < text.length && text[end] === text[start]) end += 1;
  return end;
};

const delimiterAt = (text, start, end) => {
  const marker = text[start];
  const length = end - start;
  if (marker === '~' && length !== 2) return null;
  const before = codepointBefore(text, start);
  const after = codepointAt(text, end);
  const beforeSpace = isFlankingWhitespace(before);
  const afterSpace = isFlankingWhitespace(after);
  const beforePunct = isFlankingPunctuation(before);
  const afterPunct = isFlankingPunctuation(after);
  const leftFlanking = !afterSpace && (!afterPunct || beforeSpace || beforePunct);
  const rightFlanking = !beforeSpace && (!beforePunct || afterSpace || afterPunct);
  let canOpen = leftFlanking;
  let canClose = rightFlanking;
  if (marker === '_') {
    canOpen = leftFlanking && (!rightFlanking || beforePunct);
    canClose = rightFlanking && (!leftFlanking || afterPunct);
  }
  if (!canOpen && !canClose) return null;
  return {
    kind: 'delimiter',
    marker,
    start,
    origLength: length,
    remaining: length,
    canOpen,
    canClose,
    openHead: null,
    closeHead: null,
    closeTail: null,
  };
};

const MARKER_SLOTS = { '*': 0, _: 1, '~': 2 };

const violatesRuleOfThree = (opener, closer) => {
  if (!opener.canClose && !closer.canOpen) return false;
  const sum = opener.origLength + closer.origLength;
  if (sum % 3 !== 0) return false;
  return opener.origLength % 3 !== 0 || closer.origLength % 3 !== 0;
};

const newOpenersBottom = () => Array.from({ length: 3 }, () => Array.from({ length: 2 }, () => [0, 0, 0]));

const styleForMatch = (opener, useLength) => {
  if (opener.marker === '~') return 'strike';
  return useLength === 2 ? 'bold' : 'italic';
};

const recordMatch = (matches, opener, closer, style) => {
  const index = matches.length;
  matches.push({ style, nextOpen: opener.openHead, nextClose: null });
  opener.openHead = index;
  if (closer.closeTail !== null) matches[closer.closeTail].nextClose = index;
  else closer.closeHead = index;
  closer.closeTail = index;
};

const closeDelimiter = (closer, stack, tokens, matches, bottoms) => {
  const bottom = bottoms[MARKER_SLOTS[closer.marker]][closer.canOpen ? 1 : 0];
  let matchedInSearch = false;
  let depth = stack.length;
  while (closer.remaining > 0 && depth > 0) {
    depth -= 1;
    const entry = stack[depth];
    if (entry.seq <= bottom[closer.origLength % 3]) break;
    const opener = tokens[entry.token];
    if (opener.marker !== closer.marker) continue;
    if (opener.marker !== '~' && violatesRuleOfThree(opener, closer)) continue;
    const useLength = opener.marker === '~' || (opener.remaining >= 2 && closer.remaining >= 2) ? 2 : 1;
    recordMatch(matches, opener, closer, styleForMatch(opener, useLength));
    opener.remaining -= useLength;
    closer.remaining -= useLength;
    stack.length = opener.remaining === 0 ? depth : depth + 1;
    depth = stack.length;
    matchedInSearch = closer.remaining === 0;
  }
  if (!matchedInSearch && stack.length > 0) bottom[closer.origLength % 3] = stack[stack.length - 1].seq;
};

const matchDelimiters = (tokens) => {
  const stack = [];
  const matches = [];
  const bottoms = newOpenersBottom();
  let nextSeq = 1;
  tokens.forEach((token, tokenIndex) => {
    if (token.kind !== 'delimiter') return;
    if (token.canClose) closeDelimiter(token, stack, tokens, matches, bottoms);
    if (token.canOpen && token.remaining > 0) {
      stack.push({ token: tokenIndex, seq: nextSeq });
      nextSeq += 1;
    }
  });
  return matches;
};

const STYLE_SEQUENCES = {
  bold: [BOLD_OPEN, BOLD_CLOSE],
  italic: [ITALIC_OPEN, ITALIC_CLOSE],
  strike: [STRIKE_OPEN, STRIKE_CLOSE],
};

const emitStyle = (style, opening, depth, suppressBold) => {
  const [open, close] = STYLE_SEQUENCES[style];
  const visible = !(style === 'bold' && suppressBold);
  if (opening) {
    depth[style] += 1;
    return visible ? open : '';
  }
  depth[style] -= 1;
  if (!visible) return '';
  return depth[style] > 0 ? close + open : close;
};

const emitDelimiter = (text, token, matches, depth, options) => {
  let out = '';
  for (let close = token.closeHead; close !== null; close = matches[close].nextClose) {
    out += emitStyle(matches[close].style, false, depth, options.suppressBold);
  }
  out += text.slice(token.start, token.start + token.remaining);
  for (let open = token.openHead; open !== null; open = matches[open].nextOpen) {
    out += emitStyle(matches[open].style, true, depth, options.suppressBold);
  }
  return out;
};

const emitCode = (content) => {
  const urlEnd = codeSpanUrlEnd(content);
  let out = activeTheme.inlineCodeOpen;
  if (urlEnd === null) {
    out += content;
  } else {
    const url = content.slice(0, urlEnd);
    out += `\x1b]8;id=gm-${takeLinkId()};${url}\x1b\\${url}${OSC8_CLOSE}${content.slice(urlEnd)}`;
  }
  return out + closingFor(activeTheme.inlineCodeOpen);
};

const emitInlineLink = (link, restoreUnderline, visiblePrefix) => {
  const linkStyle = activeTheme.linkStyle;
  let out = `\x1b]8;id=gm-${takeLinkId()};${link.destinationPrefix}${link.url}\x1b\\`;
  out += linkStyle + UNDERLINE_OPEN;
  if (visiblePrefix !== null) out += visiblePrefix;
  const visible = link.text.length === 0 && visiblePrefix !== null ? 'image' : link.text;
  out += link.labelMode === 'escaped' ? unescapePunctuation(visible) : visible;
  out += UNDERLINE_CLOSE + closingFor(linkStyle) + OSC8_CLOSE;
  return restoreUnderline ? out + UNDERLINE_OPEN : out;
};

const emitFootnoteMarker = (number) => `${DIM_OPEN}[${number}]${DIM_CLOSE}`;

const emitTokens = (text, tokens, matches, options) => {
  const depth = { bold: 0, italic: 0, strike: 0 };
  let out = '';
  for (const token of tokens) {
    if (token.kind === 'text') out += token.text;
    else if (token.kind === 'entity') out += token.text;
    else if (token.kind === 'code') out += emitCode(token.text);
    else if (token.kind === 'link') out += emitInlineLink(token.link, options.restoreUnderline, token.visiblePrefix);
    else if (token.kind === 'footnote') out += emitFootnoteMarker(token.number);
    else out += emitDelimiter(text, token, matches, depth, options);
  }
  return out;
};

const codeSpanAt = (text, start) => {
  const run = backtickRunLength(text, start);
  if (run === 0) return null;
  let cursor = start + run;
  while (cursor < text.length) {
    if (text[cursor] !== '`') {
      cursor += 1;
      continue;
    }
    const candidate = backtickRunLength(text, cursor);
    if (candidate === run) return codeSpanBounds(text, start, run, cursor);
    cursor += candidate;
  }
  return null;
};

const codeSpanBounds = (text, start, run, close) => {
  let contentStart = start + run;
  let contentEnd = close;
  const content = text.slice(contentStart, contentEnd);
  if (content.length >= 2 && content[0] === ' ' && content[content.length - 1] === ' ' && trimBoth(content, ' ').length > 0) {
    contentStart += 1;
    contentEnd -= 1;
  }
  return { contentStart, contentEnd, end: close + run };
};

const backtickRunLength = (text, start) => {
  let end = start;
  while (end < text.length && text[end] === '`') end += 1;
  return end - start;
};

const NAMED_ENTITIES = {
  amp: 0x26,
  lt: 0x3c,
  gt: 0x3e,
  quot: 0x22,
  apos: 0x27,
  nbsp: 0xa0,
  copy: 0xa9,
  reg: 0xae,
  hellip: 0x2026,
  mdash: 0x2014,
  ndash: 0x2013,
  larr: 0x2190,
  rarr: 0x2192,
};

const MAX_ENTITY_NAME = 8;

const parseEntityNumber = (digits, hex) => {
  const body = digits.startsWith('+') ? digits.slice(1) : digits;
  const pattern = hex ? /^[0-9a-fA-F]+$/ : /^[0-9]+$/;
  if (!pattern.test(body)) return null;
  const value = parseInt(body, hex ? 16 : 10);
  return value > 0x1fffff ? null : value;
};

const entityCodepoint = (name) => {
  if (name[0] !== '#') return Object.hasOwn(NAMED_ENTITIES, name) ? NAMED_ENTITIES[name] : null;
  const hex = name.length > 1 && (name[1] === 'x' || name[1] === 'X');
  const digits = hex ? name.slice(2) : name.slice(1);
  if (digits.length === 0) return null;
  const value = parseEntityNumber(digits, hex);
  if (value === null) return null;
  if (value !== 0 && (value < 0x20 || (value >= 0x7f && value <= 0x9f))) return null;
  if (value === 0 || (value >= 0xd800 && value <= 0xdfff)) return 0xfffd;
  return value;
};

const decodeEntity = (text, start) => {
  const windowEnd = Math.min(text.length, start + 1 + MAX_ENTITY_NAME + 1);
  const semicolon = text.slice(0, windowEnd).indexOf(';', start + 1);
  if (semicolon === -1) return null;
  const name = text.slice(start + 1, semicolon);
  if (name.length === 0) return null;
  const codepoint = entityCodepoint(name);
  if (codepoint === null || codepoint > 0x10ffff) return null;
  return { text: String.fromCodePoint(codepoint), end: semicolon + 1 };
};

const skipInlineSpaces = (text, start) => {
  let cursor = start;
  while (cursor < text.length && isSpace(text[cursor])) cursor += 1;
  return cursor;
};

const linkTitleEnd = (text, start) => {
  if (start >= text.length) return null;
  const closer = { '"': '"', "'": "'", '(': ')' }[text[start]];
  if (closer === undefined) return null;
  for (let cursor = start + 1; cursor < text.length; cursor += 1) {
    if (text[cursor] === '\\' && cursor + 1 < text.length) {
      cursor += 1;
      continue;
    }
    if (text[cursor] === '\n') return null;
    if (text[cursor] === closer) return cursor + 1;
  }
  return null;
};

const parseAngleDestination = (text, start) => {
  const close = text.indexOf('>', start + 1);
  if (close === -1) return null;
  const url = text.slice(start + 1, close);
  if (url.includes('<') || url.includes('\n')) return null;
  return { url, cursor: close + 1 };
};

const parseBareDestination = (text, start) => {
  let cursor = start;
  let depth = 0;
  while (cursor < text.length) {
    const code = text.charCodeAt(cursor);
    if (text[cursor] === '\\' && cursor + 1 < text.length) {
      cursor += 2;
      continue;
    }
    if (code <= 0x20 || code === 0x7f) break;
    if (text[cursor] === '(') depth += 1;
    else if (text[cursor] === ')') {
      if (depth === 0) break;
      depth -= 1;
    }
    cursor += 1;
  }
  if (depth !== 0 || cursor === start) return null;
  return { url: text.slice(start, cursor), cursor };
};

const parseLinkDestination = (text, start) => {
  const first = skipInlineSpaces(text, start);
  if (first >= text.length) return null;
  const destination = text[first] === '<' ? parseAngleDestination(text, first) : parseBareDestination(text, first);
  if (destination === null) return null;
  const afterUrl = destination.cursor;
  let cursor = skipInlineSpaces(text, afterUrl);
  if (cursor > afterUrl && cursor < text.length && text[cursor] !== ')') {
    cursor = linkTitleEnd(text, cursor);
    if (cursor === null) return null;
    cursor = skipInlineSpaces(text, cursor);
  }
  if (cursor >= text.length || text[cursor] !== ')') return null;
  return { url: destination.url, end: cursor + 1 };
};

const isValidLinkUrl = (url, prefix = '') => {
  if (url.length === 0 || utf8Length(prefix) + utf8Length(url) > MAX_LINK_URL_BYTES) return false;
  return !/[\x00-\x1f\x7f]/.test(prefix + url);
};

const makeLink = (fields) => ({ destinationPrefix: '', labelMode: 'escaped', ...fields });

const parseInlineBracketDestination = (text, start, allowEmptyText) => {
  if (start >= text.length || text[start] !== '[') return null;
  let cursor = start + 1;
  while (cursor < text.length && text[cursor] !== ']' && text[cursor] !== '\n') cursor += 1;
  if (cursor >= text.length || text[cursor] !== ']') return null;
  const textEnd = cursor;
  if (!allowEmptyText && textEnd === start + 1) return null;
  if (textEnd + 1 >= text.length || text[textEnd + 1] !== '(') return null;
  const destination = parseLinkDestination(text, textEnd + 2);
  if (destination === null || !isValidLinkUrl(destination.url)) return null;
  return makeLink({ text: text.slice(start + 1, textEnd), url: destination.url, end: destination.end });
};

const parseInlineLink = (text, start) => parseInlineBracketDestination(text, start, false);

const parseInlineImage = (text, start) => {
  if (start + 1 >= text.length || text[start] !== '!' || text[start + 1] !== '[') return null;
  return parseInlineBracketDestination(text, start + 1, true);
};

const malformedLinkCandidateEnd = (text, start) => {
  if (start >= text.length || text[start] !== '[') return null;
  let labelEnd = start + 1;
  while (labelEnd < text.length && text[labelEnd] !== ']' && text[labelEnd] !== '\n') labelEnd += 1;
  if (labelEnd >= text.length || text[labelEnd] !== ']') return null;
  if (labelEnd + 1 >= text.length || text[labelEnd + 1] !== '(') return null;
  let candidateEnd = labelEnd + 2;
  while (candidateEnd < text.length && text[candidateEnd] !== ')' && text[candidateEnd] !== '\n') candidateEnd += 1;
  if (candidateEnd < text.length && text[candidateEnd] === ')') return candidateEnd + 1;
  return candidateEnd;
};

const angleAutolinkCandidateEnd = (text, start) => {
  if (start >= text.length || text[start] !== '<') return start;
  let end = start + 1;
  while (end < text.length && text[end] !== '>' && text[end] !== '\n') end += 1;
  return end < text.length && text[end] === '>' ? end + 1 : end;
};

const isValidAngleUri = (value) => {
  const colon = value.indexOf(':');
  if (colon < 2 || colon > 32 || !isAsciiAlpha(value[0])) return false;
  for (const char of value.slice(1, colon)) {
    if (!isAsciiAlphaNumeric(char) && char !== '+' && char !== '-' && char !== '.') return false;
  }
  return !/[\x00-\x20<>]/.test(value.slice(colon + 1));
};

const EMAIL_LOCAL_PUNCTUATION = ".!#$%&'*+/=?^_`{|}~-";

const isValidEmailDomainLabel = (label) => {
  if (label.length === 0 || label.length > 63) return false;
  for (let index = 0; index < label.length; index += 1) {
    const edge = index === 0 || index + 1 === label.length;
    const char = label[index];
    if (!isAsciiAlphaNumeric(char) && (edge || char !== '-')) return false;
  }
  return true;
};

const isValidAngleEmail = (value) => {
  const at = value.indexOf('@');
  if (at === -1 || value.indexOf('@', at + 1) !== -1) return false;
  if (at === 0 || at + 1 >= value.length) return false;
  for (const char of value.slice(0, at)) {
    if (!isAsciiAlphaNumeric(char) && !EMAIL_LOCAL_PUNCTUATION.includes(char)) return false;
  }
  return value.slice(at + 1).split('.').every(isValidEmailDomainLabel);
};

const parseAngleAutolink = (text, start) => {
  if (start >= text.length || text[start] !== '<') return null;
  const end = angleAutolinkCandidateEnd(text, start);
  if (end <= start + 1 || end > text.length || text[end - 1] !== '>') return null;
  const value = text.slice(start + 1, end - 1);
  if (isValidAngleUri(value) && isValidLinkUrl(value)) {
    return makeLink({ text: value, url: value, end, labelMode: 'literal' });
  }
  if (isValidAngleEmail(value) && isValidLinkUrl(value, 'mailto:')) {
    return makeLink({ text: value, url: value, end, destinationPrefix: 'mailto:', labelMode: 'literal' });
  }
  return null;
};

function codeSpanUrlEnd(content) {
  let schemeLength;
  if (content.startsWith('https://')) schemeLength = 8;
  else if (content.startsWith('http://')) schemeLength = 7;
  else return null;
  const end = content.length > schemeLength && content[content.length - 1] === '.' ? content.length - 1 : content.length;
  if (end === schemeLength || !isValidLinkUrl(content.slice(0, end))) return null;
  if (/[\x00-\x20\x7f]/.test(content)) return null;
  return end;
}

const isBareUrlBoundary = (text, start, afterOpening) => {
  if (start === 0 || afterOpening) return true;
  const previous = text[start - 1];
  return !isAsciiWordChar(previous) && previous !== '<';
};

const isBareUrlTerminator = (char) => isAsciiWhitespace(char) || char === ')' || char === ']' || char === '}' || char === '>';

const isTrailingBareUrlChar = (char) => isTrailingUrlPunctuation(char) || char === '*' || char === '_' || char === '~';

const parseBareUrl = (text, start, afterOpening) => {
  if (!isBareUrlBoundary(text, start, afterOpening)) return null;
  let schemeLength;
  if (text.startsWith('https://', start)) schemeLength = 8;
  else if (text.startsWith('http://', start)) schemeLength = 7;
  else return null;
  let end = start + schemeLength;
  while (end < text.length && !isBareUrlTerminator(text[end])) end += 1;
  while (end > start + schemeLength && isTrailingBareUrlChar(text[end - 1])) end -= 1;
  const url = text.slice(start, end);
  if (!isValidLinkUrl(url)) return null;
  return makeLink({ text: url, url, end });
};

const parseFootnoteReference = (text, start, close) => {
  if (start + 4 > text.length || text[start] !== '[' || text[start + 1] !== '^') return null;
  if (close <= start + 2 || close >= text.length || text[close] !== ']') return null;
  if (close + 1 < text.length && text[close + 1] === ':') return null;
  return { label: text.slice(start + 2, close), end: close + 1 };
};

const pushLiteral = (tokens, text, start, end) => {
  if (end > start) tokens.push({ kind: 'text', text: text.slice(start, end) });
};

const tokenizeState = (text) => ({
  text,
  tokens: [],
  index: 0,
  literalStart: 0,
  suppressedUntil: 0,
  nextCloseBracket: null,
  lastCloseBracket: text.lastIndexOf(']'),
  openingDelimiterEnd: 0,
});

const advanceBracketCache = (state) => {
  const { text, index, lastCloseBracket } = state;
  if (lastCloseBracket !== -1 && index <= lastCloseBracket && (state.nextCloseBracket === null || state.nextCloseBracket < index)) {
    const found = text.indexOf(']', index);
    state.nextCloseBracket = found === -1 ? null : found;
  }
};

const isBracketLinkPossible = (state) => {
  const close = state.nextCloseBracket;
  return close !== null && close >= state.index && close + 1 < state.text.length && state.text[close + 1] === '(';
};

const pushToken = (state, token, end) => {
  pushLiteral(state.tokens, state.text, state.literalStart, state.index);
  state.tokens.push(token);
  state.index = end;
  state.literalStart = end;
};

const suppress = (state, until) => {
  state.suppressedUntil = Math.max(state.suppressedUntil, until);
};

const tokenizeCodeSpan = (state) => {
  const span = codeSpanAt(state.text, state.index);
  if (span === null) {
    state.index += backtickRunLength(state.text, state.index);
    return true;
  }
  pushToken(state, { kind: 'code', text: state.text.slice(span.contentStart, span.contentEnd) }, span.end);
  return true;
};

const tokenizeEntity = (state) => {
  const entity = decodeEntity(state.text, state.index);
  if (entity === null) return false;
  pushToken(state, { kind: 'entity', text: entity.text }, entity.end);
  return true;
};

const tokenizeEscape = (state, bracketLinkPossible) => {
  const { text } = state;
  const at = state.index;
  if (!(text[at] === '\\' && at + 1 < text.length && isEscapedPunctuationAt(text, at + 1))) return false;
  pushLiteral(state.tokens, text, state.literalStart, at);
  const next = text[at + 1];
  if (next === '<') suppress(state, angleAutolinkCandidateEnd(text, at + 1));
  if (bracketLinkPossible && next === '!' && at + 2 < text.length && text[at + 2] === '[') {
    const candidateEnd = malformedLinkCandidateEnd(text, at + 2);
    if (candidateEnd !== null) {
      state.tokens.push({ kind: 'text', text: text.slice(at + 1, candidateEnd) });
      suppress(state, candidateEnd);
      state.index = candidateEnd;
      state.literalStart = candidateEnd;
      return true;
    }
  }
  if (bracketLinkPossible && next === '[') {
    const candidateEnd = malformedLinkCandidateEnd(text, at + 1);
    if (candidateEnd !== null) suppress(state, candidateEnd);
  }
  state.tokens.push({ kind: 'text', text: text.slice(at + 1, at + 2) });
  state.index = at + 2;
  state.literalStart = at + 2;
  return true;
};

const tokenizeImage = (state, bracketLinkPossible) => {
  const { text } = state;
  const at = state.index;
  if (!(bracketLinkPossible && at >= state.suppressedUntil && text[at] === '!' && at + 1 < text.length && text[at + 1] === '[')) return false;
  const image = parseInlineImage(text, at);
  if (image !== null) {
    pushToken(state, { kind: 'link', link: image, visiblePrefix: '\u25a7 ' }, image.end);
    return true;
  }
  const candidateEnd = malformedLinkCandidateEnd(text, at + 1);
  if (candidateEnd !== null) suppress(state, candidateEnd);
  return false;
};

const tokenizeFootnoteReference = (state, footnotes) => {
  const { text } = state;
  const at = state.index;
  if (text[at] !== '[' || state.nextCloseBracket === null || footnotes === null) return false;
  const reference = parseFootnoteReference(text, at, state.nextCloseBracket);
  if (reference === null) return false;
  pushToken(state, { kind: 'footnote', number: footnotes.register(reference.label) }, reference.end);
  return true;
};

const tokenizeLink = (state, bracketLinkPossible) => {
  const { text } = state;
  const at = state.index;
  if (!(bracketLinkPossible && at >= state.suppressedUntil && text[at] === '[')) return false;
  const link = parseInlineLink(text, at);
  if (link !== null) {
    pushToken(state, { kind: 'link', link, visiblePrefix: null }, link.end);
    return true;
  }
  const candidateEnd = malformedLinkCandidateEnd(text, at);
  if (candidateEnd !== null) suppress(state, candidateEnd);
  return false;
};

const tokenizeAngle = (state) => {
  const { text } = state;
  const at = state.index;
  if (!(at >= state.suppressedUntil && text[at] === '<')) return false;
  const link = parseAngleAutolink(text, at);
  if (link !== null) {
    pushToken(state, { kind: 'link', link, visiblePrefix: null }, link.end);
    return true;
  }
  suppress(state, angleAutolinkCandidateEnd(text, at));
  return false;
};

const tokenizeBareUrl = (state) => {
  if (state.index < state.suppressedUntil) return false;
  const afterOpening = state.index > 0 && state.openingDelimiterEnd === state.index;
  const link = parseBareUrl(state.text, state.index, afterOpening);
  if (link === null) return false;
  pushToken(state, { kind: 'link', link, visiblePrefix: null }, link.end);
  return true;
};

const tokenizeDelimiter = (state) => {
  const { text } = state;
  const at = state.index;
  if (!(text[at] === '*' || text[at] === '_' || text[at] === '~')) return false;
  const runEnd = markerRunEnd(text, at);
  const delimiter = delimiterAt(text, at, runEnd);
  if (delimiter !== null) {
    pushLiteral(state.tokens, text, state.literalStart, at);
    state.tokens.push(delimiter);
    state.literalStart = runEnd;
    if (delimiter.canOpen) state.openingDelimiterEnd = runEnd;
  }
  state.index = runEnd;
  return true;
};

const tokenizeStep = (state, footnotes) => {
  advanceBracketCache(state);
  const bracketLinkPossible = isBracketLinkPossible(state);
  const char = state.text[state.index];
  if (char === '`') return tokenizeCodeSpan(state);
  if (char === '&' && tokenizeEntity(state)) return true;
  if (tokenizeEscape(state, bracketLinkPossible)) return true;
  if (tokenizeImage(state, bracketLinkPossible)) return true;
  if (tokenizeFootnoteReference(state, footnotes)) return true;
  if (tokenizeLink(state, bracketLinkPossible)) return true;
  if (tokenizeAngle(state)) return true;
  if (tokenizeBareUrl(state)) return true;
  return tokenizeDelimiter(state);
};

const tokenize = (text, footnotes) => {
  const state = tokenizeState(text);
  while (state.index < text.length) {
    if (!tokenizeStep(state, footnotes)) state.index += 1;
  }
  pushLiteral(state.tokens, text, state.literalStart, text.length);
  return state.tokens;
};

const renderInline = (text, options, footnotes) => {
  const tokens = tokenize(text, footnotes);
  const matches = matchDelimiters(tokens);
  return emitTokens(text, tokens, matches, options);
};

const writeInline = (text, restoreUnderline, footnotes) => renderInline(text, { restoreUnderline, suppressBold: false }, footnotes);

const writeInlineNoBold = (text, restoreUnderline, footnotes) => renderInline(text, { restoreUnderline, suppressBold: true }, footnotes);

const TABLE_COLUMN_SEP = ' │ ';
const TABLE_HORIZ = '─';
const TABLE_JUNCTION = '─┼─';
const VERTICAL_RULE_PREFIX = '│ ';
const BULLET_MARKER = '• ';
const TASK_PENDING_MARKER = '☐';
const TASK_COMPLETED_MARKER = '✓';
const ORDERED_NUMBER_COLUMNS = 3;

const writeDim = (text) => DIM_OPEN + text + DIM_CLOSE;

const writeHorizontalRule = () => writeDim(TABLE_HORIZ.repeat(HORIZONTAL_RULE_WIDTH));

const HEADING_OPEN = ['', BOLD_OPEN + UNDERLINE_OPEN, BOLD_OPEN, UNDERLINE_OPEN, BOLD_OPEN + DIM_OPEN, DIM_OPEN + UNDERLINE_OPEN, DIM_OPEN];
const HEADING_CLOSE = ['', UNDERLINE_CLOSE + BOLD_CLOSE, BOLD_CLOSE, UNDERLINE_CLOSE, BOLD_CLOSE, UNDERLINE_CLOSE + DIM_CLOSE, BOLD_CLOSE];

const writeHeading = (level, content, footnotes) => {
  const restore = level === 1 || level === 3 || level === 5;
  return HEADING_OPEN[level] + writeInlineNoBold(content, restore, footnotes) + HEADING_CLOSE[level];
};

const orderedMarkerPad = (marker) => Math.max(0, ORDERED_NUMBER_COLUMNS - (marker.length - 1));

const writeTaskListMarker = (task) => {
  if (task.completed) {
    return activeTheme.taskCompletedOpen + TASK_COMPLETED_MARKER + closingFor(activeTheme.taskCompletedOpen) + (task.hasSeparator ? ' ' : '');
  }
  return DIM_OPEN + TASK_PENDING_MARKER + (task.hasSeparator ? ' ' : '') + DIM_CLOSE;
};

const writeListLine = (line, hasLineFeed, rightAligned, footnotes) => {
  const inline = (content) => writeInline(withoutHardBreakMarker(content, hasLineFeed), false, footnotes);
  const unordered = parseUnorderedList(line);
  if (unordered !== null) {
    const task = parseTaskListItem(unordered.content);
    if (task !== null) return unordered.indent + writeTaskListMarker(task) + inline(task.content);
    return unordered.indent + writeDim(BULLET_MARKER) + inline(unordered.content);
  }
  const ordered = parseOrderedList(line);
  if (ordered === null) return null;
  const pad = rightAligned ? ' '.repeat(orderedMarkerPad(ordered.marker)) : '';
  const head = ordered.indent + pad + writeDim(ordered.marker) + ' ';
  const task = parseTaskListItem(ordered.content);
  if (task !== null) return head + writeTaskListMarker(task) + inline(task.content);
  return head + inline(ordered.content);
};

const writeQuotedBlockContent = (content, hasLineFeed, footnotes) => {
  const header = parseHeader(withoutHardBreakMarker(content, hasLineFeed));
  if (header !== null) return writeHeading(header.level, header.content, footnotes);
  const list = writeListLine(content, hasLineFeed, false, footnotes);
  if (list !== null) return list;
  return writeInline(withoutHardBreakMarker(content, hasLineFeed), false, footnotes);
};

const writeBlockquoteLine = (blockquote, content, hasLineFeed, footnotes) =>
  blockquote.indent + writeDim(VERTICAL_RULE_PREFIX).repeat(blockquote.depth) + writeQuotedBlockContent(content, hasLineFeed, footnotes);

const writeDefinitionLine = (body, hasLineFeed, footnotes) =>
  writeDim('  ') + writeInline(withoutHardBreakMarker(body, hasLineFeed), false, footnotes) + '\n';

const splitCells = (line) => {
  let rest = leftTrim(line);
  if (rest.length > 0 && rest[0] === '|') rest = rest.slice(1);
  while (rest.length > 0 && isSpace(rest[rest.length - 1])) rest = rest.slice(0, -1);
  if (rest.length > 0 && rest[rest.length - 1] === '|' && !isEscapedPunctuationAt(rest, rest.length - 1)) {
    rest = rest.slice(0, -1);
  }
  const cells = [];
  let cellStart = 0;
  for (let index = 0; index <= rest.length; index += 1) {
    if (index === rest.length || (rest[index] === '|' && !isEscapedPunctuationAt(rest, index))) {
      cells.push(trimBoth(rest.slice(cellStart, index), ' \t'));
      cellStart = index + 1;
    }
  }
  return cells;
};

const nthLine = (buffer, n) => {
  let index = 0;
  let start = 0;
  while (start < buffer.length) {
    const found = buffer.indexOf('\n', start);
    const end = found === -1 ? buffer.length : found;
    if (index === n) return buffer.slice(start, end);
    index += 1;
    start = end + 1;
  }
  return null;
};

const parseColumnAlignments = (buffer, count) => {
  const alignments = Array.from({ length: count }, () => 'left');
  const separator = nthLine(buffer, 1);
  if (separator === null) return alignments;
  splitCells(separator).forEach((cell, column) => {
    if (column >= alignments.length) return;
    const trimmed = trimBoth(cell, ' \t');
    if (trimmed.length === 0) return;
    const starts = trimmed[0] === ':';
    const ends = trimmed[trimmed.length - 1] === ':';
    alignments[column] = starts && ends ? 'center' : ends ? 'right' : 'left';
  });
  return alignments;
};

const parseTablePayload = (buffer, footnotes) => {
  const rows = [];
  let lineIndex = 0;
  let start = 0;
  while (start < buffer.length) {
    const found = buffer.indexOf('\n', start);
    const end = found === -1 ? buffer.length : found;
    if (lineIndex !== 1) rows.push(splitCells(buffer.slice(start, end)).map((raw) => writeInline(raw, false, footnotes)));
    lineIndex += 1;
    start = end + 1;
  }
  const columnCount = rows.reduce((max, row) => Math.max(max, row.length), 0);
  return { rows, alignments: parseColumnAlignments(buffer, columnCount), columnCount };
};

const writeTableHeaderCell = (cell) => {
  let out = BOLD_OPEN;
  let remaining = cell;
  for (let close = remaining.indexOf(BOLD_CLOSE); close !== -1; close = remaining.indexOf(BOLD_CLOSE)) {
    out += remaining.slice(0, close) + BOLD_CLOSE + BOLD_OPEN;
    remaining = remaining.slice(close + BOLD_CLOSE.length);
  }
  return out + remaining + BOLD_CLOSE;
};

const writeFootnoteDefinitionMarker = (number) => writeDim(`[${number}] `);

const writeFootnoteBody = (body, sink, number) => {
  const lines = body.split('\n');
  const continuation = writeDim(' '.repeat(`[${number}] `.length));
  const rendered = lines.map((line, index) => (index === 0 ? '' : '\n' + continuation) + writeInline(line, false, sink));
  return rendered.join('') + '\n';
};

const isBlockquoteParagraph = isLazyBlockquoteContinuation;

class MarkdownProcessor {
  constructor() {
    this.lineBuf = '';
    this.pendingTopLevelLine = '';
    this.pipeBuf = '';
    this.pipeBytes = 0;
    this.codeBuf = '';
    this.codeLanguage = '';
    this.inCodeBlock = false;
    this.codeFence = null;
    this.inPipeBlock = false;
    this.pipeLastLineHasLf = false;
    this.activeBlockquote = null;
    this.activeDefinition = false;
    this.footnotes = [];
    this.activeFootnote = null;
    this.nextFootnoteNumber = 0;
    this.previousLineWasBlank = true;
    this.openOrderedItems = [];
    this.out = '';
    this.events = [];
    this.sink = { register: (label) => this.registerFootnoteReference(label) };
  }

  takeText() {
    if (this.out.length > 0) this.events.push({ type: 'text', text: this.out });
    this.out = '';
  }

  deliver(event) {
    this.takeText();
    this.events.push(event);
  }

  drain() {
    this.takeText();
    const events = this.events;
    this.events = [];
    return events;
  }

  push(input) {
    this.lineBuf += input;
    let newline = this.lineBuf.indexOf('\n');
    while (newline !== -1) {
      const raw = this.lineBuf.slice(0, newline);
      this.lineBuf = this.lineBuf.slice(newline + 1);
      this.handleModelLine(raw.endsWith('\r') ? raw.slice(0, -1) : raw, true);
      newline = this.lineBuf.indexOf('\n');
    }
    return this.drain();
  }

  flush() {
    const hadPartialLine = this.lineBuf.length > 0;
    const lengthBefore = this.out.length;
    if (hadPartialLine) {
      const partial = this.lineBuf;
      this.lineBuf = '';
      this.handleModelLine(partial, false);
    }
    this.flushPendingTopLevelLine();
    if (hadPartialLine && this.out.length > lengthBefore && this.out.endsWith('\n')) this.out = this.out.slice(0, -1);
    if (this.inPipeBlock) this.finalizePipeBlock();
    if (this.inCodeBlock) {
      this.finalizeCodeBlock();
      this.inCodeBlock = false;
      this.codeFence = null;
    }
    this.flushFootnotes();
    this.activeBlockquote = null;
    this.activeDefinition = false;
    this.activeFootnote = null;
    this.openOrderedItems = [];
    return this.drain();
  }

  handleModelLine(line, hasLf) {
    const safe = terminalSafeText(line);
    this.handleLine(safe, hasLf);
    this.previousLineWasBlank = isBlankLine(safe);
  }

  handleLine(line, hasLf) {
    if (this.inCodeBlock && this.handleCodeBlockLine(line, hasLf)) return;
    if (this.inPipeBlock && this.handlePipeContinuation(line, hasLf)) return;
    if (this.handleActiveFootnote(line)) return;
    const definition = parseFootnoteDefinition(line);
    if (definition !== null) {
      this.activeDefinition = false;
      this.flushPendingTopLevelLine();
      this.beginFootnoteDefinition(definition);
      return;
    }
    if (this.handlePendingTopLevelLine(line, hasLf)) return;
    if (this.handleActiveBlockquote(line, hasLf)) return;
    if (this.handleIndentedLine(line, hasLf)) return;
    this.handleTopLevelLine(line, hasLf);
  }

  handleCodeBlockLine(line, hasLf) {
    this.activeDefinition = false;
    const fence = this.codeFence;
    if (fence !== null) {
      if (closesCodeFence(line, fence)) {
        this.finalizeCodeBlock();
        this.inCodeBlock = false;
        this.codeFence = null;
        return true;
      }
    } else if (!isBlankLine(line) && !hasIndentedCodePrefix(line)) {
      this.finalizeCodeBlock();
      this.inCodeBlock = false;
      this.handleLine(line, hasLf);
      return true;
    }
    let codeLine = line;
    if (fence !== null) codeLine = stripFenceIndent(line, fence.indent);
    else if (!isBlankLine(line)) codeLine = deindentCodeLine(line);
    this.codeBuf += codeLine + '\n';
    return true;
  }

  handlePipeContinuation(line, hasLf) {
    this.activeDefinition = false;
    const bytes = utf8Length(line) + 1;
    if (isPipeLine(line) && this.pipeBytes + bytes <= MAX_PIPE_BUFFER_BYTES) {
      this.pipeBuf += line + '\n';
      this.pipeBytes += bytes;
      this.pipeLastLineHasLf = hasLf;
      return true;
    }
    this.finalizePipeBlock();
    return false;
  }

  handleActiveFootnote(line) {
    const active = this.activeFootnote;
    if (active === null) return false;
    const body = footnoteContinuationBody(line);
    if (body === null) {
      this.activeFootnote = null;
      return false;
    }
    if (active.appendBody) this.footnotes[active.index].body += '\n' + body;
    return true;
  }

  handlePendingTopLevelLine(line, hasLf) {
    if (this.pendingTopLevelLine.length === 0) return false;
    const level = parseSetextUnderline(line);
    if (level !== null) {
      this.activeDefinition = false;
      this.out += writeHeading(level, withoutHardBreakMarker(this.pendingTopLevelLine, true), this.sink) + '\n';
      this.pendingTopLevelLine = '';
      return true;
    }
    const body = definitionMarkerBody(line);
    if (body !== null) {
      this.flushPendingTopLevelLine();
      this.out += writeDefinitionLine(body, hasLf, this.sink);
      this.activeDefinition = true;
      return true;
    }
    this.activeDefinition = false;
    this.flushPendingTopLevelLine();
    return false;
  }

  handleActiveBlockquote(line, hasLf) {
    const blockquote = this.activeBlockquote;
    if (blockquote === null) return false;
    this.activeDefinition = false;
    if (isLazyBlockquoteContinuation(line)) {
      this.out += writeBlockquoteLine(blockquote, line, hasLf, this.sink) + '\n';
      return true;
    }
    this.activeBlockquote = null;
    return false;
  }

  handleIndentedLine(line, hasLf) {
    const indentedListItem = hasIndentedCodePrefix(line) && (parseUnorderedList(line) !== null || parseOrderedList(line) !== null);
    const plusInCodePosition = indentedListItem && this.previousLineWasBlank && leftTrim(line)[0] === '+';
    if (indentedListItem && !plusInCodePosition) {
      this.activeDefinition = false;
      this.out += this.processLine(line, hasLf) + '\n';
      return true;
    }
    if (this.previousLineWasBlank && hasIndentedCodePrefix(line)) {
      this.activeDefinition = false;
      this.inCodeBlock = true;
      this.codeFence = null;
      this.codeLanguage = '';
      this.codeBuf += deindentCodeLine(line) + '\n';
      return true;
    }
    return false;
  }

  handleTopLevelLine(line, hasLf) {
    if (isPipeLine(line)) {
      this.activeDefinition = false;
      this.inPipeBlock = true;
      this.pipeBuf += line + '\n';
      this.pipeBytes += utf8Length(line) + 1;
      this.pipeLastLineHasLf = hasLf;
      return;
    }
    const fence = parseCodeFence(line);
    if (fence !== null) {
      this.activeDefinition = false;
      this.inCodeBlock = true;
      this.codeFence = fence;
      this.codeLanguage = codeFenceLanguage(line);
      return;
    }
    if (this.activeDefinition) {
      const body = definitionMarkerBody(line);
      if (body !== null) {
        this.out += writeDefinitionLine(body, hasLf, this.sink);
        return;
      }
    }
    this.activeDefinition = false;
    if (hasLf && isSetextCandidate(line)) {
      this.pendingTopLevelLine += line;
      return;
    }
    if (isHorizontalRule(line)) {
      this.deliver({ type: 'rule' });
      return;
    }
    this.out += this.processLine(line, hasLf) + '\n';
  }

  flushPendingTopLevelLine() {
    if (this.pendingTopLevelLine.length === 0) return;
    this.out += this.processLine(this.pendingTopLevelLine, true) + '\n';
    this.pendingTopLevelLine = '';
  }

  processLine(line, hasLf) {
    const shift = this.orderedItemShift(line);
    if (isHorizontalRule(line)) return writeHorizontalRule();
    const header = parseHeader(withoutHardBreakMarker(line, hasLf));
    if (header !== null) return writeHeading(header.level, header.content, this.sink);
    const parsed = parseBlockquote(line);
    if (parsed !== null) {
      const blockquote = { indent: ' '.repeat(shift) + parsed.indent, depth: parsed.depth };
      this.activeBlockquote = isBlockquoteParagraph(parsed.content) ? blockquote : null;
      return writeBlockquoteLine(blockquote, parsed.content, hasLf, this.sink);
    }
    const list = writeListLine(line, hasLf, true, this.sink);
    if (list === null) return ' '.repeat(shift) + writeInline(withoutHardBreakMarker(line, hasLf), false, this.sink);
    const item = parseOrderedList(line);
    if (item !== null) {
      this.openOrderedItems.push({
        contentColumn: item.indent.length + item.marker.length + 1,
        shift: shift + orderedMarkerPad(item.marker),
      });
    }
    return ' '.repeat(shift) + list;
  }

  orderedItemShift(line) {
    if (isBlankLine(line)) return 0;
    const indent = line.length - leftTrim(line).length;
    while (this.openOrderedItems.length > 0) {
      const item = this.openOrderedItems[this.openOrderedItems.length - 1];
      if (indent >= item.contentColumn) return item.shift;
      this.openOrderedItems.pop();
    }
    return 0;
  }

  finalizePipeBlock() {
    const buffer = this.pipeBuf;
    const lastHasLf = this.pipeLastLineHasLf;
    this.pipeBuf = '';
    this.pipeBytes = 0;
    this.inPipeBlock = false;
    this.pipeLastLineHasLf = false;
    if (isValidTable(buffer)) {
      this.deliver({ type: 'table', table: parseTablePayload(buffer, this.sink) });
      return;
    }
    let start = 0;
    while (start < buffer.length) {
      const found = buffer.indexOf('\n', start);
      const end = found === -1 ? buffer.length : found;
      const hasLf = end + 1 === buffer.length ? lastHasLf : true;
      this.out += this.processLine(buffer.slice(start, end), hasLf);
      if (hasLf) this.out += '\n';
      start = end + 1;
    }
  }

  finalizeCodeBlock() {
    const event = { type: 'code', language: this.codeLanguage, code: this.codeBuf };
    this.codeBuf = '';
    this.codeLanguage = '';
    this.deliver(event);
  }

  findOrAppendFootnote(label) {
    const found = this.footnotes.findIndex((note) => note.label === label);
    if (found !== -1) return found;
    this.footnotes.push({ label, number: null, body: '', hasDefinition: false });
    return this.footnotes.length - 1;
  }

  registerFootnoteReference(label) {
    const note = this.footnotes[this.findOrAppendFootnote(label)];
    if (note.number === null) {
      this.nextFootnoteNumber += 1;
      note.number = this.nextFootnoteNumber;
    }
    return note.number;
  }

  beginFootnoteDefinition(definition) {
    const index = this.findOrAppendFootnote(definition.label);
    const note = this.footnotes[index];
    if (note.hasDefinition) {
      this.activeFootnote = { index, appendBody: false };
      return;
    }
    note.body += definition.body;
    note.hasDefinition = true;
    this.activeFootnote = { index, appendBody: true };
  }

  flushFootnotes() {
    if (!this.footnotes.some((note) => note.number !== null && note.hasDefinition)) {
      this.footnotes = [];
      this.nextFootnoteNumber = 0;
      return;
    }
    this.out = this.out.replace(/\n+$/, '');
    this.out += this.out.length > 0 ? '\n\n' : '\n';
    for (let number = 1; number <= this.nextFootnoteNumber; number += 1) {
      const note = this.footnotes.find((candidate) => candidate.number === number && candidate.hasDefinition);
      if (note === undefined) continue;
      this.out += writeFootnoteDefinitionMarker(number) + writeFootnoteBody(note.body, this.sink, number);
    }
    this.footnotes = [];
    this.nextFootnoteNumber = 0;
  }
}

const COMMAND_POSITION_KEYWORDS = ['if', 'then', 'elif', 'else', 'while', 'until', 'do'];

const isAsciiDigit = (char) => char !== undefined && char >= '0' && char <= '9';
const isAsciiAlphabetic = (char) => char !== undefined && ((char >= 'a' && char <= 'z') || (char >= 'A' && char <= 'Z'));
const isAsciiAlnum = (char) => isAsciiDigit(char) || isAsciiAlphabetic(char);
const isAsciiSpaceChar = (char) => char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === '\x0b' || char === '\x0c';
const isIdentifierStart = (char) => isAsciiAlphabetic(char) || char === '_' || char === '$';
const isIdentifierContinue = (char) => isIdentifierStart(char) || isAsciiDigit(char);

const profileWords = (words) => (words === undefined ? [] : words.split(' '));

const profileCache = new Map();

const prepareProfile = (profile) => {
  if (!profileCache.has(profile)) {
    const fold = profile.insensitive === true;
    const normalize = (word) => (fold ? word.toLowerCase() : word);
    profileCache.set(profile, {
      keywords: new Set(profileWords(profile.keywords).map(normalize)),
      literals: new Set(profileWords(profile.literals).map(normalize)),
      fold,
    });
  }
  return profileCache.get(profile);
};

const inWordSet = (token, set, fold) => set.has(fold ? token.toLowerCase() : token);

const appendStyled = (style, text, base) => style + text + closingFor(style) + (base ?? '');

const blockCommentEnd = (source, index, blockComment) => {
  if (blockComment === undefined) return null;
  const [open, close] = blockComment;
  if (!source.startsWith(open, index)) return null;
  const contentStart = index + open.length;
  const closeStart = source.indexOf(close, contentStart);
  return closeStart === -1 ? source.length : closeStart + close.length;
};

const lineEnd = (source, start) => {
  const found = source.indexOf('\n', start);
  return found === -1 ? source.length : found;
};

const lineCommentEnd = (source, index, prefixes = []) =>
  prefixes.some((prefix) => source.startsWith(prefix, index)) ? lineEnd(source, index) : null;

const quotedEnd = (source, start) => {
  const quote = source[start];
  for (let index = start + 1; index < source.length; index += 1) {
    if (source[index] === '\n') return index;
    if (source[index] === '\\' && index + 1 < source.length) {
      index += 1;
      continue;
    }
    if (source[index] === quote) return index + 1;
  }
  return source.length;
};

const isNumberStart = (source, index) => {
  if (!isAsciiDigit(source[index])) return false;
  if (index === 0) return true;
  const previous = source[index - 1];
  if (isIdentifierContinue(previous)) return false;
  return !(previous === '-' && index >= 2 && isIdentifierContinue(source[index - 2]));
};

const numberEnd = (source, start) => {
  let index = start;
  while (index < source.length && (isAsciiAlnum(source[index]) || source[index] === '.' || source[index] === '_')) index += 1;
  return index;
};

const identifierEnd = (source, start) => {
  let index = start + 1;
  while (index < source.length && isIdentifierContinue(source[index])) index += 1;
  return index;
};

const isOperatorChar = (char, operators = '') => char !== undefined && operators.includes(char);

const operatorRunEnd = (source, start, operators) => {
  let end = start;
  while (end < source.length && isOperatorChar(source[end], operators)) end += 1;
  return end;
};

const dollarVarEndWithin = (source, start, limit) => {
  const next = start + 1;
  if (next >= limit) return null;
  const char = source[next];
  if (char === '{') {
    const close = source.indexOf('}', next + 1);
    return close !== -1 && close < limit ? close + 1 : null;
  }
  if (isAsciiAlphabetic(char) || char === '_') {
    let end = next;
    while (end < limit && isIdentifierContinue(source[end])) end += 1;
    return end;
  }
  if (isAsciiDigit(char) || '?#@*!$'.includes(char)) return next + 1;
  return null;
};

const flagEnd = (source, start, operators) => {
  if (start > 0) {
    const previous = source[start - 1];
    if (!isAsciiSpaceChar(previous) && !isOperatorChar(previous, operators)) return null;
  }
  const next = start + 1;
  if (next >= source.length) return null;
  if (!isAsciiAlnum(source[next]) && source[next] !== '-') return null;
  let end = next;
  while (end < source.length && (isAsciiAlnum(source[end]) || source[end] === '-')) end += 1;
  return end;
};

const fdContext = (source, start, end) => {
  if (end < source.length && (source[end] === '>' || source[end] === '<')) return true;
  if (start > 0 && (source[start - 1] === '>' || source[start - 1] === '<')) return true;
  return start > 1 && source[start - 1] === '&' && (source[start - 2] === '>' || source[start - 2] === '<');
};

const tildeStart = (source, index, operators) => {
  if (index > 0) {
    const previous = source[index - 1];
    if (!isAsciiSpaceChar(previous) && !isOperatorChar(previous, operators) && previous !== '(' && previous !== '`') return false;
  }
  const next = source[index + 1];
  return next !== undefined && (next === '/' || isIdentifierStart(next) || isAsciiDigit(next));
};

const appendDoubleQuoted = (palette, text, base) => {
  const innerEnd = text.length - 1;
  let out = '';
  let chunkStart = 0;
  let index = 1;
  while (index < innerEnd) {
    let varEnd = null;
    if (text[index] === '$' && text[index - 1] !== '\\') {
      if (index + 1 < innerEnd && text[index + 1] === '(') varEnd = index + 2;
      else varEnd = dollarVarEndWithin(text, index, innerEnd);
    }
    if (varEnd === null) {
      index += 1;
      continue;
    }
    if (chunkStart < index) out += appendStyled(palette.string, text.slice(chunkStart, index), base);
    out += appendStyled(palette.variable, text.slice(index, varEnd), base);
    index = varEnd;
    chunkStart = varEnd;
  }
  if (chunkStart < innerEnd) out += appendStyled(palette.string, text.slice(chunkStart, innerEnd), base);
  return out + appendStyled(palette.string, text.slice(innerEnd), base);
};

const highlightIdentifier = (state, token, afterSeparator) => {
  const { profile, palette, base, words } = state;
  let styled = null;
  if (profile.commandWords === true) {
    if (state.commandPosition && !afterSeparator) {
      const style = COMMAND_POSITION_KEYWORDS.includes(token) ? palette.keyword : palette.function;
      styled = appendStyled(style, token, base);
    }
  } else if (!afterSeparator && (words.keywords.size > 0 || words.literals.size > 0)) {
    if (inWordSet(token, words.keywords, words.fold)) styled = appendStyled(palette.keyword, token, base);
    else if (inWordSet(token, words.literals, words.fold)) styled = appendStyled(palette.number, token, base);
  }
  if (profile.commandWords === true) {
    state.commandPosition = styled !== null && state.commandPosition && COMMAND_POSITION_KEYWORDS.includes(token);
  }
  return styled ?? token;
};

const highlightStep = (state, source, index) => {
  const { profile, palette, base } = state;
  const char = source[index];
  const style = (kind, end) => {
    state.out += appendStyled(palette[kind], source.slice(index, end), base);
    state.index = end;
  };
  const plain = (end, commandPosition) => {
    state.out += source.slice(index, end);
    state.commandPosition = commandPosition;
    state.index = end;
  };
  if (char === '\n') return plain(index + 1, profile.commandWords === true);
  const blockEnd = blockCommentEnd(source, index, profile.blockComment);
  if (blockEnd !== null) {
    state.commandPosition = false;
    return style('comment', blockEnd);
  }
  const lineCommentStop = lineCommentEnd(source, index, profile.lineComments);
  if (lineCommentStop !== null) {
    state.commandPosition = false;
    return style('comment', lineCommentStop);
  }
  if (isOperatorChar(char, profile.quotes)) {
    const end = quotedEnd(source, index);
    state.commandPosition = false;
    if (char === '"' && profile.dollarVars === true) {
      state.out += appendDoubleQuoted(palette, source.slice(index, end), base);
      state.index = end;
      return undefined;
    }
    return style('string', end);
  }
  if (isNumberStart(source, index)) {
    const end = numberEnd(source, index);
    state.commandPosition = false;
    if (profile.bareNumbers !== false || fdContext(source, index, end)) return style('number', end);
    return plain(end, false);
  }
  if (profile.dollarVars === true && char === '$') {
    if (source[index + 1] === '(') {
      style('operator', index + 2);
      state.commandPosition = true;
      return undefined;
    }
    const end = dollarVarEndWithin(source, index, source.length);
    if (end !== null) {
      state.commandPosition = false;
      return style('variable', end);
    }
  }
  if (profile.dollarVars === true && char === '~' && tildeStart(source, index, profile.operators)) {
    state.commandPosition = false;
    return style('variable', index + 1);
  }
  if (profile.dashFlags === true && char === '-') {
    const end = flagEnd(source, index, profile.operators);
    if (end !== null) {
      state.commandPosition = false;
      return style('number', end);
    }
  }
  if (isOperatorChar(char, profile.operators)) {
    const end = operatorRunEnd(source, index, profile.operators);
    const run = source.slice(index, end);
    style('operator', end);
    state.commandPosition = !run.includes('<') && !run.includes('>');
    return undefined;
  }
  if (profile.commandWords === true && char === '`') return plain(index + 1, true);
  if (isIdentifierStart(char)) {
    const end = identifierEnd(source, index);
    state.out += highlightIdentifier(state, source.slice(index, end), index > 0 && source[index - 1] === '/');
    state.index = end;
    return undefined;
  }
  return plain(index + 1, isAsciiSpaceChar(char) ? state.commandPosition : false);
};

const highlight = (source, profile, base = null) => {
  const state = {
    profile,
    palette: activeTheme.syntax,
    base,
    words: prepareProfile(profile),
    out: base ?? '',
    commandPosition: profile.commandWords === true,
    index: 0,
  };
  while (state.index < source.length) highlightStep(state, source, state.index);
  return state.out;
};

const diffLineStyle = (line, palette, added, removed) => {
  if (line.startsWith('+++') || line.startsWith('---')) return palette.comment;
  if (line.startsWith('+')) return added;
  if (line.startsWith('-')) return removed;
  if (line.startsWith('@@')) return palette.keyword;
  const header = ['diff ', 'index ', 'new file', 'deleted file', 'similarity', 'rename '];
  return header.some((prefix) => line.startsWith(prefix)) ? palette.comment : null;
};

const highlightDiff = (source, added = '', removed = '') => {
  const palette = activeTheme.syntax;
  return source
    .split('\n')
    .map((line) => {
      const style = diffLineStyle(line, palette, added, removed);
      return style === null ? line : style + line + closingFor(style);
    })
    .join('\n');
};

const firstNonblankLine = (source) => {
  for (const line of source.split('\n')) {
    const trimmed = trimBoth(line, ' \t\r');
    if (trimmed.length > 0) return trimmed;
  }
  return '';
};

const startsWithIgnoreCase = (text, prefix) => text.length >= prefix.length && text.slice(0, prefix.length).toLowerCase() === prefix.toLowerCase();

const containsLineStart = (source, prefix) => source.startsWith(prefix) || source.includes('\n' + prefix);

const containsWordIgnoreCase = (source, word) => new RegExp(`(?<![A-Za-z0-9_])${word}(?![A-Za-z0-9_])`, 'i').test(source);

const matchesTypeScriptAssertion = (source) => /\} as [A-Z]/.test(source);

const matchesDiffPatch = (source) => {
  const line = firstNonblankLine(source);
  if (line.startsWith('diff --git ') || line.startsWith('@@ ')) return true;
  return line.startsWith('--- ') && source.includes('\n+++ ');
};

const isValidJson = (source) => {
  const trimmed = trimBoth(source, ' \t\r\n');
  if (trimmed.length === 0 || (trimmed[0] !== '{' && trimmed[0] !== '[')) return false;
  try {
    const parsed = JSON.parse(trimmed);
    return typeof parsed === 'object' && parsed !== null;
  } catch {
    return false;
  }
};

const matchesShellShebang = (source) => {
  const line = firstNonblankLine(source);
  return line.startsWith('#!') && (line.includes('bash') || line.includes('zsh') || line.includes('/sh'));
};

const matchesPythonHeader = (source) => {
  const line = firstNonblankLine(source);
  return (line.startsWith('def ') || line.startsWith('class ')) && line.endsWith(':');
};

const matchesRustFunction = (source) => {
  const line = firstNonblankLine(source);
  if (!line.startsWith('fn ') && !line.startsWith('pub fn ')) return false;
  return source.includes('let ') || source.includes('println!') || line.includes('->');
};

const DETECTORS = {
  typescript_assertion: matchesTypeScriptAssertion,
  json: isValidJson,
  shell_shebang: matchesShellShebang,
  python_header: matchesPythonHeader,
  sql_select: (source) => startsWithIgnoreCase(firstNonblankLine(source), 'select ') && containsWordIgnoreCase(source, 'from'),
  dockerfile_from: (source) => startsWithIgnoreCase(firstNonblankLine(source), 'from '),
  go_package: (source) => firstNonblankLine(source).startsWith('package ') && containsLineStart(source, 'func '),
  rust_function: matchesRustFunction,
  diff_patch: matchesDiffPatch,
};

const resolveProfile = (label) => {
  const wanted = label.toLowerCase();
  return PROFILES.find((profile) => profile.aliases.includes(wanted)) ?? null;
};

const inferProfile = (source) => PROFILES.find((profile) => profile.detection !== undefined && DETECTORS[profile.detection](source)) ?? null;

const OSC8_PREFIX = '\x1b]8;';
const SKIP_REASSERT = '\x1b[0m\x1b[2m';
const COMPLETED_MARKER = '✓';
const PENDING_MARKER = '☐';
const VERTICAL_RULE = '│';
const BULLET_CHAR = '•';

const gutterWidth = (cols) => (cols >= 3 ? 2 : cols === 2 ? 1 : 0);

const osc8Update = (sequence) => {
  if (!sequence.startsWith(OSC8_PREFIX)) return null;
  let terminatorLength;
  if (sequence.length > 0 && sequence.charCodeAt(sequence.length - 1) === 0x07) terminatorLength = 1;
  else if (sequence.length >= 2 && sequence.charCodeAt(sequence.length - 2) === 0x1b && sequence[sequence.length - 1] === '\\') terminatorLength = 2;
  else return null;
  const payload = sequence.slice(4, sequence.length - terminatorLength);
  const separator = payload.indexOf(';');
  if (separator === -1) return null;
  return separator + 1 === payload.length ? { close: true } : { close: false, open: sequence };
};

const updateHyperlink = (sequence, hyperlink) => {
  const update = osc8Update(sequence);
  if (update === null) return hyperlink;
  return update.close ? null : update.open;
};

const updateHyperlinkState = (fragment, active) => {
  let current = active;
  let offset = 0;
  for (let start = fragment.indexOf(OSC8_PREFIX, offset); start !== -1; start = fragment.indexOf(OSC8_PREFIX, offset)) {
    const end = ansiSequenceEnd(fragment, start);
    if (end <= start || end > fragment.length) return current;
    const update = osc8Update(fragment.slice(start, end));
    if (update === null) return current;
    current = update.close ? null : update.open;
    offset = end;
  }
  return current;
};

const firstVisibleWidth = (text) => {
  let index = 0;
  while (index < text.length) {
    if (text.charCodeAt(index) === 0x1b) {
      const end = ansiSequenceEnd(text, index);
      if (end <= index) return null;
      index = end;
      continue;
    }
    if (text.charCodeAt(index) < 32) return null;
    const unit = displayUnitAt(text, index);
    if (unit.width > 0) return unit.width;
    index += unit.len;
  }
  return null;
};

const skipDimReassertions = (text, start) => {
  let index = start;
  while (text.startsWith(SKIP_REASSERT, index)) index += SKIP_REASSERT.length;
  return index;
};

const dimCloseEnd = (text, start) => {
  if (text.startsWith(DIM_CLOSE, start)) return start + DIM_CLOSE.length;
  if (text.startsWith('\x1b[0m', start)) return start + 4;
  return null;
};

const footnotePrefixBoundaryEnd = (text, start) => {
  const close = dimCloseEnd(text, start);
  if (close !== null) return close;
  return text.startsWith(SKIP_REASSERT, start) ? start + SKIP_REASSERT.length : null;
};

const footnoteDimOpenEnd = (text, start) => {
  let index = start;
  if (text.startsWith('\x1b[0m', index)) index += 4;
  if (!text.startsWith(DIM_OPEN, index)) return null;
  while (text.startsWith(DIM_OPEN, index)) index += DIM_OPEN.length;
  return index;
};

const footnotePrefix = (text, start) => {
  let index = footnoteDimOpenEnd(text, start);
  if (index === null) return null;
  index = skipDimReassertions(text, index);
  if (index >= text.length || text[index] !== '[') return null;
  index = skipDimReassertions(text, index + 1);
  let digits = 0;
  while (index < text.length && text[index] >= '0' && text[index] <= '9') {
    digits += 1;
    index = skipDimReassertions(text, index + 1);
  }
  if (digits === 0 || index >= text.length || text[index] !== ']') return null;
  index = skipDimReassertions(text, index + 1);
  if (index >= text.length || text[index] !== ' ') return null;
  const closeEnd = footnotePrefixBoundaryEnd(text, index + 1);
  if (closeEnd === null) return null;
  return { end: closeEnd, indent: digits + 3 };
};

const footnoteContinuationIndent = (text, start) => {
  let index = footnoteDimOpenEnd(text, start);
  if (index === null) return null;
  let indent = 0;
  for (;;) {
    index = skipDimReassertions(text, index);
    if (index >= text.length || text[index] !== ' ') break;
    indent += 1;
    index += 1;
  }
  if (indent < 4) return null;
  return footnotePrefixBoundaryEnd(text, index) === null ? null : indent;
};

const spacedDimMarkerEnd = (text, start, marker) => {
  let index = start;
  if (!text.startsWith(DIM_OPEN, index)) return null;
  index = skipDimReassertions(text, index + DIM_OPEN.length);
  if (!text.startsWith(marker, index)) return null;
  index = skipDimReassertions(text, index + marker.length);
  if (index >= text.length || text[index] !== ' ') return null;
  index = skipDimReassertions(text, index + 1);
  if (!text.startsWith(DIM_CLOSE, index)) return null;
  return index + DIM_CLOSE.length;
};

const definitionPrefixEnd = (text, start) => {
  if (!text.startsWith(DIM_OPEN, start)) return null;
  let index = skipDimReassertions(text, start + DIM_OPEN.length);
  for (let spaces = 0; spaces < 2; spaces += 1) {
    if (index >= text.length || text[index] !== ' ') return null;
    index = skipDimReassertions(text, index + 1);
  }
  return text.startsWith(DIM_CLOSE, index) ? index + DIM_CLOSE.length : null;
};

const blockquoteMarkerEnd = (text, start) => spacedDimMarkerEnd(text, start, VERTICAL_RULE);

const dimTaskMarkerWidth = (text, start) => {
  let index = skipDimReassertions(text, start);
  if (!text.startsWith(PENDING_MARKER, index)) return null;
  index = skipDimReassertions(text, index + PENDING_MARKER.length);
  let width = 1;
  if (index < text.length && text[index] === ' ') {
    index = skipDimReassertions(text, index + 1);
    width += 1;
  }
  return text.startsWith(DIM_CLOSE, index) ? width : null;
};

const taskMarkerWidth = (text, start) => {
  if (text.startsWith(DIM_OPEN, start)) return dimTaskMarkerWidth(text, start + DIM_OPEN.length);
  const opens = ['\x1b[38;5;252m', '\x1b[38;5;238m', activeTheme.taskCompletedOpen];
  const open = opens.find((candidate) => text.startsWith(candidate, start));
  if (open === undefined) return null;
  let index = start + open.length;
  if (!text.startsWith(COMPLETED_MARKER, index)) return null;
  index += COMPLETED_MARKER.length;
  if (!text.startsWith('\x1b[39m', index)) return null;
  index += 5;
  return index < text.length && text[index] === ' ' ? 2 : 1;
};

const listContinuationIndentWidth = (text, lineStart) => {
  let index = lineStart;
  while (index < text.length && text[index] === ' ') index += 1;
  const indent = index - lineStart;
  const task = taskMarkerWidth(text, index);
  if (task !== null) return indent + task;
  if (!text.startsWith(DIM_OPEN, index)) return null;
  index = skipDimReassertions(text, index + DIM_OPEN.length);
  const dimTask = dimTaskMarkerWidth(text, index);
  if (dimTask !== null) return indent + dimTask;
  if (text.startsWith(BULLET_CHAR, index)) return spacedDimMarkerEndAfterOpen(text, index) === null ? null : indent + 2;
  return orderedContinuationWidth(text, index, indent);
};

const spacedDimMarkerEndAfterOpen = (text, index) => {
  let cursor = skipDimReassertions(text, index + BULLET_CHAR.length);
  if (cursor >= text.length || text[cursor] !== ' ') return null;
  cursor = skipDimReassertions(text, cursor + 1);
  return text.startsWith(DIM_CLOSE, cursor) ? cursor : null;
};

const orderedContinuationWidth = (text, start, indent) => {
  let index = start;
  let markerWidth = 0;
  while (index < text.length && text[index] >= '0' && text[index] <= '9') {
    markerWidth += 1;
    index = skipDimReassertions(text, index + 1);
  }
  if (markerWidth === 0 || index >= text.length || (text[index] !== '.' && text[index] !== ')')) return null;
  markerWidth += 1;
  index = skipDimReassertions(text, index + 1);
  if (!text.startsWith(DIM_CLOSE, index)) return null;
  index += DIM_CLOSE.length;
  if (index >= text.length || text[index] !== ' ') return null;
  index += 1;
  const task = taskMarkerWidth(text, index);
  return task !== null ? indent + markerWidth + 1 + task : indent + markerWidth + 1;
};

const proseIndent = (text, lineStart) => {
  let index = lineStart;
  let width = 0;
  let lineEnd = null;
  while (index < text.length) {
    const code = text.charCodeAt(index);
    if (code === 0x20) {
      width += 1;
      index += 1;
    } else if (code === 0x1b) {
      if (lineEnd === null) {
        lineEnd = index;
        while (lineEnd < text.length && text[lineEnd] !== '\r' && text[lineEnd] !== '\n') lineEnd += 1;
      }
      const sequenceEnd = ansiSequenceEnd(text.slice(0, lineEnd), index);
      const sequence = text.slice(index, sequenceEnd);
      if (sequence.length < 3) return null;
      const sgr = sequence.startsWith('\x1b[') && sequence[sequence.length - 1] === 'm';
      if (!sgr && osc8Update(sequence) === null) return null;
      index = sequenceEnd;
    } else if (code < 32 || code === 127) {
      return null;
    } else {
      return width > 0 ? width : null;
    }
  }
  return null;
};

const assistantContinuation = (text, lineStart) => {
  const list = listContinuationIndentWidth(text, lineStart);
  if (list !== null) return { kind: 'list', indent: list };
  if (definitionPrefixEnd(text, lineStart) !== null) return { kind: 'list', indent: 2 };
  const footnote = footnotePrefix(text, lineStart);
  if (footnote !== null) return { kind: 'list', indent: footnote.indent };
  const footnoteIndent = footnoteContinuationIndent(text, lineStart);
  if (footnoteIndent !== null) return { kind: 'list', indent: footnoteIndent };
  let index = lineStart;
  while (index < text.length && text[index] === ' ') index += 1;
  const indent = index - lineStart;
  let depth = 0;
  for (let end = blockquoteMarkerEnd(text, index); end !== null; end = blockquoteMarkerEnd(text, index)) {
    depth += 1;
    index = end;
  }
  if (depth > 0) return { kind: 'quote', indent, depth };
  const prose = proseIndent(text, lineStart);
  return prose === null ? null : { kind: 'list', indent: prose };
};

const continuationWidth = (continuation) =>
  continuation.kind === 'list' ? continuation.indent : continuation.indent + 2 * continuation.depth;

const infeasibleMarkerEnd = (text, start, baseGutter, cols) => {
  let marker = footnotePrefix(text, start);
  if (marker === null) {
    const end = definitionPrefixEnd(text, start);
    if (end === null) return null;
    marker = { end, indent: 2 };
  }
  const nextWidth = firstVisibleWidth(text.slice(marker.end)) ?? 1;
  return baseGutter + marker.indent + nextWidth <= cols ? null : marker.end;
};

const isContinuationMarkerSeparator = (colBeforeSpace, continuation, baseGutter) =>
  continuation !== null && colBeforeSpace === baseGutter + continuationWidth(continuation);

const remainingWordWidth = (text, start) => {
  let width = 0;
  let index = start;
  while (index < text.length) {
    if (text.charCodeAt(index) === 0x1b) {
      const end = ansiSequenceEnd(text, index);
      if (end <= index) break;
      index = end;
      continue;
    }
    if (text[index] === ' ' || text[index] === '\r' || text[index] === '\n') break;
    const unit = displayUnitAt(text, index);
    width += unit.width;
    index += unit.len;
  }
  return width;
};

const isFinalWordOnLine = (text, start) => {
  let index = start;
  let passedCurrentWord = false;
  while (index < text.length) {
    if (text.charCodeAt(index) === 0x1b) {
      const end = ansiSequenceEnd(text, index);
      if (end <= index) return true;
      index = end;
      continue;
    }
    if (text[index] === '\r' || text[index] === '\n') return true;
    if (text[index] === ' ') {
      passedCurrentWord = true;
      index += 1;
      continue;
    }
    if (passedCurrentWord) return false;
    index += codepointLength(text.codePointAt(index));
  }
  return true;
};

const wordBreakFits = (suffix, text, wordStart, continuation, cols, baseGutter) => {
  const indent = baseGutter + (continuation === null ? 0 : continuationWidth(continuation));
  if (indent >= cols) return false;
  return visibleWidthIgnoringAnsi(suffix) + remainingWordWidth(text, wordStart) <= cols - indent;
};

const closeRowStyles = (sgr, hyperlink) => (sgr.isActive() ? '\x1b[0m' : '') + (hyperlink !== null ? OSC8_CLOSE : '');

const rowStart = (baseGutter, sgr, hyperlink) =>
  ' '.repeat(baseGutter) + (sgr.isActive() ? sgr.opens() : '') + (hyperlink ?? '');

const continuationPrefix = (continuation, cols, baseGutter, nextWidth) => {
  if (continuation === null) return null;
  const indent = continuationWidth(continuation);
  const totalIndent = baseGutter + indent;
  if (!(totalIndent < cols && nextWidth <= cols - totalIndent)) return null;
  const text =
    continuation.kind === 'list'
      ? ' '.repeat(indent)
      : ' '.repeat(continuation.indent) + (DIM_OPEN + VERTICAL_RULE + ' ' + DIM_CLOSE).repeat(continuation.depth);
  return { text, col: totalIndent + 1 };
};

const appendContinuation = (sgr, hyperlink, continuation, cols, baseGutter, nextWidth) => {
  const prefix = continuationPrefix(continuation, cols, baseGutter, nextWidth);
  const text =
    closeRowStyles(sgr, hyperlink) +
    '\n' +
    ' '.repeat(baseGutter) +
    (prefix === null ? '' : prefix.text) +
    (sgr.isActive() ? sgr.opens() : '') +
    (hyperlink ?? '');
  return { text, col: prefix === null ? baseGutter + 1 : prefix.col };
};

const reflowAtWordBreak = (out, wordBreak, continuation, cols, baseGutter, nextWidth) => {
  const suffix = out.slice(wordBreak.end);
  const suffixWidth = visibleWidthIgnoringAnsi(suffix);
  const firstWidth = firstVisibleWidth(suffix) ?? nextWidth;
  const indent = baseGutter + (continuation === null ? 0 : continuationWidth(continuation));
  if (indent >= cols || suffixWidth + nextWidth > cols - indent) return null;
  const replacement = appendContinuation(wordBreak.sgr, wordBreak.hyperlink, continuation, cols, baseGutter, firstWidth);
  return { out: out.slice(0, wordBreak.start) + replacement.text + suffix, col: replacement.col + suffixWidth };
};

const recordWordBreak = (breaks, wordBreak) => {
  if (breaks.last !== null) {
    if (breaks.last.end === wordBreak.start) {
      breaks.last.end = wordBreak.end;
      return;
    }
    breaks.previous = breaks.last;
  }
  breaks.last = wordBreak;
};

const newWrapState = () => ({ sgr: new SgrState(), hyperlink: null });

const newRow = (baseGutter, continuation) => ({
  col: baseGutter + 1,
  continuation,
  breaks: { last: null, previous: null },
  hasWordOnRow: false,
  rowHasContent: false,
});

class RowWrapper {
  constructor(text, cols, baseGutter, replaceWide, state) {
    this.text = text;
    this.cols = cols;
    this.baseGutter = baseGutter;
    this.replaceWide = replaceWide;
    this.state = state;
    this.out = '';
    this.index = 0;
    this.row = newRow(baseGutter, assistantContinuation(text, 0));
  }

  run() {
    while (this.index < this.text.length) this.step();
    return this.out;
  }

  startRowIfNeeded() {
    if (this.baseGutter > 0 && !this.row.rowHasContent) {
      this.out += rowStart(this.baseGutter, this.state.sgr, this.state.hyperlink);
      this.row.rowHasContent = true;
    }
  }

  step() {
    const { text } = this;
    const at = this.index;
    if (!this.row.rowHasContent) {
      const markerEnd = infeasibleMarkerEnd(text, at, this.baseGutter, this.cols);
      if (markerEnd !== null) {
        this.index = markerEnd;
        return;
      }
    }
    const code = text.charCodeAt(at);
    if (code === 0x1b) this.escape();
    else if (code === 0x0d || code === 0x0a) this.newline(text[at]);
    else if (code === 0x09) this.tab();
    else if (code < 32) this.control(text[at]);
    else this.glyph();
  }

  escape() {
    const end = ansiSequenceEnd(this.text, this.index);
    const sequence = this.text.slice(this.index, end);
    this.state.sgr.apply(sequence);
    this.state.hyperlink = updateHyperlink(sequence, this.state.hyperlink);
    if (this.baseGutter === 0 || this.row.rowHasContent) this.out += sequence;
    this.index = end;
  }

  newline(char) {
    const { sgr, hyperlink } = this.state;
    if (this.baseGutter > 0 && this.row.rowHasContent) this.out += closeRowStyles(sgr, hyperlink);
    this.out += char;
    this.index += 1;
    this.row = newRow(this.baseGutter, assistantContinuation(this.text, this.index));
  }

  tab() {
    this.startRowIfNeeded();
    const next = nextTabStopColumn(this.row.col, this.cols);
    this.out += ' '.repeat(Math.max(0, next - this.row.col));
    this.row.col = Math.max(this.row.col, next);
    this.index += 1;
  }

  control(char) {
    if (this.baseGutter === 0 || this.row.rowHasContent) this.out += char;
    this.index += 1;
  }

  wrapHere(width) {
    const { sgr, hyperlink } = this.state;
    const result = appendContinuation(sgr, hyperlink, this.row.continuation, this.cols, this.baseGutter, width);
    this.out += result.text;
    this.row.col = result.col;
    this.row.breaks = { last: null, previous: null };
    this.row.hasWordOnRow = false;
    this.row.rowHasContent = true;
  }

  applyReflow(wordBreak, width) {
    const reflowed = reflowAtWordBreak(this.out, wordBreak, this.row.continuation, this.cols, this.baseGutter, width);
    if (reflowed === null) return false;
    this.out = reflowed.out;
    this.row.col = reflowed.col;
    this.row.breaks = { last: null, previous: null };
    this.row.rowHasContent = true;
    return true;
  }

  orphanReflow(unitLength, width) {
    const wordBreak = this.row.breaks.last;
    if (wordBreak === null) return false;
    const nextWordStart = this.index + unitLength;
    const { text } = this;
    const fits =
      remainingWordWidth(text, nextWordStart) > 0 &&
      isFinalWordOnLine(text, nextWordStart) &&
      wordBreakFits(this.out.slice(wordBreak.end), text, nextWordStart, this.row.continuation, this.cols, this.baseGutter);
    if (!fits) return false;
    const nextWidth = firstVisibleWidth(text.slice(nextWordStart)) ?? width;
    if (!this.applyReflow(wordBreak, nextWidth)) return false;
    this.row.hasWordOnRow = true;
    return true;
  }

  breakReflow(width) {
    const { breaks } = this.row;
    if (breaks.last === null) return;
    let breakToUse = breaks.last;
    const previous = breaks.previous;
    if (
      previous !== null &&
      previous.hasPrecedingWord &&
      isFinalWordOnLine(this.text, this.index) &&
      wordBreakFits(this.out.slice(previous.end), this.text, this.index, this.row.continuation, this.cols, this.baseGutter)
    ) {
      breakToUse = previous;
    }
    this.applyReflow(breakToUse, width);
  }

  glyph() {
    const { text, cols, baseGutter } = this;
    const at = this.index;
    const char = text[at];
    const unit = displayUnitAt(text, at);
    if (unit.width === 0) {
      this.startRowIfNeeded();
      this.out += text.slice(at, at + unit.len);
      this.index += unit.len;
      return;
    }
    const replaceWide = this.replaceWide && cols - baseGutter === 1 && unit.width === 2;
    const width = replaceWide ? 1 : unit.width;
    if (char === ' ' && shouldWrapAt(this.row.col, width, cols)) {
      if (!this.orphanReflow(unit.len, width)) {
        this.wrapHere(width);
        this.index += unit.len;
        return;
      }
    }
    if (shouldWrapAt(this.row.col, width, cols)) this.breakReflow(width);
    if (shouldWrapAt(this.row.col, width, cols)) this.wrapHere(width);
    this.startRowIfNeeded();
    this.emitGlyph(char, unit, width, replaceWide);
  }

  emitGlyph(char, unit, width, replaceWide) {
    const spaceStart = this.out.length;
    this.out += replaceWide ? '?' : this.text.slice(this.index, this.index + unit.len);
    this.row.col += width;
    if (char === ' ' && this.row.hasWordOnRow && !isContinuationMarkerSeparator(this.row.col - 1, this.row.continuation, this.baseGutter)) {
      recordWordBreak(this.row.breaks, {
        start: spaceStart,
        end: this.out.length,
        sgr: this.state.sgr.clone(),
        hyperlink: this.state.hyperlink,
        hasPrecedingWord: this.row.breaks.last !== null,
      });
    } else if (char !== ' ') {
      this.row.hasWordOnRow = true;
    }
    this.index += unit.len;
  }
}

const wrapChunk = (text, cols, baseGutter, replaceWide, state) => {
  if (cols === 0 || text.length === 0) return '';
  return new RowWrapper(text, cols, baseGutter, replaceWide, state).run();
};

const wrapProse = (text, cols, baseGutter, replaceWide = false) => wrapChunk(text, cols, baseGutter, replaceWide, newWrapState());

const prefixStructuralRows = (text, gutter) => {
  if (gutter === 0 || text.length === 0) return text;
  const pad = ' '.repeat(gutter);
  return text
    .split('\n')
    .map((line) => (firstVisibleWidth(line) !== null ? pad + line : line))
    .join('\n');
};

const TABLE_MIN_COLUMN_WIDTH = 3;
const TABLE_SCALE = 65536;
const SGR_RESET = '\x1b[0m';

const longestTableWordWidth = (text) => {
  let longest = 0;
  let current = 0;
  let index = 0;
  while (index < text.length) {
    if (text.charCodeAt(index) === 0x1b) {
      index = ansiSequenceEnd(text, index);
      continue;
    }
    if (text[index] === ' ' || text[index] === '\t') {
      longest = Math.max(longest, current);
      current = 0;
      index += 1;
      continue;
    }
    const unit = displayUnitAt(text, index);
    current += unit.width;
    index += unit.len;
  }
  return Math.max(longest, current);
};

const measureTableColumns = (table) => {
  const measures = Array.from({ length: table.columnCount }, () => ({ natural: 0, word: 0 }));
  for (const row of table.rows) {
    row.forEach((cell, column) => {
      measures[column].natural = Math.max(measures[column].natural, visibleWidthIgnoringAnsi(cell));
      measures[column].word = Math.max(measures[column].word, longestTableWordWidth(cell));
    });
  }
  return measures;
};

const wrappedColumnSpan = (measure, breakWords) => {
  const floor = Math.min(measure.natural, TABLE_MIN_COLUMN_WIDTH);
  const word = Math.max(floor, Math.min(measure.word, measure.natural));
  return breakWords ? { base: floor, target: word } : { base: word, target: measure.natural };
};

const scaledColumnWidth = (measure, breakWords, scale) => {
  const span = wrappedColumnSpan(measure, breakWords);
  const scaled = Math.floor((measure.natural * scale) / TABLE_SCALE);
  return scaled >= span.target ? span.target : Math.max(span.base, scaled);
};

const settleColumns = (measures, widths, available) => {
  let settledTotal = 0;
  let openCount = measures.length;
  let settledAny = true;
  while (settledAny && openCount > 0) {
    settledAny = false;
    const share = Math.floor((available - settledTotal) / openCount);
    measures.forEach((measure, index) => {
      if (widths[index] !== null || measure.natural > share) return;
      widths[index] = measure.natural;
      settledTotal += measure.natural;
      openCount -= 1;
      settledAny = true;
    });
  }
  return settledTotal;
};

const openColumnsWidth = (measures, widths, breakWords, scale) =>
  measures.reduce((total, measure, index) => (widths[index] === null ? total + scaledColumnWidth(measure, breakWords, scale) : total), 0);

const largestFittingScale = (measures, widths, breakWords, available, settledTotal) => {
  let low = 0;
  let high = (available + 1) * TABLE_SCALE;
  while (high - low > 1) {
    const middle = low + Math.floor((high - low) / 2);
    if (settledTotal + openColumnsWidth(measures, widths, breakWords, middle) <= available) low = middle;
    else high = middle;
  }
  return low;
};

const growColumns = (measures, widths, breakWords, available, assigned) => {
  let total = assigned;
  let progressed = true;
  while (total < available && progressed) {
    progressed = false;
    for (let index = 0; index < measures.length; index += 1) {
      if (total === available) break;
      if (widths[index] >= wrappedColumnSpan(measures[index], breakWords).target) continue;
      widths[index] += 1;
      total += 1;
      progressed = true;
    }
  }
};

const fitTableColumnWidths = (measures, cols) => {
  const borderWidth = measures.length * 3 + 1;
  if (cols <= borderWidth) return null;
  const available = cols - borderWidth;
  const naturalTotal = measures.reduce((total, measure) => total + measure.natural, 0);
  const floorTotal = measures.reduce((total, measure) => total + Math.min(measure.natural, TABLE_MIN_COLUMN_WIDTH), 0);
  if (naturalTotal <= available) return measures.map((measure) => measure.natural);
  if (floorTotal > available) return null;
  const widths = measures.map(() => null);
  const settledTotal = settleColumns(measures, widths, available);
  const wordTotal = measures.reduce((total, measure, index) => (widths[index] === null ? total + wrappedColumnSpan(measure, false).base : total), settledTotal);
  const breakWords = wordTotal > available;
  const scale = largestFittingScale(measures, widths, breakWords, available, settledTotal);
  let assigned = settledTotal;
  measures.forEach((measure, index) => {
    if (widths[index] !== null) return;
    widths[index] = scaledColumnWidth(measure, breakWords, scale);
    assigned += widths[index];
  });
  growColumns(measures, widths, breakWords, available, assigned);
  return widths;
};

const firstCodeGlyph = (text) => {
  let index = 0;
  while (index < text.length) {
    if (text.charCodeAt(index) === 0x1b) {
      const end = ansiSequenceEnd(text, index);
      if (end > index) {
        index = end;
        continue;
      }
    }
    const unit = displayUnitAt(text, index);
    if (unit.width > 0) return { start: index, len: unit.len, width: unit.width };
    index += unit.len;
  }
  return null;
};

const applyCodeStyle = (style, text) => {
  let foreground = style.foreground;
  let index = 0;
  while (index < text.length) {
    if (text.charCodeAt(index) === 0x1b) {
      const end = ansiSequenceEnd(text, index);
      if (end > index) {
        const sequence = text.slice(index, end);
        if (sequence.length >= 4 && sequence[1] === '[' && sequence[sequence.length - 1] === 'm') {
          if (sgrHasParam(sequence, '38')) foreground = sequence;
          else if (sequence === '\x1b[39m' || sequence === SGR_RESET) foreground = null;
        }
        index = end;
        continue;
      }
    }
    index += displayUnitAt(text, index).len;
  }
  return { foreground };
};

const maxCodeLineWidth = (code) => code.split('\n').reduce((max, line) => Math.max(max, visibleWidth(line)), 0);

const codePanelWidth = (maxWidth, language, cols) => {
  const labelWidth = language.length === 0 ? 0 : Math.min(visibleWidth(language), cols - 4);
  return Math.min(cols, Math.max(6, Math.max(maxWidth, labelWidth + 4)));
};

const codePanelHeader = (panelWidth, language) => {
  const prefix = prefixByWidth(language, panelWidth - 4);
  const label = prefix.length > 0 ? prefix : '?';
  const labelWidth = visibleWidth(label);
  return `\x1b[2m─ ${label} ${'─'.repeat(Math.max(0, panelWidth - 3 - labelWidth))}\x1b[22m\n`;
};

const codePanelRule = (panelWidth) => `\x1b[2m${'─'.repeat(panelWidth)}\x1b[22m\n`;

const leadingCodeIndent = (line) => line.slice(0, line.length - line.replace(/^[ \t]+/, '').length);

const codeRow = (leading, before, content, after) =>
  leading + (before.foreground ?? '') + content + (after.foreground !== null ? SGR_RESET : '') + '\n';

const wrapCodeLine = (line, width) => {
  if (line.length === 0) return '\n';
  const indent = leadingCodeIndent(line);
  const indentWidth = visibleWidth(indent);
  let remaining = line;
  let continuation = false;
  let style = { foreground: null };
  let out = '';
  while (remaining.length > 0) {
    const continuationIndent = continuation && indentWidth < width ? indent : '';
    const available = width - visibleWidth(continuationIndent);
    let prefix = prefixByWidthIgnoringAnsi(remaining, available);
    if (firstCodeGlyph(prefix) === null) {
      const glyph = firstCodeGlyph(remaining);
      if (glyph === null) break;
      if (glyph.width > available) {
        const fallback = applyCodeStyle(style, remaining.slice(0, glyph.start));
        out += codeRow(continuationIndent, fallback, '?', fallback);
        style = fallback;
        remaining = remaining.slice(glyph.start + glyph.len);
        continuation = true;
        continue;
      }
      prefix = remaining.slice(0, glyph.start + glyph.len);
    }
    const rowStyle = style;
    style = applyCodeStyle(style, prefix);
    out += codeRow(continuationIndent, rowStyle, prefix, style);
    remaining = remaining.slice(prefix.length);
    continuation = true;
  }
  return out;
};

const splitCodeLines = (code) => {
  if (code.length === 0) return [];
  const lines = code.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
};

const renderUnboxedCode = (code, cols) =>
  splitCodeLines(code)
    .map((line) => wrapCodeLine(line, cols))
    .join('');

const renderCodeBlockForTranscript = (block, cols) => {
  if (cols === 0) return '';
  const profile = block.language.length > 0 ? resolveProfile(block.language) : inferProfile(block.code);
  let language = block.language;
  if (language.length === 0 && profile !== null) language = profile.label;
  let code = block.code;
  if (profile !== null) code = profile.diffLines === true ? highlightDiff(block.code, activeDiffMarkers.added, activeDiffMarkers.removed) : highlight(block.code, profile);
  if (cols <= 5) return renderUnboxedCode(code, cols);
  const panelWidth = codePanelWidth(maxCodeLineWidth(block.code), language, cols);
  const lines = code.length === 0 ? [''] : splitCodeLines(code);
  const header = language.length > 0 ? codePanelHeader(panelWidth, language) : codePanelRule(panelWidth);
  return header + lines.map((line) => wrapCodeLine(line, panelWidth)).join('') + codePanelRule(panelWidth);
};

const tableBorder = (left, middle, right, widths) =>
  left + widths.map((width) => '─'.repeat(width + 2)).join(middle) + right + '\n';

const hasTableCellText = (text) => {
  let index = 0;
  for (let glyph = firstCodeGlyph(text); glyph !== null; glyph = firstCodeGlyph(text.slice(index))) {
    if (text[index + glyph.start] !== ' ') return true;
    index += glyph.start + glyph.len;
  }
  return false;
};

const tableCellCut = (text, width) => {
  const prefix = prefixByWidthIgnoringAnsi(text, width);
  if (prefix.length < text.length && (text[prefix.length] === ' ' || text[prefix.length] === '\t')) return prefix;
  return wrapCutIgnoringAnsi(text, width);
};

const trackTableCellEscapes = (text, cell) => {
  let styled = false;
  for (let start = text.indexOf('\x1b'); start !== -1; ) {
    const end = ansiSequenceEnd(text, start);
    const sequence = text.slice(start, end);
    if (sequence.length > 2 && sequence[1] === '[' && sequence[sequence.length - 1] === 'm') styled = true;
    cell.style.apply(sequence);
    cell.hyperlink = updateHyperlinkState(sequence, cell.hyperlink);
    start = text.indexOf('\x1b', end);
  }
  return styled;
};

const skipTableCellBreak = (text, cell) => {
  let index = 0;
  while (index < text.length) {
    if (text[index] === ' ' || text[index] === '\t') {
      index += 1;
    } else if (text.charCodeAt(index) === 0x1b) {
      const end = ansiSequenceEnd(text, index);
      trackTableCellEscapes(text.slice(index, end), cell);
      index = end;
    } else {
      break;
    }
  }
  return text.slice(index);
};

const emptyTableCellLine = () => ({ text: '', width: 0, style: new SgrState(), hyperlink: null, closeStyle: false, closeHyperlink: false });

const wrapTableCell = (cellText, width) => {
  const lines = [];
  const cell = { style: new SgrState(), hyperlink: null };
  let remaining = cellText;
  for (let glyph = firstCodeGlyph(remaining); glyph !== null; glyph = firstCodeGlyph(remaining)) {
    let text = tableCellCut(remaining, width);
    if (!hasTableCellText(text)) {
      if (remaining[glyph.start] === ' ') {
        trackTableCellEscapes(remaining.slice(0, glyph.start), cell);
        remaining = skipTableCellBreak(remaining.slice(glyph.start), cell);
        continue;
      }
      text = remaining.slice(0, glyph.start + glyph.len);
    }
    const line = { text, width: visibleWidthIgnoringAnsi(text), style: cell.style.clone(), hyperlink: cell.hyperlink };
    const styled = trackTableCellEscapes(text, cell);
    line.closeStyle = styled || cell.style.isActive();
    line.closeHyperlink = cell.hyperlink !== null;
    lines.push(line);
    remaining = skipTableCellBreak(remaining.slice(text.length), cell);
  }
  return lines.length === 0 ? [emptyTableCellLine()] : lines;
};

const tableCellLineText = (line, header) =>
  (line.style.isActive() ? line.style.opens() : '') +
  (line.hyperlink ?? '') +
  (header ? writeTableHeaderCell(line.text) : line.text) +
  (line.closeStyle ? SGR_RESET : '') +
  (line.closeHyperlink ? OSC8_CLOSE : '');

const alignLeftPad = (alignment, pad) => (alignment === 'right' ? pad : alignment === 'center' ? Math.floor(pad / 2) : 0);

const gridRowLine = (cellLines, widths, alignments, rowIndex, lineIndex) => {
  let out = '│';
  widths.forEach((width, column) => {
    out += ' ';
    const lines = cellLines[column];
    if (lineIndex < lines.length) {
      const line = lines[lineIndex];
      const pad = Math.max(0, width - line.width);
      const leftPad = alignLeftPad(rowIndex === 0 ? 'left' : alignments[column], pad);
      out += ' '.repeat(leftPad) + tableCellLineText(line, rowIndex === 0) + ' '.repeat(pad - leftPad);
    } else {
      out += ' '.repeat(width);
    }
    out += ' │';
  });
  return out + '\n';
};

const renderBoxedGrid = (table, widths) => {
  let out = tableBorder('┌', '┬', '┐', widths);
  table.rows.forEach((row, rowIndex) => {
    const cellLines = widths.map((width, column) => wrapTableCell(column < row.length ? row[column] : '', width));
    const height = cellLines.reduce((max, lines) => Math.max(max, lines.length), 1);
    for (let lineIndex = 0; lineIndex < height; lineIndex += 1) {
      out += gridRowLine(cellLines, widths, table.alignments, rowIndex, lineIndex);
    }
    const divided = (rowIndex === 0 && table.rows.length > 1) || (rowIndex > 0 && rowIndex + 1 < table.rows.length);
    if (divided) out += tableBorder('├', '┼', '┤', widths);
  });
  return out + tableBorder('└', '┴', '┘', widths);
};

const verticalLine = (content, innerWidth) => {
  if (content.length === 0) return '│' + ' '.repeat(innerWidth) + '│\n';
  let remaining = content;
  let out = '';
  while (remaining.length > 0) {
    let prefix = prefixByWidthIgnoringAnsi(remaining, innerWidth);
    let consumed = prefix.length;
    if (prefix.length === 0) {
      prefix = '?';
      consumed = displayUnitAt(remaining, 0).len;
    }
    const visible = visibleWidthIgnoringAnsi(prefix);
    out += '│' + prefix + ' '.repeat(Math.max(0, innerWidth - visible)) + '│\n';
    remaining = remaining.slice(consumed);
  }
  return out;
};

const tableFields = (table, row) =>
  table.alignments.map((unused, column) => `${column < table.rows[0].length ? table.rows[0][column] : ''}: ${column < row.length ? row[column] : ''}`);

const renderBoxedVertical = (table, cols) => {
  const innerWidth = cols - 2;
  let out = '┌' + '─'.repeat(innerWidth) + '┐\n';
  const bodyRows = table.rows.slice(1);
  bodyRows.forEach((row, rowIndex) => {
    for (const field of tableFields(table, row)) out += verticalLine(field, innerWidth);
    if (rowIndex + 1 < bodyRows.length) out += '├' + '─'.repeat(innerWidth) + '┤\n';
  });
  return out + '└' + '─'.repeat(innerWidth) + '┘\n';
};

const renderUnboxedTable = (table, cols) =>
  table.rows
    .slice(1)
    .flatMap((row) => tableFields(table, row))
    .map((field) => prefixByWidthIgnoringAnsi(field, cols) + '\n')
    .join('');

const renderTableForTranscript = (table, cols) => {
  if (cols <= 2) return renderUnboxedTable(table, cols);
  const widths = table.columnCount > 0 ? fitTableColumnWidths(measureTableColumns(table), cols) : null;
  return widths === null ? renderBoxedVertical(table, cols) : renderBoxedGrid(table, widths);
};

const renderThematicRuleForTranscript = (cols) => {
  if (cols === 0) return '';
  const gutter = gutterWidth(cols);
  return ' '.repeat(gutter) + '\x1b[2m' + '─'.repeat(Math.max(0, cols - gutter)) + '\x1b[22m';
};

const BLOCK_SEPARATOR = '\n\n';
const FOOTNOTE_PROJECTION_PREFIX = '\n\x1b[2m[';

let activeDiffMarkers = { added: '', removed: '' };

const withRenderContext = (options, run) => {
  const previous = activeDiffMarkers;
  activeDiffMarkers = { added: options.diffAdded ?? '', removed: options.diffRemoved ?? '' };
  try {
    return withTheme(options.light === true, run);
  } finally {
    activeDiffMarkers = previous;
  }
};

const isTrimmedPrefixChar = (char) => char === ' ' || char === '\t' || char === '\r' || char === '\n';

const hasIndentedCodePrefixInput = (prefix) => prefix.length > 0 && (prefix[0] === '\t' || prefix.startsWith('    '));

const stripTrailingNewlines = (text) => text.replace(/\n+$/, '');

const normalizeCols = (cols) => Math.max(0, Math.floor(Number(cols) || 0));

class TextBlock {
  constructor() {
    this.partial = '';
    this.gap = 0;
    this.hasContent = false;
    this.state = newWrapState();
  }
}

class MarkdownStream {
  constructor(options) {
    this.cols = normalizeCols(options.cols ?? 80);
    this.write = options.write;
    this.options = options;
    this.processor = new MarkdownProcessor();
    this.sawVisibleText = false;
    this.initialLinePrefix = '';
    this.trailingNewlineCount = 0;
    this.emitted = false;
    this.block = new TextBlock();
    this.pending = '';
  }

  push(delta) {
    if (typeof delta !== 'string' || delta.length === 0) return;
    withRenderContext(this.options, () => this.pushText(delta.toWellFormed()));
    this.flushPending();
  }

  end() {
    withRenderContext(this.options, () => {
      this.initialLinePrefix = '';
      this.consume(this.processor.flush(), true);
      this.closeTextBlock();
    });
    this.flushPending();
  }

  setCols(cols) {
    this.cols = normalizeCols(cols);
  }

  pushText(chunk) {
    let start = 0;
    let prefix = null;
    if (!this.sawVisibleText) {
      while (start < chunk.length && isTrimmedPrefixChar(chunk[start])) {
        if (chunk[start] === ' ' || chunk[start] === '\t') this.initialLinePrefix += chunk[start];
        else if (chunk[start] === '\n') this.initialLinePrefix = '';
        start += 1;
      }
      if (start === chunk.length) return;
      if (hasIndentedCodePrefixInput(this.initialLinePrefix)) prefix = this.initialLinePrefix;
      this.sawVisibleText = true;
      this.initialLinePrefix = '';
    }
    if (prefix !== null) this.consume(this.processor.push(prefix), false);
    this.consume(this.processor.push(chunk.slice(start)), false);
  }

  consume(events, flushing) {
    events.forEach((event, index) => {
      if (event.type === 'text') {
        const dropLead = flushing && index === events.length - 1 && this.trailingNewlineCount >= 2 && event.text.startsWith(FOOTNOTE_PROJECTION_PREFIX);
        this.addText(dropLead ? event.text.slice(1) : event.text);
      } else {
        this.closeTextBlock();
        this.addStructuralBlock(event);
      }
    });
  }

  recordText(text) {
    let trailing = 0;
    while (trailing < text.length && text[text.length - trailing - 1] === '\n') trailing += 1;
    if (trailing === 0) this.trailingNewlineCount = 0;
    else if (trailing === text.length) this.trailingNewlineCount = Math.min(2, this.trailingNewlineCount + Math.min(2, trailing));
    else this.trailingNewlineCount = Math.min(2, trailing);
  }

  addText(text) {
    this.recordText(text);
    this.block.partial += text;
    for (let newline = this.block.partial.indexOf('\n'); newline !== -1; newline = this.block.partial.indexOf('\n')) {
      const line = this.block.partial.slice(0, newline);
      this.block.partial = this.block.partial.slice(newline + 1);
      this.completeLine(line, true);
    }
  }

  completeLine(line, terminated) {
    const block = this.block;
    const rendered = wrapChunk(terminated ? line + '\n' : line, this.cols, gutterWidth(this.cols), true, block.state);
    const body = terminated && rendered.endsWith('\n') ? rendered.slice(0, -1) : rendered;
    if (body.length === 0) {
      block.gap += 1;
      return;
    }
    if (block.hasContent) this.emit('\n'.repeat(block.gap + 1) + body);
    else this.emitFirst(body);
    block.hasContent = true;
    block.gap = 0;
  }

  emitFirst(text) {
    this.emit((this.emitted ? BLOCK_SEPARATOR : '') + text);
  }

  emit(text) {
    this.pending += text;
    this.emitted = true;
  }

  closeTextBlock() {
    const block = this.block;
    if (block.partial.length > 0) {
      const line = block.partial;
      block.partial = '';
      this.completeLine(line, false);
    }
    this.block = new TextBlock();
  }

  addStructuralBlock(event) {
    const text = stripTrailingNewlines(this.renderStructural(event));
    this.recordBoundary();
    if (text.length > 0) this.emitFirst(text);
  }

  recordBoundary() {
    this.trailingNewlineCount = 1;
  }

  renderStructural(event) {
    const gutter = gutterWidth(this.cols);
    const inner = Math.max(0, this.cols - gutter);
    if (event.type === 'rule') return renderThematicRuleForTranscript(this.cols);
    if (event.type === 'table') return prefixStructuralRows(renderTableForTranscript(event.table, inner), gutter);
    return prefixStructuralRows(renderCodeBlockForTranscript({ language: event.language, code: event.code }, inner), gutter);
  }

  flushPending() {
    if (this.pending.length === 0) return;
    const text = this.pending;
    this.pending = '';
    this.write(text);
  }
}

const createMarkdownStream = ({ cols = 80, write, light = false, diffAdded = '', diffRemoved = '' } = {}) => {
  const stream = new MarkdownStream({ cols, write, light, diffAdded, diffRemoved });
  return {
    push: (delta) => stream.push(delta),
    end: () => stream.end(),
    setCols: (next) => stream.setCols(next),
  };
};

const renderMarkdown = (text, { cols = 80, light = false, diffAdded = '', diffRemoved = '' } = {}) => {
  const chunks = [];
  const stream = createMarkdownStream({ cols, light, diffAdded, diffRemoved, write: (chunk) => chunks.push(chunk) });
  stream.push(String(text ?? ''));
  stream.end();
  return chunks.join('');
};

const createMarkdownParser = ({ light = false } = {}) => {
  const processor = new MarkdownProcessor();
  return {
    push: (text) => withTheme(light, () => processor.push(String(text).toWellFormed())),
    flush: () => withTheme(light, () => processor.flush()),
  };
};

const highlightCode = (source, label, { light = false, base = null, diffAdded = '', diffRemoved = '' } = {}) => {
  const profile = label === null ? null : resolveProfile(label) ?? inferProfile(source);
  if (profile === null) return source;
  return withRenderContext({ light, diffAdded, diffRemoved }, () =>
    profile.diffLines === true ? highlightDiff(source, diffAdded, diffRemoved) : highlight(source, profile, base),
  );
};

export {
  createMarkdownParser,
  createMarkdownStream,
  displayUnitAt,
  gutterWidth,
  nextTabStopColumn,
  shouldWrapAt,
  wrapCutIgnoringAnsi,
  highlightCode,
  inferProfile as inferCodeLanguage,
  renderMarkdown,
  resolveProfile as resolveCodeLanguage,
  wrapProse,
};

const WIDE_DATA = [
  '3cw,2n,3i3,1,e,1,5b,3,4,0,3,0,ei,1,m,1,r,7,h,b,18,0,b,5,4,0,e,0,9,1,i,1,6,1,9,0,6,0,m,0,8,1,2,0,5,0,3,0,8,0,5,',
  '1,t,0,10,0,2,0,5,2,2,0,1q,2,p,0,f,0,nw,1,1g,0,5,0,mj,p,2,2g,d,5x,r,26,3,2d,3,2u,6,16,2,2l,2,2d,a,1b,2,13,9,mkc',
  ',4,1i,wq,s,hw,8mb,6l9,e7,lt,9,n,y,2,i,2,3,46,2n,3k,6,m4a,4,c,6,a,5p1,16,v,2q,36,6pq,3,2,6,2,1,2,82,g,0,u,2,3,0',
  ',f,3,9,az,6bp,2e,a,m,5n2,0,5n,0,5b,0,3,9,2u,2,e,17,5,8,8,1,f,5,4b,w,d,8,2,1x,2,l,d,16,5,4,d,g,4,0,4,1y,2,0,2,5',
  '6,3,1q,e,3,2,n,j,0,r,1,e,0,2f,2c,1d,1x,7,0,4,2,3,3,4,3,c,1,8,8,6c,b,5,0,7w,1a,2,9,2,54,35,c,4,a,4,1k,2,0,5,f,3',
  ',b,5,9,zs,1ekd,3,1ekd',
].join('');

const EMOJI_PRESENTATION_DATA = [
  '6xm,1,5q,3,4,0,3,0,ei,1,m,1,1f,b,18,0,k,0,e,0,9,1,i,1,6,1,9,0,6,0,m,0,8,1,2,0,5,0,3,0,8,0,5,1,t,0,10,0,2,0,5,2',
  ',2,0,1q,2,p,0,f,0,nw,1,1g,0,5,0,2hf3,0,5n,0,5b,0,3,9,24,p,2,0,p,0,l,0,3,4,2,2,m,1,4v,w,d,8,2,1x,2,l,d,16,5,4,d',
  ',g,4,0,4,1y,2,0,2,56,3,1q,e,3,2,n,j,0,r,1,e,0,2f,2c,1d,1x,7,0,4,2,3,3,4,3,c,1,8,8,6c,b,5,0,7w,1a,2,9,2,54,35,c',
  ',4,a,4,1k,2,0,5,f,3,b,5,9',
].join('');

const EMOJI_MODIFIER_DATA = [
  '2qrf,4',
].join('');

const VARIATION_BASE_DATA = [
  'z,0,7,0,6,9,34,0,5,0,68e,0,d,0,61,0,n,0,2j,5,g,1,a8,1,d,0,4n,0,q,a,5,2,5k,0,6g,1,b,0,a,0,1n,3,2,4,a,0,3,0,3,1,',
  '3,0,5,0,3,0,2,1,3,0,4,0,4,1,9,2,6,0,2,0,6,b,c,1,3,0,2,1,2,0,j,0,3,1,j,5,2,0,2,1,4,1,6,0,3,1,5,1,c,1,6,1,3,0,6,',
  '1,2,0,2,1,l,1,6,5,2,3,3,0,5,0,3,0,3,5,2,0,3,0,2,0,2,0,7,0,4,0,7,0,b,1,g,0,3,0,5,0,2,0,5,2,2,0,c,1,1d,2,a,0,f,0',
  ',f,0,ad,1,cw,2,k,1,1g,0,5,0,yj,0,d,0,gq,0,2,0,2fzf,0,a4,1,d,1,3n,0,o,0,l,0,8,0,5y,2,6,0,7,0,5,0,3,8,a,0,1u,0,5',
  ',0,m,0,3,1,2,2,3,1,8,0,5,2,k,0,2,0,2,0,4,4,6,c,d,0,6,0,2,0,2,0,h,0,d,0,a,0,7,0,p,0,2,1,4,3,4,1,5,0,n,0,j,0,12,',
  '0,d,0,3,0,8,0,4,0,c,0,f,0,5,0,5,2,4,3,a,0,2,2,2,0,b,0,5,0,5,1,1i,1,6,n,8,1,3,6,e,0,3,3,3,0,l,0,3,0,9,1,a,0,6,2',
  ',d,2,9,2,3,0,2,0,5,0,7,0,4,0,7,0,m,0,3b,0,6,0,4,0,3,0,4,0,l,0,5,0,7,1,2,0,f,0,2,2,h,5,4,0,7,0,3,0',
].join('');

const SPACE_DATA = [
  '4g,0,4bk,0,1vk,a,11,0,1c,0,335,0',
].join('');

const PUNCTUATION_DATA = [
  '4h,8,2,1,2,3,3,0,2,2,3,0,4,0,o,0,w,0,cr,3,d,d,6,6,2,0,2,g,3a,0,9,0,6,1,2,0,33,0,3w,0,60,5,16,1,3,2,1b,0,2,0,3,',
  '0,3,0,19,1,i,9,c,0,2,2,23,3,2v,0,a,0,b,0,k,1,2,d,6h,3,5,1,1d,e,w,0,16,0,64,1,b,0,3m,1,7,1,2,0,3d,0,3e,1,3j,0,3',
  'n,7,3h,0,8,0,5,0,5n,0,16,0,3f,0,23,0,g,0,b,1,4m,m,3,5,l,0,2,0,2,0,2,3,20,0,1l,7,2,5,2,c,34,5,27,1,2k,0,h1,8,14',
  ',9,2v,0,h9,1,19,1,27,2,20,1,4e,2,2,3,11,a,8m,0,4,1,49,x,v,1,3l,6,2,5,4h,1,b,g,a,b,3h,3,1o,4,1r,1,1t,7,c,0,kq,0',
  ',2,2,c,2,e,2,e,2,e,1,i,n,9,1a,s,4,c,4,i,x,1r,1,2,3,2,1,b,0,2,2,6,5,2,0,2,0,2,0,5,0,c,1,5,4,6,3,2,0,1n,1,5,ih,n',
  ',a,2a,25,n,hh,v,rj,3,3t,6e,5,f,3,2,1,35,0,40,1a,2,19,z,p,2,2g,d,5x,r,f,2,3,4,o,g,0,6,1,6,2,2k,1,4,0,2j,0,45,1,',
  '5,9,x,11,a,0,h,u,c,t,9,0,g,v,b,12,g,8v,535,1r,h3l,1i,1k,1,7i,2,2s,0,b,0,38,5,9,m,a,1,2w,1,4e,3,b,3,1n,3,2f,1,1',
  '5,2,2,0,1e,1,1c,0,2q,c,h,1,3h,3,o,2,2t,1,h,1,2y,0,f,1,3k,0,fni,0,3t,w,a4,h,1t,1,1j,7,19,3,h,9,n,y,2,i,2,3,46,e',
  ',b,6,r,5,r,a,3f,6,2,6,e,1,77,2,1h,8,1m,g,3,2,2,c,4,0,1c,18,bn,0,1d,0,bj,0,ko,0,w,1,4n,0,w,0,7l,8,13,0,21,0,14,',
  '6,1v,6,2i,3,cy,0,w,1,7y,0,z,8,3h,4,19,3,5a,6,32,1,2,3,3j,3,1d,1,28,3,5,0,e,0,2,2,2h,5,30,0,8b,1,2,1,37,4,b,1,2',
  ',0,2x,0,6z,m,2y,2,t,c,25,0,3n,3,70,0,7d,2,4c,0,2l,7,2c,2,2,4,2m,9,60,0,2o,4,17,1,hy,1,23,c,3q,s,e,0,vl,4,29p,1',
  ',bjw,1,3q,0,1u,8,5,1,fc,2,88,3,94,0,f5m,0,3,0,31d,6n,b,2,4,c3,7,m,g,g,2o,37,1p,6t,b,12,3,1n,6,2,n,1,8,t,5,1o,m',
  ',1t,4,0,57,2e,ob,0,q,0,w,0,q,0,w,0,q,0,w,0,q,0,w,0,q,0,1p,e7,1k,3,1f,7,2,d,2,6,1c4,0,c0,0,lc,0,nz,1,nh,0,4,0,3',
  'i,0,ci,1,7j,17,5,2r,d,e,3,e,2,e,2,10,o,4g,1l,s,e,17,5,8,8,1,f,5,4b,rc,4,g,4,c,4,61,7,b,5,0,g,b,5,1j,9,9,7,13,9',
  ',t,3,b,5,1,f,8,14,9j,9,d,3,c,4,a,4,1k,2,0,5,f,3,b,5,9,8,42,2,2j,b,0',
].join('');

const RGI_CODEPOINT_DATA = [
  'z,16,1c,1d,1e,1f,1g,1h,1i,1j,1k,1l,7j1,7o3,7p5,7pm,7pn,7po,7pp,7s4,2qcm,2qcn,2qco,2qcp,2qcq,2qcr,2qcs,2qct,2qc',
  'u,2qcv,2qcw,2qcx,2qcy,2qcz,2qd0,2qd1,2qd2,2qd3,2qd4,2qd5,2qd6,2qd7,2qd8,2qd9,2qda,2qdb,2qmc,2qmj,2qo5,2qpu,2qp',
  'v,2qpw,2qpz,2qq2,2qq3,2qq4,2qr7,2qr8,2qrs,2qs5,2qsm,2qt7,2qtd,2qte,2qtf,2qti,2qtj,2qtk,2qtl,2qtm,2qtn,2qto,2qt',
  'p,2qtq,2qtr,2qts,2que,2quf,2qug,2quh,2quj,2quk,2qul,2qum,2qun,2quo,2qup,2quq,2qur,2qus,2qut,2quu,2quv,2quw,2qv',
  '0,2qv5,2qv6,2qv7,2qv9,2qva,2qvb,2qvj,2qvl,2qwa,2r1w,2r1x,2r22,2r2o,2r2t,2r2u,2r72,2r79,2r7a,2r7m,2r7p,2r7q,2r7',
  'r,2r7v,2r7w,2r7x,2r7y,2r7z,2rab,2ras,2rat,2rau,2rb4,2rbg,2rrg,2rrj,2rrs,2rrt,2rru,2rrv,2rrw,2rrx,2rry,2rrz,2rs',
  '6,2rsg,2rsh,2rsi,2rsj,2rsk,2rsl,2rsm,2rsn,2rso,2rsp,2rss,2rst,2rsu,2ruf,2rw5,2rw6,2rw8,2rw9,2rwb,2rwt,2rwu,2rw',
  'v,2rwx,2rwy,2rwz,2rx0,2rx1,2rx2,2rx3,2rx4,2rx5,2rx6,2rx7,2rx8,2rx9,2rxa,2rxb,2s3n,2s3o,2s3p,2s4w,2s4x,2s4y,2s4',
  'z,2s50,2s51,2s52,2s53,2s54,1e6n,2qrf,2qrg,2qrh,2qri,2qrj,6bx,jo13,6hv,2rjf,2rjd,7k0,7k2,7tt,7j4,jo0y,8ij,2rwa,',
  '2qzp,7r8,7md,7me,7pk,2qm6,2qnn,2qnw,2qoj,2qp0,2qp4,2qqz,2qr1,2qwr,2qws,2qzr,2qzw,2r9c,2r9u,2rvz,2rw0,2rw1,2rw2',
  ',2rw3,2rwc,2rwd,2qw8,2qwb,2qln,6ms,6mt,2qo4,2s1c,2qw5,2s1l,7mv,2qko,jo11,jo1f,jo1j,2r54,2qsw,2s4v,jo1a,jo0z,jo',
  '18,jo1g,2qvf,jo1r',
].join('');

const RGI_EDGE_DATA = [
  '000102030405060708090a0b0c0d0e0f0g0h0i0j0k0l0m0n0o0p0q0r0s0t0u0v0w0x0y0z101112131415161718191a1b1c1d1e1f1g1h1i',
  '1j1k1l1m1n1o1p1q1r1s1t1u1v1w1x1y1z202122232425262728292a2b2c2d2e2f2g2h2i2j2k2l2m2n2o2p2q2r2s2t2u2v2w2x2y2z3031',
  '32333435363738393a3b3c3d3e3f3g3h3i3j3k3l3m3n3o3p3q3r3s3t3u3v3w3x3y3z404142434445464748494a4b4c4d4e4f4g4h4i4j4k',
  '4l4m4n4o4p4q4r4s4t4u4v4w4x4y4z5051525354555657585858585858585858585858595a5b5c5d5858595a5b5c5d595a5b5c5d595a5b',
  '5c5d595a5b5c5d595a5b5c5d580m0n0o0p0q0s0v0w0y10111213141617190k0l0n0o0p0q0r0s0t0v0w0x0y10111213151618190k0m0n0p',
  '0q0r0s0u0v0w0x0y0z10111415161718190o0q0t0u0w0y190k0m0o0q0r111213140s0t0u0w0y110k0l0n0o0p0q0r0s0v0w0x0z10111213',
  '1416180u0w0x1113140m0n0o0v0w0x0y101112130o0w0y0z0o0q0r0s0w0x0z111618190k0l0m0s0u1112131415180k0m0n0o0p0q0r0u0v',
  '0w0x0y0z101112131415161718190k0m0o0p0q0s0v0y0z1114190w0k0o0p0q0r0u0v0w0x11121316180k0o0y1214160k0l0m0n0o0q0r0s',
  '0t0u0v0w0x0y111213151718190k0m0n0p0q0r0t0u0v0w0x0y11131516190k0q0w0x1218190k0m0o0q0s0x140p120u0o130k0w165e5e59',
  '5a5b5c5d595a5b5c5d5e595a5b5c5d5e595a5b5c5d595a5b5c5d5e595a5b5c5d58595a5b5c5d58595a5b5c5d585e5f5e5e5e5e58595a5b',
  '5c5d595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d595a5b',
  '5c5d595a5b5c5d595a5b5c5d595a5b5c5d5e595a5b5c5d5e595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d5e595a5b5c5d5e595a5b5c',
  '5d5e595a5b5c5d5e595a5b5c5d595a5b5c5d5e595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d5e595a5b5c5d595a5b5c5d595a5b5c5d',
  '5e595a5b5c5d5e595a5b5c5d595a5b5c5d595a5b5c5d5e595a5b5c5d5e595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d58',
  '595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d5e5e5e5e5e595a5b5c5d5e595a5b5c5d5e595a5b5c5d5e595a5b5c5d595a',
  '5b5c5d5e595a5b5c5d5e595a5b5c5d595a5b5c5d5e595a5b5c5d5e595a5b5c5d5e595a5b5c5d5e595a5b5c5d595a5b5c5d595a5b5c5d59',
  '5a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d5e595a5b5c5d',
  '595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d5e595a5b5c5d595a5b5c5d5e595a5b5c5d5e595a5b5c5d5e595a5b5c5d5e',
  '595a5b5c5d5e595a5b5c5d5e595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d5e595a5b5c5d5e595a5b5c5d595a5b5c5d5e595a5b5c5d',
  '5e595a5b5c5d5e595a5b5c5d5e595a5b5c5d595a5b5c5d595a5b5c5d5e595a5b5c5d595a5b5c5d5e595a5b5c5d5e595a5b5c5d5e595a5b',
  '5c5d5e595a5b5c5d5e595a5b5c5d5e595a5b5c5d5e595a5b5c5d5e595a5b5c5d5e5e595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d59',
  '5a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d5g5g5g5g5g5g5g5g5g5g5g5g5e5e5e5e',
  '5e5e5e5e5h5i5j5k5l5e5e5e5e5e5j5k5e5e5e5e5e5j5k5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5m5n5o5p5o5q5r5e5s5t5u0j5v5w',
  '5x5y5z60616224252627636465666768696a6b6c6d6e6f5e5e5e5e5e5s5t5u0j5v5w5x5y5z606162242527636465666768696a6b6c6d6e',
  '6f5e5e5e5e5e5j5k5e5e5e5e5e5j5k5e5e5e5e5e5j5k5e5e5e5e5e5j5k5e5e5e5e5e5j5k5e5e5e5e5e5j5k5e5e5e5e5e5j5k5e5e5e5e5e',
  '5j5k5e5e5e5e5e5j5k5e5e5e5e5e5j5k5e5e5e5e5e5e5e5e5e5e5e6g6h6i6j6k5j5k5e5e5e5e5e5j5k5e5e5e5e5e5j5k5e5e5e5e5e5j5k',
  '5e5e5e5e5e5j5k5e5e5e5e5e5j5k5e5e5e5e5e5j5k5e5e5e5e5e5j5k5e5e5e5e5e5j5k5e5e5e5e5e5j5k5l5e5e5e5e5e5j5k5e5e5e5e5e',
  '5j5k5e5e5e5e5e5j5k5e5e5e5e5e5j5k5e5e5e5e5e5j5k5e5e5e5e5e5j5k5e5e5e5e5e5j5k5e5e5e5e5e5j5k5e5e5e5e5e5j5k5e5e5e5e',
  '5e5j5k5e5e5e5e5e5j5k5e5e5e5e5e5j5k5l5e5e5e5e5e5j5k5e5e5e5e5e5s5t5u5v5w5x6l5y5z6061626364656667683r696a6b6c6d6e',
  '6f4h4i6m5e5e5e5e5e5j5k5e5e5e5e5e5j5k5e5e5e5e5e5j5k5e5e5e5e5e5j5k5e5e5e5e5e5j5k5e5e5e5e5e5j5k5e5e5e5e5e5j5k5e5e',
  '5e5e5e5j5k5e5e5e5e5e5j5k5e5e5e5e5e5j5k5j5k5e5e5e5e5e6n5j5k5j5k5j5k5j5k5j5k5j5k5q6o5858585j5k5l5j5k5l5j5k5l5j5k',
  '5l5j5k5l58585j5k5j5k5j5k5j5k5j5k58585j5k5j5k5j5k5j5k5j5k5j5k5j5k5j5k5j5k5j5k5j5k5j5k5j5k5j5k5j5k5j5k5j5k6p6q58',
  '6r6s6t586u585858585e5e5e5e5e5e5e5s5t5u0j5v5w5x5y5z6061626v6364656667683r696a6b6c6d6e6f6w5s5t5u0j5v5w5x5y5z6061',
  '626v6364656667683r696a6b6c6d6e6f6w5s5t5u0j5v5w5x5y5z6061626v6364656667683r696a6b6c6d6e6f6w5s5t5u0j5v5w5x5y5z60',
  '61626v6364656667683r696a6b6c6d6e6f6w5s5t5u0j5v5w5x5y5z6061626v6364656667683r696a6b6c6d6e6f6w585858585e5e5e5e5e',
  '5e5s5t5u0j5v5w5x5y5z6061626v6364656667683r696a6b6c6d6e6f6w5s5t5u0j5v5w5x5y5z6061626v6364656667683r696a6b6c6d6e',
  '6f6w5s5t5u0j5v5w5x5y5z6061626v6364656667683r696a6b6c6d6e6f6w5s5t5u0j5v5w5x5y5z6061626v6364656667683r696a6b6c6d',
  '6e6f6w5s5t5u0j5v5w5x5y5z6061626v6364656667683r696a6b6c6d6e6f6w58585j5k5j5k5j5k5j5k5j5k58585j5k5j5k5j5k5j5k5j5k',
  '58585j5k5j5k5j5k5j5k5j5k58585j5k5j5k5j5k5j5k5j5k58585j5k5j5k5j5k5j5k5j5k58585j5k5j5k5j5k5j5k5j5k58585j5k5j5k5j',
  '5k5j5k5j5k58585j5k5j5k5j5k5j5k5j5k58585j5k5j5k5j5k5j5k5j5k58585j5k5j5k5j5k5j5k5j5k5j5k5j5k5j5k5j5k5j5k5j5k5858',
  '5858585j5k5j5k5j5k5j5k5j5k58585j5k5j5k5j5k5j5k5j5k58585j5k5j5k5j5k5j5k5j5k58585j5k5j5k5j5k5j5k5j5k58585j5k5j5k',
  '5j5k5j5k5j5k58585j5k5j5k5j5k5j5k5j5k58585j5k5j5k5j5k5j5k5j5k58585j5k5j5k5j5k5j5k5j5k58585j5k5j5k5j5k5j5k5j5k58',
  '58585j5k5l5j5k5l5j5k5l5j5k5l5j5k5l58585j5k5j5k5j5k5j5k5j5k58585j5k5j5k5j5k5j5k5j5k58585j5k5j5k5j5k5j5k5j5k5858',
  '5j5k5j5k5j5k5j5k5j5k58585j5k5j5k5j5k5j5k5j5k58585j5k5j5k5j5k5j5k5j5k58585j5k5j5k5j5k5j5k5j5k58585j5k5j5k5j5k5j',
  '5k5j5k58585j5k5j5k5j5k5j5k5j5k58585j5k5j5k5j5k5j5k5j5k58585j5k5j5k5j5k5j5k5j5k5858585j5k5l5j5k5l5j5k5l5j5k5l5j',
  '5k5l58585j5k5j5k5j5k5j5k5j5k5858585e5e5e5e5e5e5s5t5u0j5v5w5x6l5y5z6061626v6364656667683r696a6b6c6d6e6f6m6w5s5t',
  '5u0j5v5w5x6l5y5z6061626v6364656667683r696a6b6c6d6e6f6m6w5s5t5u0j5v5w5x6l5y5z6061626v6364656667683r696a6b6c6d6e',
  '6f6m6w5s5t5u0j5v5w5x6l5y5z6061626v6364656667683r696a6b6c6d6e6f6m6w5s5t5u0j5v5w5x6l5y5z6061626v6364656667683r69',
  '6a6b6c6d6e6f6m6w58585j5k5j5k5j5k5j5k5j5k58585j5k5j5k5j5k5j5k5j5k58585j5k5j5k5j5k5j5k5j5k58585j5k5j5k5j5k5j5k5j',
  '5k58585j5k5j5k5j5k5j5k5j5k58585j5k5j5k5j5k5j5k5j5k58585j5k5j5k5j5k5j5k5j5k58585j5k5j5k5j5k5j5k5j5k58585j5k5j5k',
  '5j5k5j5k5j5k5858585851515151515858585858585858585858585e5e5858585858585858585858585858585858585858585858585858',
  '585858585858585858585858585858585858585858585858585858585858585858586x6y6z585e242425242524255l5l5l585858585e5e',
  '5e5e5e5e585858585e5e5e5e5e5e585858585e5e5e5e5e5e585858585e5e5e5e5e5e585858585e5e5e5e5e5e5e24242524255l5l5l5858',
  '58585e5e5e5e5e5e585858585e5e5e5e5e5e585858585e5e5e5e5e5e585858585e5e5e5e5e5e585858585e5e5e5e5e5e58585858585858',
  '58585858585858585858585858585858585858585858585858585858585858585858585858585858585858585858585858585858585858',
  '58585858585858585858585858585858585858585858585858585858585858585858585858585858585858585858585858585858585858',
  '58585858585858585858585858585858585858585858585858585858585858585858585858585858585858585858585858585858585858',
  '5858585858585858585858585858585858585858585858585858585858585e5e5858585858585858585858585858585858585858585858',
  '58585858585858585858585858585858585858585858585858585858585858585858585858585858585858585858585858585858585858',
  '58585858585858585858585858585858585858585858585858585858585858585858585858585858585858585858585e5e585858585858',
  '585858585858585858585858585858585858584h5l5l5l4i4i585858585e5e5e5e5e5e585858585e5e5e5e5e5e585858585e5e5e5e5e5e',
  '585858585e5e5e5e5e5e585858585e5e5e5e5e5e5858585858585858585858585858585858585858585858585858585858585858585858',
  '58585858585858585858585858585858585858585858585858585858585858585858585858585858585858585858585858585858585858',
  '5a5b5c5d595b5c5d595a5c5d595a5b5d595a5b5c5l5l5e5e5e5e5e5e5e5e5e5e5f706s26715e5e5e5e5858585e26265l5l5l265e26265l',
  '5l5l265e26265l5l5l265e26265l5l5l265e26265l5l5l262627715e5e5858585e2726275l5l5l275e2726275l5l5l275e2726275l5l5l',
  '275e2726275l5l5l275e2726275l5l5l275l5l5e5e5e5e5e5e5e5e5e5e5l5l5e5e5e5e5e5e5e5e5e5e5858585e5e4h4h5l5l5l4h5e4h4h',
  '5l5l5l4h5e4h4h5l5l5l4h5e4h4h5l5l5l4h5e4h4h5l5l5l4h58585l5l5l5l5l5l5l5l5l5l7272725e24242524242526715a5b5c5d5a5b',
  '5c5d5858585a5b5c5d2671595b5c5d595b5c5d585858595b5c5d2671595a5c5d595a5c5d585858595a5c5d2671595a5b5d595a5b5d5858',
  '58595a5b5d2671595a5b5c595a5b5c585858595a5b5c5e2424252627715a5b5c5d5a5b5c5d5a5b5c5d5858585a5b5c5d262771595b5c5d',
  '595b5c5d595b5c5d585858595b5c5d262771595a5c5d595a5c5d595a5c5d585858595a5c5d262771595a5b5d595a5b5d595a5b5d585858',
  '595a5b5d262771595a5b5c595a5b5c595a5b5c585858595a5b5c58585l5l5l5l5l5l5l5l5l5l58585l5l5l5l5l5l5l5l5l5l4i714h5a5b',
  '5c5d595a5b5c5d5858585a5b5c5d714h595b5c5d595a5b5c5d585858595b5c5d714h595a5c5d595a5b5c5d585858595a5c5d714h595a5b',
  '5d595a5b5c5d585858595a5b5d714h595a5b5c595a5b5c5d585858595a5b5c5858585858585858585826595a5b5c5d5e595a5b5c5d5e59',
  '5a5b5c5d5e595a5b5c5d5e595a5b5c5d5e2627595a5b5c5d595a5b5c5d5e595a5b5c5d595a5b5c5d5e595a5b5c5d595a5b5c5d5e595a5b',
  '5c5d595a5b5c5d5e595a5b5c5d595a5b5c5d5e58585858585858585858585858585858585858585e5a5b5c5d5e595b5c5d5e595a5c5d5e',
  '595a5b5d5e595a5b5c2626262626262726272627262726274h4h4h4h4h595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d59',
  '5a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d595a5b5c5d5a5b5c5d595b',
  '5c5d595a5c5d595a5b5d595a5b5c',
].join('');

const RGI_NODE_DATA = [
  'ag0202020202020202020202020a020c0a0a0a0a020y16160e0i0c120c0m080m0m1a0o020s020a160y0e0e0402040602020a0a0c0c0a0c',
  '0c0c020402020202020a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0c0c0a0a0a0c0c0c0c0a0c0a0a0a0c0a0a0c0c0a0a0c0c0a0a0a0a0c0a0a0a',
  '0a020202020c0c0c0c0a0c0c0a0c0c0c0c0a0a0a0a0a0a0a0a0a0a0a0a0c0a0a0a0a0a0c0a0c0c0c0c0c0c0a0a0a0c0c0a0c0c0c0c0a0a',
  '0c0a0c0c0c0c0c0c0c0c02020a0a0a0a0a0a0a0a0a0a0a0a02020202020202020202020201010101010202030303030301010101010101',
  '01010101010101010101010101020101010101010101010101010101010101010101010101010101010101010101010101010101010101',
  '01010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101',
  '01010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101',
  '01010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101',
  '01010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010202',
  '01010101010101010101060303030303040303030303010101010104030303030302030303030302030303030302020202020402020101',
  '01010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101',
  '0101010101010101010101010101010101011m03030303031k030303030301010101010101010101010101010104030303030304030303',
  '03030403030303030403030303030101010101040303030303010101010101010101010101010101040303030303010101010101010101',
  '01040303030303040303030303010101010101010101010403030303030403030303030101010101010101010101010101010101010101',
  '02030303030301010101010101010101010101010101010101010202020404030303030304030303030304030303030304030303030301',
  '01010101040303030303040303030303010101010104030303030304030303030304030303030306030303030301010101010101010101',
  '01010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010403030303',
  '03010101010101010101010101010101010101010101010101010403030303030101010101040303030303040303030303040303030303',
  '04030303030304030303030304030303030301010101010101010101010101010104030303030304030303030301010101010403030303',
  '030603030303030403030303031m0303030303010101010101010101010403030303030101010101040303030303040303030303040303',
  '03030304030303030304030303030304030303030304030303030304030303030304040101010101010101010101010101010101010101',
  '03030303030101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101020404',
  '04040404040101020202060606060602020404040404020204040404040404040404040404040404040402060101010102020202020201',
  '0101010101010103030202010101010101030101010103031k1k1k1k1k0202020201010101010101010303020101010101010301010101',
  '03031k1k1k1k1k020204040404040202040404040402020404040404020204040404040202040404040402020404040404020204040404',
  '04020204040404040202040404040402020404040404040404040404010102020202020404040404020204040404040202040404040402',
  '02040404040402020404040404020204040404040202040404040402020404040404020204040404040202020606060606020204040404',
  '04020204040404040202040404040402020404040404020204040404040202040404040402020404040404020204040404040202040404',
  '04040202040404040402020404040404020202060606060602020404040404020202010101010101010101010101010101020301010101',
  '03030203011o1o1o1o1o020204040404040202040404040402020404040404020204040404040202040404040402020404040404020204',
  '04040404020204040404040202040404040402020202020202020201020202020202020202020202010103030102020202020202020202',
  '02020202020101020202020202020202020101020202020202020202020202020202020202020202020202020202020202020202020201',
  '01020202010201010102020404040202020202020201010101010101010201010101010102030101010103030202020202010101010101',
  '01010201010101010102030101010103030202020202010101010101010102010101010101020301010101030302020202020101010101',
  '01010102010101010101020301010101030302020202020101010101010101020101010101010203010101010303020101010202040402',
  '02020202020201010101010101010201010101010102030101010103030202020202010101010101010102010101010101020301010101',
  '03030202020202010101010101010102010101010101020301010101030302020202020101010101010101020101010101010203010101',
  '01030302020202020101010101010101020101010101010203010101010303020101020202020202020202020101020202020202020202',
  '02010102020202020202020202010102020202020202020202010102020202020202020202010102020202020202020202010102020202',
  '02020202020201010202020202020202020201010202020202020202020201010202020202020202020202020202020202020202020201',
  '01010101020202020202020202020101020202020202020202020101020202020202020202020101020202020202020202020101020202',
  '02020202020202010102020202020202020202010102020202020202020202010102020202020202020202010102020202020202020202',
  '03030102020202020202020202020202020201010202020202020202020201010202020202020202020201010202020202020202020201',
  '01020202020202020202020101020202020202020202020101020202020202020202020101020202020202020202020101020202020202',
  '02020202010102020202020202020202010102020202020202020202010102020202020202020202030301020202020202020202020202',
  '02020201010202020202020202020201010102020202020202020202010101010101010101020101010101010203010101010303010202',
  '02020201010101010101010102010101010101020301010101030301020202020201010101010101010102010101010101020301010101',
  '03030102020202020101010101010101010201010101010102030101010103030102020202020101010101010101010201010101010102',
  '03010101010303010201010202020202020202020201010202020202020202020201010202020202020202020201010202020202020202',
  '02020101020202020202020202020101020202020202020202020101020202020202020202020101020202020202020202020101020202',
  '02020202020202010101010808080808010101010101010101010101020203030103030103030103030103030101010101010101010101',
  '01010101010101010101010101010101010101010101010101010101010101010101010202020104010101030303030202020101010202',
  '02020202020101010202020202020201010102020202020202010101020202020202020101010202020202020206010101030302020201',
  '01010202040202020201010102020402020202010101020204020202020101010202040202020201010102020402020202010101010101',
  '01010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101',
  '01010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101',
  '01010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101',
  '01010101010101010101010101010101010101010101010101010101010101020203030103030103030103030103030101010101010101',
  '01010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101',
  '01010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010102020303010303',
  '01030301030301030301010101010101010101010102020203010101010202020202020201010102020202020202010101020202020202',
  '02010101020202020202020101010202020202020201010101010101010101010101010101010101010101010101010101010101010101',
  '01010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101',
  '01010101010101010101010101010101010101010102020202020202020202020202020201020204020401010104080802020208040808',
  '02020208040808020202080408080202020804080802020208010102020401010106080808020202080608080802020208060808080202',
  '0208060808080202020806080808020202080202020202020202020202020202020202020202020202020101010204080a020202080408',
  '0a0202020804080a0202020804080a0202020804080a02020208010102020202020202020202010101020101010101010a020101010101',
  '010101010101010101010a020101010101010101010101010101010a020101010101010101010101010101010a02010101010101010101',
  '0101010101010a02010101010101010101010101010101040101010a0a02010101010101010101010101010101010101010a0a02010101',
  '010101010101010101010101010101010a0a02010101010101010101010101010101010101010a0a020101010101010101010101010101',
  '01010101010a0a020101010101010101010101010101010101010101010202020202020202020201010202020202020202020201020801',
  '01010101010101010101010101010102080101010101010101010101010101010102080101010101010101010101010101010102080101',
  '01010101010101010101010101010208010101010101010101010101010101010101010101010101010101010101010102010101010102',
  '01010101010201010101010201010101010201010101010101010101010104010101010101010101010401010101010101010101040101',
  '01010101010101010401010101010101010101040101010101010101010101010101010101010101020101010102010101010201010101',
  '020101010102010101010a0a0a0a0a0a0a0a0a0a0a0a0a0a0a080808080801010101010101010101010101010101010101010101010101',
  '01010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101',
  '010101010101010101010101010101',
].join('');

const PROFILES = [
  { label: 'zig', aliases: ['zig'], lineComments: ['//'], quotes: '"', keywords: 'const var fn pub return if else while for struct enum union try catch comptime defer errdefer async await anytype void' },
  { label: 'ts', aliases: ['js', 'jsx', 'javascript', 'ts', 'tsx', 'typescript'], lineComments: ['//'], blockComment: ['/*', '*/'], quotes: '"\'`', keywords: 'const let var function class interface type export import from return if else for while async await new extends implements public private readonly', literals: 'true false null undefined', detection: 'typescript_assertion' },
  { label: 'json', aliases: ['json'], quotes: '"', literals: 'true false null', detection: 'json' },
  { label: 'sh', aliases: ['sh', 'bash', 'zsh', 'shell', 'shellscript'], lineComments: ['#'], quotes: '"\'', operators: '&|;<>*', dollarVars: true, dashFlags: true, commandWords: true, bareNumbers: false, detection: 'shell_shebang' },
  { label: 'python', aliases: ['python', 'py'], lineComments: ['#'], quotes: '"\'', keywords: 'def class return if elif else for while in import from as try except with lambda async await pass raise yield match case', literals: 'True False None', detection: 'python_header' },
  { label: 'yaml', aliases: ['yaml', 'yml'], lineComments: ['#'], quotes: '"\'', literals: 'true false null yes no on off' },
  { label: 'toml', aliases: ['toml'], lineComments: ['#'], quotes: '"\'', literals: 'true false' },
  { label: 'sql', aliases: ['sql'], lineComments: ['--'], blockComment: ['/*', '*/'], quotes: '"\'', keywords: 'select from where join left right inner outer on insert into values update set delete create alter drop table index group by order having limit as and or not distinct union', literals: 'true false null', insensitive: true, detection: 'sql_select' },
  { label: 'dockerfile', aliases: ['dockerfile', 'docker'], lineComments: ['#'], quotes: '"\'', keywords: 'from run cmd entrypoint copy add workdir env arg expose volume user label onbuild stopsignal healthcheck shell maintainer', insensitive: true, detection: 'dockerfile_from' },
  { label: 'rust', aliases: ['rust', 'rs'], lineComments: ['//'], blockComment: ['/*', '*/'], quotes: '"\'', keywords: 'fn let mut pub struct enum impl trait use mod crate return if else match for while loop async await move where self super', literals: 'true false None Some', detection: 'rust_function' },
  { label: 'go', aliases: ['go'], lineComments: ['//'], blockComment: ['/*', '*/'], quotes: '"`', keywords: 'package import func var const type struct interface return if else for range switch case go defer select chan map', literals: 'true false nil', detection: 'go_package' },
  { label: 'c', aliases: ['c', 'h', 'm', 'mm'], lineComments: ['//'], blockComment: ['/*', '*/'], quotes: '"\'', keywords: 'auto break case char const continue default do double else enum extern float for goto if int long return short signed sizeof static struct switch typedef union unsigned void volatile while', literals: 'true false NULL' },
  { label: 'cpp', aliases: ['cpp', 'c++', 'cc', 'cxx', 'hpp'], lineComments: ['//'], blockComment: ['/*', '*/'], quotes: '"\'', keywords: 'auto bool class const constexpr decltype delete enum explicit friend inline namespace new nullptr private protected public template this typename using virtual void', literals: 'true false nullptr NULL' },
  { label: 'csharp', aliases: ['csharp', 'cs'], lineComments: ['//'], blockComment: ['/*', '*/'], quotes: '"\'', keywords: 'class namespace using public private protected internal static void string int var new return if else for foreach while async await interface record get set', literals: 'true false null' },
  { label: 'java', aliases: ['java'], lineComments: ['//'], blockComment: ['/*', '*/'], quotes: '"\'', keywords: 'class interface package import public private protected static final void new return if else for while try catch throws extends implements record var', literals: 'true false null' },
  { label: 'kotlin', aliases: ['kotlin', 'kt', 'kts'], lineComments: ['//'], blockComment: ['/*', '*/'], quotes: '"\'', keywords: 'fun val var class object interface package import public private return if else when for while try catch data sealed suspend', literals: 'true false null' },
  { label: 'php', aliases: ['php'], lineComments: ['//', '#'], blockComment: ['/*', '*/'], quotes: '"\'', keywords: 'function class public private protected namespace use return if else foreach for while try catch new static const echo yield', literals: 'true false null' },
  { label: 'ruby', aliases: ['ruby', 'rb'], lineComments: ['#'], quotes: '"\'', keywords: 'def class module end return if elsif else unless case when do while for in begin rescue require attr_reader', literals: 'true false nil' },
  { label: 'swift', aliases: ['swift'], lineComments: ['//'], blockComment: ['/*', '*/'], quotes: '"\'', keywords: 'func let var class struct enum protocol extension import public private return if else guard for while switch case async await throws try', literals: 'true false nil' },
  { label: 'powershell', aliases: ['powershell', 'ps1', 'pwsh', 'ps'], lineComments: ['#'], blockComment: ['<#', '#>'], quotes: '"\'', keywords: 'function param if else elseif foreach for while switch return throw try catch finally begin process end filter class enum', literals: 'true false null', insensitive: true },
  { label: 'lua', aliases: ['lua'], lineComments: ['--'], blockComment: ['--[[', ']]'], quotes: '"\'', keywords: 'and break do else elseif end false for function goto if in local nil not or repeat return then true until while', literals: 'true false nil' },
  { label: 'html', aliases: ['html', 'htm', 'vue', 'svelte'], blockComment: ['<!--', '-->'], quotes: '"\'', keywords: 'html head body main header footer section article div span a p script style link meta title button input form img ul li' },
  { label: 'xml', aliases: ['xml'], blockComment: ['<!--', '-->'], quotes: '"\'', keywords: 'xml version encoding DOCTYPE CDATA' },
  { label: 'css', aliases: ['css'], blockComment: ['/*', '*/'], quotes: '"\'', keywords: 'color background display position margin padding border font width height flex grid align justify transition transform animation media' },
  { label: 'hcl', aliases: ['hcl', 'terraform', 'tf'], lineComments: ['#', '//'], blockComment: ['/*', '*/'], quotes: '"\'', keywords: 'resource module variable output provider terraform locals data dynamic for_each count', literals: 'true false null' },
  { label: 'make', aliases: ['make', 'makefile', 'mk'], lineComments: ['#'], dollarVars: true },
  { label: 'ini', aliases: ['ini', 'conf', 'cfg', 'editorconfig'], lineComments: ['#', ';'] },
  { label: 'dotenv', aliases: ['dotenv', 'env'], lineComments: ['#'] },
  { label: 'graphql', aliases: ['graphql', 'gql'], lineComments: ['#'], quotes: '"', keywords: 'query mutation subscription fragment on type input interface enum union scalar schema extend implements directive', literals: 'true false null' },
  { label: 'dart', aliases: ['dart'], lineComments: ['//'], blockComment: ['/*', '*/'], quotes: '"\'', keywords: 'const final var class extends with implements mixin enum if else for while return async await new static import export void', literals: 'true false null' },
  { label: 'scala', aliases: ['scala', 'sc'], lineComments: ['//'], blockComment: ['/*', '*/'], quotes: '"', keywords: 'val var def class object trait extends with package import if else for while yield match case return new type given override', literals: 'true false null' },
  { label: 'elixir', aliases: ['elixir', 'ex', 'exs'], lineComments: ['#'], quotes: '"', keywords: 'def defmodule defp defmacro defguard do end fn if else unless case cond when with for try rescue after alias import require use', literals: 'true false nil' },
  { label: 'haskell', aliases: ['haskell', 'hs'], lineComments: ['--'], blockComment: ['{-', '-}'], quotes: '"', keywords: 'module where import data type newtype class instance deriving if then else case of do let in infix infixl infixr', literals: 'True False' },
  { label: 'perl', aliases: ['perl', 'pl', 'pm'], lineComments: ['#'], quotes: '"\'`', dollarVars: true, keywords: 'my our sub use package if else elsif unless while for foreach return local state say print die warn eval do require', literals: 'undef' },
  { label: 'r', aliases: ['r'], lineComments: ['#'], quotes: '"\'', keywords: 'function if else for while repeat break next return in library require', literals: 'TRUE FALSE NULL NA' },
  { label: 'groovy', aliases: ['groovy', 'gradle'], lineComments: ['//'], blockComment: ['/*', '*/'], quotes: '"\'', keywords: 'def class interface enum if else for while return new try catch finally throw package import extends implements static final void', literals: 'true false null' },
  { label: 'nginx', aliases: ['nginx'], lineComments: ['#'], keywords: 'server location listen root proxy_pass set return rewrite if error_page access_log include upstream worker_processes events http' },
  { label: 'markdown', aliases: ['md', 'markdown', 'mdx'], blockComment: ['<!--', '-->'], quotes: '`', bareNumbers: false },
  { label: 'text', aliases: ['text', 'txt', 'plain', 'plaintext'], bareNumbers: false },
  { label: 'diff', aliases: ['diff', 'patch'], diffLines: true, detection: 'diff_patch' }
];
