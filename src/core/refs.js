const REF = /(?:^|\s)@([^\s]+)/g;

export const expandFileRefs = async (text, fsOp, limit = 32768) => {
  const blocks = [];
  for (const path of new Set([...text.matchAll(REF)].map((match) => match[1]))) {
    try {
      const file = await fsOp({ op: 'read', path, maxBytes: limit });
      if (!file.binary) blocks.push(`<file path="${path}">\n${file.text}\n</file>`);
    } catch {}
  }
  return blocks.length ? `${text}\n\n${blocks.join('\n')}` : text;
};

export const workspaceFiles = async (fsOp, root = '/workspace', cap = 5000) => (await fsOp({ op: 'walk', path: root })).files.slice(0, cap);
