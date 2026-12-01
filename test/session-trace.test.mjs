import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createSessionTrace, readTraceEvent } from '../src/trace/session-trace.mjs';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'session-trace-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const options = { dir, sessionId: 'session_1-a', chatId: 42 };
  const sessionDir = join(dir, options.sessionId);
  const log = join(sessionDir, 'events.jsonl');
  const rows = async () => (await readFile(log, 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line));
  const events = async () => Promise.all((await rows()).map(row => readTraceEvent(sessionDir, row)));
  return { options, sessionDir, log, rows, events, trace: createSessionTrace(options) };
}

const permissions = async path => (await stat(path)).mode & 0o7777;
const large = 'α🙂 end of line\n'.repeat(6000);

test('trace snapshots synchronously and reconstructs the ordered timeline after reopen', async t => {
  const { options, trace, events, sessionDir } = await fixture(t);
  assert.equal(typeof trace.then, 'undefined');
  await trace.flush();
  await assert.rejects(stat(sessionDir), { code: 'ENOENT' });
  const content = [{ type: 'text', text: 'effective prompt' }];
  const prompt = { type: 'model.attempt', role: 'assistant', runId: 'r1', attemptId: 'm1', messages: [{ role: 'user', content }] };
  const first = trace.record({ type: 'telegram.inbound', runId: 'r1', telegramMessageId: 8, text: 'remind me' });
  const second = trace.record(prompt);
  content[0].text = 'mutated by SDK';
  content.push({ type: 'text', text: 'appended by SDK' });
  prompt.runId = 'changed';
  const failed = trace.record({ type: 'tool.outcome', runId: 'r1', toolCallId: 't1', attemptId: 'a1', status: 'failed', error: new Error('timeout') });
  const barrier = trace.flush();
  const retry = trace.record({ type: 'tool.outcome', runId: 'r1', toolCallId: 't1', attemptId: 'a2', status: 'ok', result: { reminder: 17 } });
  await barrier;
  await Promise.all([first, second, failed, retry]);
  const reopened = createSessionTrace(options);
  await reopened.record({ type: 'telegram.delivery.outcome', runId: 'r1', deliveredMessageId: 9, text: 'Reminder set' });
  await reopened.flush();
  const all = await events();
  assert.deepEqual(all.map(e => e.seq), [1, 2, 3, 4, 5]);
  assert.deepEqual(all.map(e => e.eventId), all.map(e => `${options.sessionId}:${e.seq}`));
  assert.deepEqual(all.map(e => e.role), ['user', 'assistant', 'tool', 'tool', 'assistant']);
  assert.deepEqual(all.map(e => e.time), all.map(e => e.time).sort());
  for (const e of all) {
    assert.equal(new Date(e.time).toISOString(), e.time);
    assert.equal(e.sessionId, options.sessionId);
    assert.equal(e.chatId, options.chatId);
    assert.equal(e.runId, 'r1');
  }
  const delivery = all.find(e => e.deliveredMessageId === 9);
  const run = all.filter(e => e.runId === delivery.runId);
  assert.equal(run[0].telegramMessageId, 8);
  assert.deepEqual(run[1].messages, [{ role: 'user', content: [{ type: 'text', text: 'effective prompt' }] }]);
  assert.equal(run[2].error.message, 'timeout');
  assert.equal(run[2].status, 'failed');
  assert.equal(run[2].toolCallId, run[3].toolCallId);
  assert.deepEqual(run[3].result, { reminder: 17 });
  assert.equal(delivery.text, 'Reminder set');
});

