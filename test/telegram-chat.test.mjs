import assert from 'node:assert/strict';
import test from 'node:test';
import { Bot } from 'grammy';
import { attachOwnerChat, answer } from '../src/telegram/telegram-chat.mjs';
import { renderTelegram } from '../src/telegram/telegram-format.mjs';

const dm = { message_id: 1, date: 0, chat: { type: 'private', id: 41 }, from: { id: 41, is_bot: false }, text: 'hello' };
function harness(session) {
  const bot = new Bot('fixture', { botInfo: { id: 55, is_bot: true, first_name: 'JARVIS', username: 'fixture_bot' } });
  const sent = [];
  bot.api.config.use(async (_prev, method, payload) => {
    if (method === 'sendMessage') sent.push(payload.text);
    return { ok: true, result: true };
  });
  attachOwnerChat(bot, 41, session);
  return { sent, update: message => bot.handleUpdate({ update_id: message.message_id, message }) };
}

test('two owner DMs use one session; groups, other senders and forwards cannot prompt it', async () => {
  const inputs = [];
  const session = { messages: [], async prompt(text) {
    inputs.push(text);
    this.messages.push({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: inputs.join(' then ') }] });
  } };
  const { sent, update } = harness(session);
  for (const fields of [{ chat: { type: 'group', id: -1 } }, { from: { id: 99, is_bot: false } },
    { chat: { id: 99, type: 'private' } }, { forward_origin: { type: 'hidden_user' } }, { via_bot: { id: 72 } }]) {
    await update({ ...dm, ...fields });
  }
  await update(dm);
  await update({ ...dm, message_id: 2, text: 'follow up' });
  assert.deepEqual(inputs, ['hello', 'follow up']);
  assert.deepEqual(sent, ['hello', 'hello then follow up']);
});

test('a failed turn cannot resend a previous answer', async () => {
  const session = { messages: [{ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'old' }] }],
    async prompt() {} };
  await assert.rejects(answer(session, 'hello'), /Incomplete/);
});

test('long replies preserve Unicode and fit Telegram plain text messages', () => {
  const text = 'a'.repeat(4095) + '🚀'.repeat(3000);
  const parts = renderTelegram(text).map(chunk => chunk.text);
  assert.ok(parts.every(s => s.length <= 4096 && s.isWellFormed()));
  assert.equal(parts.join(''), text);
});
