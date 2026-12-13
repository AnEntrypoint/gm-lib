import { resolveSubmission, slashCompletionHasArgs, slashCompletionPrefix, slashCompletions } from './commands.js';

const WIDE_RANGES = Object.freeze([
  0x1100, 0x115F, 0x231A, 0x231B, 0x2329, 0x232A, 0x23E9, 0x23EC, 0x23F0, 0x23F0, 0x23F3, 0x23F3, 0x25FD, 0x25FE,
  0x2614, 0x2615, 0x2630, 0x2637, 0x2648, 0x2653, 0x267F, 0x267F, 0x268A, 0x268F, 0x2693, 0x2693, 0x26A1, 0x26A1,
  0x26AA, 0x26AB, 0x26BD, 0x26BE, 0x26C4, 0x26C5, 0x26CE, 0x26CE, 0x26D4, 0x26D4, 0x26EA, 0x26EA, 0x26F2, 0x26F3,
  0x26F5, 0x26F5, 0x26FA, 0x26FA, 0x26FD, 0x26FD, 0x2705, 0x2705, 0x270A, 0x270B, 0x2728, 0x2728, 0x274C, 0x274C,
  0x274E, 0x274E, 0x2753, 0x2755, 0x2757, 0x2757, 0x2795, 0x2797, 0x27B0, 0x27B0, 0x27BF, 0x27BF, 0x2B1B, 0x2B1C,
  0x2B50, 0x2B50, 0x2B55, 0x2B55, 0x2E80, 0x2E99, 0x2E9B, 0x2EF3, 0x2F00, 0x2FD5, 0x2FF0, 0x303E, 0x3041, 0x3096,
  0x3099, 0x30FF, 0x3105, 0x312F, 0x3131, 0x318E, 0x3190, 0x31E5, 0x31EF, 0x321E, 0x3220, 0x3247, 0x3250, 0xA48C,
  0xA490, 0xA4C6, 0xA960, 0xA97C, 0xAC00, 0xD7A3, 0xF900, 0xFAFF, 0xFE10, 0xFE19, 0xFE30, 0xFE52, 0xFE54, 0xFE66,
  0xFE68, 0xFE6B, 0xFF01, 0xFF60, 0xFFE0, 0xFFE6, 0x16FE0, 0x16FE4, 0x16FF0, 0x16FF6, 0x17000, 0x18CD5, 0x18CFF,
  0x18D1E, 0x18D80, 0x18DF2, 0x1AFF0, 0x1AFF3, 0x1AFF5, 0x1AFFB, 0x1AFFD, 0x1AFFE, 0x1B000, 0x1B122, 0x1B132,
  0x1B132, 0x1B150, 0x1B152, 0x1B155, 0x1B155, 0x1B164, 0x1B167, 0x1B170, 0x1B2FB, 0x1D300, 0x1D356, 0x1D360,
  0x1D376, 0x1F004, 0x1F004, 0x1F0CF, 0x1F0CF, 0x1F18E, 0x1F18E, 0x1F191, 0x1F19A, 0x1F200, 0x1F202, 0x1F210,
  0x1F23B, 0x1F240, 0x1F248, 0x1F250, 0x1F251, 0x1F260, 0x1F265, 0x1F300, 0x1F320, 0x1F32D, 0x1F335, 0x1F337,
  0x1F37C, 0x1F37E, 0x1F393, 0x1F3A0, 0x1F3CA, 0x1F3CF, 0x1F3D3, 0x1F3E0, 0x1F3F0, 0x1F3F4, 0x1F3F4, 0x1F3F8,
  0x1F43E, 0x1F440, 0x1F440, 0x1F442, 0x1F4FC, 0x1F4FF, 0x1F53D, 0x1F54B, 0x1F54E, 0x1F550, 0x1F567, 0x1F57A,
  0x1F57A, 0x1F595, 0x1F596, 0x1F5A4, 0x1F5A4, 0x1F5FB, 0x1F64F, 0x1F680, 0x1F6C5, 0x1F6CC, 0x1F6CC, 0x1F6D0,
  0x1F6D2, 0x1F6D5, 0x1F6D8, 0x1F6DC, 0x1F6DF, 0x1F6EB, 0x1F6EC, 0x1F6F4, 0x1F6FC, 0x1F7E0, 0x1F7EB, 0x1F7F0,
  0x1F7F0, 0x1F90C, 0x1F93A, 0x1F93C, 0x1F945, 0x1F947, 0x1F9FF, 0x1FA70, 0x1FA7C, 0x1FA80, 0x1FA8A, 0x1FA8E,
  0x1FAC6, 0x1FAC8, 0x1FAC8, 0x1FACD, 0x1FADC, 0x1FADF, 0x1FAEA, 0x1FAEF, 0x1FAF8, 0x20000, 0x2FFFD, 0x30000,
  0x3FFFD,
]);

const EMOJI_PRESENTATION_RANGES = Object.freeze([
  0x231A, 0x231B, 0x23E9, 0x23EC, 0x23F0, 0x23F0, 0x23F3, 0x23F3, 0x25FD, 0x25FE, 0x2614, 0x2615, 0x2648, 0x2653,
  0x267F, 0x267F, 0x2693, 0x2693, 0x26A1, 0x26A1, 0x26AA, 0x26AB, 0x26BD, 0x26BE, 0x26C4, 0x26C5, 0x26CE, 0x26CE,
  0x26D4, 0x26D4, 0x26EA, 0x26EA, 0x26F2, 0x26F3, 0x26F5, 0x26F5, 0x26FA, 0x26FA, 0x26FD, 0x26FD, 0x2705, 0x2705,
  0x270A, 0x270B, 0x2728, 0x2728, 0x274C, 0x274C, 0x274E, 0x274E, 0x2753, 0x2755, 0x2757, 0x2757, 0x2795, 0x2797,
  0x27B0, 0x27B0, 0x27BF, 0x27BF, 0x2B1B, 0x2B1C, 0x2B50, 0x2B50, 0x2B55, 0x2B55, 0x1F004, 0x1F004, 0x1F0CF, 0x1F0CF,
  0x1F18E, 0x1F18E, 0x1F191, 0x1F19A, 0x1F1E6, 0x1F1FF, 0x1F201, 0x1F201, 0x1F21A, 0x1F21A, 0x1F22F, 0x1F22F,
  0x1F232, 0x1F236, 0x1F238, 0x1F23A, 0x1F250, 0x1F251, 0x1F300, 0x1F320, 0x1F32D, 0x1F335, 0x1F337, 0x1F37C,
  0x1F37E, 0x1F393, 0x1F3A0, 0x1F3CA, 0x1F3CF, 0x1F3D3, 0x1F3E0, 0x1F3F0, 0x1F3F4, 0x1F3F4, 0x1F3F8, 0x1F43E,
  0x1F440, 0x1F440, 0x1F442, 0x1F4FC, 0x1F4FF, 0x1F53D, 0x1F54B, 0x1F54E, 0x1F550, 0x1F567, 0x1F57A, 0x1F57A,
  0x1F595, 0x1F596, 0x1F5A4, 0x1F5A4, 0x1F5FB, 0x1F64F, 0x1F680, 0x1F6C5, 0x1F6CC, 0x1F6CC, 0x1F6D0, 0x1F6D2,
  0x1F6D5, 0x1F6D8, 0x1F6DC, 0x1F6DF, 0x1F6EB, 0x1F6EC, 0x1F6F4, 0x1F6FC, 0x1F7E0, 0x1F7EB, 0x1F7F0, 0x1F7F0,
  0x1F90C, 0x1F93A, 0x1F93C, 0x1F945, 0x1F947, 0x1F9FF, 0x1FA70, 0x1FA7C, 0x1FA80, 0x1FA8A, 0x1FA8E, 0x1FAC6,
  0x1FAC8, 0x1FAC8, 0x1FACD, 0x1FADC, 0x1FADF, 0x1FAEA, 0x1FAEF, 0x1FAF8,
]);

