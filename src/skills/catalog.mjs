import { createHash } from 'node:crypto';
import { constants as fs } from 'node:fs';
import { mkdir, open, readdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseFrontmatter } from '@earendil-works/pi-coding-agent';

export const validName = n => typeof n === 'string' && n.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(n);
const flags = fs.O_RDONLY | fs.O_NOFOLLOW | fs.O_NONBLOCK;
const maxBytes = 32 * 1024;
const fdPath = h => `/proc/self/fd/${h.fd}`;

async function directory(path, privateRoot = false) {
  const h = await open(path, flags | fs.O_DIRECTORY);
  try {
    const s = await h.stat();
    if (s.uid !== process.getuid() || s.mode & (privateRoot ? 0o077 : 0o022)) throw new Error('Unsafe skills directory');
    return h;
  } catch (e) { await h.close(); throw e; }
}

// Anchor child opens to live directory handles, not previously validated paths.
// No symlinks, devices or shared files; only SKILL.md is ever opened for reading.
async function readSkill(root, name, list) {
  if (!validName(name)) throw new Error('Invalid skill name');
  const folder = await directory(join(fdPath(root), name));
  try {
    const h = await open(join(fdPath(folder), 'SKILL.md'), flags);
    let bytes;
    try {
      const s = await h.stat();
      if (!s.isFile() || s.nlink !== 1 || s.uid !== process.getuid() || s.mode & 0o022 || s.size > maxBytes) throw new Error('Invalid SKILL.md');
      const buffer = Buffer.alloc(s.size + 1);
      let used = 0;
      while (used < buffer.length) {
        const { bytesRead } = await h.read(buffer, used, buffer.length - used);
        if (!bytesRead) break;
        used += bytesRead;
      }
      if (used !== s.size) throw new Error('SKILL.md changed while reading');
      bytes = buffer.subarray(0, used);
    } finally { await h.close(); }
    const markdown = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const { frontmatter, body } = parseFrontmatter(markdown);
    if (frontmatter.name !== name || typeof frontmatter.description !== 'string' || !frontmatter.description.trim() ||
        frontmatter.description.length > 1024 || !body.trim()) throw new Error('Invalid skill frontmatter or body');
    const revision = createHash('sha256').update(bytes).digest('hex');
    if (!list) return { name, description: frontmatter.description.trim(), body, revision,
      manual: frontmatter['disable-model-invocation'] === true };
    const files = [];
    let visited = 0;
    async function walk(dir, prefix, depth) {
      for (const e of await readdir(fdPath(dir), { withFileTypes: true })) {
        if (++visited > 200 || depth > 8) throw new Error('Skill bundle too large');
        if (e.name.startsWith('.') || /[\x00-\x1f]/.test(e.name)) continue;
        const relative = prefix + e.name;
        if (e.isFile() && relative !== 'SKILL.md') files.push(relative);
        else if (e.isDirectory()) {
          const child = await directory(join(fdPath(dir), e.name));
          try { await walk(child, relative + '/', depth + 1); } finally { await child.close(); }
        }
      }
    }
    await walk(folder, '', 0);
    return { name, revision, markdown, files: files.sort() };
  } finally { await folder.close(); }
}

// Reserve a fresh name, never adopt an existing folder (including an empty one).
// Only publish SKILL.md once its complete, approved contents have been written.
export async function installNewSkill(dir, name, markdown, check) {
  if (!validName(name) || Buffer.byteLength(markdown) > maxBytes) throw new Error('Invalid new skill');
  const parent = await directory(dir, true);
  try {
    const path = join(fdPath(parent), 'skills');
    await mkdir(path, { mode: 0o700, recursive: true });
    const root = await directory(path, true);
    try {
      const dest = join(fdPath(root), name);
      check();
      try { await mkdir(dest, { mode: 0o700 }); }
      catch (e) { if (e.code === 'EEXIST') throw new Error('Skill name already exists; nothing replaced'); throw e; }
      const folder = await directory(dest, true);
      const tmp = join(fdPath(folder), '.pending');
      try {
        await writeFile(tmp, markdown, { flag: 'wx', mode: 0o600 });
        check();
        await rename(tmp, join(fdPath(folder), 'SKILL.md'));
      } catch (e) { await unlink(tmp).catch(() => {}); await rmdir(dest).catch(() => {}); throw e; }
      finally { await folder.close(); }
    } finally { await root.close(); }
  } finally { await parent.close(); }
  return { name, revision: createHash('sha256').update(markdown).digest('hex') };
}

export async function catalog(dir, names) {
  const root = await directory(join(dir, 'skills'), true).catch(e => { if (e.code !== 'ENOENT') throw e; });
  if (!root && !names) return { skills: [], skipped: 0 };
  if (!root) throw new Error('Skill not installed');
  try {
    const skills = []; let skipped = 0;
    if (names) {
      for (const name of names) {
        try { skills.push(await readSkill(root, name, true)); }
        catch { throw new Error(`Cannot load skill: ${name}`); }
      }
    } else {
      const entries = await readdir(fdPath(root), { withFileTypes: true });
      for (const e of entries) {
        if (!e.isDirectory() || !validName(e.name)) continue;
        try { skills.push(await readSkill(root, e.name, false)); } catch { skipped++; }
      }
    }
    return { skills, skipped };
  } finally { await root.close(); }
}
