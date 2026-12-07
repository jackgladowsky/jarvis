import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { archiveSession } from '../src/trace/archive-session.mjs';
import { createSessionTrace, readSessionRows } from '../src/trace/session-trace.mjs';
import { reportTraces } from '../src/trace-report.mjs';
import { readRecentTelegram } from '../src/memory/recent-chat.mjs';

const id = '00000000-0000-0000-0000-000000000001';
const exec = promisify(execFile);
async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'jarvis-archive-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, '.jarvis/traces/sessions'), dir = join(root, id);
  const options = { dir: root, sessionId: id, chatId: 42 };
  const { record } = createSessionTrace(options);
  await record({ type: 'session.start' });
  const text = 'α🙂\n'.repeat(6000);
  await record({ type: 'telegram.delivery.outcome', kind: 'answer', status: 'delivered', runId: id, deliveredMessageId: 12,
    receipt: { message_id: 12, from: { is_bot: true, id: 13 }, chat: { id: 42, type: 'private' }, text } });
  const payloads = join(dir, 'payloads');
  return { home, root, dir, text, record, options, payload: join(payloads, (await readdir(payloads))[0]), log: join(dir, 'events.jsonl') };
}

test('only closed sessions compact; reports, full delivery lookup and recall survive a mixed-format retry', async t => {
  const { home, root, dir, text, record, options, payload, log } = await fixture(t);
  assert.equal(await archiveSession(dir), false);
  await record({ type: 'session.end' });
  const report = await reportTraces(root);
  const recall = () => readRecentTelegram({ root, ownerId: 42, botId: 13, limit: 10 });
  const history = await recall();
  assert.equal(history.messages[0].text, text);
  const lookup = async () => (await exec(process.execPath, ['src/inspect-trace.mjs', '--delivered', '42', '12', '--full'], { env: { ...process.env, HOME: home } })).stdout;
  const result = await lookup();
  const rawLog = await readFile(log);
  const rawSize = rawLog.length + (await stat(payload)).size;
  assert.equal(await archiveSession(dir), true);
  assert.equal(await archiveSession(dir), false);
  await assert.rejects(stat(log), { code: 'ENOENT' });
  await assert.rejects(stat(payload), { code: 'ENOENT' });
  const gz = await stat(`${payload}.gz`);
  assert.equal(gz.mode & 0o777, 0o600);
  assert.ok(gz.size + (await stat(`${log}.gz`)).size < rawSize / 4);
  await assert.rejects(createSessionTrace(options).record({ type: 'late' }), /archived/);
  assert.deepEqual(await reportTraces(root), report);
  assert.deepEqual(await recall(), history);
  assert.equal(await lookup(), result);
  // Crash between publication and unlink: raw log + compressed payloads.
  await writeFile(log, rawLog, { mode: 0o600 });
  assert.deepEqual(await reportTraces(root), report);
  assert.equal(await archiveSession(dir), true);
  assert.equal(await lookup(), result);
});

test('reject corrupt or non-private archives; do not destroy a mismatched raw payload', async t => {
  const { dir, root, payload, log, record } = await fixture(t);
  await record({ type: 'session.end' });
  const raw = await readFile(payload);
  await writeFile(payload, 'different bytes');
  await assert.rejects(archiveSession(dir), /digest/);
  assert.equal(await readFile(payload, 'utf8'), 'different bytes');
  await stat(log);
  await writeFile(payload, raw);
  await archiveSession(dir);
  await chmod(`${payload}.gz`, 0o644);
  assert.equal((await reportTraces(root)).integrity.badPayloads, 1);
  await chmod(`${payload}.gz`, 0o600);
  await writeFile(`${payload}.gz`, 'not gzip');
  assert.equal((await reportTraces(root)).integrity.badPayloads, 1);
  await writeFile(`${log}.gz`, 'not gzip');
  assert.equal((await reportTraces(root)).integrity.unreadableSessions, 1);
  await assert.rejects(Array.fromAsync(readSessionRows(dir)));
});