const VARIATION_BASES = Object.freeze([
  0x23, 0x23, 0x2A, 0x2A, 0x30, 0x39, 0xA9, 0xA9, 0xAE, 0xAE, 0x203C, 0x203C, 0x2049, 0x2049, 0x2122, 0x2122, 0x2139,
  0x2139, 0x2194, 0x2199, 0x21A9, 0x21AA, 0x231A, 0x231B, 0x2328, 0x2328, 0x23CF, 0x23CF, 0x23E9, 0x23F3, 0x23F8,
  0x23FA, 0x24C2, 0x24C2, 0x25AA, 0x25AB, 0x25B6, 0x25B6, 0x25C0, 0x25C0, 0x25FB, 0x25FE, 0x2600, 0x2604, 0x260E,
  0x260E, 0x2611, 0x2611, 0x2614, 0x2615, 0x2618, 0x2618, 0x261D, 0x261D, 0x2620, 0x2620, 0x2622, 0x2623, 0x2626,
  0x2626, 0x262A, 0x262A, 0x262E, 0x262F, 0x2638, 0x263A, 0x2640, 0x2640, 0x2642, 0x2642, 0x2648, 0x2653, 0x265F,
  0x2660, 0x2663, 0x2663, 0x2665, 0x2666, 0x2668, 0x2668, 0x267B, 0x267B, 0x267E, 0x267F, 0x2692, 0x2697, 0x2699,
  0x2699, 0x269B, 0x269C, 0x26A0, 0x26A1, 0x26A7, 0x26A7, 0x26AA, 0x26AB, 0x26B0, 0x26B1, 0x26BD, 0x26BE, 0x26C4,
  0x26C5, 0x26C8, 0x26C8, 0x26CE, 0x26CF, 0x26D1, 0x26D1, 0x26D3, 0x26D4, 0x26E9, 0x26EA, 0x26F0, 0x26F5, 0x26F7,
  0x26FA, 0x26FD, 0x26FD, 0x2702, 0x2702, 0x2705, 0x2705, 0x2708, 0x270D, 0x270F, 0x270F, 0x2712, 0x2712, 0x2714,
  0x2714, 0x2716, 0x2716, 0x271D, 0x271D, 0x2721, 0x2721, 0x2728, 0x2728, 0x2733, 0x2734, 0x2744, 0x2744, 0x2747,
  0x2747, 0x274C, 0x274C, 0x274E, 0x274E, 0x2753, 0x2755, 0x2757, 0x2757, 0x2763, 0x2764, 0x2795, 0x2797, 0x27A1,
  0x27A1, 0x27B0, 0x27B0, 0x27BF, 0x27BF, 0x2934, 0x2935, 0x2B05, 0x2B07, 0x2B1B, 0x2B1C, 0x2B50, 0x2B50, 0x2B55,
  0x2B55, 0x3030, 0x3030, 0x303D, 0x303D, 0x3297, 0x3297, 0x3299, 0x3299, 0x1F004, 0x1F004, 0x1F170, 0x1F171,
  0x1F17E, 0x1F17F, 0x1F202, 0x1F202, 0x1F21A, 0x1F21A, 0x1F22F, 0x1F22F, 0x1F237, 0x1F237, 0x1F30D, 0x1F30F,
  0x1F315, 0x1F315, 0x1F31C, 0x1F31C, 0x1F321, 0x1F321, 0x1F324, 0x1F32C, 0x1F336, 0x1F336, 0x1F378, 0x1F378,
  0x1F37D, 0x1F37D, 0x1F393, 0x1F393, 0x1F396, 0x1F397, 0x1F399, 0x1F39B, 0x1F39E, 0x1F39F, 0x1F3A7, 0x1F3A7,
  0x1F3AC, 0x1F3AE, 0x1F3C2, 0x1F3C2, 0x1F3C4, 0x1F3C4, 0x1F3C6, 0x1F3C6, 0x1F3CA, 0x1F3CE, 0x1F3D4, 0x1F3E0,
  0x1F3ED, 0x1F3ED, 0x1F3F3, 0x1F3F3, 0x1F3F5, 0x1F3F5, 0x1F3F7, 0x1F3F7, 0x1F408, 0x1F408, 0x1F415, 0x1F415,
  0x1F41F, 0x1F41F, 0x1F426, 0x1F426, 0x1F43F, 0x1F43F, 0x1F441, 0x1F442, 0x1F446, 0x1F449, 0x1F44D, 0x1F44E,
  0x1F453, 0x1F453, 0x1F46A, 0x1F46A, 0x1F47D, 0x1F47D, 0x1F4A3, 0x1F4A3, 0x1F4B0, 0x1F4B0, 0x1F4B3, 0x1F4B3,
  0x1F4BB, 0x1F4BB, 0x1F4BF, 0x1F4BF, 0x1F4CB, 0x1F4CB, 0x1F4DA, 0x1F4DA, 0x1F4DF, 0x1F4DF, 0x1F4E4, 0x1F4E6,
  0x1F4EA, 0x1F4ED, 0x1F4F7, 0x1F4F7, 0x1F4F9, 0x1F4FB, 0x1F4FD, 0x1F4FD, 0x1F508, 0x1F508, 0x1F50D, 0x1F50D,
  0x1F512, 0x1F513, 0x1F549, 0x1F54A, 0x1F550, 0x1F567, 0x1F56F, 0x1F570, 0x1F573, 0x1F579, 0x1F587, 0x1F587,
  0x1F58A, 0x1F58D, 0x1F590, 0x1F590, 0x1F5A5, 0x1F5A5, 0x1F5A8, 0x1F5A8, 0x1F5B1, 0x1F5B2, 0x1F5BC, 0x1F5BC,
  0x1F5C2, 0x1F5C4, 0x1F5D1, 0x1F5D3, 0x1F5DC, 0x1F5DE, 0x1F5E1, 0x1F5E1, 0x1F5E3, 0x1F5E3, 0x1F5E8, 0x1F5E8,
  0x1F5EF, 0x1F5EF, 0x1F5F3, 0x1F5F3, 0x1F5FA, 0x1F5FA, 0x1F610, 0x1F610, 0x1F687, 0x1F687, 0x1F68D, 0x1F68D,
  0x1F691, 0x1F691, 0x1F694, 0x1F694, 0x1F698, 0x1F698, 0x1F6AD, 0x1F6AD, 0x1F6B2, 0x1F6B2, 0x1F6B9, 0x1F6BA,
  0x1F6BC, 0x1F6BC, 0x1F6CB, 0x1F6CB, 0x1F6CD, 0x1F6CF, 0x1F6E0, 0x1F6E5, 0x1F6E9, 0x1F6E9, 0x1F6F0, 0x1F6F0,
  0x1F6F3, 0x1F6F3,
]);

function inRanges(table, cp) {
  let low = 0;
  let high = table.length / 2;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (cp < table[middle * 2]) high = middle;
    else if (cp > table[middle * 2 + 1]) low = middle + 1;
    else return true;
  }
  return false;
}

const cpLength = (cp) => (cp > 0xffff ? 2 : 1);
const isRegionalIndicator = (cp) => cp >= 0x1f1e6 && cp <= 0x1f1ff;
const isEmojiModifier = (cp) => cp >= 0x1f3fb && cp <= 0x1f3ff;
const isTagCodepoint = (cp) => cp >= 0xe0020 && cp <= 0xe007e;

function isCombining(cp) {
  return (cp >= 0x0300 && cp <= 0x036f) || (cp >= 0x1ab0 && cp <= 0x1aff) || (cp >= 0x1dc0 && cp <= 0x1dff)
    || (cp >= 0x20d0 && cp <= 0x20ff) || (cp >= 0xfe20 && cp <= 0xfe2f) || (cp >= 0xfe00 && cp <= 0xfe0f);
}

function isZeroWidthContinuation(cp) {
  return isCombining(cp) || isEmojiModifier(cp) || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0x202a && cp <= 0x202e)
    || (cp >= 0x2060 && cp <= 0x206f) || cp === 0xfeff || (cp >= 0xe0001 && cp <= 0xe007f) || (cp >= 0xe0100 && cp <= 0xe01ef);
}

