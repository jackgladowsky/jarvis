import assert from 'node:assert/strict';
import test from 'node:test';
import { attachOwnerChat } from '../src/telegram/telegram-chat.mjs';

async function turn(reply, markdown = '🚀 **Ready**') {
  let handler;
  const records = [];
  const session = { messages: [], async prompt() {
    this.messages.push({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: markdown }] });
  } };
  attachOwnerChat({ on(_, cb) { handler = cb; } }, 7, session, { record: async e => records.push(e) });
  await handler({ message: { message_id: 11, chat: { type: 'private', id: 7 }, from: { id: 7, is_bot: false }, text: 'hi' },
    async replyWithChatAction() {}, reply });
  return records;
}

test('sends native Telegram entities and anchors the answer to its owner message', async () => {
  const records = await turn(async (text, options) => {
    assert.equal(text, '🚀 Ready');
    assert.deepEqual(options.entities, [{ type: 'bold', offset: 3, length: 5 }]);
    assert.equal(options.reply_parameters.message_id, 11);
    return { message_id: 12 };
  });
  assert.equal(records.find(e => e.type === 'model.answer').text, '🚀 **Ready**');
  assert.equal(records.find(e => e.type === 'telegram.delivery.start').text, '🚀 Ready');
  assert.equal(records.at(-1).deliveredMessageId, 12);
});

test('one plain-text fallback on definite Telegram entity rejection, never on transport uncertainty', async () => {
  const attempts = [];
  const records = await turn(async (text, options) => {
    attempts.push([text, options]);
    if (options.entities) throw { error_code: 400, description: "Bad Request: can't parse entities" };
    return { message_id: 13 };
  });
  assert.equal(attempts.length, 2); assert.equal(attempts[0][0], attempts[1][0]);
  assert.equal(records.filter(e => e.type === 'telegram.format.fallback').length, 1);
  assert.equal(records.at(-1).deliveredMessageId, 13);
  let count = 0;
  await assert.rejects(turn(async () => { count++; throw new Error('timeout'); }), /timeout/);
  assert.equal(count, 1);
});
