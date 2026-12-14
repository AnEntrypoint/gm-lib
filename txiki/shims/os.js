const sync = tjsSync;
const PLATFORMS = { windows: 'win32' };
const ARCHES = { x86_64: 'x64', amd64: 'x64', aarch64: 'arm64', arm64: 'arm64', i686: 'ia32', i386: 'ia32' };

export const EOL = sync.platform === 'windows' ? '\r\n' : '\n';
export const platform = () => PLATFORMS[sync.platform] ?? sync.platform;
export const type = () => sync.uname().sysname;
export const release = () => sync.uname().release;
export const arch = () => ARCHES[sync.uname().machine.toLowerCase()] ?? sync.uname().machine;
export const homedir = () => tjs.homeDir;
export const tmpdir = () => tjs.tmpDir;
export const hostname = () => tjs.hostName;
export const cpus = () => tjs.system.cpus;
export const availableParallelism = () => Math.max(1, tjs.system.cpus.length);
export const freemem = () => sync.freeMemory();
export const totalmem = () => sync.totalMemory();
export const loadavg = () => tjs.system.loadAvg;
export const uptime = () => tjs.system.uptime;

export default { EOL, platform, type, release, arch, homedir, tmpdir, hostname, cpus, availableParallelism, freemem, totalmem, loadavg, uptime };
