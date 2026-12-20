import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';

const procTable = () => {
  const rows = [];
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    let stat;
    try {
      stat = readFileSync(`/proc/${entry}/stat`, 'utf8');
    } catch {
      continue;
    }
    rows.push([Number(entry), Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1])]);
  }
  return rows;
};

const psTable = () => {
  const listed = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', windowsHide: true });
  if (listed.status !== 0 || typeof listed.stdout !== 'string') return [];
  return listed.stdout.split('\n').map((line) => line.trim().split(/\s+/).map(Number)).filter((row) => row.length === 2 && row.every(Number.isInteger));
};

export const descendantsOf = (pid) => {
  const children = new Map();
  for (const [child, parent] of process.platform === 'linux' ? procTable() : psTable()) children.set(parent, [...(children.get(parent) ?? []), child]);
  const found = [];
  const queue = [...(children.get(pid) ?? [])];
  while (queue.length > 0) {
    const next = queue.shift();
    if (found.includes(next)) continue;
    found.push(next);
    queue.push(...(children.get(next) ?? []));
  }
  return found;
};

export const killTree = (pid, signal = 'SIGTERM') => {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    return;
  }
  for (const descendant of descendantsOf(pid)) {
    try {
      process.kill(descendant, signal);
    } catch {}
  }
  process.kill(-pid, signal);
};
