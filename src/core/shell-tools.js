import { object } from './common.js';
import { failure } from './tool-args.js';

const UNAVAILABLE = (tool) => `${tool} is not available on this host`;

export const BASH_DESCRIPTION = 'Run a shell command in the workspace. Each call starts a fresh shell in the workspace directory (or cwd when given), so cd and exported variables do not carry over between calls; chain dependent steps with && in one command. Every call runs in the foreground and returns when the command ends. `timeout` is optional and in SECONDS; with no timeout a command runs until it finishes, and a command killed at its timeout is reported as TimeoutExpired. The result is JSON with state (completed for exit 0, failed for a nonzero exit, stopped at a timeout), exit_code, duration_ms and output_delta; a nonzero exit or a timeout comes back as a tool error with that JSON. Do not start a server or watcher that never exits; start it detached with its output sent to a log file, and stop it by PID when done. To list, find, or read files, use glob_files, grep_files, and read_file, not ls, find, grep, or cat.';

export const BASH_FIELDS = ['command', 'cwd', 'timeout', 'description', 'run_in_background', 'disable_timeout', 'name'];

const BACKGROUND_REFUSAL = 'Bash run_in_background is not available on this host; run the command in the foreground.';

const BASH_SHAPE_FAILURE = `Bash arguments must be a JSON object with command and the Bash fields only. Accepted fields: ${BASH_FIELDS.join(', ')}.`;

const INLINE_MAX_BYTES = 16 * 1024;
const PARTIAL_OUTPUT_WAIT_MS = 1000;
const OMITTED_MARKER = '\n... bytes omitted; use full_output_handle for exact output ...\n';
const USAGE_GUIDANCE = 'The command exited with a usage error (missing or invalid arguments). Rebuild the command with the required arguments explicitly set, then submit the corrected command instead of rerunning it unchanged.';
const PARSE_GUIDANCE = 'The shell could not parse this command (unmatched quote or syntax error), so nothing executed. Rewrite the command with corrected quoting or escaping and submit the full corrected command instead of rerunning the same text.';
const TIMEOUT_GUIDANCE = 'Rerun with a larger timeout, or without one: a command runs until it finishes when no timeout is given.';

const shellQuoted = (text) => `'${text.replace(/'/g, "'\\''")}'`;

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const byteLength = (text) => encoder.encode(text).length;

const headTail = (text, budget) => {
  const bytes = encoder.encode(text);
  if (bytes.length <= budget) return text;
  const head = Math.ceil(budget / 2);
  const tail = budget - head;
  return `${decoder.decode(bytes.subarray(0, head)).replace(/�+$/, '')}${OMITTED_MARKER}${decoder.decode(bytes.subarray(bytes.length - tail)).replace(/^�+/, '')}`;
};

const retryGuidance = (exitCode, output) => {
  if (!exitCode) return undefined;
  if (/(unexpected EOF while looking for matching|unterminated quoted string|syntax error near unexpected token|syntax error: unexpected end of file)/i.test(output)) return PARSE_GUIDANCE;
  if (/^\s*usage:/im.test(output)) return USAGE_GUIDANCE;
  return undefined;
};

const envelope = (fields) => JSON.stringify(Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined && value !== null)));

const boundedEnvelope = (base, output) => {
  const whole = envelope({ ...base, output_delta: output });
  if (byteLength(whole) <= INLINE_MAX_BYTES) return whole;
  const originalBytes = byteLength(output);
  let low = 0;
  let high = Math.min(originalBytes, INLINE_MAX_BYTES);
  let best = envelope({ ...base, output_truncated: true, original_bytes: originalBytes, output_delta: '' });
  while (low <= high) {
    const budget = Math.floor((low + high) / 2);
    const candidate = envelope({ ...base, output_truncated: true, original_bytes: originalBytes, output_delta: headTail(output, budget) });
    if (byteLength(candidate) <= INLINE_MAX_BYTES) {
      best = candidate;
      low = budget + 1;
    } else high = budget - 1;
  }
  return best;
};