function runeWidth(cp) {
  if (cp === 0 || cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  if (isZeroWidthContinuation(cp)) return 0;
  if (inRanges(WIDE_RANGES, cp) || inRanges(EMOJI_PRESENTATION_RANGES, cp)) return 2;
  return 1;
}

function isEmojiElement(text, index) {
  const cp = text.codePointAt(index);
  if (cp === undefined) return false;
  if (inRanges(EMOJI_PRESENTATION_RANGES, cp)) return true;
  if (cp >= 0x1f000 && inRanges(WIDE_RANGES, cp)) return true;
  return cp >= 0x203c && inRanges(VARIATION_BASES, cp) && text.codePointAt(index + cpLength(cp)) === 0xfe0f;
}

function consumeEmojiTail(text, index) {
  let end = index;
  if (text.codePointAt(end) === 0xfe0f) end += 1;
  const next = text.codePointAt(end);
  if (next !== undefined && isEmojiModifier(next)) return end + 2;
  if (next === undefined || !isTagCodepoint(next)) return end;
  let tagEnd = end;
  while (isTagCodepoint(text.codePointAt(tagEnd) ?? 0)) tagEnd += 2;
  return text.codePointAt(tagEnd) === 0xe007f ? tagEnd + 2 : end;
}

function emojiSequenceEnd(text, start) {
  const first = text.codePointAt(start);
  if (isRegionalIndicator(first)) return isRegionalIndicator(text.codePointAt(start + 2) ?? 0) ? start + 4 : start;
  if (!isEmojiElement(text, start)) return start;
  let end = consumeEmojiTail(text, start + cpLength(first));
  while (text.codePointAt(end) === 0x200d && isEmojiElement(text, end + 1)) {
    end = consumeEmojiTail(text, end + 1 + cpLength(text.codePointAt(end + 1)));
  }
  return end;
}

function keycapEnd(text, index) {
  const first = text.charCodeAt(index);
  const isBase = first === 0x23 || first === 0x2a || (first >= 0x30 && first <= 0x39);
  if (!isBase) return index;
  return text.charCodeAt(index + 1) === 0xfe0f && text.charCodeAt(index + 2) === 0x20e3 ? index + 3 : index;
}

export function displayUnitAt(text, index) {
  if (index >= text.length) return { len: 0, width: 0 };
  const keycap = keycapEnd(text, index);
  if (keycap > index) return { len: keycap - index, width: 2 };
  const first = text.codePointAt(index);
  if (first < 0x80) return { len: 1, width: first < 32 || first === 0x7f ? 0 : 1 };
  const length = cpLength(first);
  const sequenceEnd = emojiSequenceEnd(text, index);
  if (sequenceEnd > index + length) return { len: sequenceEnd - index, width: 2 };
  const selector = text.codePointAt(index + length);
  if (selector !== undefined && inRanges(VARIATION_BASES, first)) {
    if (selector === 0xfe0e) return { len: length + 1, width: inRanges(WIDE_RANGES, first) ? 2 : 1 };
    if (selector === 0xfe0f) return { len: length + 1, width: 2 };
  }
  return { len: length, width: runeWidth(first) };
}

export function visibleWidth(text) {
  let width = 0;
  for (let i = 0; i < text.length;) {
    const unit = displayUnitAt(text, i);
    width += unit.width;
    i += unit.len;
  }
  return width;
}

export function ansiSequenceEnd(text, index) {
  if (index >= text.length || text[index] !== '\x1b') return index;
  if (index + 1 >= text.length) return text.length;
  const kind = text[index + 1];
  if (kind === '[') {
    for (let i = index + 2; i < text.length; i += 1) {
      if (text[i] >= '@' && text[i] <= '~') return i + 1;
    }
    return text.length;
  }
  if (kind === ']') {
    for (let i = index + 2; i < text.length; i += 1) {
      if (text[i] === '\x07') return i + 1;
      if (text[i] === '\x1b' && text[i + 1] === '\\') return i + 2;
    }
    return text.length;
  }
  return Math.min(index + 2, text.length);
}

export function visibleWidthIgnoringAnsi(text) {
  let width = 0;
  for (let i = 0; i < text.length;) {
    if (text[i] === '\x1b') {
      i = ansiSequenceEnd(text, i);
      continue;
    }
    const unit = displayUnitAt(text, i);
    width += unit.width;
    i += unit.len;
  }
  return width;
}

export function stripAnsi(text) {
  let out = '';
  for (let i = 0; i < text.length;) {
    if (text[i] === '\x1b') {
      i = ansiSequenceEnd(text, i);
      continue;
    }
    out += text[i];
    i += 1;
  }
  return out;
}

export function prefixByWidth(text, maxWidth) {
  if (maxWidth === 0) return '';
  let width = 0;
  let i = 0;
  while (i < text.length) {
    const unit = displayUnitAt(text, i);
    if (unit.width > maxWidth - width) break;
    width += unit.width;
    i += unit.len;
  }
  return text.slice(0, i);
}

export function prefixByWidthIgnoringAnsi(text, maxWidth) {
  if (maxWidth === 0) return '';
  let width = 0;
  let i = 0;
  while (i < text.length) {
    if (text[i] === '\x1b') {
      i = ansiSequenceEnd(text, i);
      continue;
    }
    const unit = displayUnitAt(text, i);
    if (unit.width > maxWidth - width) break;
    width += unit.width;
    i += unit.len;
  }
  return text.slice(0, i);
}

export function suffixByWidth(text, maxWidth) {
  if (maxWidth === 0) return '';
  let remaining = visibleWidth(text);
  if (remaining <= maxWidth) return text;
  let i = 0;
  while (i < text.length && remaining > maxWidth) {
    const unit = displayUnitAt(text, i);
    remaining -= unit.width;
    i += unit.len;
  }
  return text.slice(i);
}

export function suffixByWidthIgnoringAnsi(text, maxWidth) {
  if (maxWidth === 0) return '';
  let remaining = visibleWidthIgnoringAnsi(text);
  if (remaining <= maxWidth) return text;
  let i = 0;
  while (i < text.length && remaining > maxWidth) {
    if (text[i] === '\x1b') {
      i = ansiSequenceEnd(text, i);
      continue;
    }
    const unit = displayUnitAt(text, i);
    remaining -= unit.width;
    i += unit.len;
  }
  return text.slice(i);
}

export function clipToWidth(text, width) {
  if (width <= 0) return '';
  let out = '';
  let visible = 0;
  let i = 0;
  while (i < text.length) {
    if (text[i] === '\x1b') {
      const end = ansiSequenceEnd(text, i);
      out += text.slice(i, end);
      i = end;
      continue;
    }
    if (text[i] === '\n' || text[i] === '\r') {
      if (visible + 1 > width) break;
      out += ' ';
      visible += 1;
      i += 1;
      continue;
    }
    const unit = displayUnitAt(text, i);
    if (visible + unit.width > width) break;
    out += text.slice(i, i + unit.len);
    visible += unit.width;
    i += unit.len;
  }
  return out;
}

export function ellipsize(text, width, placement = 'trailing') {
  if (width <= 0) return '';
  const flat = text.replace(/[\n\r]/g, ' ');
  if (visibleWidth(flat) <= width) return flat;
  if (width === 1) return '…';
  const content = width - 1;
  if (placement === 'trailing') return `${prefixByWidth(flat, content)}…`;
  const prefixWidth = placement === 'middle' ? Math.ceil(content / 2) : content - Math.floor(content / 4);
  return `${prefixByWidth(flat, prefixWidth)}…${suffixByWidth(flat, content - prefixWidth)}`;
}

export const shouldWrapAt = (column, width, cols) => column + width - 1 > cols;

export function nextTabStopColumn(column, cols) {
  if (column >= cols) return cols;
  return Math.min((Math.floor((column - 1) / 8) + 1) * 8 + 1, cols);
}

const isControlAt = (text, index) => {
  const cp = text.codePointAt(index);
  return cp < 0x20 || cp === 0x7f;
};

export function nextCharacterEnd(text, start) {
  let end = Math.min(start, text.length);
  if (end === text.length) return end;
  end += Math.max(displayUnitAt(text, end).len, 1);
  if (isControlAt(text, start)) return Math.min(end, text.length);
  while (end < text.length) {
    const continuation = displayUnitAt(text, end);
    if (continuation.width !== 0 || isControlAt(text, end)) break;
    end += Math.max(continuation.len, 1);
  }
  return Math.min(end, text.length);
}

export function previousCharacterStart(text, end) {
  const target = Math.min(end, text.length);
  if (target === 0) return 0;
  let current = 0;
  let previous = 0;
  while (current < target) {
    previous = current;
    const next = nextCharacterEnd(text, current);
    if (next >= target) return previous;
    current = next;
  }
  return previous;
}

export function isWordCharacter(cp) {
  return cp === 0x5f || (cp >= 0x61 && cp <= 0x7a) || (cp >= 0x41 && cp <= 0x5a) || (cp >= 0x30 && cp <= 0x39) || cp >= 0xc0;
}

const isWordAt = (text, index) => isWordCharacter(text.codePointAt(index) ?? 0);
const isWhitespaceAt = (text, index) => {
  const cp = text.codePointAt(index) ?? 0;
  return cp <= 0x7f && (cp === 0x20 || (cp >= 0x09 && cp <= 0x0d));
};

export function previousWordStart(text, cursor) {
  let pos = Math.min(cursor, text.length);
  while (pos > 0) {
    const previous = previousCharacterStart(text, pos);
    if (isWordAt(text, previous)) break;
    pos = previous;
  }
  while (pos > 0) {
    const previous = previousCharacterStart(text, pos);
    if (!isWordAt(text, previous)) break;
    pos = previous;
  }
  return pos;
}

export function nextWordEnd(text, cursor) {
  let pos = Math.min(cursor, text.length);
  while (pos < text.length && !isWordAt(text, pos)) pos = nextCharacterEnd(text, pos);
  while (pos < text.length && isWordAt(text, pos)) pos = nextCharacterEnd(text, pos);
  return pos;
}

export function nextWordDeleteEnd(text, cursor) {
  let pos = Math.min(cursor, text.length);
  while (pos < text.length && isWordAt(text, pos)) pos = nextCharacterEnd(text, pos);
  while (pos < text.length && !isWordAt(text, pos)) pos = nextCharacterEnd(text, pos);
  return pos;
}

export function logicalLineStart(text, cursor) {
  let start = Math.min(cursor, text.length);
  while (start > 0 && text[start - 1] !== '\n') start -= 1;
  return start;
}

export function logicalLineEnd(text, cursor) {
  let end = Math.min(cursor, text.length);
  while (end < text.length && text[end] !== '\n') end += 1;
  return end;
}

const lineIsBlank = (text, start, end) => /^[ \t\r]*$/.test(text.slice(start, end));
const previousLineStart = (text, lineStart) => (lineStart === 0 ? null : logicalLineStart(text, lineStart - 1));

function paragraphHead(text, lineStart) {
  let head = lineStart;
  for (let candidate = previousLineStart(text, head); candidate !== null; candidate = previousLineStart(text, head)) {
    if (lineIsBlank(text, candidate, logicalLineEnd(text, candidate))) break;
    head = candidate;
  }
  return head;
}

export function previousParagraphStart(text, cursor) {
  let lineStart = logicalLineStart(text, cursor);
  while (lineIsBlank(text, lineStart, logicalLineEnd(text, lineStart))) {
    const previous = previousLineStart(text, lineStart);
    if (previous === null) return 0;
    lineStart = previous;
  }
  const head = paragraphHead(text, lineStart);
  if (cursor > head) return head;
  let previous = previousLineStart(text, head);
  if (previous === null) return 0;
  while (lineIsBlank(text, previous, logicalLineEnd(text, previous))) {
    previous = previousLineStart(text, previous);
    if (previous === null) return 0;
  }
  return paragraphHead(text, previous);
}

export function nextParagraphStart(text, cursor) {
  let lineStart = logicalLineStart(text, cursor);
  let lineEnd = logicalLineEnd(text, lineStart);
  const advance = (blank) => {
    while (lineIsBlank(text, lineStart, lineEnd) === blank) {
      if (lineEnd === text.length) return false;
      lineStart = lineEnd + 1;
      lineEnd = logicalLineEnd(text, lineStart);
    }
    return true;
  };
  if (!advance(false)) return text.length;
  return advance(true) ? lineStart : text.length;
}

export function previousWhitespaceDelimitedTokenStart(text, cursor, lowerBound) {
  let pos = Math.min(cursor, text.length);
  const lower = Math.min(lowerBound, pos);
  while (pos > lower) {
    const previous = previousCharacterStart(text, pos);
    if (!isWhitespaceAt(text, previous)) break;
    pos = previous;
  }
  while (pos > lower) {
    const previous = previousCharacterStart(text, pos);
    if (isWhitespaceAt(text, previous)) break;
    pos = previous;
  }
  return pos;
}

export const INPUT_PREFIX_WIDTH = 2;

const isWordBreak = (char) => char === ' ' || char === '\t' || char === '\n';
const availableCells = (cols) => (cols > INPUT_PREFIX_WIDTH ? cols - INPUT_PREFIX_WIDTH : 0);

export function tabAdvance(contentColumn, cols) {
  if (cols === 0) return 0;
  const current = Math.min(INPUT_PREFIX_WIDTH + contentColumn, cols - 1) + 1;
  return nextTabStopColumn(current, cols) - current;
}

class Layouter {
  constructor(text, cols, spans) {
    this.text = text;
    this.cols = cols;
    this.spans = spans;
    this.events = [];
    this.i = 0;
    this.resetRow(0, 0);
  }

  resetRow(start, index) {
    this.i = start;
    this.rowIndex = index;
    this.rowStart = start;
    this.column = 0;
    this.forceWrap = false;
    this.atWordStart = true;
  }

  run() {
    while (true) {
      if (this.i >= this.text.length) {
        this.finishRow('input_end', this.text.length);
        return this.events;
      }
      if (this.text[this.i] === '\n') {
        this.finishRow('hard_newline', this.i);
        continue;
      }
      const raw = this.peek();
      if (this.shouldBreakBefore(raw)) this.finishRow('soft_wrap', raw.start);
      else this.consume(raw);
    }
  }

  peek() {
    const span = this.spans.find((candidate) => candidate.start === this.i && candidate.end > candidate.start);
    if (span) return { start: span.start, end: span.end, width: visibleWidth(this.text.slice(span.start, span.end)), kind: 'paste' };
    if (this.text[this.i] === '\t') return { start: this.i, end: this.i + 1, width: tabAdvance(this.column, this.cols), kind: 'tab' };
    const unit = displayUnitAt(this.text, this.i);
    return { start: this.i, end: this.i + unit.len, width: unit.width, kind: 'text' };
  }

  shouldBreakBefore(raw) {
    if (raw.kind === 'text' && this.text[raw.start] === ' ') return false;
    if (this.shouldWrapWord(raw)) return true;
    return raw.width > 0 && this.shouldWrap(raw.width);
  }

  finishRow(breakKind, end) {
    this.events.push({ type: 'row', index: this.rowIndex, start: this.rowStart, end, breakKind, width: this.column });
    if (breakKind === 'hard_newline') this.resetRow(end + 1, this.rowIndex + 1);
    else if (breakKind === 'soft_wrap') this.resetRow(end, this.rowIndex + 1);
  }

  consume(raw) {
    this.events.push({ type: 'unit', start: raw.start, end: raw.end, row: this.rowIndex, column: this.column, width: raw.width, kind: raw.kind });
    this.i = raw.end;
    this.atWordStart = raw.kind === 'text' ? isWordBreak(this.text[raw.start]) : true;
    const available = availableCells(this.cols);
    if (available > 0 && this.column === 0 && raw.width > available) this.forceWrap = true;
    this.column += raw.width;
  }

  shouldWrapWord(raw) {
    if (raw.kind !== 'text' || !this.atWordStart || this.column === 0 || this.forceWrap) return false;
    const available = availableCells(this.cols);
    if (this.column >= available) return false;
    const wordWidth = this.measureWord(raw.start, available);
    return wordWidth > available - this.column && wordWidth <= available;
  }

  wordEndsAt(index) {
    return isWordBreak(this.text[index]) || this.spans.some((span) => span.start === index && span.end > span.start);
  }

  measureWord(start, cap) {
    let width = 0;
    let index = start;
    while (index < this.text.length && !this.wordEndsAt(index)) {
      const unit = displayUnitAt(this.text, index);
      width += unit.width;
      if (width > cap) break;
      index += unit.len;
    }
    return width;
  }

  shouldWrap(width) {
    const available = availableCells(this.cols);
    if (available === 0) return false;
    if (this.forceWrap) return true;
    if (this.column === 0) return false;
    if (this.column >= available) return true;
    return shouldWrapAt(INPUT_PREFIX_WIDTH + this.column + 1, width, this.cols);
  }
}

export function layoutText(text, cols, spans = []) {
  const events = new Layouter(text, cols, spans).run();
  return { events, units: events.filter((event) => event.type === 'unit'), rows: events.filter((event) => event.type === 'row') };
}

const pointAtUnitStart = (unit) => ({ offset: unit.start, row: unit.row, column: unit.column });
const pointAfterUnit = (unit) => ({ offset: unit.end, row: unit.row, column: unit.column + unit.width });
const pointAtRowEnd = (row) => ({ offset: row.end, row: row.index, column: row.width });
const pointWithinUnit = (unit, target) => (target === unit.start || (target > unit.start && target < unit.end) ? pointAtUnitStart(unit) : null);

export function cursorPointAt(layout, offset, length) {
  const target = Math.min(offset, length);
  let pending = null;
  for (const event of layout.events) {
    if (event.type === 'unit') {
      const within = pointWithinUnit(event, target);
      if (within) return within;
      if (target === event.end) pending = pointAfterUnit(event);
      continue;
    }
    if (target === event.end) {
      if (event.breakKind !== 'soft_wrap') return pointAtRowEnd(event);
      pending = null;
    } else if (pending && (pending.offset < event.end || event.breakKind !== 'soft_wrap')) {
      return pending;
    }
  }
  return { offset: target, row: 0, column: 0 };
}

function rowTarget(layout, rowIndex, preferred) {
  let first = null;
  let best = null;
  const consider = (point) => {
    first ??= point;
    if (point.column > preferred) return;
    if (!best || point.column > best.column || (point.column === best.column && point.offset > best.offset)) best = point;
  };
  for (const event of layout.events) {
    if (event.type === 'unit' && event.row === rowIndex) consider(pointAtUnitStart(event));
    if (event.type === 'row' && event.index === rowIndex) {
      if (event.breakKind !== 'soft_wrap') consider(pointAtRowEnd(event));
      break;
    }
  }
  return best ?? first;
}

export function verticalTarget(layout, cursor, length, direction, preferredColumn) {
  const point = cursorPointAt(layout, cursor, length);
  const preferred = preferredColumn ?? point.column;
  const row = direction === 'up' ? point.row - 1 : point.row + 1;
  const inRange = row >= 0 && row < layout.rows.length;
  return { target: inRange ? rowTarget(layout, row, preferred) : null, preferred, cursorRow: point.row, totalRows: layout.rows.length };
}

export function visibleWindow(cursorRow, totalRows, rowLimit) {
  if (totalRows === 0) return { firstRow: 0, rowCount: 0 };
  const count = Math.max(rowLimit, 1);
  const clamped = Math.min(cursorRow, totalRows - 1);
  const first = Math.max(clamped + 1 - count, 0);
  return { firstRow: first, rowCount: Math.min(count, totalRows - first) };
}

export function inputRowLimit(contentBottom) {
  return (contentBottom > 4 ? Math.floor(contentBottom / 2) : 0) + 1;
}

export function terminalColumn(point, cols) {
  if (cols === 0) return 1;
  return Math.min(cols, INPUT_PREFIX_WIDTH + point.column + 1);
}

export function advanceSelection(index, windowStart, count, delta, maxRows = 6) {
  if (count === 0) return { index, windowStart };
  let next = (index % count) + delta;
  if (next < 0) next = count - 1;
  if (next >= count) next = 0;
  return { index: next, windowStart: updateEdgeStart(windowStart, count, next, maxRows) };
}

export function updateEdgeStart(currentStart, count, selected, maxRows) {
  if (count === 0 || maxRows === 0 || count <= maxRows) return 0;
  const clamped = Math.min(selected, count - 1);
  let start = Math.min(currentStart, count - maxRows);
  if (clamped < start) start = clamped;
  else if (clamped >= start + maxRows) start = clamped - maxRows + 1;
  return start;
}

const ESC = '\x1b';
const PASTE_START = `${ESC}[200~`;
const PASTE_END = `${ESC}[201~`;
const MAX_CSI_LENGTH = 32;

const move = (kind, extend = false) => ({ name: 'move', kind, extend });
const named = (name) => ({ name });
const text = (value) => ({ name: 'text', text: value });

const modsOf = (value) => {
  const bits = Math.max((value || 1) - 1, 0);
  return { shift: (bits & 1) !== 0, alt: (bits & 2) !== 0, ctrl: (bits & 4) !== 0, super: (bits & 8) !== 0 };
};

const CONTROL_INTENTS = Object.freeze({
  1: move('line_start'),
  2: move('character_left'),
  3: named('ctrl-c'),
  4: named('ctrl-d'),
  5: move('line_end'),
  6: move('character_right'),
  8: named('backspace'),
  9: named('tab'),
  10: named('newline'),
  11: named('kill-line-end'),
  12: named('redraw'),
  13: named('submit'),
  14: named('history-next'),
  15: named('toggle-transcript'),
  16: named('open-model-picker'),
  18: named('history-search'),
  19: named('stash'),
  21: named('kill-line-start'),
  22: named('paste-image'),
  23: named('kill-word-left'),
  24: named('open-agents'),
  25: named('yank'),
  31: named('undo'),
  127: named('backspace'),
});

const ARROW_KEYS = Object.freeze({ A: 'up', B: 'down', C: 'right', D: 'left', H: 'home', F: 'end' });

const PLAIN_ARROWS = Object.freeze({
  up: named('cursor-up'),
  down: named('cursor-down'),
  right: move('character_right'),
  left: move('character_left'),
  home: move('line_start'),
  end: move('line_end'),
});

const SHIFT_ARROWS = Object.freeze({
  up: 'visual_up', down: 'visual_down', right: 'character_right', left: 'character_left', home: 'line_start', end: 'line_end',
});

const SUPER_ARROWS = Object.freeze({
  up: 'draft_start', down: 'draft_end', right: 'line_end', left: 'line_start', home: 'draft_start', end: 'draft_end',
});

const ALT_ARROWS = Object.freeze({
  up: 'paragraph_up', down: 'paragraph_down', right: 'word_right', left: 'word_left', home: 'line_start', end: 'line_end',
});

const CTRL_ARROWS = Object.freeze({
  up: 'visual_up', down: 'visual_down', right: 'word_right', left: 'word_left', home: 'draft_start', end: 'draft_end',
});

const WORD_EXTEND = Object.freeze({ right: 'word_right', left: 'word_left' });

function arrowIntent(key, mods) {
  const direction = ARROW_KEYS[key];
  if (mods.shift && (mods.alt || mods.ctrl) && WORD_EXTEND[direction]) return move(WORD_EXTEND[direction], true);
  if (mods.shift) return move(SHIFT_ARROWS[direction], true);
  if (mods.super) return move(SUPER_ARROWS[direction]);
  if (mods.alt) return move(ALT_ARROWS[direction]);
  if (mods.ctrl) return move(CTRL_ARROWS[direction]);
  return PLAIN_ARROWS[direction];
}

function tildeIntent(code, mods) {
  if (code === 1 || code === 7) return PLAIN_ARROWS.home;
  if (code === 4 || code === 8) return PLAIN_ARROWS.end;
  if (code === 5) return move('page_up');
  if (code === 6) return move('page_down');
  if (code !== 3) return null;
  if (mods.super) return named('kill-line-end');
  return mods.alt || mods.ctrl ? named('delete-word-right') : named('delete');
}

const KEYPAD_TEXT = Object.freeze({ 57409: '.', 57410: '/', 57411: '*', 57412: '-', 57413: '+', 57415: '=', 57416: ',' });
const KEYPAD_NAV = Object.freeze({ 57417: 'D', 57418: 'C', 57419: 'A', 57420: 'B', 57423: 'H', 57424: 'F' });

function keypadIntent(key, mods) {
  if (key >= 57399 && key <= 57408) return text(String(key - 57399));
  if (KEYPAD_TEXT[key]) return text(KEYPAD_TEXT[key]);
  if (key === 57414) return named('submit');
  if (key === 57426) return tildeIntent(3, mods);
  if (key === 57421) return move('page_up');
  if (key === 57422) return move('page_down');
  return KEYPAD_NAV[key] ? arrowIntent(KEYPAD_NAV[key], mods) : null;
}

function superLetterIntent(letter, mods) {
  if (letter === 'a') return named('select-all');
  if (letter === 'c') return named('copy');
  if (letter === 'x') return named('cut');
  if (letter === 'z') return named(mods.shift ? 'redo' : 'undo');
  return letter === 'r' ? named('open-sessions') : null;
}

const CTRL_SHIFT_EXTEND = Object.freeze({ a: 'line_start', b: 'character_left', e: 'line_end', f: 'character_right' });

function ctrlLetterIntent(letter, mods) {
  if (mods.shift) return CTRL_SHIFT_EXTEND[letter] ? move(CTRL_SHIFT_EXTEND[letter], true) : null;
  if (letter === 'o' && !mods.alt) return named('toggle-transcript');
  return CONTROL_INTENTS[letter.charCodeAt(0) - 96] ?? null;
}

function altLetterIntent(letter, mods) {
  if (letter === 'b') return move('word_left', mods.shift);
  if (letter === 'f') return move('word_right', mods.shift);
  return letter === 'd' && !mods.shift ? named('delete-word-right') : null;
}

function letterIntent(letter, mods) {
  if (mods.super) return superLetterIntent(letter, mods);
  if (mods.ctrl) return ctrlLetterIntent(letter, mods);
  if (mods.alt) return altLetterIntent(letter, mods);
  return text(mods.shift ? letter.toUpperCase() : letter);
}

function enterIntent(mods) {
  if (mods.ctrl) return named('submit');
  return mods.shift || mods.alt ? named('newline') : named('submit');
}

function backspaceIntent(mods) {
  if (mods.super) return named('kill-line-start');
  return mods.alt || mods.ctrl ? named('delete-word-left') : named('backspace');
}

function specialKeyIntent(key, mods) {
  if (key === 27) return mods.shift || mods.alt || mods.ctrl || mods.super ? null : named('escape');
  if (key === 13) return enterIntent(mods);
  if (key === 9) return mods.shift ? named('toggle-plan') : named('tab');
  if (key === 127) return backspaceIntent(mods);
  if (key === 57352) return arrowIntent('A', mods);
  if (key === 57353) return arrowIntent('B', mods);
  return undefined;
}

function printableIntent(key, mods) {
  if (key === 32) return mods.ctrl || mods.alt || mods.super ? null : text(' ');
  if (key >= 97 && key <= 122) return letterIntent(String.fromCharCode(key), mods);
  if (key === 95 && mods.ctrl) return CONTROL_INTENTS[31];
  if (key < 32 || (key >= 57344 && key <= 63743)) return null;
  return mods.ctrl || mods.alt || mods.super ? null : text(String.fromCodePoint(key));
}

function kittyIntent(params) {
  const key = params[0]?.[0] ?? 0;
  const modsField = params[1] ?? [];
  if (modsField[1] === 3) return null;
  const mods = modsOf(modsField[0]);
  const special = specialKeyIntent(key, mods);
  if (special !== undefined) return special;
  if (key >= 57399 && key <= 57426) return keypadIntent(key, mods);
  return printableIntent(key, mods);
}

function modifyOtherKeysIntent(params) {
  return kittyIntent([[params[2]?.[0] ?? 0], [params[1]?.[0] ?? 1]]);
}

function parseParams(body) {
  return body.split(';').map((part) => part.split(':').map((piece) => (piece === '' ? 0 : Number.parseInt(piece, 10) || 0)));
}

function csiIntent(body, final, forceAlt = false) {
  if (body.startsWith('<') || (final === 'M' && body === '')) return null;
  const params = parseParams(body);
  const mods = { ...modsOf(params[1]?.[0]), alt: forceAlt || modsOf(params[1]?.[0]).alt };
  if (ARROW_KEYS[final]) return arrowIntent(final, mods);
  if (final === 'Z') return named('toggle-plan');
  if (final === 'u') return kittyIntent(params);
  if (final !== '~') return null;
  if (params[0][0] === 27) return modifyOtherKeysIntent(params);
  return tildeIntent(params[0][0], mods);
}

const SS3_KEYPAD = Object.freeze({ l: ',', n: '.', j: '*', k: '+', m: '-', o: '/', X: '=' });

function ss3Intent(char) {
  if (ARROW_KEYS[char]) return arrowIntent(char, modsOf(1));
  if (char >= 'p' && char <= 'y') return text(String(char.charCodeAt(0) - 112));
  if (char === 'M') return named('submit');
  return SS3_KEYPAD[char] ? text(SS3_KEYPAD[char]) : null;
}

function scanCsi(data, start) {
  let i = start + 2;
  while (i < data.length && i - start <= MAX_CSI_LENGTH) {
    const code = data.charCodeAt(i);
    if (code >= 0x40 && code <= 0x7e) return { end: i + 1, body: data.slice(start + 2, i), final: data[i] };
    i += 1;
  }
  return i - start > MAX_CSI_LENGTH ? { end: i, body: '', final: '' } : null;
}

const ESC_PREFIX_INTENTS = Object.freeze({
  b: move('word_left'),
  f: move('word_right'),
  d: named('delete-word-right'),
  '\x7f': named('delete-word-left'),
  '\b': named('delete-word-left'),
  '\r': named('newline'),
  '\n': named('newline'),
});

export function createKeyParser() {
  let pending = '';
  let paste = null;
  let parsed = [];

  function takePaste(data, index) {
    const end = data.indexOf(PASTE_END, index);
    if (end < 0) {
      paste += data.slice(index);
      return data.length;
    }
    const body = paste + data.slice(index, end);
    paste = null;
    parsed.push({ name: 'paste', text: body });
    return end + PASTE_END.length;
  }

  function escapeAt(data, i) {
    if (data.startsWith(PASTE_START, i)) {
      paste = '';
      return takePaste(data, i + PASTE_START.length);
    }
    const next = data[i + 1];
    if (next === undefined) {
      parsed.push(named('escape'));
      return i + 1;
    }
    if (next === '[') return csiAt(data, i);
    if (next === 'O' && data[i + 2] !== undefined) {
      const intent = ss3Intent(data[i + 2]);
      if (intent) parsed.push(intent);
      return i + 3;
    }
    if (next === ESC && data[i + 2] === '[') return metaCsiAt(data, i + 1);
    if (next === ESC) {
      parsed.push(named('escape'));
      return i + 1;
    }
    const prefixed = ESC_PREFIX_INTENTS[next];
    if (prefixed) parsed.push(prefixed);
    return i + 2;
  }

  function csiAt(data, i) {
    const csi = scanCsi(data, i);
    if (!csi) {
      pending = data.slice(i);
      return data.length;
    }
    if (csi.final === 'M' && csi.body === '') return Math.min(csi.end + 3, data.length);
    const intent = csiIntent(csi.body, csi.final);
    if (intent) parsed.push(intent);
    return csi.end;
  }

  function metaCsiAt(data, i) {
    const csi = scanCsi(data, i);
    if (!csi) return i + 1;
    const intent = csiIntent(csi.body, csi.final, true);
    if (intent) parsed.push(intent);
    return csi.end;
  }

  function plainRun(data, i) {
    let end = i;
    while (end < data.length) {
      const code = data.charCodeAt(end);
      if (code < 0x20 || code === 0x7f) break;
      end += 1;
    }
    if (end > i) {
      parsed.push(text(data.slice(i, end)));
      return end;
    }
    const intent = CONTROL_INTENTS[data.charCodeAt(i)];
    if (intent) parsed.push(intent);
    return i + 1;
  }

  return {
    parse(chunk) {
      parsed = [];
      const data = pending + chunk;
      pending = '';
      let i = paste === null ? 0 : takePaste(data, 0);
      while (i < data.length) i = data[i] === ESC ? escapeAt(data, i) : plainRun(data, i);
      return parsed;
    },
  };
}

const CTRL_C_WINDOW_MS = 3000;
const CTRL_D_WINDOW_MS = 800;
const ESC_INTERRUPT_WINDOW_MS = 1000;
const ESC_UNDO_WINDOW_MS = 600;
const UNDO_LIMIT = 100;
const LARGE_PASTE_THRESHOLD = 1000;
const DEFAULT_MAX_HISTORY = 500;
const STASH_NOTICE = 'Draft stashed. Press Ctrl+S on an empty prompt to bring it back.';
export const NO_HISTORY_MATCH_NOTICE = 'No earlier prompt contains that text.';
export const DEFAULT_PROMPT = '┃ ';
export const DEFAULT_PROMPT_HIDDEN_ABOVE = '┃↑';

const PASSTHROUGH = Object.freeze({
  redraw: 'redraw',
  'toggle-plan': 'toggle-plan-mode',
  'toggle-transcript': 'toggle-transcript',
  'open-model-picker': 'open-model-picker',
  'open-agents': 'open-agents',
  'open-sessions': 'open-sessions',
  'paste-image': 'paste-image',
});

const COLLAPSE_EDGE = Object.freeze({ character_left: 'start', word_left: 'start', character_right: 'end', word_right: 'end' });
const ARM_KEEPERS = Object.freeze({ 'ctrl-c': 'ctrlC', 'ctrl-d': 'ctrlD', escape: 'esc' });

const countLines = (text) => {
  if (text.length === 0) return 0;
  const lines = text.split('\n').length;
  return text.endsWith('\n') && lines > 1 ? lines - 1 : lines;
};

export const pastePlaceholder = (id, lineCount) => `[Pasted text #${id}, ${lineCount} ${lineCount === 1 ? 'line' : 'lines'}]`;

const shiftSpan = (span, delta) => ({ ...span, start: span.start + delta, end: span.end + delta });
const isBlank = (value) => /^[ \t\r\n]*$/.test(value);
const lowerAscii = (value) => value.replace(/[A-Z]/g, (char) => char.toLowerCase());

function expandSpans(text, spans) {
  let out = '';
  let at = 0;
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    out += text.slice(at, span.start) + span.full;
    at = span.end;
  }
  return out + text.slice(at);
}

