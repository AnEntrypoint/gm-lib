import {
  clipToWidth,
  displayUnitAt,
  ellipsize,
  prefixByWidth,
  prefixByWidthIgnoringAnsi,
  suffixByWidth,
  updateEdgeStart,
  visibleWidth,
  visibleWidthIgnoringAnsi,
} from './input.js';
import { argCompletionAnchor, categoryLabel, helpRows } from './commands.js';

export const RESET = '\x1b[0m';

export const THEME_DARK = Object.freeze({
  name: 'gm-dark',
  light: false,
  divider: '\x1b[38;5;240m',
  hint: '\x1b[38;5;255m',
  statusline: '\x1b[38;5;245m',
  tag: '\x1b[1;38;5;255m',
  subtitle: '\x1b[1;38;5;255m',
  systemNoticeLabel: '\x1b[1;38;5;252m',
  systemNoticeText: '\x1b[38;5;250m',
  dim: '\x1b[38;5;245m',
  warning: '\x1b[38;5;252m',
  green: '\x1b[38;5;252m',
  red: '\x1b[38;5;252m',
  approvalButtonActive: '\x1b[48;5;255m\x1b[38;5;235m\x1b[1m',
  approvalButtonInactive: '\x1b[48;5;239m\x1b[38;5;255m',
  selectedCompletion: '\x1b[1;38;5;255m',
  permissionAuto: '\x1b[38;5;252m',
  userCardMarker: '\x1b[38;5;255m',
  toolStdout: '\x1b[38;5;245m',
  toolStderr: '\x1b[38;5;252m',
  link: '\x1b[38;5;75m',
});

export const THEME_LIGHT = Object.freeze({
  name: 'gm-light',
  light: true,
  divider: '\x1b[38;5;250m',
  hint: '\x1b[38;5;235m',
  statusline: '\x1b[38;5;241m',
  tag: '\x1b[1;38;5;235m',
  subtitle: '\x1b[1;38;5;235m',
  systemNoticeLabel: '\x1b[1;38;5;238m',
  systemNoticeText: '\x1b[38;5;241m',
  dim: '\x1b[38;5;247m',
  warning: '\x1b[38;5;238m',
  green: '\x1b[38;5;238m',
  red: '\x1b[38;5;238m',
  approvalButtonActive: '\x1b[48;5;236m\x1b[38;5;255m\x1b[1m',
  approvalButtonInactive: '\x1b[48;5;251m\x1b[38;5;237m',
  selectedCompletion: '\x1b[1;38;5;235m',
  permissionAuto: '\x1b[38;5;238m',
  userCardMarker: '\x1b[38;5;235m',
  toolStdout: '\x1b[38;5;245m',
  toolStderr: '\x1b[38;5;252m',
  link: '\x1b[38;5;25m',
});

export const themeFor = (light) => (light ? THEME_LIGHT : THEME_DARK);

const SEPARATOR = ' · ';
const SEPARATOR_WIDTH = 3;
const MAX_SESSION_TITLE_CELLS = 32;
const STATUS_CAPACITY = 512;
const FAST_MARKER = '⚡︎';
const PLAN_MODE_BADGE = 'plan';
const CTRL_C_HINT = 'press ctrl+c again to exit';
const CTRL_D_HINT = 'press ctrl+d again to exit';
const ESC_INTERRUPT_VARIANTS = Object.freeze(['esc again to interrupt', 'esc esc interrupt', 'esc esc']);
const ESC_INTERRUPT_FALLBACK = 'esc esc to interrupt';
const ESC_CLEAR_HINT = 'esc again to clear';
const CLAUDE_FAMILIES = Object.freeze([['opus-', 'opus '], ['sonnet-', 'sonnet '], ['haiku-', 'haiku ']]);
const PERMISSION_ALIASES = Object.freeze({ 'full-access': 'yolo' });

const encoder = new TextEncoder();
const byteLength = (text) => encoder.encode(text).length;
const repeat = (text, count) => text.repeat(Math.max(count, 0));
const absoluteColumn = (column) => `\x1b[${column}G`;
const padTo = (row, target) => repeat(' ', target - visibleWidthIgnoringAnsi(row));

export function compactModelLabel(model) {
  const bare = model.slice(model.lastIndexOf('/') + 1);
  if (!bare.startsWith('claude-')) return bare;
  const name = bare.slice('claude-'.length);
  const family = CLAUDE_FAMILIES.find(([prefix]) => name.startsWith(prefix));
  return family ? `${family[1]}${name.slice(family[0].length)}` : name;
}

export function permissionStatusLabel(mode, theme) {
  const resolved = PERMISSION_ALIASES[mode] ?? mode;
  if (resolved === 'auto') return `${theme.permissionAuto}auto${theme.statusline}`;
  if (resolved === 'yolo') return `${theme.permissionAuto}full access${theme.statusline}`;
  return resolved === 'dontAsk' ? 'dontAsk' : 'ask';
}

const isDefaultEffort = (effort) => !effort || effort === 'auto' || effort === 'default';

