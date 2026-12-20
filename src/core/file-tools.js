import { object } from './common.js';
import { compileGlob, extractStaticBase, firstGlobChar, hiddenDirComponent } from './glob.js';
import { decodeArgs, failure, unescapeCarried } from './tool-args.js';

export const WORKSPACE = '/workspace';

const UNAVAILABLE = (tool) => `${tool} is not available on this host`;
const PATH_DESCRIPTION = 'Relative to the workspace, or absolute.';
const MAX_READ_LINES = 400;
const MAX_LINE_BYTES = 2000;
const MAX_MODEL_OUTPUT = 256 * 1024;
const LARGE_RESULT_BYTES = 16 * 1024;
const ENVELOPE_RESERVE = 192;
const MAX_LINE_COUNT = 2000;
const PREPARATION_LIMIT = 4 * 1024 * 1024;
const GREP_COLLECTION_CAP = 2000;
const GREP_CONTEXT_CAP = 5;
const GREP_HEAD_LIMIT = 250;
const GLOB_HEAD_LIMIT = 100;
const CANDIDATE_CAP = 100000;

const encoder = new TextEncoder();
const byteLength = (text) => encoder.encode(text).length;

export const normalizePath = (path) => {
  const out = [];
  for (const part of String(path).split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return `/${out.join('/')}`;
};

const DRIVE = /^[A-Za-z]:[\\/]/;

const toolRoot = (root) => DRIVE.test(root) ? normalizePath(root.replaceAll('\\', '/')) : root;

export const absolutePath = (path, root = WORKSPACE) => {
  const text = String(path ?? '').trim();
  const base = toolRoot(root);
  if (base !== root && DRIVE.test(text)) return normalizePath(text.replaceAll('\\', '/'));
  return normalizePath(text.startsWith('/') ? text : `${base}/${text}`);
};

export const shownPath = (absolute, root = WORKSPACE) => {
  const base = toolRoot(root);
  const path = base !== root && DRIVE.test(absolute) ? normalizePath(absolute.replaceAll('\\', '/')) : absolute;
  if (path === base) return '.';
  return path.startsWith(`${base}/`) ? path.slice(base.length + 1) : absolute;
};

export const pathsFor = (root = WORKSPACE) => ({ absolutePath: (path) => absolutePath(path, root), shownPath: (absolute) => shownPath(absolute, root) });

const timestamp = (ms) => new Date(Math.max(0, Number(ms) || 0)).toISOString().replace(/\.\d{3}Z$/, 'Z');

export const countLines = (text) => {
  if (text === '') return 0;
  let total = 0;
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) total += 1;
  return text.endsWith('\n') ? total : total + 1;
};

export const factsText = ({ size, lines, complete = true, mtimeMs }) => `${size} ${size === 1 ? 'byte' : 'bytes'}, ${complete ? '' : 'at least '}${lines} ${lines === 1 ? 'line' : 'lines'}, modified ${timestamp(mtimeMs)}`;

const hashText = (text) => {
  let hash = 2166136261;
  for (let at = 0; at < text.length; at++) hash = Math.imul(hash ^ text.charCodeAt(at), 16777619) >>> 0;
  return `${text.length}:${hash}`;
};

const errorKind = (error) => {
  const message = String(error?.message ?? error);
  if (/^ENOENT|no such file/i.test(message)) return 'FileNotFound';
  if (/^EISDIR|^ENOTREG/.test(message)) return 'IsDir';
  if (/^EACCES|^EPERM/.test(message)) return 'AccessDenied';
  if (/^E2BIG/.test(message)) return 'FileTooBig';
  return 'Unexpected';
};

const executionFailure = (tool, message, details, suggestion) => JSON.stringify({ error: { type: 'tool_execution_failed', tool_name: tool, message, details, suggestion } });

const readFailure = (error, absolute) => {
  const kind = errorKind(error);
  if (kind === 'AccessDenied') return executionFailure('read_file', 'Operating system denied filesystem access', { path: absolute, error: 'AccessDenied' }, 'Check the path and its permissions, then retry.');
  if (kind === 'IsDir') return executionFailure('read_file', 'read_file requires a regular file', { field: 'path', path: absolute, error: 'NotRegularFile' }, 'Use glob_files to inspect directory contents, then choose a regular file.');
  return executionFailure('read_file', 'read_file failed', { field: 'path', path: absolute, error: kind }, 'Run glob_files to discover matching paths, or check the path relative to the workspace.');
};

const isSensitiveEnv = (absolute) => /^\.env(\..*)?$/i.test(absolute.slice(absolute.lastIndexOf('/') + 1));

const redactEnvLine = (line) => {
  const body = line.replace(/^[ \t\r]+|[ \t\r]+$/g, '');
  if (body === '' || body[0] === '#') return line;
  const carriage = line.endsWith('\r') ? '\r' : '';
  const at = line.indexOf('=');
  if (at === -1) return `<redacted>${carriage}`;
  if (line.slice(at + 1).replace(/^[ \t\r]+|[ \t\r]+$/g, '') === '') return line;
  return `${line.slice(0, at + 1)}<redacted>${carriage}`;
};

const redactEnv = (text) => text.split('\n').map(redactEnvLine).join('\n');

const pathQueues = new WeakMap();

const serialFor = (host) => {
  if (!pathQueues.has(host)) pathQueues.set(host, new Map());
  const queues = pathQueues.get(host);
  return (key, work) => {
    const next = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(work);
    queues.set(key, next);
    next.catch(() => {}).finally(() => {
      if (queues.get(key) === next) queues.delete(key);
    });
    return next;
  };
};

