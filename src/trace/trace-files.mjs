import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { createGunzip } from 'node:zlib';

const noFollow = constants.O_NOFOLLOW | constants.O_NONBLOCK;
export async function checkDirectory(path, privacy) {
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | noFollow);
  try {
    if (privacy && ((await handle.stat()).mode & 0o7777) !== 0o700) {
      if (privacy === 'check') throw new Error('Trace directory is not private');
      await handle.chmod(0o700);
    }
  } finally { await handle.close(); }
}

export async function privateFile(path, flags, repair = true) {
  const handle = await open(path, flags | noFollow, 0o600);
  try {
    const stat = await handle.stat();
    // A compactor can unlink the raw name between open and fstat. Retry the archived name.
    if (!repair && stat.nlink === 0) throw Object.assign(new Error('Trace file unlinked'), { code: 'ENOENT' });
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('Trace storage must be a regular, unshared file');
    if ((stat.mode & 0o7777) !== 0o600) {
      if (!repair) throw new Error('Trace file is not private');
      await handle.chmod(0o600);
    }
    return handle;
  } catch (error) { await handle.close(); throw error; }
}

// Only ENOENT selects the alternate representation. Never mask corruption or a privacy failure.
export async function openTraceFile(path) {
  try { return { file: await privateFile(path, constants.O_RDONLY, false), compressed: false }; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  return { file: await privateFile(`${path}.gz`, constants.O_RDONLY, false), compressed: true };
}

export function traceStream({ file, compressed }) {
  const input = file.createReadStream();
  return compressed ? input.compose(createGunzip()) : input;
}