function appendSegment(state, segment) {
  if (segment.length === 0) return;
  const separator = state.text.length > 0 ? SEPARATOR : '';
  if (byteLength(state.text) + byteLength(separator) + byteLength(segment) > state.capacity) return;
  state.text += separator + segment;
}

function clippedSuffix(text, maxWidth) {
  if (visibleWidth(text) <= maxWidth) return text;
  if (maxWidth <= 1) return maxWidth === 1 ? '…' : '';
  return `…${suffixByWidth(text, maxWidth - 1)}`;
}

function clippedPrefix(text, maxWidth) {
  if (visibleWidth(text) <= maxWidth) return text;
  if (maxWidth <= 1) return maxWidth === 1 ? '…' : '';
  return `${prefixByWidth(text, maxWidth - 1)}…`;
}

function identityWithBranch(label, branch, budget) {
  const branchBudget = Math.min(visibleWidth(branch), Math.min(budget - 4, Math.max(4, Math.floor(budget / 2))));
  const pathBudget = budget - 3 - branchBudget;
  return `${clippedSuffix(label, pathBudget)} (${clippedPrefix(branch, branchBudget)})`;
}

function identityForBudget(label, branch, budget) {
  if (branch && budget >= 7) return identityWithBranch(label, branch, budget);
  return clippedSuffix(label, budget);
}

export function composeWorkspaceIdentity({ workspaceLabel, gitBranch }, maxWidth, capacity = STATUS_CAPACITY) {
  if (!workspaceLabel || maxWidth === 0) return null;
  for (let budget = Math.min(maxWidth, capacity); budget > 0; budget -= 1) {
    const identity = identityForBudget(workspaceLabel, gitBranch, budget);
    if (byteLength(identity) <= capacity) return identity;
  }
  return null;
}

function appendWorkspaceIdentity(state, limit, statusline) {
  if (!statusline.workspaceLabel) return;
  const used = visibleWidthIgnoringAnsi(state.text);
  const separatorWidth = state.text.length > 0 ? SEPARATOR_WIDTH : 0;
  if (used + separatorWidth >= limit) return;
  const separatorBytes = state.text.length > 0 ? byteLength(SEPARATOR) : 0;
  const usedBytes = byteLength(state.text);
  if (usedBytes + separatorBytes >= state.capacity) return;
  const identity = composeWorkspaceIdentity(statusline, limit - used - separatorWidth, Math.min(STATUS_CAPACITY, state.capacity - usedBytes - separatorBytes));
  if (identity) appendSegment(state, identity);
}

function contextSegment({ contextUsed = 0, contextTotal = null }) {
  if (!(contextUsed > 0)) return '';
  const usedK = Math.floor(contextUsed / 1000);
  if (contextTotal === null || contextTotal === undefined) return `${usedK}k`;
  const percent = contextTotal > 0 ? Math.floor((contextUsed * 100) / contextTotal) : 0;
  return `${usedK}k/${Math.floor(contextTotal / 1000)}k ${percent}%`;
}

function fastSegment({ statusline, fast, truecolor, theme }) {
  if (statusline.ultrafastIndicatorActive) {
    const yellow = truecolor ? '\x1b[38;2;255;204;0m' : '\x1b[38;5;220m';
    return `${yellow}${FAST_MARKER}${theme.statusline}`;
  }
  return fast ? FAST_MARKER : '';
}

function appendSessionSegments(state, limit, options) {
  const { model, effort, modelSupportsEffort, statusline } = options;
  appendSegment(state, compactModelLabel(model));
  if (modelSupportsEffort && !isDefaultEffort(effort)) appendSegment(state, effort);
  appendSegment(state, fastSegment(options));
  if (statusline.sessionTitle) appendSegment(state, prefixByWidth(statusline.sessionTitle, MAX_SESSION_TITLE_CELLS));
  appendSegment(state, contextSegment(statusline));
  appendWorkspaceIdentity(state, limit, statusline);
}

const withoutUndefined = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));

const hintDefaults = (options) => ({
  awaitingPermission: false,
  hasApiKey: true,
  model: '',
  permissionMode: 'ask',
  fast: false,
  effort: 'auto',
  modelSupportsEffort: false,
  statusline: {},
  capacity: STATUS_CAPACITY,
  truecolor: true,
  light: false,
  ...withoutUndefined(options),
  theme: themeFor(options.light),
});

function permissionFits(limit, permissionLabel, modelLabel) {
  if (limit === 0) return false;
  return visibleWidthIgnoringAnsi(permissionLabel) + SEPARATOR_WIDTH + visibleWidth(modelLabel) <= limit;
}