const makeOp = (host) => async (payload) => {
  if (typeof host.fsOp !== 'function') throw new Error(UNAVAILABLE('file access'));
  return host.fsOp(payload);
};

const selectLines = (text, view) => {
  const records = [];
  const budget = { width: 1, bytes: 0 };
  let displayTruncated = false;
  let stopped = false;
  let linesCut = false;
  let total = 0;
  const lines = text === '' ? [] : text.split('\n');
  if (lines.length > 0 && text.endsWith('\n')) lines.pop();
  for (let index = 0; index < lines.length; index++) {
    const number = index + 1;
    total = number;
    if (stopped || number < view.startLine) continue;
    if (records.length >= view.lineCount) {
      displayTruncated = true;
      stopped = true;
      continue;
    }
    let shown = lines[index];
    let columnStart = 0;
    if (records.length === 0 && view.tail === null && view.columnOffset > 0) {
      const bytes = encoder.encode(shown);
      columnStart = Math.min(view.columnOffset, bytes.length);
      shown = new TextDecoder().decode(bytes.subarray(columnStart));
    }
    const width = String(number).length;
    if (width > budget.width) {
      budget.bytes += records.length * (width - budget.width);
      budget.width = width;
    }
    let display = shown;
    let cut = false;
    if (shown.length * 3 > MAX_LINE_BYTES || byteLength(shown) > MAX_LINE_BYTES) {
      const bytes = encoder.encode(shown);
      if (bytes.length > MAX_LINE_BYTES) {
        let end = MAX_LINE_BYTES;
        while (end > 0 && end < bytes.length && (bytes[end] & 0xc0) === 0x80) end -= 1;
        display = `${new TextDecoder().decode(bytes.subarray(0, end))}... (line truncated; pass start_line=${number}, column_offset=${columnStart + end} to continue it)`;
        cut = true;
      }
    }
    const rendered = budget.bytes + budget.width + 1 + byteLength(display) + 1;
    if (rendered > view.maxChars) {
      displayTruncated = true;
      stopped = true;
      continue;
    }
    if (cut) {
      displayTruncated = true;
      linesCut = true;
    }
    records.push({ number, text: display });
    budget.bytes = rendered;
  }
  return { records, total, displayTruncated, stopped, linesCut };
};

const writeRecords = (records) => {
  const width = String(records[records.length - 1].number).length;
  return records.map((record) => `${record.number}${' '.repeat(width - String(record.number).length)}\t${record.text}\n`).join('');
};

const sentinel = ({ shown, total, last, startLine, linesCut, snapshotFull }) => {
  if (!snapshotFull) return `... [showing ${shown} of at least ${total} lines; file snapshot was capped before EOF.]\n`;
  if (last === null) return `... [showing 0 of ${total} lines; line ${startLine} does not fit max_chars; raise max_chars or pass start_line=${startLine} with a column_offset.]\n`;
  let text = `... [showing ${shown} of ${total} lines; `;
  text += last < total ? `${total - last} more after line ${last}; pass start_line=${last + 1} to continue` : `the read ends at the last line, ${last}`;
  if (linesCut) text += '; each cut line names the column_offset that continues it';
  return `${text}.]\n`;
};

const READ_FIELDS = ['path', 'start_line', 'line_count', 'line_offset', 'column_offset', 'n_lines', 'max_chars', 'force', 'raw'];

const decodeRead = (input) => {
  const args = decodeArgs('read_file', input, READ_FIELDS);
  const path = args.requiredString('path');
  const view = { startLine: 1, tail: null, columnOffset: 0, lineCount: MAX_READ_LINES, explicitCount: false, maxChars: MAX_MODEL_OUTPUT, force: false };
  const start = args.optionalPositive('start_line');
  if (start !== null) view.startLine = start;
  if (args.raw('line_offset') !== undefined) {
    const offset = args.raw('line_offset');
    if (!Number.isInteger(offset) || offset === 0) failure('read_file field "line_offset" must be a non-zero integer; negative values read from the end of the file');
    if (start !== null) failure('read_file accepts start_line or line_offset, not both');
    if (offset > 0) view.startLine = offset;
    else view.tail = -offset;
  }
  for (const key of ['line_count', 'n_lines']) {
    const count = args.optionalPositive(key);
    if (count !== null) {
      view.lineCount = Math.min(count, MAX_LINE_COUNT);
      view.explicitCount = true;
    }
  }
  if (args.raw('column_offset') !== undefined) {
    const column = args.raw('column_offset');
    if (!Number.isInteger(column) || column < 0) failure('read_file field "column_offset" must be a non-negative integer');
    view.columnOffset = column;
  }
  const maxChars = args.optionalPositive('max_chars');
  if (maxChars !== null) view.maxChars = Math.min(maxChars, MAX_MODEL_OUTPUT);
  if (args.raw('force') !== undefined) {
    if (typeof args.raw('force') !== 'boolean') failure('read_file field "force" must be a boolean');
    view.force = args.raw('force');
  }
  view.raw = args.optionalBool('raw') === true;
  view.ranged = start !== null || args.raw('line_offset') !== undefined || view.explicitCount;
  if (view.raw && (args.has('column_offset') || maxChars !== null)) failure('read_file raw takes start_line, line_offset and line_count, not column_offset or max_chars');
  const trimmed = path.trim();
  if (trimmed === '') failure('read_file field "path" must not be empty');
  return { path: trimmed, view };
};