const decodeBash = (input, backgroundRefusal) => {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) failure(BASH_SHAPE_FAILURE);
  for (const key of Object.keys(input)) if (!BASH_FIELDS.includes(key)) failure(BASH_SHAPE_FAILURE);
  if (typeof input.command !== 'string') failure(input.command === undefined ? 'Bash requires command.' : BASH_SHAPE_FAILURE);
  if (input.cwd !== undefined && input.cwd !== null && typeof input.cwd !== 'string') failure(BASH_SHAPE_FAILURE);
  if (input.timeout !== undefined && input.timeout !== null && !Number.isInteger(input.timeout)) failure(BASH_SHAPE_FAILURE);
  for (const key of ['run_in_background', 'disable_timeout']) if (input[key] !== undefined && input[key] !== null && typeof input[key] !== 'boolean') failure(BASH_SHAPE_FAILURE);
  for (const key of ['description', 'name']) if (input[key] !== undefined && input[key] !== null && typeof input[key] !== 'string') failure(BASH_SHAPE_FAILURE);
  if (input.command.length === 0) failure('Bash command cannot be empty.');
  const background = input.run_in_background === true;
  if (background) failure(backgroundRefusal);
  if (typeof input.timeout === 'number') {
    if (input.timeout < 1) failure('Bash timeout must be a positive number of seconds.');
  }
  if (typeof input.name === 'string') failure('Bash name is not available on this host: it names a background command, and every command runs in the foreground.');
  return input;
};

export const createBashTool = (host) => ({
  name: 'Bash',
  description: host.bashDescription ?? BASH_DESCRIPTION,
  inputSchema: {
    type: 'object',
    properties: {
      command: { type: 'string', description: 'The command to execute.' },
      cwd: { type: 'string', description: 'Working directory. Defaults to the workspace.' },
      timeout: { type: 'integer', description: 'Optional. Seconds (not milliseconds) before the command is killed; without it the command runs until it ends.' },
      description: { type: 'string', description: 'Short description of the command.' },
    },
    required: ['command'],
    additionalProperties: false,
  },
  idempotent: false,
  execute: async (input, context) => {
    const args = decodeBash(input, host.bashBackgroundRefusal ?? BACKGROUND_REFUSAL);
    if (typeof host.bash !== 'function') throw new Error(UNAVAILABLE('Bash'));
    const command = (typeof args.cwd === 'string' && args.cwd !== '' ? `cd -- ${shellQuoted(args.cwd)} && ` : '') + args.command;
    const seconds = args.timeout ?? null;
    const started = performance.now();
    const record = (outcome, exitCode) => {
      host.journal?.({ type: 'bash.call', at: Math.round(started), ms: Math.round(performance.now() - started), outcome, exitCode: exitCode ?? null, command: command.slice(0, 160) });
    };
    let timer;
    const call = new AbortController();
    const stuck = seconds === null ? null : new Promise((resolve) => {
      timer = setTimeout(() => {
        call.abort();
        if (host.bashCancelsBySignal !== true) host.cancelBash?.();
        resolve({ timedOut: true });
      }, Math.min(seconds * 1000, 2147483647));
    });
    const onAbort = () => host.cancelBash?.();
    context?.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const running = Promise.resolve(host.bash(command, { signal: call.signal }));
      const result = await (stuck ? Promise.race([running, stuck]) : running);
      const duration = Math.round(performance.now() - started);
      if (result?.timedOut) {
        record('timeout');
        const partial = await Promise.race([running.then((late) => (typeof late?.output === 'string' ? late.output : ''), () => ''), new Promise((resolve) => setTimeout(resolve, PARTIAL_OUTPUT_WAIT_MS, ''))]);
        failure(boundedEnvelope({ state: 'stopped', duration_ms: duration, error: 'TimeoutExpired', cause: `The command was stopped because it ran past its timeout of ${seconds} s.`, retry_guidance: TIMEOUT_GUIDANCE }, partial));
      }
      const output = typeof result?.output === 'string' ? result.output : '';
      const exitCode = Number.isInteger(result?.exitCode) ? result.exitCode : 0;
      record(exitCode === 0 ? 'ok' : 'nonzero', exitCode);
      const body = boundedEnvelope({ state: exitCode === 0 ? 'completed' : 'failed', exit_code: exitCode, duration_ms: duration, retry_guidance: retryGuidance(exitCode, output) }, output);
      if (exitCode !== 0) failure(body);
      return body;
    } catch (error) {
      if (!String(error?.message).startsWith('{"state"')) record(String(error?.message ?? error).slice(0, 60));
      throw error;
    } finally {
      clearTimeout(timer);
      context?.signal?.removeEventListener('abort', onAbort);
    }
  },
});

