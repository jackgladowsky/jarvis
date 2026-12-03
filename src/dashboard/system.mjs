import { availableParallelism, loadavg, totalmem, freemem } from 'node:os';
import { readFile, statfs } from 'node:fs/promises';

const paths = ['/', '/srv', '/mnt/storage'];
export async function systemStats({ mounts = () => readFile('/proc/self/mountinfo', 'utf8'), usage = statfs } = {}) {
  const table = await mounts().catch(() => null);
  const points = new Set(table?.split('\n').map(line => line.split(' ')[4]));
  const disks = await Promise.all(paths.map(async path => {
    if (table === null) return { path, state: 'unavailable' };
    if (!points.has(path)) return { path, state: 'not-mounted' };
    try {
      const { blocks, bfree, bsize } = await usage(path);
      if (blocks > 0 && bsize > 0) return { path, state: 'mounted', used: (blocks - bfree) * bsize, total: blocks * bsize };
    } catch { /* A mount can disappear or be inaccessible. */ }
    return { path, state: 'unavailable' };
  }));
  const total = totalmem();
  return { cpu: { load: loadavg()[0], cores: availableParallelism() }, ram: { used: total - freemem(), total }, disks };
}
