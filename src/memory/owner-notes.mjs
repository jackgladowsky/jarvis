import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { currentOwnerId, currentOwnerTurn } from '../owner-turn.mjs';

const maxBytes = 8192;
async function snapshot(path) {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await file.stat();
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) || stat.nlink !== 1 || stat.size > maxBytes) throw new Error();
    // Bound the actual read as well as stat: an editor can change the file after opening.
    const data = Buffer.alloc(maxBytes + 1);
    let used = 0;
    while (used < data.length) {
      const { bytesRead } = await file.read(data, used, data.length - used, used);
      if (!bytesRead) break;
      used += bytesRead;
    }
    if (used > maxBytes) throw new Error();
    const notes = new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, used)).trim();
    if (!notes) return 'MEMORY.md is present but empty.';
    return JSON.stringify({ source: 'MEMORY.md', modifiedAt: stat.mtime.toISOString(), notes });
  } catch (error) {
    if (error.code !== 'ENOENT') return 'MEMORY.md is unavailable for this turn.';
  } finally { await file?.close(); }
}

// A provider-input projection, not a persistent Pi message. No stale snapshots in
// compaction or shared history, and retries/tool steps use the same turn's revision.
export function createOwnerNotes({ dir, ownerId }) {
  const path = join(dir, 'MEMORY.md'), snapshots = new WeakMap();
  return async messages => {
    const turn = currentOwnerTurn();
    if (!turn || currentOwnerId() !== ownerId) return messages;
    const at = messages.findLastIndex(m => m.role === 'user');
    if (at < 0) return messages;
    if (!snapshots.has(turn)) snapshots.set(turn, snapshot(path));
    const content = await snapshots.get(turn);
    if (!content || currentOwnerTurn() !== turn) return messages;
    return messages.toSpliced(at, 0, { role: 'custom', customType: 'owner-notes', display: false,
      timestamp: messages[at].timestamp, content });
  };
}
