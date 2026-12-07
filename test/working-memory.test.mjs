import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, link, mkdtemp, readFile, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOwnerNotes } from '../src/memory/owner-notes.mjs';
import { withWebOwnerTurn } from '../src/owner-turn.mjs';
import { guardTool } from '../src/turn-tools.mjs';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'jarvis-worknotes-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const project = createOwnerNotes({ dir, ownerId: 41, record: async () => {} });
  return { file: join(dir,'MEMORY.md'), dir, project, edit: (before, after) => project.tool.execute('edit', { before, after }) };
}
const owner = fn => withWebOwnerTurn(41, 'fixture', fn);

test('owner working memory: create, append, correct and remove only the selected note, with fresh same-turn context', async t => {
  const { file, project, edit } = await fixture(t);
  const messages = [{ role: 'user', content: 'update' }];
  await owner(async () => {
    assert.strictEqual(await project(messages), messages);
    await Promise.all([edit('', 'First'), edit('', 'Second')]);
    await edit('', 'First');
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.equal(JSON.parse((await project(messages))[0].content).notes, 'First\nSecond');
    await writeFile(file, 'First\r\nSecond\r\nManual note.');
    await edit('First', 'Updated'); await edit('Second', '');
    await assert.rejects(edit('First', 'Stale'), /matching note/);
    assert.equal(await readFile(file,'utf8'), 'Updated\r\nManual note.');
    await writeFile(file, 'A\nA\n'); await assert.rejects(edit('A','B'), /matching note/);
    assert.equal(await readFile(file,'utf8'), 'A\nA\n');
  });
});

test('working memory refuses non-owner, unsafe files, oversized edits and credentials', async t => {
  const { dir, file, edit } = await fixture(t);
  await assert.rejects(edit('', 'no'), /owner turn/i);
  await assert.rejects(withWebOwnerTurn(42, 'other', () => edit('', 'no')), /owner turn/i);
  await owner(async () => {
    const target = join(dir, 'other'); await writeFile(target, 'untouched', { mode: 0o600 });
    for (const make of [symlink, link]) {
      await make(target, file); await assert.rejects(edit('', 'new'), /unsafe/); await unlink(file);
      assert.equal(await readFile(target, 'utf8'), 'untouched');
    }
    await assert.rejects(edit('', 'a\nb'), /one before/);
    await assert.rejects(edit('', 'password=abcd1234'), /credentials/);
    await assert.rejects(edit('', 'é'.repeat(4200)), /8 KiB/);
    await assert.rejects(stat(file), { code: 'ENOENT' });
    await writeFile(file, 'read only', { mode: 0o400 }); await assert.rejects(edit('', 'new'), /unsafe/);
    await chmod(file, 0o600); await writeFile(file, Buffer.from([255])); await assert.rejects(edit('', 'new'), /unsafe/);
  });
});

test('working-note edits accompany ordinary work or recall without bridging private channels', async t => {
  const { edit } = await fixture(t);
  const call = capability => guardTool({name: 'fixture', execute: async () => ({content: []})}, async () => {}, { capability }).execute('fixture', {});
  for (const source of ['gmail','calendar']) {
    await owner(async () => { await call(source); await assert.rejects(edit('', 'blocked'), /cannot be mixed/); });
    await owner(async () => { await edit('', 'local'); await assert.rejects(call(source), /cannot be mixed/); });
  }
  for (const [a,b] of [['other','memory'],['memory','other']]) await owner(async () => {
    await edit('', 'start'); await call(a); await edit('', 'another'); await assert.rejects(call(b), /cannot be mixed/);
  });
});
