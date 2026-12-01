import assert from 'node:assert/strict';
import test from 'node:test';
import { currentOwnerTurn, withOwnerTurn } from '../src/owner-turn.mjs';
import { attachOwnerChat } from '../src/telegram/telegram-chat.mjs';

const ownerId = 41;
const dm = {
  message_id: 1, chat: { type: 'private', id: ownerId }, from: { id: ownerId, is_bot: false }, text: 'hello',
};

function gate() {
  let open;
  const ready = new Promise(resolve => { open = resolve; });
  return { ready, open };
}

test('only valid owner DM text can start a turn', () => {
  const denied = [undefined, ...[
    { chat: { type: 'group', id: ownerId } },
    { chat: { type: 'private', id: 99 } },
    { from: { id: 99, is_bot: false } },
    { from: { id: ownerId, is_bot: true } },
    { from: { id: ownerId } },
    { forward_origin: { type: 'hidden_user' } },
    { via_bot: { id: 72 } },
    { sender_chat: { id: 72 } },
    { text: ' \n ' },
    { text: undefined },
    { message_id: undefined },
    { message_id: 0 },
  ].map(fields => ({ ...dm, ...fields }))];
  for (const message of denied) {
    assert.equal(withOwnerTurn(message, ownerId, () => assert.fail('denied callback ran')), undefined);
  }
  assert.equal(withOwnerTurn(dm, undefined, () => assert.fail('missing owner callback ran')), undefined);
  assert.equal(currentOwnerTurn(), undefined);
});

test('turn metadata is stable across awaits and unavailable to detached work after return', async () => {
  const release = gate();
  let detached;
  const result = await withOwnerTurn(dm, ownerId, async () => {
    const turn = currentOwnerTurn();
    assert.equal(turn.telegramMessageId, dm.message_id);
    assert.ok(turn.runId);
    assert.ok(Object.isFrozen(turn));
    detached = release.ready.then(() => currentOwnerTurn());
    await Promise.resolve();
    assert.strictEqual(currentOwnerTurn(), turn);
    return 'answer';
  });
  assert.equal(result, 'answer');
  assert.equal(currentOwnerTurn(), undefined);
  release.open();
  assert.equal(await detached, undefined);
});

test('synchronous return, throw, and async rejection revoke their turns', async () => {
  let detached;
  const captureDetached = () => { detached = Promise.resolve().then(() => currentOwnerTurn()); };
  assert.equal(withOwnerTurn(dm, ownerId, () => { captureDetached(); return 42; }), 42);
  assert.equal(await detached, undefined);

  const error = new Error('turn failed');
  assert.throws(() => withOwnerTurn(dm, ownerId, () => { captureDetached(); throw error; }), error);
  assert.equal(await detached, undefined);

  const release = gate();
  await assert.rejects(withOwnerTurn(dm, ownerId, async () => {
    detached = release.ready.then(() => currentOwnerTurn());
    throw error;
  }), error);
  release.open();
  assert.equal(await detached, undefined);
});

test('overlapping turns are isolated and expiring one leaves the other active', async () => {
  const firstGate = gate();
  const secondGate = gate();
  let firstTurn;
  let secondTurn;
  const first = withOwnerTurn(dm, ownerId, async () => {
    firstTurn = currentOwnerTurn();
    await firstGate.ready;
    assert.strictEqual(currentOwnerTurn(), firstTurn);
  });
  const second = withOwnerTurn({ ...dm, message_id: 2 }, ownerId, async () => {
    secondTurn = currentOwnerTurn();
    await secondGate.ready;
    assert.strictEqual(currentOwnerTurn(), secondTurn);
  });
  assert.equal(currentOwnerTurn(), undefined);
  assert.equal(firstTurn.telegramMessageId, 1);
  assert.equal(secondTurn.telegramMessageId, 2);
  assert.notEqual(firstTurn.runId, secondTurn.runId);
  firstGate.open();
  await first;
  secondGate.open();
  await second;
  assert.equal(currentOwnerTurn(), undefined);
});

test('Telegram scopes the answer, not typing or delivery', async () => {
  let handle;
  const bot = { on(event, handler) { assert.equal(event, 'message:text'); handle = handler; } };
  const prompts = [];
  const replies = [];
  attachOwnerChat(bot, ownerId, {
    messages: [],
    async prompt(text) {
      await Promise.resolve();
      const turn = currentOwnerTurn();
      prompts.push({ text, turn });
      this.messages.push({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'answer' }] });
    },
  });
  const ctx = {
    message: { ...dm, text: ' hello ' },
    async replyWithChatAction() { assert.equal(currentOwnerTurn(), undefined); },
    async reply(text) { assert.equal(currentOwnerTurn(), undefined); replies.push(text); },
  };
  await handle({ ...ctx, message: { ...dm, via_bot: { id: 72 } } });
  await handle(ctx);
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].text, 'hello');
  assert.equal(prompts[0].turn.telegramMessageId, dm.message_id);
  assert.deepEqual(replies, ['answer']);
});
