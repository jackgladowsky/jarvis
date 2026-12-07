import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { loadMiniLM, vectorVersion } from '../memory/minilm.mjs';
import { currentOwnerId, currentOwnerTurn } from '../owner-turn.mjs';
import { guardTool } from '../turn-tools.mjs';
import { catalog, installNewSkill, validName } from './catalog.mjs';

function chunks({ name, description, body }) {
  // Index routing metadata separately, then bounded passages through the *whole*
  // document. Don't feed a long document to MiniLM's first-256-token window.
  const passages = [name + ': ' + description];
  for (const part of body.split(/\n(?=#{1,6}\s)/u)) {
    for (let i = 0; i < part.length; i += 480) passages.push(part.slice(i, i + 560).toWellFormed());
  }
  return passages;
}

async function openIndex(dir) {
  const parent = await lstat(dir);
  if (!parent.isDirectory() || parent.uid !== process.getuid() || parent.mode & 0o077) throw new Error('Private JARVIS directory required');
  const path = join(dir, 'skills-index.sqlite');
  const h = await open(path, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  try {
    const s = await h.stat();
    if (!s.isFile() || s.nlink !== 1 || s.uid !== process.getuid() || s.mode & 0o077) throw new Error('Private skill index required');
    const db = new DatabaseSync(path);
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS passages(name TEXT, revision TEXT, version TEXT, seq INTEGER, vector BLOB,
        PRIMARY KEY(name,seq)) STRICT`);
      return db;
    } catch (e) { db.close(); throw e; }
  } finally { await h.close(); }
}

export function createOwnerSkills({ dir, ownerId, record, ask, load = loadMiniLM }) {
  let model, db, closed = false, pending = Promise.resolve();
  function check(signal) {
    signal?.throwIfAborted();
    if (closed || currentOwnerId() !== ownerId || !Number.isSafeInteger(ownerId)) throw new Error('Skills require a verified owner turn');
  }
  async function search(query, limit, signal) {
    check(signal);
    const { skills, skipped } = await catalog(dir);
    const enabled = new Map(skills.filter(s => !s.manual).map(s => [s.name, s]));
    db ??= await openIndex(dir);
    const del = db.prepare('DELETE FROM passages WHERE name=?');
    for (const r of db.prepare('SELECT DISTINCT name,revision,version FROM passages').all()) {
      if (enabled.get(r.name)?.revision !== r.revision || r.version !== vectorVersion) del.run(r.name);
    }
    if (!enabled.size) return { matches: [], skipped };
    model ??= load(join(dir, 'models', 'minilm')).catch(() => { model = undefined; throw new Error('Local skill embeddings unavailable; load by exact name instead'); });
    const encoder = await model;
    const embed = async text => { check(signal); const v = await encoder.embed(text); check(signal); return v; };
    const q = await embed(query), matches = [];
    const get = db.prepare('SELECT vector FROM passages WHERE name=? AND seq=?');
    const put = db.prepare('INSERT INTO passages VALUES(?,?,?,?,?)');
    for (const s of enabled.values()) {
      let best = -Infinity, excerpt = '';
      for (const [i, part] of chunks(s).entries()) {
        const row = get.get(s.name, i);
        let v;
        if (row) v = new Float32Array(Uint8Array.from(row.vector).buffer);
        else {
          v = await embed(part);
          put.run(s.name, s.revision, vectorVersion, i, new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
        }
        if (v.length !== q.length) throw new Error('Incompatible skill index');
        let score = 0; for (let j = 0; j < q.length; j++) score += q[j] * v[j];
        if (score > best) { best = score; excerpt = part.slice(0, 320).toWellFormed(); }
      }
      matches.push({ name: s.name, description: s.description, revision: s.revision, excerpt, score: best });
    }
    return { matches: matches.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)).slice(0, limit), skipped };
  }
  const tool = (name, description, properties, required, execute) => guardTool({ name, label: name, description,
    parameters: { type: 'object', additionalProperties: false, properties, required },
    async execute(_id, args, signal) {
      check(signal);
      if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(k => !Object.hasOwn(properties, k))) throw new Error('Invalid skill arguments');
      const data = await execute(args, signal, _id); check(signal);
      return { content: [{ type: 'text', text: JSON.stringify(data) }], details: {} };
    },
  }, record, { capability: 'skills' });
  return { tools: [
    ...(ask ? [tool('create_skill', 'Propose a new Markdown workflow from the owner’s instructions. Shows the exact file for one-time approval; cannot replace skills or install scripts.',
      { name: { type: 'string', maxLength: 64 }, description: { type: 'string', maxLength: 1024 }, body: { type: 'string', maxLength: 32768 } }, ['name','description','body'], async ({ name, description, body }, signal, toolCallId) => {
        if (currentOwnerTurn()?.surface !== 'web') throw new Error('Creating skills requires the owner web chat');
        if (!validName(name) || typeof description !== 'string' || !description.trim() || description.length > 1024 ||
            typeof body !== 'string' || !body.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(description + body)) throw new Error('Invalid skill name, description or body');
        const markdown = `---\nname: ${name}\ndescription: ${JSON.stringify(description.trim())}\n---\n${body}\n`;
        if (Buffer.byteLength(markdown) > 32768) throw new Error('Skill exceeds 32 KiB');
        if (await ask({ name: 'create_skill', target: markdown, choices: ['ALLOW_ONCE','DENY_ONCE'], local: true, signal, toolCallId }) !== 'ALLOW_ONCE') throw new Error('Skill not saved: permission denied');
        check(signal);
        return installNewSkill(dir, name, markdown, () => check(signal));
      })] : []),
    tool('search_skills', 'Find owner-installed workflow skills by meaning. Returns candidate names and excerpts, not instructions to execute.',
      { query: { type: 'string', maxLength: 512 }, limit: { type: 'integer', minimum: 1, maximum: 8 } }, ['query'], ({ query, limit = 5 }, signal) => {
        if (typeof query !== 'string' || !query.trim() || query.length > 512 || !Number.isInteger(limit) || limit < 1 || limit > 8) throw new Error('Invalid skill search');
        const result = pending.then(() => search(query.trim(), limit, signal));
        pending = result.catch(() => {}); return result;
      }),
    tool('load_skills', 'Read complete SKILL.md files and bundled filenames by exact installed name; does not read or run scripts.',
      { names: { type: 'array', minItems: 1, maxItems: 3, uniqueItems: true, items: { type: 'string' } } }, ['names'], async ({ names }) => {
        if (!Array.isArray(names) || !names.length || names.length > 3 || !names.every(validName) || new Set(names).size !== names.length) throw new Error('Invalid skill names');
        const { skills } = await catalog(dir, names); return { skills };
      }),
  ], async close() { closed = true; await pending; db?.close(); if (model) await model.then(m => m.close()).catch(() => {}); } };
}