export function buildHintLine(options) {
  const resolved = hintDefaults(options);
  const { width, capacity, awaitingPermission, hasApiKey, statusline, theme } = resolved;
  const state = { text: '', capacity };
  if (!awaitingPermission && !hasApiKey) appendSegment(state, 'run /login');
  const limit = Math.min(width, capacity);
  const permissionLabel = permissionStatusLabel(resolved.permissionMode, theme);
  if (permissionFits(limit, permissionLabel, compactModelLabel(resolved.model))) appendSegment(state, permissionLabel);
  if (options.budget) appendSegment(state, `requests left ${options.budget.remaining ?? "?"}`);
  if (statusline.planModeActive) appendSegment(state, PLAN_MODE_BADGE);
  appendSegment(state, statusline.orchestrationBluf ?? '');
  appendSessionSegments(state, limit, resolved);
  return width === 0 ? '' : prefixByWidthIgnoringAnsi(state.text, width);
}

export function buildSessionStatusLine(options) {
  const resolved = hintDefaults({ ...options, fast: false });
  const { width, capacity } = resolved;
  const state = { text: '', capacity };
  appendSessionSegments(state, Math.min(width, capacity), resolved);
  return width === 0 ? '' : prefixByWidthIgnoringAnsi(state.text, width);
}

export function dangerStatusText({ approvalActive, questionHint, escClearArmed, escInterruptArmed, ctrlCPending, dangerStatus = '', dangerStatusCompact = '' }, width) {
  if (approvalActive || questionHint || escClearArmed || escInterruptArmed || ctrlCPending) return '';
  if (dangerStatus && visibleWidth(dangerStatus) <= width) return dangerStatus;
  if (dangerStatusCompact && visibleWidth(dangerStatusCompact) <= width) return dangerStatusCompact;
  return '';
}

function leftHintText(options, width) {
  if (options.questionHint) return options.questionHint;
  if (options.ctrlCPending) return CTRL_C_HINT;
  if (options.ctrlDPending) return CTRL_D_HINT;
  return buildHintLine({ ...options, width });
}

function indicatedStatus({ waitingNote = '', upgradeStatus = '', mcpStatus = '', workingNote = '', agentLabel = '' }) {
  const status = waitingNote || upgradeStatus || mcpStatus || workingNote;
  if (!agentLabel) return status;
  return status ? `${status} · ${agentLabel}` : agentLabel;
}

function escInterruptHint(left, width) {
  const leftWidth = visibleWidthIgnoringAnsi(left);
  return ESC_INTERRUPT_VARIANTS.find((variant) => width > leftWidth + visibleWidth(variant)) ?? '';
}

function rightHintText(options, danger, escHint) {
  if (options.escInterruptArmed) return escHint;
  if (options.escClearArmed) return ESC_CLEAR_HINT;
  if (options.questionHint) return '';
  return danger || indicatedStatus(options);
}

export function composeHintRow(options) {
  const { width } = options;
  const theme = themeFor(options.light);
  let left = leftHintText(options, width);
  let escHint = '';
  if (options.escInterruptArmed) {
    escHint = escInterruptHint(left, width);
    if (!escHint) left = ESC_INTERRUPT_FALLBACK;
  }
  const danger = dangerStatusText(options, width);
  const right = rightHintText(options, danger, escHint);
  const rightWidth = visibleWidth(right);
  const dangerVisible = danger.length > 0;
  const leftWidth = !dangerVisible && rightWidth > 0 && width > rightWidth ? width - rightWidth - 1 : width;
  let row = `${options.questionHint ? theme.dim : theme.statusline}${clipToWidth(left, leftWidth)}${RESET}`;
  const hintWidth = Math.min(visibleWidthIgnoringAnsi(left), leftWidth);
  const fits = dangerVisible ? width >= rightWidth : width > hintWidth + rightWidth;
  if (rightWidth > 0 && fits) row += `${absoluteColumn(width - rightWidth + 1)}${dangerVisible ? theme.red : theme.dim}${right}${RESET}`;
  return row;
}

const isSurrogate = (codePoint) => codePoint >= 0xd800 && codePoint <= 0xdfff;

function isNonPrinting(codePoint) {
  return (
    codePoint < 0x20 ||
    codePoint === 0x7f ||
    (codePoint >= 0x80 && codePoint <= 0x9f) ||
    (codePoint >= 0x200b && codePoint <= 0x200f) ||
    (codePoint >= 0x2028 && codePoint <= 0x202e) ||
    (codePoint >= 0x2060 && codePoint <= 0x206f) ||
    codePoint === 0xfeff ||
    isSurrogate(codePoint)
  );
}

function escapeCodePoint(codePoint) {
  if (codePoint < 0x80) return `\\x${codePoint.toString(16).padStart(2, '0')}`;
  return `\\u{${codePoint.toString(16).padStart(4, '0')}}`;
}

export function terminalSafe(text) {
  let out = '';
  for (const char of text) {
    const codePoint = char.codePointAt(0);
    out += isNonPrinting(codePoint) ? escapeCodePoint(codePoint) : char;
  }
  return out;
}

const isTerminalSafe = (text) => terminalSafe(text) === text;

function escapedUnitWidth(raw) {
  let width = 0;
  let safe = '';
  for (const char of raw) {
    const codePoint = char.codePointAt(0);
    if (!isNonPrinting(codePoint)) {
      safe += char;
      continue;
    }
    width += visibleWidth(safe) + escapeCodePoint(codePoint).length;
    safe = '';
  }
  return width + visibleWidth(safe);
}

