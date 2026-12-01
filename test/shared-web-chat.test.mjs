import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openSharedChat } from '../src/memory/shared-chat.mjs';
import { readRecentTelegram } from '../src/memory/recent-chat.mjs';
import { createSessionTrace } from '../src/trace/session-trace.mjs';
import { currentOwnerTurn } from '../src/owner-turn.mjs';
import { createApprovalLane } from '../src/telegram/approval-lane.mjs';
import { attachOwnerChat } from '../src/telegram/telegram-chat.mjs';
import { webTurn } from '../src/web/web-chat.mjs';

test('seed verified Telegram text once without importing tools, failed delivery, or another bot', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'jarvis-seed-web-'));
  const chat = openSharedChat(join(dir, 'messages.sqlite'));
  t.after(async () => { chat.close(); await rm(dir, { recursive: true, force: true }); });
  const owner = 41, bot = 55, chatInfo = { type: 'private', id: owner };
  const dm = (message_id, text) => ({ type: 'telegram.inbound', runId: 'old-user', botId: bot, telegramMessageId: message_id,
    text, message: { message_id, text, chat: chatInfo, from: { id: owner, is_bot: false } } });
  const reply = (message_id, text, status = 'delivered') => ({ type: 'telegram.delivery.outcome', kind: 'answer', runId: 'old-reply',
    status, deliveredMessageId: message_id, receipt: { message_id, text, chat: chatInfo, from: { id: bot, is_bot: true } } });
  const trace = createSessionTrace({ dir, sessionId: 'old', chatId: owner });
  await trace.record(dm(1, 'The keyword is apple.'));
  await trace.record(reply(2, 'Got it.'));
  await trace.record(reply(3, 'not delivered', 'uncertain'));
  await trace.record({ type: 'tool.result', runId: 'old-user', text: 'private result' });
  await createSessionTrace({ dir, sessionId: 'otherbot', chatId: owner }).record({ ...dm(4, 'other bot'), botId: 66 });
  await chat.seed(async () => (await readRecentTelegram({ root: dir, ownerId: owner, botId: bot, limit: 100,
    include: kind => kind === 'message' || kind === 'answer' })).messages);
  await chat.seed(() => assert.fail('seed must not read after successful import'));
  assert.deepEqual(chat.recent().map(m => [m.role, m.text]), [['user', 'The keyword is apple.'], ['assistant', 'Got it.']]);
});

function fakeSession(surface) {
  const messages = [], context = [], watchers = new Set();
  return { messages, context,
    async sendCustomMessage(message, options) {
      assert.equal(currentOwnerTurn(), undefined);
      assert.deepEqual(options, { triggerTurn: false });
      context.push(message.content);
    },
    subscribe(callback) { watchers.add(callback); return () => watchers.delete(callback); },
    async prompt(text) {
      assert.equal(Boolean(currentOwnerTurn()), surface === 'telegram');
      for (const watch of watchers) {
        watch({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'PRIVATE REASONING' } });
        watch({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Sure.' } });
      }
      messages.push({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: `Sure. (${text})` }] });
    },
    async abort() {},
  };
}

test('web → Telegram → web and restart share text, not permission or raw tool context', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'jarvis-shared-web-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'messages.sqlite');
  const chat = openSharedChat(path);
  const lane = createApprovalLane();
  const web = fakeSession('web'), telegram = fakeSession('telegram');
  const traces = [], events = [];
  const record = async e => traces.push(e);
  const run = webTurn({ lane, session: web, append: chat.append, sync: chat.sync('web', web, 40, record), record });
  const emit = (type, data) => events.push({ type, ...data });
  let dm;
  attachOwnerChat({ on: (_, handler) => { dm = handler; } }, 41, telegram, { lane, record, append: chat.append,
    restore: chat.sync('telegram', telegram, 40, record) });
  const update = (text, from = 41, privateChat = true) => ({ me: { id: 55 },
    message: { message_id: 5, chat: { type: privateChat ? 'private' : 'group', id: 41 }, from: { id: from, is_bot: false }, text },
    replyWithChatAction: async () => {},
    reply: async body => ({ message_id: 6, chat: { type: 'private', id: 41 }, from: { id: 55, is_bot: true }, text: body }),
  });
  assert.equal(await run('My keyword is apricot.', emit), true);
  assert.deepEqual(events.map(e => e.type), ['accepted', 'delta', 'done']);
  assert.equal(events[1].text, 'Sure.');
  assert.ok(!JSON.stringify(events).includes('PRIVATE REASONING'));
  await dm(update('untrusted', 77));
  await dm(update('not a private chat', 41, false));
  await dm(update('What was my keyword?'));
  assert.match(telegram.context.join('\n'), /apricot/);
  telegram.messages.push({ role: 'toolResult', content: [{ type: 'text', text: 'PRIVATE TOOL OUTPUT' }] });
  await run('What did I just ask?', emit);
  assert.match(web.context.join('\n'), /What was my keyword/);
  assert.doesNotMatch(web.context.join('\n'), /PRIVATE TOOL OUTPUT|My keyword is apricot/);
  assert.equal(await lane.run(async () => run('while busy', emit), () => assert.fail()), false);
  assert.deepEqual(chat.recent().map(m => [m.surface, m.role]), [
    ['web', 'user'], ['web', 'assistant'], ['telegram', 'user'], ['telegram', 'assistant'], ['web', 'user'], ['web', 'assistant'],
  ]);
  chat.close();
  const restarted = openSharedChat(path);
  t.after(() => restarted.close());
  const fresh = fakeSession('web');
  await restarted.sync('web', fresh, 40, record)();
  assert.match(fresh.context.join('\n'), /apricot/);
  assert.match(fresh.context.join('\n'), /What was my keyword/);
  assert.doesNotMatch(fresh.context.join('\n'), /PRIVATE TOOL OUTPUT|untrusted/);
  assert.ok(traces.some(e => e.type === 'web.reply.stored' && e.historyId === events[2].message.id));
});