function navigationTarget(index, count, delta) {
  if (count === 0 || (index !== null && index >= count)) return { kind: 'unchanged' };
  if (delta < 0) {
    if (index === null) return { kind: 'entry', index: count - 1 };
    return index === 0 ? { kind: 'unchanged' } : { kind: 'entry', index: index - 1 };
  }
  if (index === null) return { kind: 'unchanged' };
  return index + 1 < count ? { kind: 'entry', index: index + 1 } : { kind: 'draft' };
}

class Editor {
  constructor({ history = [], cols = 80, maxHistory = DEFAULT_MAX_HISTORY, clock = () => Date.now() } = {}) {
    this.cols = cols;
    this.maxHistory = maxHistory;
    this.clock = clock;
    this.parser = createKeyParser();
    this.busy = false;
    this.queued = 0;
    this.kill = null;
    this.stash = null;
    this.arms = { ctrlC: null, ctrlD: null, escInterrupt: null, escUndo: null };
    this.now = 0;
    this.setHistory(history);
    this.reset();
  }

  reset() {
    this.text = '';
    this.cursor = 0;
    this.anchor = null;
    this.spans = [];
    this.nextPasteId = 1;
    this.preferredColumn = null;
    this.undoStack = [];
    this.redoStack = [];
    this.historyIndex = null;
    this.draft = null;
    this.slashIndex = 0;
    this.slashWindow = 0;
    this.slashDismissed = false;
  }