function steeringUnitWidth(message, offset, unit) {
  if (message[offset] === '\t') return 1;
  const raw = message.slice(offset, offset + unit.len);
  return isTerminalSafe(raw) ? unit.width : escapedUnitWidth(raw);
}

export const MAX_MESSAGE_LAYOUT_ROWS = 3;
export const MAX_STEERING_MESSAGE_ROWS = 2;
export const STEERING_COMPOSER_GAP_ROWS = 1;

const isLineBreak = (char) => char === '\n' || char === '\r';
const isBlank = (char) => char === ' ' || char === '\t';

function scanLayoutRow(message, start, contentWidth) {
  let offset = start;
  let cells = 0;
  let ellipsisEnd = start;
  let lastSpace = null;
  while (offset < message.length && !isLineBreak(message[offset])) {
    const unit = displayUnitAt(message, offset);
    const width = steeringUnitWidth(message, offset, unit);
    if (width > contentWidth - cells) break;
    if (isBlank(message[offset])) lastSpace = offset;
    cells += width;
    offset += unit.len;
    if (cells < contentWidth) ellipsisEnd = offset;
  }
  return { offset, ellipsisEnd, lastSpace };
}

function skipBreak(message, offset) {
  if (message[offset] !== '\r') return offset + 1;
  return message[offset + 1] === '\n' ? offset + 2 : offset + 1;
}

function advanceRow(message, start, scan) {
  let end = scan.offset;
  let offset = scan.offset;
  const soft = offset < message.length && isBlank(message[offset]);
  while (soft && offset < message.length && isBlank(message[offset])) offset += 1;
  const hard = offset < message.length && isLineBreak(message[offset]);
  if (hard) offset = skipBreak(message, offset);
  else if (!soft && offset < message.length && scan.lastSpace !== null && scan.lastSpace > start) {
    end = scan.lastSpace;
    offset = scan.lastSpace + 1;
  }
  return { end, offset, hard };
}

export function steeringMessageLayout(message, width, waitsForBoundary, rowLimit) {
  const contentWidth = waitsForBoundary ? Math.max(width - 2, 0) : width;
  const layout = { rows: [], rowCount: 0, contentWidth, truncated: false };
  const limit = Math.min(rowLimit, MAX_MESSAGE_LAYOUT_ROWS);
  let offset = 0;
  while (layout.rows.length < limit) {
    const start = offset;
    const scan = scanLayoutRow(message, start, contentWidth);
    const next = advanceRow(message, start, scan);
    layout.rows.push(message.slice(start, next.end));
    offset = next.offset;
    if (offset === message.length) break;
    if (layout.rows.length === limit || (!next.hard && next.end === start)) {
      layout.rows[layout.rows.length - 1] = message.slice(start, Math.min(next.end, scan.ellipsisEnd));
      layout.truncated = true;
      break;
    }
  }
  layout.rowCount = layout.rows.length;
  return layout;
}

function steeringRowText(layout, index) {
  const raw = layout.rows[index].replace(/\t/g, ' ');
  const ellipsis = layout.truncated && index + 1 === layout.rowCount && layout.contentWidth > 0;
  const clipped = clipToWidth(terminalSafe(raw), layout.contentWidth - (ellipsis ? 1 : 0));
  return ellipsis ? `${clipped}…` : clipped;
}

export function composeSteeringMessageRows(message, width, rowLimit, waitsForBoundary, light = false) {
  const theme = themeFor(light);
  const layout = steeringMessageLayout(message, width, waitsForBoundary, rowLimit);
  const style = waitsForBoundary ? theme.dim : theme.hint;
  const rail = waitsForBoundary ? clipToWidth('┋ ', width) : '';
  return layout.rows.map((_, index) => `${style}${rail}${steeringRowText(layout, index)}${RESET}`);
}

export function steeringBannerRows(messages, waitsForBoundary, width) {
  if (messages.length === 0 || !waitsForBoundary) return 0;
  const rows = messages.reduce((sum, message) => sum + steeringMessageLayout(message, width, waitsForBoundary, MAX_STEERING_MESSAGE_ROWS).rowCount, 0);
  return rows + STEERING_COMPOSER_GAP_ROWS;
}

function visibleSteering(messages, rowBudget, width, waitsForBoundary) {
  let start = messages.length;
  let remaining = rowBudget;
  let oldestLimit = 0;
  while (start > 0 && remaining > 0) {
    start -= 1;
    const rows = steeringMessageLayout(messages[start], width, waitsForBoundary, MAX_STEERING_MESSAGE_ROWS).rowCount;
    oldestLimit = Math.min(rows, remaining);
    if (rows >= remaining) break;
    remaining -= rows;
  }
  return { start, oldestLimit };
}

