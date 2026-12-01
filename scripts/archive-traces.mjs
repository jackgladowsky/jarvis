// Offline backfill for installations already upgraded to gzip-aware readers.
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { archiveSession } from '../src/trace/archive-session.mjs';

if (process.argv.length !== 3 || process.argv[2] !== '--apply') {
  console.error('With JARVIS stopped, run: pnpm trace:archive --apply');
  process.exitCode = 2;
} else {
  const root = join(homedir(), '.jarvis', 'traces', 'sessions');
  let archived = 0, skipped = 0, failed = 0;
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(entry.name)) continue;
    try { if (await archiveSession(join(root, entry.name))) archived++; else skipped++; }
    catch { failed++; }
  }
  console.log(`Archived: ${archived}; skipped: ${skipped}; failed: ${failed}`);
  if (failed) process.exitCode = 1;
}