test('large arguments and results round-trip through private, deduplicated SHA-256 payloads', async t => {
  const { trace, sessionDir, log, rows, events } = await fixture(t);
  // Existing session and log modes are repaired, not just creation modes.
  await mkdir(sessionDir, { mode: 0o755 });
  await writeFile(log, '');
  await chmod(log, 0o644);
  const args = { command: `${large}argument tail`, path: '$HOME/file-not-read', opts: [1, { flag: true }] };
  const result = { content: [{ type: 'text', text: `${large}result tail` }], files: ['/not/read/from/disk'] };
  const common = { runId: 'large', attemptId: 'a1', toolCallId: 't1' };
  await trace.record({ ...common, type: 'tool.start', role: 'controller', args });
  await trace.record({ ...common, type: 'tool.outcome', result });
  await trace.record({ ...common, attemptId: 'a2', type: 'tool.outcome', result });
  const all = await rows();
  assert.equal(all[0].role, 'controller');
  assert.equal(all[0].type, 'tool.start');
  assert.equal(all[0].runId, 'large');
  assert.equal(all[0].toolCallId, 't1');
  assert.equal(all[2].attemptId, 'a2');
  assert.equal(Object.hasOwn(all[0], 'payload'), false);
  assert.deepEqual(all[1].payloadRef, all[2].payloadRef);
  assert.equal((await readdir(join(sessionDir, 'payloads'))).length, 2);
  for (const row of all) {
    const { path, sha256, bytes } = row.payloadRef;
    const payload = join(sessionDir, path);
    const raw = await readFile(payload);
    assert.equal(path, `payloads/${sha256}.json`);
    assert.equal(raw.length, bytes);
    assert.equal(createHash('sha256').update(raw).digest('hex'), sha256);
    assert.equal(await permissions(payload), 0o600);
  }
  assert.equal(await permissions(join(sessionDir, 'payloads')), 0o700);
  assert.equal(await permissions(sessionDir), 0o700);
  assert.equal(await permissions(log), 0o600);
  const reconstructed = await events();
  assert.deepEqual(reconstructed[0].args, args);
  assert.deepEqual(reconstructed[1].result, result);
  assert.deepEqual(reconstructed[2].result, result);
});

test('scrubs credentials and private provider reasoning before either storage format', async t => {
  const { trace, sessionDir, log, rows, events } = await fixture(t);
  const telegram = '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefg';
  const mixed = {
    apiKey: 'seed_api_key', auth: { secret: 'seed_auth' }, refresh_token: 'seed_refresh',
    headers: { Authorization: 'Basic seed_basic', 'x-api-key': 'seed_header', Accept: 'application/json' },
    headerPairs: [['Proxy-Authorization', 'seed_proxy'], ['Accept', 'text/plain'], { name: 'Cookie', value: 'seed_cookie' }],
    fetchHeaders: new Headers({ authorization: 'seed_fetch', accept: 'text/html' }),
    diagnostics: [
      `https://api.telegram.org/bot${telegram}/sendMessage`, 'Bearer seed_bearer',
      'curl -H "Authorization: Basic seed_curl" -H "Accept: text/plain"',
      'export OPENAI_API_KEY="seed_shell secret"; next', '--api-key seed_flag --safe xyz',
      '{"access_token":["seed_json"],"ok":true}',
      String.raw`embedded {\"access_token\":\"seed_escape\\\"seed_tail\",\"ok\":true}`,
      'Authorization: Digest seed_digest\r\n seed_folded\r\nAccept: text/plain',
      '-----BEGIN PRIVATE KEY-----\nseed_pem\n-----END PRIVATE KEY-----',
    ],
    reply_to_message: { reply_markup: { inline_keyboard: [[{ text: 'Allow once', callback_data: 'seed_nonce' }]] } },
    requestState: { requestBinding: 'seed_binding', elicitationId: 'seed_challenge' },
    usage: { reasoningTokens: 12 },
    content: [
      { type: 'thinking', thinking: 'seed_thought', thinkingSignature: 'seed_sig' },
      { type: 'redacted_thinking', data: 'seed_redacted' },
      { type: 'reasoning', encrypted_content: 'seed_encrypted', content: [{ type: 'reasoning_text', text: 'seed_reason' }], summary: [{ type: 'summary_text', text: 'observable summary' }] },
      { thought: true, text: 'seed_gemini', thoughtSignature: 'seed_gemini_sig' },
      { type: 'text', text: 'observable answer' },
    ],
  };
  let getterCalled = false;
  Object.defineProperty(mixed, 'getter', { enumerable: true, get() { getterCalled = true; throw new Error('unexpected'); } });
  mixed.toJSON = () => { throw new Error('unexpected toJSON'); };
  await trace.record({ type: 'model.answer', ...{ details: mixed } });
  await trace.record({ type: 'model.thinking.delta', delta: 'seed_delta' });
  await trace.record({ type: 'response.reasoning_summary_text.delta', delta: 'observable delta' });
  await trace.record({ type: 'tool.outcome', details: mixed, output: `${large}\nAPI_TOKEN=seed_after_long_output` });
  assert.equal(getterCalled, false);
  const raw = await readFile(log, 'utf8');
  const blob = await readFile(join(sessionDir, (await rows())[3].payloadRef.path), 'utf8');
  for (const stored of [raw, blob]) {
    assert.doesNotMatch(stored, /seed_|123456789:/);
    assert.match(stored, /\[REDACTED\]/);
    assert.match(stored, /\[OMITTED: provider-private reasoning\]/);
  }
  const [answer, update, summary, tool] = await events();
  assert.equal(answer.details.headers.Accept, 'application/json');
  assert.deepEqual(answer.details.fetchHeaders, { accept: 'text/html', authorization: '[REDACTED]' });
  assert.equal(answer.details.diagnostics[1], 'Bearer [REDACTED]');
  assert.equal(answer.details.diagnostics[2], 'curl -H "Authorization: [REDACTED]" -H "Accept: text/plain"');
  assert.equal(answer.details.diagnostics[3], 'export OPENAI_API_KEY="[REDACTED]"; next');
  assert.deepEqual(JSON.parse(answer.details.diagnostics[5]), { access_token: '[REDACTED]', ok: true });
  assert.equal(answer.details.usage.reasoningTokens, 12);
  assert.equal(answer.details.content[2].summary[0].text, 'observable summary');
  assert.equal(answer.details.content[4].text, 'observable answer');
  assert.match(update.delta, /OMITTED/);
  assert.equal(summary.delta, 'observable delta');
  assert.equal(tool.output, `${large}\nAPI_TOKEN=[REDACTED]`);
});