export function composeSteeringRows({ messages, waitsForBoundary, width, bannerRows = steeringBannerRows(messages, waitsForBoundary, width), light = false }) {
  if (messages.length === 0 || bannerRows === 0) return [];
  const gap = bannerRows > 1 ? 1 : 0;
  const budget = Math.max(bannerRows - gap, 0);
  const { start, oldestLimit } = visibleSteering(messages, budget, width, waitsForBoundary);
  const rows = [];
  for (let index = start; index < messages.length && rows.length < budget; index += 1) {
    const limit = index === start ? oldestLimit : MAX_STEERING_MESSAGE_ROWS;
    rows.push(...composeSteeringMessageRows(messages[index], width, limit, waitsForBoundary, light).slice(0, budget - rows.length));
  }
  while (rows.length < bannerRows) rows.push('');
  return rows;
}

export function composeDividerRow(cols, light = false) {
  return `${themeFor(light).divider}${repeat('─', cols)}${RESET}`;
}

export function composeInputRows(input, cols, light = false) {
  const theme = themeFor(light);
  return input.rows.map((content, index) => {
    const hidden = index === 0 && input.hiddenAbove > 0;
    const rail = `${theme.hint}${clipToWidth(hidden ? '┃↑' : '┃', cols)}${RESET}`;
    return `${rail}${!hidden && cols > 1 ? ' ' : ''}${content}`;
  });
}

const pickVariant = (variants, width) => variants.find((variant) => visibleWidth(variant) <= width) ?? variants[variants.length - 1];

const SLASH_HINT_VARIANTS = Object.freeze([
  '↑↓ navigate     enter use     esc close',
  '↑↓ navigate  enter use  esc close',
  '↑↓ move  enter  esc',
  'enter use  esc close',
  'enter esc',
]);

const HELP_HINT_VARIANTS = Object.freeze([
  '↑↓ navigate     tab category     enter open     esc close',
  '↑↓ navigate  tab category  enter open  esc close',
  '↑↓ move  tab category  enter  esc',
  'tab category  enter open  esc',
  'tab enter esc',
]);

function menuHintRow(variants, width, ctrlCPending, light) {
  const theme = themeFor(light);
  if (ctrlCPending) return `${theme.statusline}${clipToWidth(CTRL_C_HINT, width)}${RESET}`;
  return `${theme.dim}${clipToWidth(pickVariant(variants, width), width)}${RESET}`;
}

export const composeSlashMenuHintRow = (width, light = false) => `${themeFor(light).dim}${clipToWidth(pickVariant(SLASH_HINT_VARIANTS, width), width)}${RESET}`;
export const composeHelpMenuHintRow = (width, ctrlCPending = false, light = false) => menuHintRow(HELP_HINT_VARIANTS, width, ctrlCPending, light);

export const MAX_PICKER_ROWS = 6;
const MENU_FIXED_ROWS = 5;
const MIN_TRANSCRIPT_ROWS = 5;
const MIN_DESCRIPTION_WIDTH = 24;
const SLASH_COLUMN_GAP = 3;
const SLASH_MARKER_WIDTH = 2;

export function inlinePickerRowBudget(terminalRows, inputExtra = 0, bannerRows = 0, maxRows = MAX_PICKER_ROWS + 2) {
  const available = Math.max(terminalRows - (MENU_FIXED_ROWS + inputExtra + bannerRows), 0) - MIN_TRANSCRIPT_ROWS;
  return Math.min(maxRows, Math.max(available, 1));
}

export function slashMenuLayout({ prefix, items, index = 0, windowStart = 0, terminalRows = 24, inputExtra = 0, bannerRows = 0 }) {
  if (argCompletionAnchor(prefix) !== 0 || items.length === 0) return null;
  const budget = inlinePickerRowBudget(terminalRows, inputExtra, bannerRows);
  const showHeader = budget > 2;
  const selectableRows = budget - (showHeader ? 2 : 0);
  const selected = index % items.length;
  const start = updateEdgeStart(windowStart, items.length, selected, selectableRows);
  const end = Math.min(items.length, start + selectableRows);
  return { rowCount: budget, selectableRows, showHeader, selected, count: items.length, window: { start, end } };
}

export function composeSlashMenuHeaderRow(prefix, layout, cols, light = false) {
  if (cols === 0) return '';
  const left = prefix === '/' ? `Commands ${layout.count} · type to filter` : `Commands ${layout.count}`;
  const range = layout.count > layout.selectableRows ? `${layout.window.start + 1}–${layout.window.end}` : '';
  const contentWidth = Math.max(cols - 1, 0);
  const rangeWidth = visibleWidth(range);
  const showRange = rangeWidth > 0 && contentWidth > rangeWidth + 2;
  let row = `${themeFor(light).dim}${ellipsize(left, showRange ? contentWidth - rangeWidth - 2 : contentWidth)}`;
  if (showRange) row += `${padTo(row, contentWidth - rangeWidth)}${range}`;
  return row + RESET;
}

function slashRowContent(item, categories) {
  return {
    label: item.label,
    description: item.description ?? '',
    metadata: categories && item.category ? categoryLabel(item.category) : '',
  };
}

