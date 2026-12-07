import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, open, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { currentOwnerId, currentOwnerTurn } from '../owner-turn.mjs';
import { guardTool } from '../turn-tools.mjs';
import { redactTraceText } from '../trace/session-trace.mjs';

const maxBytes = 8192;
const unavailable = () => new Error('MEMORY.md is unavailable or unsafe.');
async function readNotes(path) {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await file.stat({ bigint: true });
    if (!stat.isFile() || stat.uid !== BigInt(process.getuid()) || (stat.mode & 0o077n) || stat.nlink !== 1n || stat.size > maxBytes) throw unavailable();
    const data = Buffer.alloc(maxBytes + 1);
    let used = 0;
    while (used < data.length) {
      const { bytesRead } = await file.read(data, used, data.length - used, used);
      if (!bytesRead) break;
      used += bytesRead;
    }
    if (used > maxBytes || stat.ctimeNs !== (await file.stat({ bigint: true })).ctimeNs) throw unavailable();
    return { stat, text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data.subarray(0, used)) };
  } catch (error) {
    if (error.code !== 'ENOENT') throw unavailable();
  } finally { await file?.close(); }
}

async function snapshot(path) {
  try {
    const data = await readNotes(path);
    if (!data) return;
    const notes = data.text.trim();
    return notes ? JSON.stringify({ source: 'MEMORY.md', modifiedAt: data.stat.mtime.toISOString(), notes }) : 'MEMORY.md is present but empty.';
  } catch { return 'MEMORY.md is unavailable for this turn.'; }
}

// Edit one whole line against the current file, not a model-generated copy of the notebook.
function applyEdit(text, { before, after }) {
  if (!before) {
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    if (text.split(/\r?\n/).includes(after)) return text;
    return text + (text && !text.endsWith('\n') ? eol : '') + after + eol;
  }
  const lines = [...text.matchAll(/([^\r\n]+)(\r?\n|$)/g)].filter(m => m[1] === before);
  if (lines.length !== 1) throw new Error('Expected exactly one matching note; nothing changed.');
  const [match] = lines;
  return text.slice(0, match.index) + (after ? after + match[2] : '') + text.slice(match.index + match[0].length);
}

function validateEdit(args) {
  const line = s => typeof s === 'string' && s.isWellFormed() && s.length <= maxBytes && !/[\r\n\x00]/.test(s) && (!s || s.trim());
  if (!args || !line(args.before) || !line(args.after) || !(args.before || args.after) || Object.keys(args).some(k => !['before','after'].includes(k))) throw new Error('Supply one before and after line, not a path or whole file.');
  if (redactTraceText(args.after) !== args.after || /-----BEGIN [\w ]*PRIVATE KEY-----/.test(args.after)) throw new Error('Do not store credentials in working memory.');
}

async function save(dir, path, args, authorize, expected) {
  authorize();
  const root = await lstat(dir);
  if (!root.isDirectory() || root.uid !== process.getuid() || (root.mode & 0o077)) throw unavailable();
  const prior = await readNotes(path);
  if (prior && (prior.stat.mode & 0o7777n) !== 0o600n) throw unavailable();
  if (expected !== undefined && expected !== (prior?.text ?? '')) throw Error('Working memory changed since review.');
  const next = applyEdit(prior?.text ?? '', args);
  if (Buffer.byteLength(next) > maxBytes) throw new Error('Working memory exceeds 8 KiB; nothing changed.');
  if (next === prior?.text) return false;
  const tmp = join(dir, `.memory-${randomUUID()}.tmp`);
  const file = await open(tmp, 'wx', 0o600);
  try {
    await file.writeFile(next); await file.sync();
    if (prior) {
      const now = await lstat(path, { bigint: true });
      if (now.dev !== prior.stat.dev || now.ino !== prior.stat.ino || now.ctimeNs !== prior.stat.ctimeNs) throw new Error('Working memory changed during edit; nothing saved.');
    }
    authorize();
    if (prior) await rename(tmp, path);
    else await link(tmp, path); // Never replace a file created since the initial read.
    return true;
  } finally { await file.close(); await unlink(tmp).catch(e => { if (e.code !== 'ENOENT') throw e; }); }
}

// Project into provider input only. External edits appear next turn; a successful
// local edit refreshes the projection for the next inference in this turn too.
export function createOwnerNotes({ dir, ownerId, record }) {
  const path = join(dir, 'MEMORY.md'), snapshots = new WeakMap();
  async function project(messages) {
    const turn = currentOwnerTurn();
    if (!turn || currentOwnerId() !== ownerId) return messages;
    const at = messages.findLastIndex(m => m.role === 'user');
    if (at < 0) return messages;
    if (!snapshots.has(turn)) snapshots.set(turn, snapshot(path));
    const content = await snapshots.get(turn);
    if (!content || currentOwnerTurn() !== turn) return messages;
    return messages.toSpliced(at, 0, { role: 'custom', customType: 'owner-notes', display: false,
      timestamp: messages[at].timestamp, content });
  }
  let pending = Promise.resolve();
  const enqueue = (args,authorize,expected) => {
    validateEdit(args);
    const edit = pending.then(() => save(dir,path,args,authorize,expected)); pending = edit.catch(() => {}); return edit;
  };
  // Coordinator callbacks, never model tools. Serialize with interactive edits.
  project.reviewSnapshot = async () => (await readNotes(path))?.text ?? '';
  project.reviewEdit = (args,expected,authorize) => enqueue(args,authorize,expected);
  if (record) project.tool = guardTool({ name: 'update_memory', label: 'Update working memory',
    description: 'Edit one note in private MEMORY.md. Append: before empty. Correct: exact existing line in before, new line in after. Remove: after empty.',
    parameters: { type: 'object', additionalProperties: false, required: ['before', 'after'], properties: {
      before: { type: 'string', maxLength: maxBytes }, after: { type: 'string', maxLength: maxBytes } } },
    async execute(_id, args, signal) {
      const turn = currentOwnerTurn();
      const authorize = () => {
        if (!turn || currentOwnerTurn() !== turn || currentOwnerId() !== ownerId || signal?.aborted) throw new Error('Working memory requires the active owner turn.');
      };
      authorize();
      await enqueue(args,authorize); snapshots.delete(turn);
      return { content: [{ type: 'text', text: 'Working memory is up to date.' }], details: {} };
    },
  }, record, { capability: 'notes' });
  return project;
}
