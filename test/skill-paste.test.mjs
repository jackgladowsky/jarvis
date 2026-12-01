import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSkillPaste } from '../src/skills/save-paste.mjs';
import { withWebOwnerTurn } from '../src/owner-turn.mjs';

const md = '---\nname: weekly-notes\ndescription: Format a weekly summary.\n---\nUse three bullets.\n';
test('only a direct, explicit owner paste installs new Markdown without overwriting', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'jarvis-skill-save-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const events = [], save = createSkillPaste({ dir, ownerId: 41, record: async e => events.push(e) });
  const cmd = '/save_skill\n' + md, path = join(dir, 'skills/weekly-notes/SKILL.md');
  await assert.rejects(save(cmd), /verified owner/);
  await assert.rejects(withWebOwnerTurn(42, 'wrong', () => save(cmd)), /verified owner/);
  await withWebOwnerTurn(41, 'right', async () => {
    assert.equal(await save(md), undefined); assert.equal(await save('Please review:\n' + cmd), undefined);
    assert.match(await save(cmd.replace('weekly-notes', '../notes')), /Could not save/);
    assert.match(await save(cmd), /Saved weekly-notes/);
    assert.match(await save(cmd + 'REPLACEMENT'), /did not replace/);
  });
  assert.equal(await readFile(path, 'utf8'), md); assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.equal(events.filter(e => e.type === 'skill.install.outcome' && e.status === 'ok').length, 1);
});