export function slashMenuColumnWidths(items, window, categories = true) {
  const widths = { label: 0, metadata: 0 };
  for (const item of items.slice(window.start, window.end)) {
    const content = slashRowContent(item, categories);
    widths.label = Math.max(widths.label, visibleWidth(content.label));
    widths.metadata = Math.max(widths.metadata, visibleWidth(content.metadata));
  }
  return widths;
}

function metadataPlacement(content, widths, contentWidth, descriptionStart) {
  const metadataWidth = visibleWidth(content.metadata);
  const metadataStart = Math.max(contentWidth - widths.metadata, 0);
  const fits = metadataWidth > 0 && widths.metadata > 0 && widths.metadata <= contentWidth;
  const needed = descriptionStart + (content.description ? MIN_DESCRIPTION_WIDTH : 0) + SLASH_COLUMN_GAP;
  const show = fits && metadataStart >= needed;
  return { show, metadataStart, descriptionWidth: show ? metadataStart - descriptionStart - SLASH_COLUMN_GAP : contentWidth - descriptionStart };
}

export function composeSlashMenuRow(item, selected, widths, cols, { categories = true, light = false } = {}) {
  if (cols === 0) return '';
  const theme = themeFor(light);
  const content = slashRowContent(item, categories);
  let row = `${selected ? theme.selectedCompletion : theme.dim}  `;
  const contentWidth = Math.max(cols - 1, 0);
  if (contentWidth <= SLASH_MARKER_WIDTH) return row + RESET;
  row += ellipsize(content.label, contentWidth - SLASH_MARKER_WIDTH);
  const descriptionStart = Math.min(contentWidth, SLASH_MARKER_WIDTH + Math.max(widths.label, visibleWidth(content.label)) + SLASH_COLUMN_GAP);
  row += padTo(row, descriptionStart);
  const placement = metadataPlacement(content, widths, contentWidth, descriptionStart);
  if (content.description && placement.descriptionWidth > 0) row += `${theme.dim}${ellipsize(content.description, placement.descriptionWidth)}`;
  if (placement.show) row += `${padTo(row, placement.metadataStart)}${theme.dim}${content.metadata}`;
  return row + RESET;
}

export function composeArgCompletionRow(item, selected, commandWidth, cols, { startCol = 3, light = false } = {}) {
  if (cols === 0) return '';
  const theme = themeFor(light);
  const label = item.label;
  const before = (startCol > 1 ? startCol : 3) - 1;
  let row = absoluteColumn(before + 1);
  if (before >= cols) return row;
  row += `${selected ? theme.selectedCompletion : theme.dim}${clipToWidth(label, cols - before)}${RESET}`;
  const visible = Math.max(visibleWidth(label), Math.min(commandWidth, cols - before));
  return row + repeat(' ', visible - visibleWidth(label));
}

export function renderSlashMenu({ menu, cols, terminalRows = 24, inputExtra = 0, bannerRows = 0, categories = true, startCol = 3, light = false }) {
  const layout = slashMenuLayout({ ...menu, terminalRows, inputExtra, bannerRows });
  if (layout) return { rows: slashMenuRows(menu, layout, cols, categories, light), layout };
  const budget = Math.min(MAX_PICKER_ROWS, inlinePickerRowBudget(terminalRows, inputExtra, bannerRows));
  return { rows: argMenuRows(menu, cols, budget, startCol, light), layout: null };
}

function slashMenuRows(menu, layout, cols, categories, light) {
  const rows = [];
  if (layout.showHeader) rows.push(composeSlashMenuHeaderRow(menu.prefix, layout, cols, light), '');
  const widths = slashMenuColumnWidths(menu.items, layout.window, categories);
  for (let index = layout.window.start; index < layout.window.end; index += 1) {
    rows.push(composeSlashMenuRow(menu.items[index], index === layout.selected, widths, cols, { categories, light }));
  }
  return rows;
}

function argMenuRows(menu, cols, budget, startCol, light) {
  const selected = menu.index % menu.items.length;
  const start = updateEdgeStart(menu.windowStart ?? 0, menu.items.length, selected, budget);
  const window = menu.items.slice(start, start + budget);
  const commandWidth = Math.max(...window.map((item) => visibleWidth(item.label))) + 2;
  return window.map((item, offset) => composeArgCompletionRow(item, start + offset === selected, commandWidth, cols, { startCol, light }));
}

function styleSegment(theme, segment) {
  const style = segment.style === 'selected' ? theme.selectedCompletion : segment.style === 'dim' ? theme.dim : '';
  return style ? `${style}${segment.text}${RESET}` : segment.text;
}

export function renderHelpMenu({ cols, maxRows, category = null, query = '', selected = 0, windowStart = 0, supportedOnly = false, light = false }) {
  const theme = themeFor(light);
  return helpRows({ cols, maxRows, category, query, selected, windowStart, supportedOnly }).map((row) => clipToWidth(row.map((segment) => styleSegment(theme, segment)).join(''), cols));
}

