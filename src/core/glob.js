export const MAX_PATTERN_BYTES = 4096;

export const DEFAULT_SKIPPED_NAMES = ['.git', '.zig-cache', 'zig-out', 'node_modules', '.next', 'dist', 'build', 'coverage'];

export const matchSegment = (pattern, candidate) => {
  let p = 0;
  let c = 0;
  let starP = -1;
  let starC = 0;
  while (c < candidate.length) {
    if (p < pattern.length) {
      const token = pattern[p];
      if (token === '*') {
        while (p < pattern.length && pattern[p] === '*') p += 1;
        if (p === pattern.length) return true;
        starP = p;
        starC = c;
        continue;
      }
      if (token === '?' || token === candidate[c]) {
        if (candidate[c] === '/') return false;
        p += 1;
        c += 1;
        continue;
      }
    }
    if (starP === -1) return false;
    starC += 1;
    c = starC;
    p = starP;
  }
  while (p < pattern.length && pattern[p] === '*') p += 1;
  return p === pattern.length;
};

const isDoubleStar = (segment) => segment === '**';

const splitSegments = (path) => {
  const segments = [];
  let rest = path;
  while (rest.length > 0) {
    const slash = rest.indexOf('/');
    if (slash === -1) {
      segments.push(rest);
      break;
    }
    segments.push(rest.slice(0, slash));
    rest = rest.slice(slash + 1);
  }
  return segments;
};

const matchSegmented = (patternSegments, candidate) => {
  const count = patternSegments.length;
  let previous = new Array(count + 1).fill(false);
  previous[0] = true;
  for (let index = 0; index < count; index++) previous[index + 1] = previous[index] && isDoubleStar(patternSegments[index]);
  for (const segment of splitSegments(candidate)) {
    const current = new Array(count + 1).fill(false);
    for (let index = 0; index < count; index++) {
      current[index + 1] = isDoubleStar(patternSegments[index]) ? current[index] || previous[index + 1] : previous[index] && matchSegment(patternSegments[index], segment);
    }
    previous = current;
  }
  return previous[count];
};

export const compileGlob = (raw) => {
  if (new TextEncoder().encode(raw).length > MAX_PATTERN_BYTES) throw new RangeError(`glob_files field "pattern" must be at most ${MAX_PATTERN_BYTES} bytes`);
  if (!raw.includes('/')) {
    return { raw, hasSeparator: false, matches: (path) => matchSegment(raw, path.slice(path.lastIndexOf('/') + 1)), matchesBasename: (name) => matchSegment(raw, name) };
  }
  const segments = splitSegments(raw);
  return { raw, hasSeparator: true, matches: (path) => matchSegmented(segments, path), matchesBasename: () => false };
};

export const firstGlobChar = (pattern) => {
  for (let index = 0; index < pattern.length; index++) if ('*?[{'.includes(pattern[index])) return index;
  return -1;
};

export const extractStaticBase = (pattern) => {
  const first = firstGlobChar(pattern);
  if (first === -1) {
    const slash = pattern.lastIndexOf('/');
    if (slash === -1) return { base: '', pattern };
    return { base: slash === 0 ? '/' : pattern.slice(0, slash), pattern: pattern.slice(slash + 1) };
  }
  const prefix = pattern.slice(0, first);
  const slash = prefix.lastIndexOf('/');
  if (slash === -1) return { base: '', pattern };
  if (slash === 0) return { base: '/', pattern: pattern.slice(1) };
  return { base: prefix.slice(0, slash), pattern: pattern.slice(slash + 1) };
};

export const hiddenDirComponent = (path) => {
  const parts = path.split('/');
  parts.pop();
  return parts.some((part) => part.length > 1 && part[0] === '.');
};

const parseIgnoreLine = (rawLine) => {
  let line = rawLine.replace(/\r$/, '');
  if (line.startsWith('﻿')) line = line.slice(1);
  while (line.endsWith(' ') && !line.endsWith('\\ ')) line = line.slice(0, -1);
  if (line === '' || line.startsWith('#')) return null;
  let negated = false;
  if (line.startsWith('!')) {
    negated = true;
    line = line.slice(1);
  } else if (line.startsWith('\\!') || line.startsWith('\\#')) line = line.slice(1);
  let dirOnly = false;
  if (line.endsWith('/')) {
    dirOnly = true;
    line = line.slice(0, -1);
  }
  if (line === '') return null;
  const anchored = line.includes('/');
  if (line.startsWith('/')) line = line.slice(1);
  return { negated, dirOnly, anchored, pattern: line, segments: anchored ? splitSegments(line) : null };
};

export const parseIgnoreList = (text, base) => ({ base, patterns: String(text).split('\n').map(parseIgnoreLine).filter(Boolean) });

export const ignoreDecision = (lists, path, isDir) => {
  let decision = null;
  for (const list of lists) {
    const rel = list.base === '' ? path : path.startsWith(`${list.base}/`) ? path.slice(list.base.length + 1) : null;
    if (rel === null) continue;
    for (const entry of list.patterns) {
      if (entry.dirOnly && !isDir) continue;
      const hit = entry.anchored ? matchSegmented(entry.segments, rel) : matchSegment(entry.pattern, rel.slice(rel.lastIndexOf('/') + 1));
      if (hit) decision = entry.negated ? false : true;
    }
  }
  return decision === true;
};