  setHistory(list) {
    this.entries = list.map((text) => ({ text, spans: [] }));
    this.historyIndex = null;
    this.draft = null;
  }

  setBusy(busy) {
    this.busy = busy;
    this.arms.escInterrupt = null;
  }

  setQueued(count) {
    this.queued = count;
  }

  resize(cols) {
    this.cols = cols;
  }

  setFiles(files) {
    this.files = files;
  }

  completeFile(out) {
    const before = this.text.slice(0, this.cursor);
    const token = /(^|\s)@([^\s]*)$/.exec(before);
    if (!token) return false;
    const again = this.pick && this.pick.inserted === token[2];
    const partial = again ? this.pick.partial : token[2];
    const hits = (this.files ?? []).filter((file) => file.includes(partial)).sort((a, b) => Number(b.startsWith(partial)) - Number(a.startsWith(partial)) || a.length - b.length);
    if (!hits.length) return false;
    const index = again ? (this.pick.index + 1) % hits.length : 0;
    this.replace(this.cursor - token[2].length, this.cursor, hits[index]);
    this.pick = { partial, index, inserted: hits[index] };
    return true;
  }

  setText(text) {
    this.reset();
    this.text = text;
    this.cursor = text.length;
  }

  signature() {
    return [this.text, this.cursor, this.anchor, this.slashIndex, this.slashDismissed, ...Object.values(this.arms)].join('\u0000');
  }

