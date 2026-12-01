import { createHash, randomUUID } from 'node:crypto';
import { constants as fs } from 'node:fs';
import { open, readdir, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGzip, createGunzip } from 'node:zlib';
import { lastRow } from './session-trace.mjs';
import { checkDirectory, privateFile } from './trace-files.mjs';

// Caller owns the closed session. Keep the raw name readable until a verified
// gzip and its directory entry are durable. Mixed directories are valid.
async function archiveFile(path, expectedHash) {
  const temp = join(dirname(path), `.${randomUUID()}.tmp`);
  const source = await privateFile(path, fs.O_RDONLY, false);
  let created = false;
  try {
    const dest = await privateFile(temp, fs.O_WRONLY | fs.O_EXCL | fs.O_CREAT);
    created = true;
    const original = createHash('sha256');
    await pipeline(source.createReadStream(), async function* (input) {
      for await (const chunk of input) { original.update(chunk); yield chunk; }
    }, createGzip({ level: 6 }), dest.createWriteStream());
    const digest = original.digest('hex');
    if (expectedHash && expectedHash !== digest) throw new Error('Invalid trace payload digest');
    const check = await privateFile(temp, fs.O_RDONLY, false);
    try {
      await check.sync();
      const decoded = createHash('sha256');
      await pipeline(check.createReadStream(), createGunzip(), decoded);
      if (decoded.digest('hex') !== digest) throw new Error('Trace archive verification failed');
    } finally { await check.close(); }
    await rename(temp, `${path}.gz`);
    created = false;
    const dir = await open(dirname(path), fs.O_RDONLY | fs.O_DIRECTORY | fs.O_NOFOLLOW);
    try { await dir.sync(); } finally { await dir.close(); }
    await unlink(path);
  } finally {
    await source.close();
    if (created) await unlink(temp);
  }
}

export async function archiveSession(directory) {
  await checkDirectory(directory, 'check');
  const log = join(directory, 'events.jsonl');
  const file = await privateFile(log, fs.O_RDONLY, false).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!file) return false;
  try {
    const row = await lastRow(file);
    if (row?.type !== 'session.end' || row.sessionId !== basename(directory)) return false;
  } finally { await file.close(); }
  const payloads = join(directory, 'payloads');
  const hasPayloads = await checkDirectory(payloads, 'check').then(() => true, error => {
    if (error.code !== 'ENOENT') throw error;
    return false;
  });
  if (hasPayloads) {
    for (const name of await readdir(payloads)) {
      const match = /^([a-f0-9]{64})\.json$/.exec(name);
      if (match) await archiveFile(join(payloads, name), match[1]);
    }
  }
  await archiveFile(log); // Last: also serves as the archived-session marker.
  return true;
}
