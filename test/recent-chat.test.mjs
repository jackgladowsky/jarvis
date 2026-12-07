import assert from 'node:assert/strict';
import { appendFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { estimateTokens } from '@earendil-works/pi-coding-agent';
import { createRecentChatRestore, restoreLimit } from '../src/memory/recent-chat.mjs';
import { createSessionTrace } from '../src/trace/session-trace.mjs';
import { currentOwnerTurn } from '../src/owner-turn.mjs';

const owner = 41, bot = 55;
const dm = (id, text, who = owner) => ({ message_id: id, chat: { type: 'private', id: who }, from: { id: who, is_bot: false }, text });
const inbound = (id, text, who = owner) => ({ type: 'telegram.inbound', runId: `run-${id}`, telegramMessageId: id,
  message: dm(id, text, who), text });
const sent = (id, text, kind = 'answer', sender = bot) => ({ type: 'telegram.delivery.outcome', runId: `delivery-${id}`, status: 'delivered', kind,
  deliveredMessageId: id, receipt: { ...dm(id, text), from: { is_bot: true, id: sender } } });

async function fixture(t, limit = restoreLimit()) {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-recent-test-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const messages = [], events = [];
  const session = { sessionId: 'current', async sendCustomMessage(m, options) {
    assert.equal(currentOwnerTurn(), undefined);
    assert.deepEqual(options, { triggerTurn: false });
    messages.push(m);
  } };
  return { root, messages, events, restore: createRecentChatRestore({ root, ownerId: owner, session, limit, record: async e => events.push(e) }),
    trace: (sessionId, chatId = owner) => createSessionTrace({ dir: root, sessionId, chatId }).record };
}
const records = m => m.content.split('\n').slice(1).map(JSON.parse);

test('restore only owner text and individually confirmed receipt text from this bot/chat, once', async t => {
  const f = await fixture(t);
  const old = f.trace('old');
  await old(inbound(1, 'Which option?')); // legacy: bot identity derived from a confirmed receipt in this session
  await old(sent(2, 'Option A.')); await old(sent(3, 'Restarted.', 'startup'));
  await old({ ...inbound(4, 'FORWARDED'), message: { ...dm(4, 'FORWARDED'), forward_origin: {} } });
  await old({ ...sent(5, 'UNCONFIRMED'), status: 'uncertain' });
  await old({ ...sent(6, 'UNSENT'), type: 'telegram.delivery.start' });
  await old({ type: 'tool.outcome', runId: 'private', content: 'TOOL DATA'.repeat(8000) });
  await old({ type: 'model.answer', text: 'unsent full answer' });
  await old({ ...sent(7, 'SHOW ONLY THIS CHUNK'), chunkIndex: 0, chunkCount: 2 });
  await old(sent(8, 'Please try again.', 'fallback')); await old(sent(9, 'Busy.', 'busy'));
  await old(inbound(10, 'Current redelivered input'));
  await f.trace('unbound')(inbound(4, 'unknown bot'));
  await f.trace('different-bot')({ ...inbound(6, 'other bot'), botId: 66 });
  await f.trace('different-owner', 65)({ ...inbound(4, 'other chat', 65), botId: bot });
  await f.trace('current')(sent(6, 'already in this session', 'startup'));
  await Promise.all([f.restore(bot, 10), f.restore(bot, 11)]);
  assert.equal(f.messages.length, 1); assert.equal(f.messages[0].customType, 'prior-chat');
  assert.deepEqual(records(f.messages[0]).map(m => [m.kind, m.text]), [['message', 'Which option?'], ['answer', 'Option A.'],
    ['startup', 'Restarted.'], ['answer', 'SHOW ONLY THIS CHUNK'], ['fallback', 'Please try again.'], ['busy', 'Busy.']]);
  assert.equal(f.events[0].count, 6); assert.equal(f.events[0].status, 'ok'); assert.match(f.events[0].sources[0], /^old:/);
});

test('combine sessions by Telegram chronology, deduplicate and apply the configured count and Pi token budget', async t => {
  async function fill(f, makeText) {
    const a = f.trace('a'), z = f.trace('z');
    for (let id = 1; id <= 45; id++) await (id % 2 ? z : a)({ ...inbound(id, makeText(id)), botId: bot });
    await a({ ...inbound(43, makeText(43)), botId: bot });
    await f.restore(bot, 100);
  }
  const f = await fixture(t); await fill(f, id => 'm' + id);
  assert.deepEqual(records(f.messages[0]).map(m => m.id), Array.from({ length: 40 }, (_, n) => 6 + n));
  const big = await fixture(t); await fill(big, () => 'x'.repeat(4096));
  const rows = records(big.messages[0]); assert.ok(rows.length < 40 && rows.length > 0); assert.equal(rows.at(-1).id, 45);
  assert.ok(estimateTokens({ role: 'custom', content: big.messages[0].content }) <= 8000);
  const n = await fixture(t, restoreLimit('2')); await fill(n, () => 'small'); assert.deepEqual(records(n.messages[0]).map(m => m.id), [44, 45]);
});

test('a torn prior tail yields labeled partial context; no history or an explicit zero yields no injected message', async t => {
  const f = await fixture(t); await f.trace('old')({ ...inbound(1, 'earlier complete event'), botId: bot });
  await appendFile(join(f.root, 'old', 'events.jsonl'), '{"bad');
  await f.restore(bot, 2); assert.equal(f.events[0].status, 'partial'); assert.match(f.messages[0].content, /could not be read/);
  assert.equal(records(f.messages[0])[0].text, 'earlier complete event');
  const empty = await fixture(t); await empty.restore(bot, 2); assert.equal(empty.messages.length, 0); assert.equal(empty.events[0].count, 0);
  const off = await fixture(t, restoreLimit('0')); await off.trace('old')(sent(1, 'not restored')); await off.restore(bot, 2);
  assert.deepEqual(off.messages, []);
  for (const value of ['-1', '101', '1.5', 'bad', '', '02']) assert.throws(() => restoreLimit(value));
});