const tailStartLine = (text, tail) => {
  const total = countLines(text);
  return total > tail ? total - tail + 1 : 1;
};

const rangeKey = (view) => JSON.stringify([view.startLine, view.tail, view.columnOffset, view.explicitCount ? view.lineCount : null, view.maxChars]);

const readTool = (host, op, tracker) => ({
  name: 'read_file',
  description: 'Read a text file as numbered lines, or view an image file (PNG, JPEG, GIF, WebP). For part of a large file, pass start_line (or line_offset, negative to read from the end) and line_count (or n_lines). raw: true returns the exact text with no line numbers, for code to process.',
  inputSchema: object({
    path: { type: 'string', description: PATH_DESCRIPTION },
    start_line: { type: 'integer', description: '1-based first line.' },
    line_count: { type: 'integer', description: 'Number of lines to read.' },
    line_offset: { type: 'integer', description: '1-based first line. A negative value reads from the end, so -100 reads the last 100 lines. Cannot be combined with start_line.' },
    column_offset: { type: 'integer', description: 'Zero-based byte offset into the text of the first line of a forward read (the line number shown before it is not counted). A line longer than the read allows ends with "(line truncated; pass start_line=N, column_offset=M to continue it)", giving the values for the next read.' },
    n_lines: { type: 'integer', description: 'Number of lines to read. Same as line_count.' },
    max_chars: { type: 'integer', description: 'Maximum characters in the returned text, including line numbers. Capped at the default limit.' },
    force: { type: 'boolean', description: 'Read the file again even when it is unchanged since your last read of the same range. Defaults to false.' },
    raw: { type: 'boolean', description: 'Return the exact text of the file (or of the lines chosen by start_line, line_offset and line_count) with no line numbers, header or wrapper, for a run_code body to process; never answered with the unchanged note. Defaults to false.' },
  }, ['path']),
  idempotent: true,
  execute: async (input, context) => {
    const { absolutePath, shownPath } = pathsFor(host.workspace);
    const { path, view } = decodeRead(input);
    const absolute = absolutePath(path);
    let file;
    try {
      file = await op({ op: 'read', path });
    } catch (error) {
      if (error?.message === UNAVAILABLE('file access')) throw error;
      failure(readFailure(error, absolute));
    }
    const rel = shownPath(absolute);
    if (view.raw) {
      if (file.binary) failure(`read_file raw: ${rel} is binary or not UTF-8; read its bytes with fs_read`);
      if (file.capped) failure(`read_file raw: ${rel} is ${file.size} bytes, more than read_file reads (10 MiB); read it in parts without raw, or with Bash`);
      const text = isSensitiveEnv(absolute) ? redactEnv(file.text) : file.text;
      if (!view.ranged) return text;
      const lines = text.split('\n');
      const first = view.tail !== null ? Math.max(0, lines.length - (text.endsWith('\n') ? 1 : 0) - view.tail) : view.startLine - 1;
      return lines.slice(first, view.explicitCount ? first + view.lineCount : undefined).join('\n');
    }
    if (file.binary) return `<path>${rel}</path>\n<content>binary or non-utf8 file omitted (${file.size} bytes)</content>`;
    const snapshotFull = !file.capped;
    const hash = hashText(file.text);
    const step = context?.step ?? 0;
    if (!view.force && snapshotFull) {
      const previous = tracker.get(`${context?.sessionId}|${absolute}`);
      if (previous && previous.mtimeMs === file.mtimeMs && previous.size === file.size && previous.hash === hash && previous.served === rangeKey(view)) {
        return `<path>${rel}</path>\n<content>unchanged since your last read at step ${previous.step} (now step ${step}); pass \`force: true\` to read again</content>`;
      }
    }
    const redacted = isSensitiveEnv(absolute);
    const shownText = redacted ? redactEnv(file.text) : file.text;
    const selected = { ...view };
    if (selected.tail !== null) selected.startLine = tailStartLine(shownText, selected.tail);
    let scan;
    if (!selected.explicitCount) {
      const paged = selected.maxChars;
      selected.lineCount = Number.MAX_SAFE_INTEGER;
      selected.maxChars = Math.min(paged, Math.max(0, LARGE_RESULT_BYTES - (byteLength(rel) + ENVELOPE_RESERVE)));
      scan = selectLines(shownText, selected);
      if (scan.stopped) {
        selected.maxChars = paged;
        selected.lineCount = MAX_READ_LINES;
        scan = selectLines(shownText, selected);
      }
    } else scan = selectLines(shownText, selected);
    const covers = !scan.displayTruncated && selected.startLine === 1 && selected.columnOffset === 0 && scan.records.length === scan.total;
    let out = `<path>${rel}</path>\n<content>\n[file: ${factsText({ size: file.size, lines: scan.total, complete: snapshotFull, mtimeMs: file.mtimeMs })}]\n`;
    if (scan.records.length > 0) out += writeRecords(scan.records);
    else if (scan.total > 0 && selected.startLine > scan.total) out += `... [start_line ${selected.startLine} is beyond end of file; total lines ${scan.total}]\n`;
    if ((!covers || !snapshotFull) && (scan.records.length > 0 || scan.displayTruncated)) {
      out += sentinel({ shown: scan.records.length, total: scan.total, last: scan.records.length > 0 ? scan.records[scan.records.length - 1].number : null, startLine: selected.startLine, linesCut: scan.linesCut, snapshotFull });
    }
    out = `${out}</content>`;
    tracker.set(`${context?.sessionId}|${absolute}`, { mtimeMs: file.mtimeMs, size: file.size, hash, served: byteLength(out) <= LARGE_RESULT_BYTES ? rangeKey(view) : null, step });
    return out;
  },
});

