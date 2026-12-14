import { spawnSync } from 'node:child_process';

export const killTree = (pid, signal = 'SIGTERM') => {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    return;
  }
  process.kill(-pid, signal);
};