const ASK_SENTINELS = {
  invalid: '(AskUserQuestion: invalid arguments; provide {questions})',
  unavailable: '(AskUserQuestion is only available in the interactive shell; ask the user freeform instead)',
  cancelled: '(user cancelled the question)',
};

const sentinel = (text) => `(AskUserQuestion: ${text})`;

const validateQuestions = (input) => {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return ASK_SENTINELS.invalid;
  if (input.permission_request_id !== undefined) return sentinel('permission_request_id is no longer supported; use the safety review advice to choose a different action');
  let questions = input.questions;
  if (questions === undefined) return sentinel('missing required array "questions"');
  if (typeof questions === 'string') {
    try {
      questions = JSON.parse(questions);
    } catch {
      return sentinel('"questions" must be an array');
    }
  }
  if (!Array.isArray(questions)) return sentinel('"questions" must be an array');
  if (questions.length < 1 || questions.length > 4) return sentinel('provide 1 to 4 questions');
  for (const entry of questions) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return sentinel('each question must be an object with a "question" and "options"');
    if (entry.question === undefined) return sentinel('each question requires a "question" string');
    if (typeof entry.question !== 'string') return sentinel('question "question" must be a string');
    if (entry.question.trim() === '') return sentinel('question text must not be empty');
    if (entry.options === undefined) return sentinel('each question requires an "options" array');
    if (!Array.isArray(entry.options)) return sentinel('"options" must be an array');
    if (entry.options.length < 2 || entry.options.length > 4) return sentinel('provide 2 to 4 options per question');
    const seen = new Set();
    for (const option of entry.options) {
      if (option === null || typeof option !== 'object' || Array.isArray(option)) return sentinel('each option must be an object with a "label"');
      if (option.label === undefined) return sentinel('each option requires a "label" string');
      if (typeof option.label !== 'string') return sentinel('option "label" must be a string');
      if (option.label.trim() === '') return sentinel('option labels must not be empty');
      const key = option.label.trim().toLowerCase();
      if (seen.has(key)) return sentinel('option labels must be unique within a question');
      seen.add(key);
    }
    if (entry.header !== undefined && typeof entry.header !== 'string') return sentinel('question "header" must be a string');
    if (entry.multi_select !== undefined) {
      if (typeof entry.multi_select !== 'boolean') return sentinel('question "multi_select" must be a boolean');
      if (entry.multi_select) return sentinel('multi_select is not supported yet; ask one choice per question');
    }
  }
  if (input.background !== undefined) {
    if (typeof input.background !== 'boolean') return sentinel('"background" must be a boolean');
    if (input.background) return sentinel('background is not supported yet; ask in the foreground');
  }
  return questions;
};

export const createAskTool = (host) => ({
  name: 'AskUserQuestion',
  description: 'Ask the user 1-4 multiple-choice questions when a decision blocks you, such as a preference the workspace cannot answer.',
  inputSchema: object({
    questions: {
      type: 'array',
      minItems: 1,
      maxItems: 4,
      items: object({
        question: { type: 'string', description: 'The question to ask.' },
        header: { type: 'string', description: 'Optional short label; defaults to empty.' },
        options: { type: 'array', minItems: 2, maxItems: 4, items: object({ label: { type: 'string', description: '1-5 words.' }, description: { type: 'string', description: 'Optional; defaults to empty.' } }, ['label']) },
        multi_select: { type: 'boolean', description: 'Only false is supported yet. Defaults to false.' },
      }, ['question', 'options']),
    },
    background: { type: 'boolean', description: 'Only false is supported yet. Defaults to false.' },
  }, ['questions']),
  idempotent: false,
  execute: async (input) => {
    const questions = validateQuestions(input);
    if (typeof questions === 'string') return questions;
    if (typeof host.ask !== 'function') return ASK_SENTINELS.unavailable;
    const answers = [];
    for (const entry of questions) {
      const choices = entry.options.map((option, index) => `${index + 1}. ${option.label}${option.description ? ` - ${option.description}` : ''}`).join('  ');
      const reply = await host.ask(`${entry.header ? `${entry.header}: ` : ''}${entry.question.trim()}  [${choices}]`);
      if (reply === null || reply === undefined || String(reply).trim() === '') return ASK_SENTINELS.cancelled;
      const text = String(reply).trim();
      const picked = /^\d+$/.test(text) ? entry.options[Number(text) - 1]?.label : undefined;
      answers.push({ question: entry.question.trim(), answer: picked ?? text });
    }
    return JSON.stringify(answers);
  },
});
