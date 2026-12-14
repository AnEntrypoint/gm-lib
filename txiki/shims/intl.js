const CONTINUES = /^(?:\p{M}|\u200d|[\ufe0e\ufe0f]|\p{Emoji_Modifier}|[\u{e0020}-\u{e007f}])/u;
const REGIONAL = /^[\u{1f1e6}-\u{1f1ff}]/u;

const clusterAt = (text, start) => {
  const first = String.fromCodePoint(text.codePointAt(start));
  let end = start + first.length;
  if (first === '\r' && text[end] === '\n') return end + 1;
  if (REGIONAL.test(first) && REGIONAL.test(text.slice(end, end + 2))) end += String.fromCodePoint(text.codePointAt(end)).length;
  for (;;) {
    const next = String.fromCodePoint(text.codePointAt(end) ?? 0x110000 - 1);
    if (end >= text.length || !CONTINUES.test(next)) return end;
    end += next.length;
    if (next === '\u200d' && end < text.length) end += String.fromCodePoint(text.codePointAt(end)).length;
  }
};

class Segmenter {
  segment(text) {
    const input = String(text);
    return {
      *[Symbol.iterator]() {
        for (let at = 0; at < input.length; ) {
          const end = clusterAt(input, at);
          yield { segment: input.slice(at, end), index: at, input };
          at = end;
        }
      },
    };
  }

  resolvedOptions() {
    return { locale: 'en', granularity: 'grapheme' };
  }
}

class DateTimeFormat {
  resolvedOptions() {
    return { locale: 'en-US', timeZone: globalThis.process?.env?.TZ || 'UTC' };
  }

  format(date) {
    return new Date(date).toISOString();
  }
}

globalThis.Intl ??= { Segmenter, DateTimeFormat };