export function formatTokenCountCompact(tokens) {
  if (tokens < 1000) return String(tokens);
  const whole = Math.floor(tokens / 1000);
  const tenths = Math.floor((tokens % 1000) / 100);
  return whole < 10 && tenths > 0 ? `${whole}.${tenths}k` : `${whole}k`;
}

const tokenProgress = ({ input = 0, output = 0 } = {}) => `(↑${formatTokenCountCompact(input)} ↓${formatTokenCountCompact(output)})`;
const hasTokens = (progress) => (progress?.input ?? 0) > 0 || (progress?.output ?? 0) > 0;
const tokenSuffix = (progress) => (hasTokens(progress) ? ` ${tokenProgress(progress)}` : '');

const PHASE_LABELS = Object.freeze({ thinking: '• Thinking', generating: '• Generating', running: '• Running', waiting_for_subagent: '• Running' });
const ACTIVITY_VERBS = Object.freeze({ list: 'listing', read: 'reading', write: 'writing', edit: 'editing', command: 'running', subagent: 'delegating', superagent: 'dispatching', open: 'opening', ask: 'asking', mcp: 'calling' });
const ACTIVITY_PARTS = Object.freeze([
  ['readCount', 'file', 'files', 'read'],
  ['listCount', 'directory', 'directories', 'listed'],
  ['writeCount', 'file', 'files', 'wrote'],
  ['editCount', 'file', 'files', 'edited'],
  ['commandCount', 'command', 'commands', 'started'],
  ['subagentCount', 'subagent', 'subagents', 'created'],
  ['openCount', 'file', 'files', 'opened'],
  ['mcpCount', 'MCP call', 'MCP calls', 'made'],
]);

export const ACTIVITY_BLINK_HALF_PERIOD_MS = 500;
const MS_PER_SECOND = 2 * ACTIVITY_BLINK_HALF_PERIOD_MS;

function turnClockNow(stream, nowMs) {
  const waiting = stream.waitingSinceMs ?? 0;
  return waiting > 0 && waiting < nowMs ? waiting : nowMs;
}

export function formatElapsed(seconds) {
  const secs = seconds % 60;
  const totalMinutes = Math.floor(seconds / 60);
  const mins = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);
  if (hours > 0) return `${hours}h${mins}m${secs}s`;
  return mins > 0 ? `${mins}m${secs}s` : `${secs}s`;
}

function elapsedSuffix(stream, nowMs) {
  const started = stream.turnStartedMs ?? 0;
  if (started <= 0) return '';
  const clock = turnClockNow(stream, nowMs);
  if (clock < started) return '';
  return ` (${formatElapsed(Math.floor((clock - started) / MS_PER_SECOND))})`;
}

export function activityBlinkVisible(stream, nowMs) {
  const started = stream.turnStartedMs ?? 0;
  if (started <= 0 || nowMs < started) return null;
  if ((stream.waitingSinceMs ?? 0) > 0) return true;
  return Math.floor((nowMs - started) / ACTIVITY_BLINK_HALF_PERIOD_MS) % 2 === 0;
}

export function buildTurnLabel(stream, nowMs) {
  if (stream.lastActivityKind) return null;
  return `${PHASE_LABELS[stream.phase ?? 'thinking']}${elapsedSuffix(stream, nowMs)}${tokenSuffix(stream.tokenProgress)}`;
}

function activityPartsText(stream) {
  const parts = ACTIVITY_PARTS.filter(([key]) => (stream[key] ?? 0) > 0).map(([key, singular, plural, verb]) => `${stream[key]} ${stream[key] === 1 ? singular : plural} ${verb}`);
  return parts.length > 0 ? ` | ${parts.join(', ')}` : '';
}

export function buildProgressLabel(stream) {
  if (!stream.active) return null;
  const verb = ACTIVITY_VERBS[stream.lastActivityKind] ?? 'thinking';
  return `${verb}${activityPartsText(stream)}${tokenSuffix(stream.tokenProgress)}`;
}

const MARKER_INDENT = '  ';

export function buildCompletedTurnLabel(stream) {
  const progress = stream.tokenProgress;
  return hasTokens(progress) ? `${MARKER_INDENT}${tokenProgress(progress)}` : MARKER_INDENT;
}

const COMPACTION_LABELS = Object.freeze({ preparing: '• Preparing compaction', running: '• Compacting', stopping: '• Stopping compaction' });

export function buildCompactionLabel({ phase, startedAtMs }, nowMs) {
  return `${COMPACTION_LABELS[phase]}${elapsedSuffix({ turnStartedMs: startedAtMs }, nowMs)}`;
}

const MARKER = '•';

export function paintActivityLabel(label, markerVisible, light = false) {
  const theme = themeFor(light);
  if (!label.startsWith(MARKER)) return `${theme.dim}${label}${RESET}`;
  const marker = markerVisible ? `${theme.permissionAuto}${MARKER}${RESET}` : ' ';
  const rest = label.slice(MARKER.length);
  const tokens = rest.indexOf(' (↑');
  if (tokens < 0) return `${marker}${theme.permissionAuto}${rest}${RESET}`;
  return `${marker}${theme.permissionAuto}${rest.slice(0, tokens)}${theme.dim}${rest.slice(tokens)}${RESET}`;
}