const WRITE_FIELDS = ['path', 'content', 'mode'];

const writeTool = (host, op, serial) => ({
  name: 'write_file',
  description: 'Create a file, or overwrite one, with the complete content given. mode=append adds content to the end of the file instead.',
  inputSchema: object({
    path: { type: 'string', description: PATH_DESCRIPTION },
    content: { type: 'string', description: 'The complete content of the file, or with mode=append the text to add.' },
    mode: { type: 'string', enum: ['overwrite', 'append'], description: 'overwrite, the default, replaces the file. append adds content to the end exactly as given, with no newline added.' },
  }, ['path', 'content']),
  idempotent: false,
  execute: async (input) => {
    const { absolutePath, shownPath } = pathsFor(host.workspace);
    const args = decodeArgs('write_file', input, WRITE_FIELDS);
    const path = args.requiredString('path');
    const content = args.requiredString('content');
    const mode = args.optionalEnum('mode', ['overwrite', 'append']) ?? 'overwrite';
    if (byteLength(content) > PREPARATION_LIMIT) failure('write_file failed: content exceeds the 4 MiB preparation limit');
    let result;
    try {
      result = await serial(absolutePath(path), () => op({ op: 'write', path, content, append: mode === 'append' }));
    } catch (error) {
      if (error?.message === UNAVAILABLE('file access')) throw error;
      failure(`write_file failed: ${String(error?.message ?? error)}`);
    }
    const shown = shownPath(result.path);
    if (result.unchanged) return `No changes to ${shown}; it already contains the requested content`;
    const text = `wrote ${shown} (${result.bytes} bytes)`;
    const shrunk = mode === 'overwrite' && !result.created && result.bytes < result.previousBytes && result.bytes < result.previousBytes - result.bytes;
    return shrunk ? `${text}\nshrink_warning: the new content is ${result.bytes} bytes, less than half of the ${result.previousBytes} bytes it replaced; read the file to confirm nothing was dropped` : text;
  },
});

const EDIT_FIELDS = ['path', 'old_string', 'new_string', 'replace_all'];

const occurrences = (text, needle) => {
  let count = 0;
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) count += 1;
  return count;
};

export const applyEdit = (text, { oldString, newString, replaceAll = false }) => {
  if (oldString === newString) failure('edit_file failed: old_string and new_string are identical');
  let needle = oldString;
  let replacement = newString;
  let found = occurrences(text, needle);
  if (found === 0) {
    const unescaped = unescapeCarried(oldString);
    if (unescaped !== oldString && occurrences(text, unescaped) > 0) {
      needle = unescaped;
      replacement = unescapeCarried(newString);
      found = occurrences(text, needle);
    }
  }
  const crlfOnly = text.includes('\r\n') && !/(^|[^\r])\n/.test(text);
  const crlf = (value) => value.replace(/\r?\n/g, '\r\n');
  if (found === 0 && crlfOnly && needle.includes('\n') && occurrences(text, crlf(needle)) > 0) {
    needle = crlf(needle);
    found = occurrences(text, needle);
  }
  if (crlfOnly) replacement = crlf(replacement);
  if (found === 0) failure('edit_file failed: old_string not found in file. Re-read the file to see its current contents; if the change is already applied, do not retry this edit.');
  if (found > 1 && !replaceAll) failure(`edit_file failed: old_string is not unique (found ${found} occurrences), provide more context`);
  return replaceAll ? text.split(needle).join(replacement) : text.replace(needle, () => replacement);
};

const EDIT_ALIASES = { old: 'old_string', new: 'new_string', replaceAll: 'replace_all' };

const editAliases = (input) => (input !== null && typeof input === 'object' && !Array.isArray(input) ? Object.fromEntries(Object.entries(input).map(([key, value]) => [EDIT_ALIASES[key] ?? key, value])) : input);

const editTool = (host, op, serial) => ({
  name: 'edit_file',
  description: 'Replace old_string with new_string in an existing file. old_string must match the file exactly, including whitespace, and appear exactly once unless replace_all is true, which replaces every occurrence.',
  inputSchema: object({
    path: { type: 'string', description: PATH_DESCRIPTION },
    old_string: { type: 'string', description: 'The exact text to replace.' },
    new_string: { type: 'string', description: 'The replacement text.' },
    replace_all: { type: 'boolean', description: 'Set true only when every occurrence of old_string should be replaced. Defaults to false.' },
  }, ['path', 'old_string', 'new_string']),
  aliases: EDIT_ALIASES,
  idempotent: false,
  execute: async (input) => {
    const { absolutePath, shownPath } = pathsFor(host.workspace);
    const args = decodeArgs('edit_file', editAliases(input), EDIT_FIELDS);
    const path = args.requiredString('path');
    const oldString = args.requiredString('old_string');
    const newString = args.requiredString('new_string');
    const replaceAll = args.optionalBool('replace_all') ?? false;
    if (oldString === newString) failure('edit_file failed: old_string and new_string are identical');
    if (byteLength(oldString) > PREPARATION_LIMIT) failure('edit_file failed: old_string exceeds the 4 MiB preparation limit');
    if (byteLength(newString) > PREPARATION_LIMIT) failure('edit_file failed: new_string exceeds the 4 MiB preparation limit');
    return serial(absolutePath(path), async () => {
      let file;
      try {
        file = await op({ op: 'read', path, maxBytes: 16 * 1024 * 1024 });
      } catch (error) {
        if (error?.message === UNAVAILABLE('file access')) throw error;
        const kind = errorKind(error);
        if (kind === 'FileTooBig') failure('file mutation preparation failed: the file is larger than the 16 MiB limit for edit_file and write_file; make the change with a shell command instead');
        if (kind === 'IsDir') failure('file mutation preparation failed: target is not a regular file');
        failure('file mutation preparation failed: approved filesystem identity changed');
      }
      if (file.binary) failure('file mutation preparation failed: target is not a regular file');
      const next = applyEdit(file.text, { oldString, newString, replaceAll });
      const bytes = byteLength(next);
      if (bytes > 16 * 1024 * 1024) failure('edit_file failed: the edit would make the file larger than the 16 MiB limit for edit_file; make the change with a shell command instead');
      const result = await op({ op: 'write', path, content: next });
      return `edited ${shownPath(result.path)} (${result.bytes} bytes)`;
    });
  },
});