  feed(data, nowMs) {
    this.now = nowMs ?? this.clock();
    const before = this.signature();
    const actions = [];
    for (const intent of this.parser.parse(data)) {
      this.disarmExcept(intent.name);
      this.dispatch(intent, actions);
    }
    return { actions, changed: this.signature() !== before };
  }

  disarmExcept(name) {
    const keep = ARM_KEEPERS[name];
    if (keep !== 'ctrlC') this.arms.ctrlC = null;
    if (keep !== 'ctrlD') this.arms.ctrlD = null;
    if (keep !== 'esc') {
      this.arms.escInterrupt = null;
      this.arms.escUndo = null;
    }
  }

  dispatch(intent, out) {
    if (PASSTHROUGH[intent.name]) {
      out.push({ type: PASSTHROUGH[intent.name] });
      return;
    }
    const handler = INTENT_HANDLERS[intent.name];
    if (handler) handler(this, intent, out);
  }

  selection() {
    if (this.anchor === null || this.anchor === this.cursor) return null;
    return { start: Math.min(this.anchor, this.cursor), end: Math.max(this.anchor, this.cursor) };
  }

  entityEndingAt(offset) {
    return this.spans.find((span) => span.end === offset && span.end > span.start) ?? null;
  }

  entityStartingAt(offset) {
    return this.spans.find((span) => span.start === offset && span.end > span.start) ?? null;
  }

  apply(start, end, block) {
    const delta = block.text.length - (end - start);
    const kept = this.spans.filter((span) => span.end <= start || span.start >= end).map((span) => (span.start >= end ? shiftSpan(span, delta) : span));
    this.spans = [...kept, ...block.spans.map((span) => shiftSpan(span, start))].sort((a, b) => a.start - b.start);
    this.text = this.text.slice(0, start) + block.text + this.text.slice(end);
  }

  replace(start, end, insert, insertSpans = [], cursorAfter = start + insert.length) {
    if (start === end && insert === '') return;
    const removed = { text: this.text.slice(start, end), spans: this.spansWithin(start, end) };
    const inserted = { text: insert, spans: insertSpans };
    this.apply(start, end, inserted);
    this.undoStack.push({ start, removed, inserted, before: this.cursor, after: cursorAfter });
    if (this.undoStack.length > UNDO_LIMIT) this.undoStack.shift();
    this.redoStack = [];
    this.cursor = cursorAfter;
    this.anchor = null;
    this.afterEdit();
  }

  afterEdit() {
    this.preferredColumn = null;
    this.slashIndex = 0;
    this.slashWindow = 0;
    this.slashDismissed = false;
  }

  typeText(value) {
    const selected = this.selection();
    const start = selected ? selected.start : this.cursor;
    this.replace(start, selected ? selected.end : this.cursor, value);
  }

  pasteText(raw) {
    const clean = raw.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
    if (clean.length === 0) return;
    if (Array.from(clean).length <= LARGE_PASTE_THRESHOLD) {
      this.typeText(clean);
      return;
    }
    const label = pastePlaceholder(this.nextPasteId, countLines(clean));
    const span = { start: 0, end: label.length, id: this.nextPasteId, full: clean };
    this.nextPasteId += 1;
    const selected = this.selection();
    this.replace(selected ? selected.start : this.cursor, selected ? selected.end : this.cursor, label, [span]);
  }

  moveTo(offset, extend) {
    if (extend) {
      this.anchor ??= this.cursor;
      this.cursor = offset;
      if (this.anchor === this.cursor) this.anchor = null;
      return;
    }
    this.anchor = null;
    this.cursor = offset;
  }

  wordLeftTarget() {
    let offset = this.cursor;
    for (const wantWord of [true, false]) {
      while (offset > 0) {
        const entity = this.entityEndingAt(offset);
        if (entity) return entity.start;
        const previous = previousCharacterStart(this.text, offset);
        if (isWordCharacter(this.text.codePointAt(previous)) === wantWord) break;
        offset = previous;
      }
    }
    return offset;
  }

  wordRightTarget() {
    let offset = this.cursor;
    while (offset < this.text.length) {
      const entity = this.entityStartingAt(offset);
      if (entity) return entity.end;
      if (isWordCharacter(this.text.codePointAt(offset))) break;
      offset = nextCharacterEnd(this.text, offset);
    }
    while (offset < this.text.length && !this.entityStartingAt(offset) && isWordCharacter(this.text.codePointAt(offset))) {
      offset = nextCharacterEnd(this.text, offset);
    }
    return offset;
  }

