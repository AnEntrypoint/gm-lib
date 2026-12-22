import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const envFile = process.argv[2] ?? process.env.GM_ENV_FILE;
if (!envFile || !existsSync(envFile)) {
  console.error('usage: node scripts/witness-live.mjs <path to a .env with OPENROUTER_API_KEY>');
  process.exit(2);
}
const model = process.env.GM_MODEL ?? 'auto';
const BIN = fileURLToPath(new URL('../bin/gm.js', import.meta.url));
const secret = Object.values(Object.fromEntries(readFileSync(envFile, 'utf8').split('\n').map((line) => line.split('=')).filter(([name, value]) => /KEY/.test(name ?? '') && value))).map((value) => value.trim().replace(/^['"]|['"]$/g, ''));
const redact = (text) => secret.reduce((out, key) => out.split(key).join('[key]'), text);
const leaked = (text) => secret.some((key) => key && text.includes(key));
const stripAnsi = (text) => text.replace(/\x1b\][^\x07]*\x07|\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');

const NETWORK_ENV = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE'];
const networkEnv = () => ({ ...Object.fromEntries(NETWORK_ENV.filter((name) => process.env[name]).map((name) => [name, process.env[name]])), ...(process.env.HTTPS_PROXY || process.env.https_proxy ? { NODE_USE_ENV_PROXY: '1' } : {}) });

const child = (command, args, { cwd }) => new Promise((resolve) => {
  const proc = spawn(command, args, { cwd, env: { PATH: process.env.PATH, HOME: cwd, ...networkEnv() }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  proc.stdout.on('data', (chunk) => { stdout += chunk; });
  proc.stderr.on('data', (chunk) => { stderr += chunk; });
  proc.on('close', (code) => resolve({ code, stdout, stderr }));
});

const PROMPT = 'In this directory: read the file in.txt, run the shell command `uname -s`, then write a file out.txt whose first line is the text of in.txt and whose second line is the uname output. Answer with one short sentence.';

const witnessPrint = async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-witness-print-'));
  try {
    writeFileSync(join(dir, 'in.txt'), 'witness print mode\n');
    const result = await child(process.execPath, [BIN, '--env-file', envFile, '-m', model, '--trace', '-p', PROMPT], { cwd: dir });
    const out = existsSync(join(dir, 'out.txt')) ? readFileSync(join(dir, 'out.txt'), 'utf8') : null;
    console.log(`== gm -p (exit ${result.code}, cwd ${dir})\n-- stderr trace\n${redact(result.stderr).trim()}\n-- stdout\n${redact(result.stdout).trim()}\n-- out.txt\n${out}`);
    return result.code === 0 && out !== null && out.includes('witness print mode') && /Linux|Darwin/.test(out) && !leaked(result.stdout + result.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const witnessTui = async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-witness-tui-'));
  try {
    writeFileSync(join(dir, 'in.txt'), 'witness tui mode\n');
    const command = [process.execPath, BIN, '--env-file', envFile, '-m', model].map((part) => `'${part.replace(/'/g, `'\\''`)}'`).join(' ');
    let stage = 0;
    const result = await new Promise((resolve) => {
      const proc = spawn('script', ['-qfec', `stty cols 100 rows 30; ${command}`, '/dev/null'], { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, TERM: 'xterm-256color', ...networkEnv() } });
      let screen = '';
      const timer = setTimeout(() => proc.kill('SIGTERM'), 600000);
      proc.stdout.on('data', (chunk) => {
        screen += chunk;
        const plain = stripAnsi(screen);
        if (stage === 0 && /\bsession[\s_]/.test(plain)) {
          stage = 1;
          proc.stdin.write(`${PROMPT}\r`);
        } else if (stage === 1 && existsSync(join(dir, 'out.txt')) && /Write|Wrote|write_file|out\.txt/.test(plain) && /\n┃ /.test(plain.slice(plain.lastIndexOf('out.txt')))) {
          stage = 2;
          setTimeout(() => proc.stdin.write('/quit\r'), 500);
        }
      });
      proc.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, screen, pid: proc.pid });
      });
    });
    const out = existsSync(join(dir, 'out.txt')) ? readFileSync(join(dir, 'out.txt'), 'utf8') : null;
    const plain = stripAnsi(result.screen).split('\n').map((line) => line.trimEnd()).filter((line) => line !== '');
    console.log(`== gm TUI in a pty (exit ${result.code}, stage ${stage}, cwd ${dir})\n-- screen (last 40 lines, ANSI stripped)\n${redact(plain.slice(-40).join('\n'))}\n-- out.txt\n${out}`);
    return result.code === 0 && stage === 2 && out !== null && out.includes('witness tui mode') && !leaked(result.screen);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const print = await witnessPrint();
const tui = await witnessTui();
console.log(`witness: print ${print ? 'PASS' : 'FAIL'}, tui ${tui ? 'PASS' : 'FAIL'}`);
process.exit(print && tui ? 0 : 1);