const GLOB_FIELDS = ['pattern', 'path', 'mode', 'kind', 'head_limit', 'offset', 'include_ignored'];

const joinRelative = (root, child) => (root === '.' || root === '' ? child : `${root}/${child}`);

const completenessNotes = (walked) => (walked?.capReached ? `... candidate list may be incomplete; candidate cap ${CANDIDATE_CAP} reached before all files were discovered\n` : '');

const bytewise = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const ancestorDirs = (files) => {
  const dirs = new Set();
  for (const file of files) {
    let at = file.indexOf('/');
    while (at !== -1) {
      dirs.add(file.slice(0, at));
      at = file.indexOf('/', at + 1);
    }
  }
  return [...dirs];
};

const globFacts = async (op, absolute, isDirectory) => {
  if (isDirectory) {
    const info = await op({ op: 'stat', path: absolute });
    return `directory, modified ${timestamp(info.mtimeMs)}`;
  }
  const file = await op({ op: 'read', path: absolute });
  return factsText({ size: file.size, lines: countLines(file.text), complete: !file.capped, mtimeMs: file.mtimeMs });
};

const globTool = (host, op) => ({
  name: 'glob_files',
  description: 'Find files whose paths match a glob pattern. mode=count returns only the number of matches.',
  inputSchema: object({
    pattern: { type: 'string', description: 'Such as **/*.py or docs/*.md.' },
    path: { type: 'string', description: 'Directory to search. Defaults to the workspace.' },
    mode: { type: 'string', enum: ['matches', 'count'] },
    kind: { type: 'string', enum: ['file', 'dir', 'any'], description: 'file matches files only, dir directories only, any both. By default files, plus the directories a one-level pattern such as * matches.' },
    head_limit: { type: 'integer', description: 'Maximum paths to return after offset. Defaults to 100. Pass 0 to remove the limit.' },
    offset: { type: 'integer', description: 'Matching paths to skip, for paging. Defaults to 0.' },
    include_ignored: { type: 'boolean', description: 'Also match files excluded by .gitignore, hidden folders, and the default skipped folders such as node_modules and build. Defaults to false.' },
  }, ['pattern']),
  idempotent: true,
  execute: async (input) => {
    const { absolutePath, shownPath } = pathsFor(host.workspace);
    const args = decodeArgs('glob_files', input, GLOB_FIELDS);
    const pattern = args.requiredString('pattern');
    const requestedPath = args.optionalString('path');
    const mode = args.optionalEnum('mode', ['matches', 'count']) ?? 'matches';
    const kind = args.optionalEnum('kind', ['file', 'dir', 'any']);
    const headLimit = args.optionalCount('head_limit', GLOB_HEAD_LIMIT);
    const offset = args.optionalCount('offset', 0);
    const includeIgnored = args.optionalBool('include_ignored') ?? false;
    const requested = absolutePath(requestedPath === null || requestedPath === '' ? '.' : requestedPath);
    const info = await op({ op: 'stat', path: requested });
    if (!info.exists) failure(`Unable to resolve glob search root: ${requestedPath ?? '.'} (FileNotFound)`);
    const exact = firstGlobChar(pattern) === -1;
    const empty = () => (mode === 'count' ? `[glob] count 0 matches for ${pattern}\n` : `[glob] no matches for ${pattern}\n`);
    const matches = [];
    let total = 0;
    let walked = null;
    const compileOrFail = (text) => {
      try {
        return compileGlob(text);
      } catch (error) {
        return failure(error.message);
      }
    };
    if (info.directory) {
      const base = extractStaticBase(pattern);
      let root = requested;
      if (base.base !== '' && base.base !== '.') {
        root = absolutePath(base.base.startsWith('/') ? base.base : `${requested}/${base.base}`);
        const rootInfo = await op({ op: 'stat', path: root });
        if (!rootInfo.exists || !rootInfo.directory) return empty();
      }
      const compiled = compileOrFail(base.pattern);
      const rootRel = shownPath(root);
      walked = await op({ op: 'walk', path: root, includeIgnored, includeHidden: hiddenDirComponent(rootRel) || hiddenDirComponent(pattern) });
      const oneLevel = firstGlobChar(base.pattern) !== -1 && !base.pattern.includes('**') && !base.pattern.includes('/');
      let dirs = [];
      if (kind === 'dir' || kind === 'any') dirs = ancestorDirs(walked.files);
      else if (kind === null && oneLevel) dirs = ancestorDirs(walked.files).filter((dir) => !dir.includes('/'));
      const files = kind === 'dir' ? [] : walked.files;
      const merged = [...files.map((path) => ({ path, dir: false })), ...dirs.map((path) => ({ path, dir: true }))].sort((a, b) => bytewise(a.path, b.path));
      for (const entry of merged) {
        if (!compiled.matches(entry.path)) continue;
        const position = total;
        total += 1;
        if (mode === 'count' || position < offset) continue;
        if (headLimit !== 0 && matches.length >= headLimit) continue;
        matches.push(`${joinRelative(rootRel, entry.path)}${entry.dir ? '/' : ''}`);
      }
      if (mode !== 'count' && exact && total === 0) {
        const candidate = absolutePath(pattern.startsWith('/') ? pattern : `${requested}/${pattern}`);
        const found = await op({ op: 'stat', path: candidate });
        if (found.exists) {
          const facts = await globFacts(op, candidate, found.directory);
          let out = `[glob] 1 matches for ${pattern}\n - ${shownPath(candidate)}${found.directory ? '/' : ''}\n   ${facts}\n`;
          out += found.directory ? `... this path is a directory; pass kind="dir" to match directories, or pattern ${pattern}/* to list inside it\n` : '... this file exists but the default listing leaves it out as ignored or hidden; pass include_ignored=true to list such files\n';
          return out + completenessNotes(walked);
        }
      }
    } else {
      const compiled = compileOrFail(pattern);
      const rel = shownPath(requested);
      if (kind !== 'dir' && compiled.matches(rel.slice(rel.lastIndexOf('/') + 1))) {
        total = 1;
        if (mode === 'matches' && offset === 0) matches.push(rel);
      }
    }
    if (mode === 'count') return `[glob] count ${total} matches for ${pattern}\n${completenessNotes(walked)}`;
    if (matches.length === 0) return `[glob] no matches for ${pattern}\n${completenessNotes(walked)}`;
    let out = `[glob] ${matches.length} matches for ${pattern}\n${matches.map((match) => ` - ${match}\n`).join('')}`;
    if (exact && total === 1 && matches.length === 1) {
      const isDir = matches[0].endsWith('/');
      out += `   ${await globFacts(op, absolutePath(isDir ? matches[0].slice(0, -1) : matches[0]), isDir)}\n`;
    }
    if (headLimit !== 0 && total > offset + matches.length) out += `... more matches after this page; pass offset=${offset + matches.length} to continue\n`;
    return out + completenessNotes(walked);
  },
});

