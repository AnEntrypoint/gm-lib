const fence = (text) => `\n\`\`\`\n${text}\n\`\`\`\n`;

export const messagesToMarkdown = (messages, { title = 'gm session' } = {}) => [
  `# ${title}\n`,
  ...messages.map((message) => {
    if (message.role === 'user') return `## You\n\n${typeof message.content === 'string' ? message.content : JSON.stringify(message.content)}\n`;
    if (message.role === 'assistant') return `## gm\n\n${message.text ?? ''}\n${(message.toolCalls ?? []).map((call) => `- called \`${call.name}\`${fence(JSON.stringify(call.input ?? call.args ?? {}, null, 2))}`).join('')}`;
    return `### ${message.isError ? 'error from' : 'result of'} \`${message.name}\`${fence(String(message.content ?? '').slice(0, 4000))}`;
  }),
].join('\n');