export function renderActivity({ stream, nowMs, light = false }) {
  const label = buildTurnLabel(stream, nowMs) ?? buildProgressLabel(stream);
  if (label === null) return null;
  return paintActivityLabel(label, activityBlinkVisible(stream, nowMs) ?? true, light);
}

const DEV_REVISION_CHARS = 7;

export function buildLabel({ channel = 'stable', version, revision = '', light = false }) {
  const theme = themeFor(light);
  if (channel !== 'dev') return `v${version}`;
  const tag = `${theme.hint}[dev]${theme.dim}`;
  const resolved = revision.length < DEV_REVISION_CHARS || revision === 'unknown';
  return resolved ? `v${version} ${tag}` : `v${version}-${revision.slice(0, DEV_REVISION_CHARS)} ${tag}`;
}

export function welcomeMessage({ version, channel = 'stable', revision = '', light = false }) {
  const theme = themeFor(light);
  return `${theme.subtitle}gm${RESET}${theme.dim} ${buildLabel({ channel, version, revision, light })} · Run /help for commands${RESET}\n\n`;
}

function usageToContext(usage = {}, contextPercent) {
  const used = usage.used ?? 0;
  if (usage.total || !(contextPercent > 0) || !(used > 0)) return { contextUsed: used, contextTotal: usage.total ?? null };
  return { contextUsed: used, contextTotal: Math.round((used * 100) / contextPercent) };
}

function footerHintOptions(options) {
  const { model, effort, modelSupportsEffort, usage, contextPercent, cwd, gitBranch, mode, planMode, fast, ultrafast, sessionTitle, hasApiKey, orchestrationBluf, cols, light, truecolor, editorState = {}, ...notes } = options;
  const statusline = { planModeActive: !!planMode, ultrafastIndicatorActive: !!ultrafast, orchestrationBluf, workspaceLabel: cwd, gitBranch, sessionTitle, ...usageToContext(usage, contextPercent) };
  return {
    ...notes,
    width: cols,
    model: model ?? '',
    effort,
    modelSupportsEffort,
    permissionMode: mode ?? 'ask',
    fast,
    hasApiKey,
    truecolor,
    light,
    statusline,
    ctrlCPending: editorState.ctrlCPending,
    ctrlDPending: editorState.ctrlDPending,
    escInterruptArmed: editorState.escInterruptArmed,
    escClearArmed: editorState.escClearArmed,
  };
}

const slashMenuOption = (editorState) => (editorState?.slashMenu ? { kind: 'slash', ...editorState.slashMenu } : null);
const resolveMenu = (options) => options.menu ?? slashMenuOption(options.editorState);

export function renderFooter(options) {
  const hintOptions = footerHintOptions(options);
  const statusLine = buildHintLine(hintOptions);
  const menu = resolveMenu(options);
  const hintRow = menu?.kind === 'slash' ? composeSlashMenuHintRow(options.cols, options.light)
    : menu?.kind === 'help' ? composeHelpMenuHintRow(options.cols, hintOptions.ctrlCPending, options.light)
      : composeHintRow(hintOptions);
  return { statusLine, hintRow, rows: [hintRow] };
}

function menuRowsFor(options, inputExtra, bannerRows) {
  const { menu, cols, rows: terminalRows = 24, light, categories = true } = options;
  if (menu?.kind === 'slash') return renderSlashMenu({ menu, cols, terminalRows, inputExtra, bannerRows, categories, startCol: menu.startCol, light }).rows;
  if (menu?.kind === 'help') return renderHelpMenu({ ...menu, cols, maxRows: menu.maxRows ?? inlinePickerRowBudget(terminalRows, inputExtra, bannerRows, Infinity), light });
  return [];
}

export function renderPrompt(options) {
  const { input, cols, light = false, steering = { messages: [], waitsForBoundary: false } } = options;
  const banner = composeSteeringRows({ messages: steering.messages, waitsForBoundary: steering.waitsForBoundary, width: cols, light });
  const inputRows = composeInputRows(input, cols, light);
  const menuRows = menuRowsFor({ ...options, menu: resolveMenu(options) }, Math.max(inputRows.length - 1, 0), banner.length);
  const rows = [...banner, ...inputRows];
  if (menuRows.length > 0) rows.push(composeDividerRow(cols, light), ...menuRows, composeDividerRow(cols, light));
  return { rows, cursorRow: banner.length + input.cursorRow, cursorCol: input.cursorCol, bannerRows: banner.length, inputRows: inputRows.length, menuRows: menuRows.length };
}

export function renderFrame(options) {
  const menu = resolveMenu(options);
  const prompt = renderPrompt({ ...options, menu });
  const footer = renderFooter({ ...options, menu });
  return { ...prompt, rows: [...prompt.rows, footer.hintRow], statusLine: footer.statusLine, hintRow: footer.hintRow, rowCount: prompt.rows.length + 1 };
}