  motionTarget(kind) {
    const { text, cursor } = this;
    switch (kind) {
      case 'character_left': return cursor === 0 ? null : (this.entityEndingAt(cursor)?.start ?? previousCharacterStart(text, cursor));
      case 'character_right': return cursor >= text.length ? null : (this.entityStartingAt(cursor)?.end ?? nextCharacterEnd(text, cursor));
      case 'draft_start': return 0;
      case 'draft_end': return text.length;
      case 'line_start': return logicalLineStart(text, cursor);
      case 'line_end': return logicalLineEnd(text, cursor);
      case 'paragraph_up': return previousParagraphStart(text, cursor);
      case 'paragraph_down': return nextParagraphStart(text, cursor);
      case 'word_left': return cursor === 0 ? null : this.wordLeftTarget();
      case 'word_right': return cursor >= text.length ? null : this.wordRightTarget();
      default: return null;
    }
  }

  moveIntent({ kind, extend }, out) {
    if (kind === 'page_up' || kind === 'page_down') {
      out.push({ type: kind === 'page_up' ? 'page-up' : 'page-down' });
      return;
    }
    if (kind === 'visual_up' || kind === 'visual_down') {
      this.moveVisual(kind === 'visual_up' ? 'up' : 'down', extend);
      return;
    }
    this.preferredColumn = null;
    const selected = this.selection();
    if (!extend && selected && COLLAPSE_EDGE[kind]) {
      this.moveTo(COLLAPSE_EDGE[kind] === 'start' ? selected.start : selected.end, false);
      return;
    }
    const target = this.motionTarget(kind);
    if (target !== null) this.moveTo(target, extend);
  }

  layout() {
    return layoutText(this.text, this.cols, this.spans);
  }

  moveVisual(direction, extend) {
    const vertical = verticalTarget(this.layout(), this.cursor, this.text.length, direction, this.preferredColumn);
    if (!vertical.target) return false;
    this.moveTo(vertical.target.offset, extend);
    this.preferredColumn = vertical.preferred;
    return true;
  }

  slashMenu() {
    if (this.slashDismissed) return null;
    const prefix = slashCompletionPrefix(this.text);
    if (prefix === null) return null;
    const items = slashCompletions(prefix);
    if (items.length === 0) return null;
    return { prefix, items, index: this.slashIndex % items.length, windowStart: this.slashWindow };
  }

  moveSlash(delta) {
    const menu = this.slashMenu();
    if (!menu) return false;
    const next = advanceSelection(this.slashIndex, this.slashWindow, menu.items.length, delta);
    this.slashIndex = next.index;
    this.slashWindow = next.windowStart;
    return true;
  }

  cursorUp(out) {
    if (this.moveSlash(-1)) return;
    if (this.moveVisual('up', false)) return;
    if (this.cursor > 0) {
      this.preferredColumn = null;
      this.moveTo(0, false);
    } else if (this.text.length === 0 && this.queued > 0) {
      out.push({ type: 'retract-steer' });
    } else {
      this.navigateHistory(-1);
    }
  }

  cursorDown() {
    if (this.moveSlash(1)) return;
    if (this.moveVisual('down', false)) return;
    if (this.cursor < this.text.length) {
      this.preferredColumn = null;
      this.moveTo(this.text.length, false);
    } else {
      this.navigateHistory(1);
    }
  }

  deleteRange(range) {
    if (!range) return;
    this.replace(range.start, range.end, '');
  }

  characterLeftRange() {
    if (this.cursor === 0) return null;
    const entity = this.spans.find((span) => span.start < this.cursor && this.cursor <= span.end);
    if (entity) return { start: entity.start, end: entity.end };
    return { start: previousCharacterStart(this.text, this.cursor), end: this.cursor };
  }

  characterRightRange() {
    if (this.cursor >= this.text.length) return null;
    const entity = this.spans.find((span) => span.start <= this.cursor && this.cursor < span.end);
    if (entity) return { start: entity.start, end: entity.end };
    return { start: this.cursor, end: nextCharacterEnd(this.text, this.cursor) };
  }

  wordLeftRange() {
    if (this.cursor === 0) return null;
    const entity = this.spans.find((span) => span.start < this.cursor && this.cursor <= span.end);
    if (entity) return { start: entity.start, end: entity.end };
    const start = this.wordLeftTarget();
    return start === this.cursor ? null : { start, end: this.cursor };
  }

  wordRightRange() {
    if (this.cursor >= this.text.length) return null;
    const entity = this.spans.find((span) => span.start <= this.cursor && this.cursor < span.end);
    if (entity) return { start: entity.start, end: entity.end };
    let end = this.cursor;
    while (end < this.text.length && isWordCharacter(this.text.codePointAt(end))) end += cpLength(this.text.codePointAt(end));
    while (end < this.text.length && !this.entityStartingAt(end) && !isWordCharacter(this.text.codePointAt(end))) end += cpLength(this.text.codePointAt(end));
    return end === this.cursor ? null : { start: this.cursor, end };
  }

  deleteWith(rangeOf) {
    this.preferredColumn = null;
    this.deleteRange(this.selection() ?? rangeOf.call(this));
  }

  whitespaceWordLeftStart(lineStart) {
    const isSpace = (offset) => isWhitespaceAt(this.text, offset);
    let start = this.cursor;
    while (start > lineStart && isSpace(previousCharacterStart(this.text, start))) start = previousCharacterStart(this.text, start);
    while (start > lineStart) {
      const entity = this.entityEndingAt(start);
      if (entity) return entity.start;
      const previous = previousCharacterStart(this.text, start);
      if (isSpace(previous)) break;
      start = previous;
    }
    return start;
  }

  killRange(kind) {
    const selected = this.selection();
    if (selected) return selected;
    const lineStart = logicalLineStart(this.text, this.cursor);
    const lineEnd = logicalLineEnd(this.text, this.cursor);
    if (kind === 'word') return { start: this.whitespaceWordLeftStart(lineStart), end: this.cursor };
    if (kind === 'line-start') return { start: this.cursor === lineStart && lineStart > 0 ? lineStart - 1 : lineStart, end: this.cursor };
    return { start: this.cursor, end: this.cursor === lineEnd && lineEnd < this.text.length ? lineEnd + 1 : lineEnd };
  }

  killWith(kind) {
    this.preferredColumn = null;
    const range = this.killRange(kind);
    if (range.start >= range.end) return;
    this.kill = { text: this.text.slice(range.start, range.end), spans: this.spansWithin(range.start, range.end) };
    this.replace(range.start, range.end, '');
  }

  yank() {
    if (!this.kill) return;
    const selected = this.selection();
    const start = selected ? selected.start : this.cursor;
    this.replace(start, selected ? selected.end : this.cursor, this.kill.text, this.kill.spans);
  }

  undo() {
    const entry = this.undoStack.pop();
    if (!entry) return;
    this.apply(entry.start, entry.start + entry.inserted.text.length, entry.removed);
    this.cursor = entry.before;
    this.anchor = null;
    this.redoStack.push(entry);
    this.afterEdit();
  }

  redo() {
    const entry = this.redoStack.pop();
    if (!entry) return;
    this.apply(entry.start, entry.start + entry.removed.text.length, entry.inserted);
    this.cursor = entry.after;
    this.anchor = null;
    this.undoStack.push(entry);
    this.afterEdit();
  }

  expanded() {
    return expandSpans(this.text, this.spans);
  }

  selectAll() {
    this.anchor = this.text.length === 0 ? null : 0;
    this.cursor = this.text.length;
  }

  spansWithin(start, end) {
    return this.spans.filter((span) => span.start >= start && span.end <= end).map((span) => shiftSpan(span, -start));
  }

  copySelection(out, cut) {
    const selected = this.selection();
    if (!selected) return;
    out.push({ type: cut ? 'cut' : 'copy', text: expandSpans(this.text.slice(selected.start, selected.end), this.spansWithin(selected.start, selected.end)) });
    if (cut) this.replace(selected.start, selected.end, '');
  }

  recordHistory(text, spans) {
    const last = this.entries[this.entries.length - 1];
    if (last && last.text === text && last.spans.length === spans.length) return;
    this.entries.push({ text, spans });
    while (this.entries.length > this.maxHistory) this.entries.shift();
  }

  moveToHistory(target) {
    if (target.kind === 'unchanged') return;
    const entering = this.historyIndex === null;
    if (entering) this.draft = { text: this.text, spans: this.spans };
    const source = target.kind === 'draft' ? this.draft : this.entries[target.index];
    this.text = source.text;
    this.spans = source.spans.map((span) => ({ ...span }));
    this.cursor = this.text.length;
    this.anchor = null;
    this.afterEdit();
    this.historyIndex = target.kind === 'draft' ? null : target.index;
    if (target.kind === 'draft') this.draft = null;
  }

  navigateHistory(delta) {
    this.moveToHistory(navigationTarget(this.historyIndex, this.entries.length, delta));
  }

  searchHistory(out) {
    const query = this.historyIndex === null ? this.text : (this.draft?.text ?? '');
    let index = Math.min(this.historyIndex ?? this.entries.length, this.entries.length);
    while (index > 0) {
      index -= 1;
      if (query.length === 0 || lowerAscii(this.entries[index].text).includes(lowerAscii(query))) {
        if (index !== this.historyIndex) this.moveToHistory({ kind: 'entry', index });
        return;
      }
    }
    out.push({ type: 'notice', text: NO_HISTORY_MATCH_NOTICE });
  }

