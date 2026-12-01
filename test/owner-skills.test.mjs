import assert from 'node:assert/strict';
import test from 'node:test';
import { chmod, link, mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOwnerSkills } from '../src/skills/owner-skills.mjs';
import { withWebOwnerTurn } from '../src/owner-turn.mjs';

async function fixture(t, load) {
  const dir = await mkdtemp(join(tmpdir(), 'jarvis-skills-'));
  const root = join(dir, 'skills'); await mkdir(root, { mode: 0o700 });
  const events = [], inputs = [];
  const create = () => createOwnerSkills({ dir, ownerId: 41, record: async e => events.push(e), load: load ?? (async () => ({
    async embed(s) { inputs.push(s); return new Float32Array(/cancel|terminate/i.test(s) ? [1,0] : [0,1]); }, close() {},
  })) });
  let service = create();
  t.after(async () => { await service.close(); await rm(dir, { recursive: true, force: true }); });
  const call = async (name, args) => JSON.parse((await service.tools.find(t => t.name === name).execute('call', args)).content[0].text);
  return { dir, root, inputs, events, call,
    restart: async () => { await service.close(); service = create(); },
    async put(name, body, fields = '') { const path = join(root, name); await mkdir(path, { recursive: true, mode: 0o700 });
      const text = `---\nname: ${name}\ndescription: A workflow.\n${fields}---\n${body}\n`;
      await writeFile(join(path, 'SKILL.md'), text, { mode: 0o600 }); return text; } };
}
const owner = fn => withWebOwnerTurn(41, 'fixture', fn);

test('skill search indexes late sections, caches vectors across restarts and reconciles edits and deletions', async t => {
  const f = await fixture(t);
  const text = await f.put('quotes', 'compare fees '.repeat(200) + '\n# Exit terms\nCancel the plan');
  await f.put('other', 'A plain recipe'); await f.put('manual', 'Cancel', 'disable-model-invocation: true\n');
  const folder = join(f.root, 'quotes'); await mkdir(join(folder, 'refs'), { mode: 0o700 });
  await writeFile(join(folder, 'example.py'), 'raise RuntimeError("NOT-INDEXED")'); await writeFile(join(folder, 'refs/note.md'), 'NOT-INDEXED');
  const search = () => owner(() => f.call('search_skills', { query: 'terminate', limit: 2 }));
  const result = await search(); assert.deepEqual(result.matches.map(m => m.name), ['quotes','other']);
  assert.match(result.matches[0].excerpt, /Cancel/); assert.ok(!f.inputs.join('').includes('NOT-INDEXED'));
  const onDisk = await owner(() => f.call('load_skills', { names: ['quotes','manual'] }));
  assert.equal(onDisk.skills[0].markdown, text); assert.deepEqual(onDisk.skills[0].files, ['example.py','refs/note.md']);
  assert.equal(onDisk.skills[0].revision, result.matches[0].revision);
  const old = f.inputs.length; await f.restart(); await search(); assert.deepEqual(f.inputs.slice(old), ['terminate']);
  await f.put('quotes', 'New owner guidance'); await rm(join(f.root, 'other'), { recursive: true });
  const next = await search(); assert.equal(next.matches.length, 1); assert.notEqual(next.matches[0].revision, result.matches[0].revision);
  assert.ok(f.events.some(e => e.type === 'tool.outcome' && e.status === 'ok'));
});

test('exact loading is owner-scoped, independent of model and index, and rejects unsafe inputs', async t => {
  const f = await fixture(t, async () => { throw new Error('offline'); });
  await f.put('notes', 'A check'); const args = { names: ['notes'] };
  await assert.rejects(f.call('load_skills', args), /active owner/);
  await assert.rejects(withWebOwnerTurn(42, 'wrong', () => f.call('load_skills', args)), /verified owner/);
  await owner(async () => {
    await assert.rejects(f.call('search_skills', { query: 'find' }), /unavailable/);
    assert.match((await f.call('load_skills', args)).skills[0].markdown, /A check/);
    for (const names of [['../notes'], ['notes','notes'], [], ['absent']]) await assert.rejects(f.call('load_skills', { names }));
    const path = join(f.root, 'notes/SKILL.md'), outside = join(f.dir, 'private');
    await writeFile(outside, await readFile(path)); await unlink(path); await symlink(outside, path);
    await assert.rejects(f.call('load_skills', args)); await unlink(path); await link(outside, path);
    await assert.rejects(f.call('load_skills', args)); await unlink(path); await f.put('notes','ok');
    await symlink(join(f.root, 'notes'), join(f.root, 'alias'));
    await assert.rejects(f.call('load_skills', { names: ['alias'] }));
    await chmod(f.root, 0o755); await assert.rejects(f.call('load_skills', args), /Unsafe/);
  });
});
