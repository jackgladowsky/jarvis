import assert from 'node:assert/strict';
import test from 'node:test';
import { createWebMirror } from '../src/telegram/web-mirror.mjs';
import { webTurn } from '../src/web/web-chat.mjs';
import { createApprovalLane } from '../src/telegram/approval-lane.mjs';

test('copy only web messages to the configured DM with native assistant formatting, literal labeled owner text and confirmed receipts', async () => {
  const calls = [], entities = [], events = [];
  const mirror = createWebMirror({ owner: 41, botId: 55, record: async e => events.push(e), api: { async sendMessage(chat, text, options) {
    assert.equal(chat, 41); assert.equal(options.disable_notification, true); assert.equal(options.link_preview_options.is_disabled, true);
    calls.push(text); entities.push(options.entities);
    return { chat: { type: 'private', id: chat }, from: { id: 55 }, message_id: calls.length };
  } } });
  const msg = { id: 9, surface: 'web', role: 'assistant', runId: 'r', text: '🌱'.repeat(3000) };
  await mirror(msg);
  assert.ok(calls.length > 1 && calls.every(s => s.length <= 4096 && s.isWellFormed()));
  assert.equal(calls.join(''), msg.text);
  await mirror({ ...msg, text: '**Hello** there' });
  assert.equal(calls.at(-1), 'Hello there');
  assert.deepEqual(entities.at(-1), [{ type: 'bold', offset: 0, length: 5 }]);
  await mirror({ ...msg, role: 'user', text: '/test *literal*' });
  assert.equal(calls.at(-1), 'You · via web\n\n/test *literal*');
  assert.deepEqual(entities.at(-1).map(({ type, offset, length }) => [type, calls.at(-1).slice(offset, offset + length)]),
    [['bold', 'You'], ['italic', 'via web']]);
  await assert.rejects(mirror({ ...msg, surface: 'telegram' }));
  assert.equal(events.filter(e => e.status === 'delivered' && e.runId === 'r' && e.historyId === 9).length, calls.length);
});

test('thread the first answer chunk under this turn’s prompt, never an older prompt', async () => {
  const sends = [], record = async () => {};
  const api = { async sendMessage(chat, text, opts) {
    sends.push(opts.reply_parameters);
    // The second prompt has no confirmed Telegram ID.
    if (text.endsWith('second')) throw Error('timeout');
    return { chat: { type: 'private', id: chat }, from: { id: 55 }, message_id: 100 + sends.length };
  } };
  const session = { messages: [], subscribe: () => () => {}, async prompt() {
    this.messages.push({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'x'.repeat(5000) }] });
  } };
  const run = webTurn({ lane: createApprovalLane(), session, record, sync: async () => {}, append: m => ({ ...m, id: 42 }),
    mirror: createWebMirror({ owner: 41, botId: 55, api, record }) });
  await run('first', () => {}); await run('second', () => {});
  assert.deepEqual(sends, [undefined, { message_id: 101, allow_sending_without_reply: true }, undefined,
    undefined, undefined, undefined]);
});

test('an uncertain mirror does not retry, reorder or fail the web turn', async () => {
  const attempts = [], emitted = [], history = [], traces = [];
  const session = { messages: [], subscribe: () => () => {}, async prompt() {
    this.messages.push({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Hi!' }] });
  } };
  const record = async e => traces.push(e);
  const mirror = createWebMirror({ owner: 41, botId: 55, record, api: { async sendMessage(chat, text) { attempts.push(text); throw Error('timeout'); } } });
  const run = webTurn({ lane: createApprovalLane(), session, mirror, record, sync: async () => {},
    append: m => { history.push(m); return { ...m, id: history.length }; } });
  assert.equal(await run('Hello', type => emitted.push(type)), true);
  assert.deepEqual(attempts, ['You · via web\n\nHello', 'Hi!']);
  assert.deepEqual(emitted, ['accepted', 'done', 'warning']);
  assert.equal(history.length, 2); assert.equal(traces.filter(e => e.status === 'uncertain').length, 2);
});