  stashDraft(out) {
    if (this.text.length > 0) {
      this.stash = { text: this.text, cursor: this.cursor, anchor: this.anchor, spans: this.spans, nextPasteId: this.nextPasteId };
      this.reset();
      out.push({ type: 'notice', text: STASH_NOTICE });
      return;
    }
    if (!this.stash) return;
    const saved = this.stash;
    this.stash = null;
    Object.assign(this, { text: saved.text, cursor: saved.cursor, anchor: saved.anchor, spans: saved.spans, nextPasteId: saved.nextPasteId });
  }

  tab(out) {
    if (this.completeFile(out)) return;
    const bare = this.text.trim();
    if (this.cursor === this.text.length && bare === '/model') {
      out.push({ type: 'open-model-picker' });
      return;
    }
    if (this.cursor === this.text.length && bare === '/effort') {
      out.push({ type: 'open-effort-picker' });
      return;
    }
    const menu = this.slashMenu();
    if (!menu) return;
    const completion = menu.items[menu.index].text;
    this.replace(0, this.text.length, slashCompletionHasArgs(completion) ? `${completion} ` : completion);
  }

  submit(out) {
    const backslash = this.cursor > 0 && this.text[this.cursor - 1] === '\\';
    if (backslash) {
      this.replace(this.cursor - 1, this.cursor, '\n', [], this.cursor);
      return;
    }
    const expanded = this.expanded();
    if (isBlank(expanded)) {
      this.reset();
      return;
    }
    const submission = resolveSubmission(expanded, { selectedIndex: this.slashIndex, pickerDismissed: this.slashDismissed });
    const recorded = submission.kind === 'prompt' ? { text: this.text, spans: this.spans } : { text: [submission.name, submission.args].filter(Boolean).join(' '), spans: [] };
    this.recordHistory(recorded.text, recorded.spans);
    const steering = this.busy && submission.kind === 'prompt';
    out.push(steering ? { type: 'steer', text: expanded } : { type: 'submit', text: expanded, submission });
    this.reset();
  }

  ctrlC(out) {
    if (this.busy && this.text.length > 0) {
      this.reset();
      return;
    }
    if (this.arms.ctrlC !== null && this.now - this.arms.ctrlC < CTRL_C_WINDOW_MS) {
      this.arms.ctrlC = null;
      out.push({ type: 'exit' });
      return;
    }
    this.arms.ctrlC = this.now;
    if (this.busy) out.push({ type: 'interrupt' });
    else if (this.text.length > 0) this.reset();
  }

  ctrlD(out) {
    if (this.text.length > 0) {
      this.deleteWith(this.characterRightRange);
      return;
    }
    if (this.busy) return;
    if (this.arms.ctrlD !== null && this.now - this.arms.ctrlD <= CTRL_D_WINDOW_MS) {
      this.arms.ctrlD = null;
      out.push({ type: 'exit' });
      return;
    }
    this.arms.ctrlD = this.now;
  }

  escape(out) {
    if (this.slashMenu()) {
      this.slashDismissed = true;
      return;
    }
    if (this.busy) {
      this.escapeWhileBusy(out);
      return;
    }
    if (this.arms.escUndo !== null && this.now - this.arms.escUndo < ESC_UNDO_WINDOW_MS) {
      this.arms.escUndo = null;
      out.push({ type: 'open-undo-selector' });
      return;
    }
    this.arms.escUndo = this.now;
  }

  escapeWhileBusy(out) {
    if (this.arms.escInterrupt !== null && this.now - this.arms.escInterrupt <= ESC_INTERRUPT_WINDOW_MS) {
      this.arms.escInterrupt = null;
      out.push({ type: 'interrupt' });
      return;
    }
    this.arms.escInterrupt = this.now;
  }

  remaining(armedAt, window, inclusive) {
    if (armedAt === null) return null;
    const left = window - (this.now - armedAt);
    return left > 0 || (inclusive && left === 0) ? left : null;
  }

  pending() {
    const ctrlC = this.remaining(this.arms.ctrlC, CTRL_C_WINDOW_MS, false);
    const ctrlD = this.busy ? null : this.remaining(this.arms.ctrlD, CTRL_D_WINDOW_MS, true);
    const escInterrupt = this.busy ? this.remaining(this.arms.escInterrupt, ESC_INTERRUPT_WINDOW_MS, true) : null;
    const escUndo = this.remaining(this.arms.escUndo, ESC_UNDO_WINDOW_MS, false);
    const left = [ctrlC, ctrlD, escInterrupt, escUndo].filter((value) => value !== null);
    return { ctrlC: ctrlC !== null, ctrlD: ctrlD !== null, escInterrupt: escInterrupt !== null, escUndo: escUndo !== null, expiresInMs: left.length ? Math.min(...left) : null };
  }

  state(nowMs) {
    if (nowMs !== undefined) this.now = nowMs;
    const pending = this.pending();
    return {
      text: this.text,
      cursor: this.cursor,
      selection: this.selection(),
      cols: this.cols,
      busy: this.busy,
      queued: this.queued,
      historyIndex: this.historyIndex,
      history: this.entries.map((entry) => expandSpans(entry.text, entry.spans)),
      stashed: this.stash !== null,
      slashMenu: this.slashMenu(),
      ctrlCPending: pending.ctrlC,
      ctrlDPending: pending.ctrlD,
      escInterruptArmed: pending.escInterrupt,
      escUndoArmed: pending.escUndo,
      escClearArmed: false,
      expiresInMs: pending.expiresInMs,
    };
  }

  rowContent(row, units, selected) {
    let out = '';
    let open = false;
    for (const unit of units) {
      const hot = selected !== null && unit.start >= selected.start && unit.end <= selected.end;
      if (hot && !open) out += '\x1b[7m';
      if (!hot && open) out += '\x1b[0m';
      open = hot;
      out += unit.kind === 'tab' ? ' '.repeat(unit.width) : this.unitText(unit);
    }
    const tail = open ? '\x1b[0m' : '';
    return out + tail + (INPUT_PREFIX_WIDTH + row.width < this.cols ? '\x1b[K' : '');
  }

  unitText(unit) {
    const raw = this.text.slice(unit.start, unit.end);
    const first = raw.codePointAt(0);
    return first < 0x20 || first === 0x7f ? '' : raw;
  }

  render({ prompt = DEFAULT_PROMPT, promptHiddenAbove = DEFAULT_PROMPT_HIDDEN_ABOVE, continuation = prompt, cols = this.cols, rows: terminalRows, rowLimit } = {}) {
    this.cols = cols;
    const layout = this.layout();
    const point = cursorPointAt(layout, this.cursor, this.text.length);
    const limit = rowLimit ?? (terminalRows === undefined ? Infinity : inputRowLimit(terminalRows));
    const window = visibleWindow(point.row, layout.rows.length, limit);
    const selected = this.selection();
    const lines = [];
    for (let index = window.firstRow; index < window.firstRow + window.rowCount; index += 1) {
      const units = layout.units.filter((unit) => unit.row === index);
      lines.push(this.rowContent(layout.rows[index], units, selected));
    }
    const prefixes = lines.map((_, index) => (index === 0 ? (window.firstRow > 0 ? promptHiddenAbove : prompt) : continuation));
    const prefixWidth = visibleWidthIgnoringAnsi(prefixes[0] ?? prompt);
    return {
      rows: lines,
      text: lines.map((line, index) => prefixes[index] + line).join('\r\n'),
      hiddenAbove: window.firstRow,
      totalRows: layout.rows.length,
      cursorRow: point.row - window.firstRow,
      cursorCol: Math.min(cols, prefixWidth + point.column + 1),
    };
  }
}

const INTENT_HANDLERS = Object.freeze({
  text: (editor, intent) => editor.typeText(intent.text),
  paste: (editor, intent) => editor.pasteText(intent.text),
  move: (editor, intent, out) => editor.moveIntent(intent, out),
  'cursor-up': (editor, intent, out) => editor.cursorUp(out),
  'cursor-down': (editor) => editor.cursorDown(),
  newline: (editor) => editor.typeText('\n'),
  backspace: (editor) => editor.deleteWith(editor.characterLeftRange),
  delete: (editor) => editor.deleteWith(editor.characterRightRange),
  'delete-word-left': (editor) => editor.deleteWith(editor.wordLeftRange),
  'delete-word-right': (editor) => editor.deleteWith(editor.wordRightRange),
  'kill-word-left': (editor) => editor.killWith('word'),
  'kill-line-start': (editor) => editor.killWith('line-start'),
  'kill-line-end': (editor) => editor.killWith('line-end'),
  yank: (editor) => editor.yank(),
  undo: (editor) => editor.undo(),
  redo: (editor) => editor.redo(),
  'select-all': (editor) => editor.selectAll(),
  copy: (editor, intent, out) => editor.copySelection(out, false),
  cut: (editor, intent, out) => editor.copySelection(out, true),
  submit: (editor, intent, out) => editor.submit(out),
  tab: (editor, intent, out) => editor.tab(out),
  escape: (editor, intent, out) => editor.escape(out),
  'ctrl-c': (editor, intent, out) => editor.ctrlC(out),
  'ctrl-d': (editor, intent, out) => editor.ctrlD(out),
  'history-next': (editor) => editor.navigateHistory(1),
  'history-search': (editor, intent, out) => editor.searchHistory(out),
  stash: (editor, intent, out) => editor.stashDraft(out),
});

export function createEditor(options = {}) {
  const editor = new Editor(options);
  return {
    feed: (data, nowMs) => editor.feed(data, nowMs),
    state: (nowMs) => editor.state(nowMs),
    render: (renderOptions) => editor.render(renderOptions),
    setHistory: (list) => editor.setHistory(list),
    setBusy: (busy) => editor.setBusy(busy),
    setQueued: (count) => editor.setQueued(count),
    setText: (text) => editor.setText(text),
    setFiles: (files) => editor.setFiles(files),
    resize: (cols) => editor.resize(cols),
  };
}
