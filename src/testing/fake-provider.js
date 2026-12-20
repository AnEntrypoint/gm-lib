import { createServer } from 'node:http';

const encoder = new TextEncoder();

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS' };

const contentText = (content) => (typeof content === 'string' ? content : Array.isArray(content) ? content.map((part) => part?.text ?? '').join('') : '');

const chunk = (delta, finish = null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

export const sseFor = (step, index) => {
  const parts = [];
  if (step.text) for (const piece of step.text.match(/.{1,7}/gs)) parts.push(chunk({ content: piece }));
  (step.tools ?? []).forEach((call, at) => {
    const args = call.rawArgs ?? JSON.stringify(call.args ?? {});
    parts.push(chunk({ tool_calls: [{ index: at, id: call.id ?? `call_${index}_${at}`, type: 'function', function: { name: call.name, arguments: args.slice(0, 5) } }] }));
    parts.push(chunk({ tool_calls: [{ index: at, function: { arguments: args.slice(5) } }] }));
  });
  parts.push(chunk({}, step.finish ?? (step.tools?.length ? 'tool_calls' : 'stop')));
  parts.push(`data: ${JSON.stringify({ choices: [], usage: step.usage ?? { prompt_tokens: 100 + index, completion_tokens: 10 } })}\n\n`);
  parts.push('data: [DONE]\n\n');
  return parts.join('');
};

export const scriptedProvider = (steps) => {
  const requests = [];
  const next = typeof steps === 'function' ? steps : (body, index) => (typeof steps[index] === 'function' ? steps[index](body) : steps[index]);
  const fetch = async (url, init = {}) => {
    const body = JSON.parse(init.body ?? '{}');
    requests.push({ url: String(url), body, headers: init.headers });
    const index = requests.length - 1;
    const step = next(body, index) ?? { text: 'out of script' };
    if (step.status) return new Response(step.error ?? 'failure', { status: step.status });
    const text = sseFor(step, index);
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(text));
        controller.close();
      },
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  return { fetch, requests };
};

export const fakeSettings = (overrides = {}) => ({ apiKey: 'test-key', model: 'fake/model', provider: null, providerName: 'fake', baseUrl: 'https://fake.invalid/v1', protocol: 'openai-chat-completions', models: {}, effort: 'default', fallbacks: [], ...overrides });

export const startProviderServer = async (steps) => {
  const provider = scriptedProvider(steps);
  const server = createServer(async (request, response) => {
    if (request.method === 'OPTIONS') {
      response.writeHead(204, CORS);
      return response.end();
    }
    request.setEncoding('utf8');
    let raw = '';
    for await (const part of request) raw += part;
    const reply = await provider.fetch(request.url, { body: raw, headers: request.headers });
    response.writeHead(reply.status, { ...CORS, 'content-type': 'text/event-stream' });
    response.end(await reply.text());
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}/v1`, requests: provider.requests, close: () => new Promise((resolve) => server.close(resolve)) };
};

export const requestView = ({ body, headers = {} }) => ({
  authorization: headers.authorization ?? '',
  model: body.model,
  tools: (body.tools ?? []).map((tool) => tool.function?.name),
  messages: body.messages.map((message) => ({ role: message.role, text: contentText(message.content), toolCalls: message.tool_calls ?? [] })),
});

export const toolMessages = (body) => body.messages.filter((message) => message.role === 'tool');