const GREP_FIELDS = ['pattern', 'path', 'literal', 'word', 'regex', 'glob', 'include', 'type', 'output_mode', '-i', 'case_insensitive', '-n', '-A', '-B', '-C', 'head_limit', 'offset', 'multiline', 'include_ignored', 'mode', 'context_lines'];

const FILE_TYPES = { c: ['.c', '.h'], cpp: ['.cpp', '.cc', '.cxx', '.hpp', '.hh', '.h'], go: ['.go'], java: ['.java'], js: ['.js', '.jsx', '.mjs', '.cjs'], json: ['.json'], md: ['.md', '.markdown'], py: ['.py'], rust: ['.rs'], ts: ['.ts', '.tsx', '.mts', '.cts'], zig: ['.zig'] };

const escapeRegex = (text) => text.replace(/[^A-Za-z0-9]/g, (char) => (char.charCodeAt(0) < 128 ? `\\${char}` : char));

const REGEX_META = /[.^$*+?()[\]{}|\\]/;

const compileRegex = (source, flags) => {
  try {
    return new RegExp(source, flags);
  } catch {
    return null;
  }
};

const windowLine = (line, index) => {
  if (byteLength(line) <= MAX_LINE_BYTES) return { text: line, windowed: false };
  const half = Math.floor(MAX_LINE_BYTES / 2);
  const from = Math.max(0, index - half);
  const to = Math.min(line.length, from + MAX_LINE_BYTES);
  return { text: `${from > 0 ? '...' : ''}${line.slice(from, to)}${to < line.length ? '...' : ''}`, windowed: true };
};

