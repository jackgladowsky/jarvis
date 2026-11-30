import { createBashToolDefinition } from '@earendil-works/pi-coding-agent';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';

const exec = promisify(execFile);
export const IMAGE = 'debian@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e';
const docker = '/usr/bin/docker';
const env = { PATH: '/usr/bin:/bin', LANG: 'C', HOME: '/nonexistent', DOCKER_HOST: 'unix:///var/run/docker.sock' };

export function sandboxArgs(name, processes, seconds) {
  return ['run', '--pull=never', '--rm', '-i', '--name', name, '--network=none', '--read-only',
    '--cap-drop=ALL', '--security-opt=no-new-privileges', '--user=65534:65534', '--pids-limit=32',
    '--memory=96m', '--memory-swap=96m', '--cpus=.5', '--log-driver=none', '--ulimit', 'core=0',
    '--tmpfs', '/tmp:rw,nosuid,nodev,noexec,size=8m,mode=1777', '--workdir=/tmp', '--env', 'HOME=/tmp',
    '--env', `HOST_TOP_RSS=${processes}`, '--entrypoint=/usr/bin/timeout', IMAGE,
    '--signal=KILL', `${seconds}s`, '/bin/bash', '--noprofile', '--norc', '-s'];
}

// Neither the SDK's env nor the model's cwd/command enters the launcher options. No host
// mounts or host PID namespace; host process args can contain secrets, so supply names/RSS only.
export async function execDiagnostic(command, _cwd, { signal, timeout = 15, onData }) {
  if (signal?.aborted) throw new Error('aborted');
  if (!Number.isFinite(timeout) || timeout <= 0 || Buffer.byteLength(command) > 65536) throw new Error('Invalid command or timeout');
  const seconds = Math.min(timeout, 30);
  const { stdout } = await exec('/usr/bin/ps', ['-e', '-o', 'pid,comm,rss', '--sort=-rss'], { env, signal, timeout: 2000, maxBuffer: 2**20 });
  const name = `jarvis-diag-${randomUUID()}`;
  const args = sandboxArgs(name, stdout.trimEnd().split('\n').slice(0, 101).join('\n'), seconds);
  const child = spawn(docker, args, { env, cwd: '/', stdio: ['pipe', 'pipe', 'pipe'] });
  let reason, cleanup, size = 0;
  const cancel = why => {
    if (reason) return;
    reason = why;
    child.kill('SIGKILL');
    cleanup = exec(docker, ['rm', '-f', name], { env, timeout: 5000 }).catch(() => {});
  };
  const abort = () => cancel('aborted');
  const timer = setTimeout(() => cancel(`timeout:${seconds}`), (seconds + 5) * 1000);
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  try {
    const closed = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
    const data = chunk => {
      if (reason) return;
      size += chunk.length;
      // Total disk/output safety ceiling, NOT a context preview. Pi handles normal truncation/spill.
      if (size > 8 * 1024 * 1024) return cancel('Output exceeded the 8 MiB capture ceiling; narrow the command.');
      onData(chunk);
    };
    child.stdout.on('data', data); child.stderr.on('data', data);
    child.stdin.on('error', () => {}); child.stdin.end(command + '\n');
    const code = await closed;
    if (reason) throw new Error(reason);
    if (code === 137) throw new Error('Sandbox terminated (time or resource limit)');
    return { exitCode: code };
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); await cleanup; }
}

export function makeDiagnosticBash() {
  const def = createBashToolDefinition('/', { operations: { exec: execDiagnostic }, exposeSessionEnvironment: false });
  return { ...def, name: 'jarvis_bash', description: 'Pi Bash in an ephemeral, unprivileged diagnostics container. /proc/meminfo and /proc/cpuinfo are live host metrics. For actual host processes use printf "%s\\n" "$HOST_TOP_RSS" (PID, name, RSS in KiB); ps and filesystem paths in this shell are container-local. No host writes, admin or network. Max 30s.' };
}

export async function probeSandbox() {
  let reply = '';
  const { exitCode } = await execDiagnostic('test "$(id -u)" = 65534 && test -z "$TELEGRAM_BOT_TOKEN" && test ! -e /var/run/docker.sock && test -r /proc/meminfo && printf ready', '/', {
    onData: data => { reply += data.toString(); }, timeout: 3,
  });
  if (exitCode !== 0 || reply !== 'ready') throw new Error('Diagnostic sandbox unavailable');
}