test('payload loader rejects forged paths, symlinks, and same-size corruption', async t => {
  const { trace, sessionDir, rows } = await fixture(t);
  await trace.record({ type: 'tool.outcome', output: large });
  const [row] = await rows();
  const { payloadRef } = row;
  for (const ref of [
    { ...payloadRef, path: '../events.jsonl' },
    { ...payloadRef, sha256: '../events.jsonl' },
    { ...payloadRef, bytes: -1 },
  ]) await assert.rejects(readTraceEvent(sessionDir, { ...row, payloadRef: ref }), /invalid.*reference/i);
  await assert.rejects(readTraceEvent(sessionDir, { ...row, payloadRef: { ...payloadRef, bytes: payloadRef.bytes + 1 } }), /size mismatch/i);
  const path = join(sessionDir, payloadRef.path);
  const corrupt = await readFile(path);
  corrupt[15] ^= 1;
  await writeFile(path, corrupt);
  await assert.rejects(readTraceEvent(sessionDir, row), /integrity/i);
  await rm(path);
  const target = join(sessionDir, 'not-a-payload');
  await writeFile(target, corrupt, { mode: 0o600 });
  await symlink(target, path);
  await assert.rejects(readTraceEvent(sessionDir, row), { code: 'ELOOP' });
});

test('unsafe session IDs are rejected synchronously; write failures reject record and flush', async t => {
  const { options, trace, sessionDir, log } = await fixture(t);
  for (const sessionId of ['', '.', '..', '../escape', 'a/b', 'a\\b', '/abs', '~home', 'a%2Fb', 'a\0b', 'a\nb', 'a\n', 'é', 'a'.repeat(129), null]) {
    assert.throws(() => createSessionTrace({ ...options, sessionId }), /session ID/);
  }
  // Reject a log symlink without writing to or chmodding its target.
  await mkdir(sessionDir, { mode: 0o700 });
  const target = join(options.dir, 'untouched');
  await writeFile(target, 'untouched');
  await symlink(target, log);
  const write = trace.record({ type: 'model.answer', text: 'not written' });
  await assert.rejects(write, { code: 'ELOOP' });
  await assert.rejects(trace.flush(), { code: 'ELOOP' });
  assert.equal(await readFile(target, 'utf8'), 'untouched');
});

test('reopening refuses to append to an incomplete row', async t => {
  const { trace, sessionDir, log } = await fixture(t);
  await mkdir(sessionDir);
  await writeFile(log, '{"seq":1');
  await assert.rejects(trace.record({ type: 'system.start' }), /incomplete/i);
  assert.equal(await readFile(log, 'utf8'), '{"seq":1');
});