const grepTool = (host, op) => ({
  name: 'grep_files',
  description: 'Search file contents for literal text, or with regex=true for a regular expression (ripgrep-like syntax without inline flags such as (?i), \\p classes, or lookaround). A literal miss whose pattern has regex characters is retried as a regular expression, and the result says so.',
  inputSchema: object({
    pattern: { type: 'string', description: 'Literal text to find. With regex=true, a regular expression.' },
    path: { type: 'string', description: 'File or directory to search. Defaults to the workspace.' },
    literal: { type: 'boolean', description: 'Match the pattern as exact text. Defaults to true unless regex or multiline is set.' },
    word: { type: 'boolean', description: 'Match whole words only. Defaults to false.' },
    regex: { type: 'boolean', description: 'Treat the pattern as a regular expression. Defaults to false.' },
    glob: { type: 'string', description: 'Only search files matching this glob, such as *.py. Same as include.' },
    include: { type: 'string', description: 'Only search files matching this glob, such as *.py.' },
    type: { type: 'string', enum: Object.keys(FILE_TYPES), description: 'Only search files of this type.' },
    output_mode: { type: 'string', enum: ['content', 'files_with_matches', 'count_matches'], description: 'content lists matching lines (default), files_with_matches lists paths, count_matches gives per-file counts.' },
    '-i': { type: 'boolean', description: 'Case-insensitive search.' },
    case_insensitive: { type: 'boolean', description: 'Case-insensitive search. Same as -i.' },
    '-n': { type: 'boolean', description: 'Prefix content lines with line numbers. Defaults to true.' },
    '-A': { type: 'integer', description: 'Lines to show after each match, content mode only. Capped at 5.' },
    '-B': { type: 'integer', description: 'Lines to show before each match, content mode only. Capped at 5.' },
    '-C': { type: 'integer', description: 'Lines to show before and after each match, content mode only. Overrides -A and -B. Capped at 5.' },
    head_limit: { type: 'integer', description: 'Maximum results after offset. Defaults to 250. Pass 0 for unlimited.' },
    offset: { type: 'integer', description: 'Results to skip, for paging. Defaults to 0.' },
    multiline: { type: 'boolean', description: 'Let the pattern span lines. Implies regex unless literal is set.' },
    include_ignored: { type: 'boolean', description: 'Also search files excluded by .gitignore, hidden folders, and the default skipped folders such as node_modules and build. Defaults to false.' },
    mode: { type: 'string', enum: ['matches', 'files_with_matches', 'count'], description: 'Same as output_mode.' },
    context_lines: { type: 'integer', description: 'Lines to show before and after each match. Same as -C.' },
  }, ['pattern']),
  idempotent: true,
  execute: async (input) => {
    const { absolutePath, shownPath } = pathsFor(host.workspace);
    const args = decodeArgs('grep_files', input, GREP_FIELDS);
    const pattern = args.requiredString('pattern');
    const requestedPath = args.optionalString('path');
    const literal = args.optionalBool('literal');
    const word = args.optionalBool('word') ?? false;
    const regex = args.optionalBool('regex');
    const include = args.optionalString('glob') ?? args.optionalString('include');
    const type = args.optionalEnum('type', Object.keys(FILE_TYPES));
    const outputMode = args.optionalEnum('output_mode', ['content', 'files_with_matches', 'count_matches'], ['content', 'files_with_matches', 'count_matches', 'count', 'matches']);
    const legacyMode = args.optionalEnum('mode', ['matches', 'files_with_matches', 'count']);
    const insensitive = (args.optionalBool('-i') ?? false) || (args.optionalBool('case_insensitive') ?? false);
    const numbers = args.optionalBool('-n') ?? true;
    const after = args.optionalCount('-A', 0);
    const before = args.optionalCount('-B', 0);
    const around = args.has('-C') ? args.optionalCount('-C', 0) : null;
    const contextLines = args.has('context_lines') ? args.optionalCount('context_lines', 0) : null;
    const headLimit = args.optionalCount('head_limit', GREP_HEAD_LIMIT);
    const offset = args.optionalCount('offset', 0);
    const multiline = args.optionalBool('multiline') ?? false;
    const includeIgnored = args.optionalBool('include_ignored') ?? false;
    if (literal === true && regex === true) failure('grep_files takes "literal" or "regex", not both: literal finds the exact text, regex treats the pattern as a regular expression');
    const modeName = outputMode ?? { matches: 'content', files_with_matches: 'files_with_matches', count: 'count_matches' }[legacyMode] ?? 'content';
    const mode = { content: 'content', matches: 'content', files_with_matches: 'files', count_matches: 'count', count: 'count' }[modeName];
    const symmetric = around ?? contextLines;
    const beforeLines = Math.min(GREP_CONTEXT_CAP, symmetric ?? before);
    const afterLines = Math.min(GREP_CONTEXT_CAP, symmetric ?? after);
    const requested = absolutePath(requestedPath === null || requestedPath === '' ? '.' : requestedPath);
    const info = await op({ op: 'stat', path: requested });
    if (!info.exists) failure(`Unable to resolve grep search root: ${requestedPath ?? '.'} (FileNotFound)`);
    const wantsRegex = regex ?? (literal === false ? true : literal === true ? false : multiline);
    const flags = `${insensitive ? 'i' : ''}${multiline ? 's' : ''}`;
    const build = (asRegex) => {
      const body = asRegex ? pattern : escapeRegex(pattern);
      return compileRegex(word ? `\\b(?:${body})\\b` : body, flags);
    };
    const notes = [];
    let matcher = build(wantsRegex);
    if (matcher === null && wantsRegex) {
      matcher = build(false);
      notes.push('... the pattern is not a valid regular expression; searched as literal text\n');
    }
    if (matcher === null) failure('grep_files field "pattern" is too long or too complex to search');
    let walked = null;
    let files;
    if (info.directory) {
      walked = await op({ op: 'walk', path: requested, includeIgnored, includeHidden: hiddenDirComponent(`${shownPath(requested)}/x`) });
      files = walked.files.map((file) => joinRelative(requested, file));
    } else files = [requested];
    const includeGlob = include === null ? null : compileGlob(include);
    files = files.filter((file) => {
      const rel = shownPath(file);
      if (includeGlob && !includeGlob.matches(rel)) return false;
      return type === null || FILE_TYPES[type].some((suffix) => file.endsWith(suffix));
    });
    const collect = async (active) => {
      const found = [];
      let capped = false;
      for (const file of files) {
        let data;
        try {
          data = await op({ op: 'read', path: file });
        } catch {
          continue;
        }
        if (data.binary) continue;
        const text = data.text;
        const redact = isSensitiveEnv(file);
        const lines = text.split('\n');
        if (lines.length > 0 && text.endsWith('\n')) lines.pop();
        const hits = [];
        if (multiline) {
          const all = new RegExp(active.source, `${active.flags}g`);
          const starts = [0];
          for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) starts.push(at + 1);
          for (let result = all.exec(text); result !== null; result = all.exec(text)) {
            if (result[0] === '') all.lastIndex += 1;
            let low = 0;
            let high = starts.length - 1;
            while (low < high) {
              const mid = Math.ceil((low + high) / 2);
              if (starts[mid] <= result.index) low = mid;
              else high = mid - 1;
            }
            hits.push({ line: low, column: result.index - starts[low] });
          }
        } else {
          lines.forEach((line, index) => {
            const result = active.exec(line);
            if (result) hits.push({ line: index, column: result.index });
          });
        }
        if (hits.length === 0) continue;
        found.push({ file, lines: redact ? lines.map(redactEnvLine) : lines, hits, small: byteLength(text) <= 200 * 1024 });
        if (found.reduce((sum, entry) => sum + entry.hits.length, 0) >= GREP_COLLECTION_CAP) {
          capped = true;
          break;
        }
      }
      return { found, capped };
    };
    let { found, capped } = await collect(matcher);
    if (found.length === 0 && literal === null && regex === null && !word && REGEX_META.test(pattern)) {
      const retry = build(true);
      if (retry !== null) {
        const second = await collect(retry);
        if (second.found.length > 0) {
          found = second.found;
          capped = second.capped;
          notes.push('... no literal match for the pattern; matched as a regular expression\n');
        }
      }
    }
    if (capped) notes.push(`... match collection cap reached at ${GREP_COLLECTION_CAP} matches before all candidate files were scanned\n`);
    if (walked?.capReached) notes.push(`... candidate list may be incomplete; candidate cap ${CANDIDATE_CAP} reached before all files were discovered\n`);
    const noteText = notes.join('');
    if (mode === 'count') {
      const occurrences = found.reduce((sum, entry) => sum + entry.hits.length, 0);
      const page = found.slice(offset, headLimit === 0 ? undefined : offset + headLimit);
      let out = `[grep] Found ${occurrences} total occurrences across ${found.length} files for ${pattern}\n${page.map((entry) => `${shownPath(entry.file)}:${entry.hits.length}\n`).join('')}`;
      if (headLimit !== 0 && offset + page.length < found.length) out += `[grep] more files remain; use offset=${offset + page.length} to see more\n`;
      return out + noteText;
    }
    if (mode === 'files') {
      const start = Math.min(offset, found.length);
      const end = headLimit === 0 ? found.length : Math.min(found.length, start + headLimit);
      let out;
      if (found.length === 0) out = `[grep] no files with matches for ${pattern}\n`;
      else if (end - start === 0) out = `[grep] no files with matches for ${pattern} at offset ${offset} (${found.length} total files)\n`;
      else {
        out = start === 0 && end === found.length ? `[grep] ${end - start} files with matches for ${pattern}\n` : `[grep] ${end - start} files with matches for ${pattern} (showing ${start + 1}-${end} of ${found.length})\n`;
        out += found.slice(start, end).map((entry) => ` - ${shownPath(entry.file)}\n`).join('');
      }
      if (end < found.length) out += `... more files available; use offset ${end} to continue\n`;
      return out + noteText;
    }
    const matches = found.flatMap((entry) => entry.hits.map((hit) => ({ entry, ...hit })));
    const start = Math.min(offset, matches.length);
    const end = headLimit === 0 ? matches.length : Math.min(matches.length, start + headLimit);
    let out;
    let windowed = false;
    if (matches.length === 0) out = `[grep] no matches for ${pattern}\n`;
    else if (end - start === 0) out = `[grep] no matches for ${pattern} at offset ${offset} (${matches.length} total matches)\n`;
    else {
      out = start === 0 && end === matches.length ? `[grep] ${end - start} matches for ${pattern}\n` : `[grep] ${end - start} matches for ${pattern} (showing ${start + 1}-${end} of ${matches.length})\n`;
      for (const match of matches.slice(start, end)) {
        const display = shownPath(match.entry.file);
        const contextOk = match.entry.small && (beforeLines > 0 || afterLines > 0);
        const contextLine = (index) => {
          const shown = windowLine(match.entry.lines[index], 0);
          windowed = windowed || shown.windowed;
          return `   ${display}${numbers ? `:${index + 1}` : ''}- ${shown.text}\n`;
        };
        if (contextOk) for (let index = Math.max(0, match.line - beforeLines); index < match.line; index++) out += contextLine(index);
        const shown = windowLine(match.entry.lines[match.line], match.column);
        windowed = windowed || shown.windowed;
        out += ` - ${display}${numbers ? `:${match.line + 1}` : ''}: ${shown.text}\n`;
        if (contextOk) for (let index = match.line + 1; index <= Math.min(match.entry.lines.length - 1, match.line + afterLines); index++) out += contextLine(index);
      }
    }
    if (end < matches.length) out += `... more matches available; use offset ${end} to continue\n`;
    if (windowed) out += '... long lines are shown as a window around the match\n';
    return out + noteText;
  },
});

export const createFileTools = (host) => {
  const op = makeOp(host);
  const tracker = new Map();
  const serial = serialFor(host);
  return [readTool(host, op, tracker), globTool(host, op), grepTool(host, op), editTool(host, op, serial), writeTool(host, op, serial)];
};
