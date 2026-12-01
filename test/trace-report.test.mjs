import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { appendFile, mkdtemp, readdir, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { createSessionTrace } from '../src/trace/session-trace.mjs';
import { reportTraces } from '../src/trace-report.mjs';

const sessionId = '00000000-0000-0000-0000-000000000001';
const cli = fileURLToPath(new URL('../src/trace-report.mjs', import.meta.url));
const exec = promisify(execFile);
const marker = 'PRIVATE-FIXTURE-DATA';

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'jarvis-trace-report-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const dir = join(home, '.jarvis', 'traces', 'sessions');
  const log = join(dir, sessionId, 'events.jsonl');
  const trace = createSessionTrace({ dir, sessionId, chatId: 987654321 });
  return { dir, log, trace, options: { env: { ...process.env, HOME: home } } };
}

test('report joins attempts, deduplicates Pi and guard tools, and measures confirmed replies without exposing content', async t => {
  const { trace, dir, options } = await fixture(t);
  t.mock.method(Date, 'now', () => tick);
  let tick = 0;
  const record = (ms, type, fields = {}) => {
    tick = ms;
    return trace.record({ type, ...fields });
  };
  const a = { runId: 'fixture-run-a', attemptId: 'fixture-a' };
  const b = { runId: 'fixture-run-b', attemptId: 'fixture-b' };
  const tool = { ...a, toolName: 'lookup', toolCallId: 'fixture-call' };
  const send = { kind: 'answer', chunkCount: 2 };
  await record(0, 'session.start');
  await record(10, 'telegram.inbound', { ...a, text: marker });
  await record(20, 'model.attempt.start', { ...a, provider: 'fixture', model: 'test' });
  await record(22, 'model.attempt.payload', { ...a, payload: marker.repeat(2500) });
  await record(30, 'pi.tool_execution_start', tool);
  await record(31, 'tool.start', { ...tool, arguments: { query: marker } });
  await record(34, 'tool.outcome', { ...tool, status: 'error', error: marker });
  await record(35, 'pi.tool_execution_end', { ...tool, isError: true, durationMs: 5 });
  await record(45, 'model.attempt.end', { ...a, stopReason: 'stop', durationMs: 25, firstTextMs: 3,
    message: { usage: { input: 10, output: 5, cacheRead: 8, totalTokens: 23 } } });
  const card = { ...a, kind: 'gmail.permission', promptId: 'fixture-prompt' };
  await record(46, 'telegram.delivery.start', card);
  await record(47, 'telegram.delivery.outcome', { ...card, status: 'delivered', deliveredMessageId: 123456781 });
  await record(50, 'telegram.delivery.start', { ...a, ...send, chunkIndex: 0 });
  await record(60, 'telegram.delivery.outcome', { ...a, ...send, chunkIndex: 0, status: 'delivered', deliveredMessageId: 123456782 });
  await record(65, 'telegram.delivery.start', { ...a, ...send, chunkIndex: 1 });
  await record(80, 'telegram.delivery.outcome', { ...a, ...send, chunkIndex: 1, status: 'delivered', deliveredMessageId: 123456783 });
  await record(90, 'telegram.inbound', b);
  await record(100, 'model.attempt.start', { ...b, provider: 'fixture', model: 'test' });
  await record(110, 'telegram.delivery.start', { ...b, ...send, chunkIndex: 0 });
  await record(120, 'telegram.delivery.outcome', { ...b, ...send, chunkIndex: 0, status: 'delivered', deliveredMessageId: 123456784 });
  await record(130, 'telegram.delivery.start', { ...b, ...send, chunkIndex: 1 });

  const r = await reportTraces(dir);
  assert.equal(r.integrity.payloadRefs, 1);
  assert.equal(r.integrity.badPayloads, 0);
  assert.equal(r.sessions.withoutEnd, 1);
  assert.equal(r.model.started, 2);
  assert.equal(r.model.unpairedStarts, 1);
  assert.equal(r.model.byModel[0].count, 2);
  assert.deepEqual(r.model.tokens.totalTokens, { sum: 23, samples: 1 });
  assert.equal(r.model.firstText.p50Ms, 3);
  assert.deepEqual(r.tools.byName[0], { name: 'lookup', count: 1, errors: 1, unknown: 0, truncated: 0,
    duration: { samples: 1, p50Ms: 5, p95Ms: 5, maxMs: 5 } });
  assert.equal(r.delivery.unpairedStarts, 1);
  assert.equal(r.turns.withoutConfirmedFullReply, 1);
  assert.equal(r.delivery.firstReply.p95Ms, 50); // Excludes the earlier Gmail card.
  assert.equal(r.delivery.fullReply.p50Ms, 70);
  assert.equal(r.delivery.fullAnswerWithTools.p50Ms, 70);
  assert.equal(r.delivery.fullAnswerWithoutTools.samples, 0);
  for (const args of [[], ['--json']]) {
    const { stdout } = await exec(process.execPath, [cli, ...args], options);
    assert.doesNotMatch(stdout, /PRIVATE-FIXTURE|fixture-run|987654321|12345678[1-4]/);
    if (args.length) assert.equal(JSON.parse(stdout).delivery.byKind['gmail.permission'].delivered, 1);
    else assert.match(stdout, /DM → first confirmed reply/);
  }
});

test('report surfaces missing payloads and broken sequences without crashing on a torn tail', async t => {
  const { dir, log, trace, options } = await fixture(t);
  await trace.record({ type: 'session.start', text: marker.repeat(2500) });
  const payloads = join(dir, sessionId, 'payloads');
  await unlink(join(payloads, (await readdir(payloads))[0]));
  const row = { sessionId, seq: 3, eventId: `${sessionId}:3`, type: 'session.end', time: new Date().toISOString(), payload: {} };
  await appendFile(log, `invalid json\n${JSON.stringify(row)}\n{"unfinished":`);
  await assert.rejects(exec(process.execPath, [cli, '--json'], options), error => {
    assert.equal(error.code, 1);
    const { integrity, sessions } = JSON.parse(error.stdout);
    assert.equal(integrity.rows, 2);
    assert.equal(integrity.badPayloads, 1);
    assert.equal(integrity.sequenceBreaks, 1);
    assert.equal(integrity.invalidRows, 1);
    assert.equal(integrity.partialTails, 1);
    assert.equal(sessions.withoutEnd, 0);
    return true;
  });
});

test('report handles a fresh install with no trace directory', async t => {
  const { dir } = await fixture(t);
  const r = await reportTraces(dir);
  assert.deepEqual(r.window, { first: null, last: null });
  assert.equal(r.sessions.scanned, 0);
  assert.equal(r.delivery.firstReply.p50Ms, null);
});
