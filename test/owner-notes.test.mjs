import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOwnerNotes } from '../src/memory/owner-notes.mjs';
import { withOwnerTurn } from '../src/owner-turn.mjs';

const messages = [{ role: 'system', content: 'Rules' }, { role: 'user', content: 'When?', timestamp: 1 }];
const as = (id, fn) => withOwnerTurn({ text: 'When?', message_id: 1, from: { id, is_bot: false }, chat: { id, type: 'private' } }, id, fn);

test('notes are private, bounded, and stable only for one verified owner turn', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'jarvis-notes-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'MEMORY.md'), project = createOwnerNotes({ dir, ownerId: 41 });
  const read = () => as(41, () => project(messages));
  assert.strictEqual(await read(), messages);
  await writeFile(file, '', { mode: 0o600 });
  assert.equal((await read())[1].content, 'MEMORY.md is present but empty.');
  await writeFile(file, 'Friday');
  assert.strictEqual(await project(messages), messages);
  assert.strictEqual(await as(42, () => project(messages)), messages);
  await as(41, async () => {
    const first = await project(messages);
    assert.equal(JSON.parse(first[1].content).notes, 'Friday');
    assert.strictEqual(first[2], messages[1]);
    await writeFile(file, 'Monday');
    assert.deepEqual(await project(messages), first);
  });
  assert.equal(JSON.parse((await read())[1].content).notes, 'Monday');
  await chmod(file, 0o644);
  assert.match((await read())[1].content, /unavailable/);
  await chmod(file, 0o600);
  await writeFile(file, 'x'.repeat(8193));
  assert.match((await read())[1].content, /unavailable/);
  await unlink(file);
  const target = join(dir, 'not-notes');
  await writeFile(target, 'private fixture', { mode: 0o600 });
  await symlink(target, file);
  assert.match((await read())[1].content, /unavailable/);
});
