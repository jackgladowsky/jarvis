import assert from 'node:assert/strict';
import test from 'node:test';
import { createGoogleButtons } from '../src/telegram/google-buttons.mjs';
import { currentOwnerTurn, withOwnerTurn } from '../src/owner-turn.mjs';

const ownerId = 41;
const owner = { id: ownerId, is_bot: false };
const chat = { id: ownerId, type: 'private' };
const dm = { message_id: 12, from: owner, chat, text: 'Find the quote' };
const card = { message_id: 23, chat, date: 1 };
const request = {
  toolCallId: 'call_123', name: 'search_threads', target: 'subject:<private quote>',
  choices: ['DENY_ONCE', 'ALLOW_ONCE', 'ALLOW_TOOL_ALWAYS'],
};

function fixture(t, { send = () => card, ack = () => {}, edit = () => {}, record, ttlMs } = {}) {
  const sent = [], acks = [], edits = [], events = [];
  const sending = Promise.withResolvers();
  let handle;
  const buttons = createGoogleButtons({
    ownerId, ttlMs, record: record ?? (event => events.push(event)),
    bot: {
      on(event, handler) {
        assert.equal(event, 'callback_query:data');
        handle = handler;
      },
      api: {
        sendMessage(...args) {
          sent.push(args);
          sending.resolve();
          return send(...args);
        },
        editMessageReplyMarkup(...args) { edits.push(args); return edit(...args); },
      },
    },
  });
  t.after(buttons.close);
  return {
    ...buttons, sent, acks, edits, events, sending: sending.promise,
    askInTurn: fields => withOwnerTurn(dm, ownerId, () => buttons.ask({ ...request, ...fields })),
    tap(data, fields, next) {
      return handle({
        update: { update_id: 531 },
        callbackQuery: { from: owner, message: card, data, ...fields },
        answerCallbackQuery() { acks.push(data); return ack(); },
      }, next);
    },
    keyboard: (index = 0) => sent[index][2].reply_markup.inline_keyboard.flat(),
  };
}

const flush = () => new Promise(resolve => setImmediate(resolve));
const removal = [ownerId, card.message_id, { reply_markup: { inline_keyboard: [] } }];

function decisions(f) {
  return f.events.filter(event => event.type === 'gmail.permission.decision');
}

test('Calendar read approval identifies its operation and records the owner’s exact choice', async t => {
  const f = fixture(t);
  const result = f.askInTurn({ name: 'list_events', target: 'Primary calendar', choices: ['ALLOW_ONCE', 'DENY_ONCE'] });
  await f.sending; await flush();
  assert.match(f.sent[0][1], /list events on your primary calendar/);
  assert.deepEqual(f.keyboard().map(b => b.text), ['Allow once', 'Deny']);
  await f.tap(f.keyboard()[1].callback_data);
  assert.equal(await result, 'DENY_ONCE');
  assert.ok(f.events.some(e => e.type === 'calendar.permission.decision' && e.toolName === 'list_events'));
});

test('sends an anchored plain card and consumes only a verified owner tap, before ack', async t => {
  const finishingAck = Promise.withResolvers();
  const f = fixture(t, { send: () => ({ ...card, raw: 'SDK receipt contents' }), ack: () => finishingAck.promise });
  let turn;
  const pending = withOwnerTurn(dm, ownerId, () => {
    turn = currentOwnerTurn();
    return f.ask({ ...request, choices: ['ALLOW_TOOL_ALWAYS', 'ALLOW_ONCE', 'ALLOW_ONCE', 'UNKNOWN'] });
  });
  await f.sending;
  await flush();
  const [[chatId, text, options]] = f.sent;
  assert.equal(chatId, ownerId);
  assert.deepEqual(options.reply_parameters, { message_id: dm.message_id, allow_sending_without_reply: false });
  assert.deepEqual(options.link_preview_options, { is_disabled: true });
  assert.equal(options.parse_mode, undefined);
  assert.ok(text.startsWith('Google wants JARVIS to search your Gmail.'));
  assert.match(text, /expires after 3 minutes/);
  assert.match(text, /same Google tool by JARVIS \(read-only\)/);
  assert.ok(text.includes(`Operation: ${request.name}\nTarget: ${request.target}`));
  const keys = f.keyboard();
  assert.deepEqual(keys.map(button => button.text), ['Allow once', 'Always allow this tool']);
  assert.ok(keys.every(button => Buffer.byteLength(button.callback_data) <= 64));

  const decisionKey = keys[1].callback_data;
  const first = f.tap(decisionKey);
  const duplicate = f.tap(keys[0].callback_data);
  assert.equal(await pending, 'ALLOW_TOOL_ALWAYS');
  assert.deepEqual(f.acks, [decisionKey, keys[0].callback_data]);
  assert.deepEqual(f.edits, [removal]);
  finishingAck.resolve();
  await Promise.all([first, duplicate]);

  const [start, receipt, decision] = f.events;
  assert.equal(start.type, 'telegram.delivery.start');
  assert.equal(start.text, text);
  assert.deepEqual(start.choices, ['ALLOW_ONCE', 'ALLOW_TOOL_ALWAYS']);
  assert.equal(receipt.type, 'telegram.delivery.outcome');
  assert.equal(receipt.status, 'delivered');
  assert.equal(receipt.deliveredMessageId, card.message_id);
  assert.deepEqual(decisions(f), [decision]);
  assert.equal(decision.choice, 'ALLOW_TOOL_ALWAYS');
  assert.equal(decision.deliveredMessageId, card.message_id);
  assert.equal(decision.callbackMessageId, card.message_id);
  assert.equal(decision.updateId, 531);
  for (const event of f.events) {
    assert.equal(event.runId, turn.runId);
    assert.equal(event.promptId, start.promptId);
    assert.equal(event.toolCallId, request.toolCallId);
    assert.equal(event.toolName, request.name);
    assert.equal(event.telegramMessageId, dm.message_id);
    assert.equal(event.chatId, ownerId);
  }
  assert.doesNotMatch(JSON.stringify(f.events.slice(1)), /private quote/);
  assert.doesNotMatch(JSON.stringify(f.events), /SDK receipt contents|callback_data|inline_keyboard/);
  assert.ok(!JSON.stringify(f.events).includes(decisionKey.split(':')[1]));
});

test('ignores unrelated keys and acks early, forged, wrong-message and unoffered clicks without authorizing', async t => {
  const receipt = Promise.withResolvers();
  const f = fixture(t, { send: () => receipt.promise });
  const pending = f.askInTurn({ name: 'get_thread', target: 'thread-987', choices: ['DENY_ONCE'] });
  await f.sending;
  assert.ok(f.sent[0][1].startsWith('Google wants JARVIS to read a Gmail thread.'));
  assert.doesNotMatch(f.sent[0][1], /Always allow this tool/);
  const [deny] = f.keyboard();
  assert.deepEqual(f.keyboard().map(button => button.text), ['Deny']);
  let passed = false;
  await f.tap('other:feature', {}, () => { passed = true; });
  assert.equal(passed, true);
  assert.equal(f.acks.length, 0);
  await f.tap(deny.callback_data); // Telegram update before sendMessage's receipt is bound.
  assert.equal(decisions(f).length, 0);

  receipt.resolve(card);
  await flush();
  const key = deny.callback_data;
  for (const fields of [
    { from: { ...owner, id: 30 } },
    { from: { ...owner, is_bot: true } },
    { from: { id: ownerId } },
    { message: { ...card, chat: { id: 90, type: 'private' } } },
    { message: { ...card, chat: { ...chat, type: 'group' } } },
    { message: { ...card, message_id: dm.message_id } },
    { message: { ...card, date: 0 } },
    { message: undefined, inline_message_id: 'inline' },
  ]) await f.tap(key, fields);
  await f.tap(key.replace('DENY_ONCE', 'ALLOW_ONCE'));
  await f.tap(key.replace(/:[^:]+:/, ':AAAAAAAAAAAAAAAAAAAAAA:'));
  await f.tap('gmail:malformed');
  assert.equal(f.acks.length, 12);
  assert.deepEqual(decisions(f), []);
  assert.deepEqual(f.edits, []);

  await f.tap(key);
  assert.equal(await pending, 'DENY_ONCE');
  assert.deepEqual(decisions(f).map(event => event.choice), ['DENY_ONCE']);
});

test('a recycled card ID does not bind an old nonce, including after restart', async t => {
  const first = fixture(t);
  const firstPending = first.askInTurn();
  await flush();
  const oldKey = first.keyboard()[0].callback_data;
  await first.tap(oldKey);
  assert.equal(await firstPending, 'ALLOW_ONCE');

  for (const f of [first, fixture(t)]) {
    const pending = f.askInTurn();
    await flush();
    const key = f.keyboard(f.sent.length - 1)[0].callback_data;
    assert.notEqual(key, oldKey);
    const priorDecisions = decisions(f).length;
    await f.tap(oldKey);
    assert.equal(f.acks.at(-1), oldKey);
    assert.equal(decisions(f).length, priorDecisions);
    await f.tap(key);
    assert.equal(await pending, 'ALLOW_ONCE');
  }
});

test('requires an active turn and at least one supported choice before sending', async t => {
  const f = fixture(t);
  await assert.rejects(f.ask(request), /active owner turn/);
  await assert.rejects(f.askInTurn({ choices: ['ALLOW_ALL'] }), /No supported/);
  await assert.rejects(f.askInTurn({ signal: AbortSignal.abort('private abort reason') }), { message: 'Gmail approval aborted' });
  let detached;
  withOwnerTurn(dm, ownerId, () => { detached = f.ask(request); });
  await assert.rejects(detached, /owner turn ended/);
  assert.deepEqual(f.sent, []);
});

test('rejects a tap after the initiating turn detaches, even from another active turn', async t => {
  const f = fixture(t);
  let detached;
  await withOwnerTurn(dm, ownerId, async () => {
    detached = f.ask(request);
    await f.sending;
    await flush();
  });
  const rejected = assert.rejects(detached, /owner turn ended/);
  const key = f.keyboard()[0].callback_data;
  await withOwnerTurn(dm, ownerId, () => f.tap(key));
  await rejected;
  assert.deepEqual(decisions(f), []);
  assert.deepEqual(f.acks, [key]);
  assert.deepEqual(f.edits, [removal]);
});

test('expires a delivered card, removes its buttons and acks a stale tap', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t, { ttlMs: 10 });
  const pending = f.askInTurn();
  const rejected = assert.rejects(pending, /expired/);
  await f.sending;
  await flush();
  t.mock.timers.tick(10);
  await rejected;
  const key = f.keyboard()[0].callback_data;
  await f.tap(key);
  assert.deepEqual(f.acks, [key]);
  assert.deepEqual(f.edits, [removal]);
  assert.deepEqual(decisions(f), []);
});

for (const reason of ['aborted', 'expired', 'closed']) {
  test(`${reason} while sending rejects immediately and disarms a late receipt`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const receipt = Promise.withResolvers();
    const f = fixture(t, { send: () => receipt.promise });
    const abort = new AbortController();
    const pending = f.askInTurn({ signal: abort.signal });
    const rejected = assert.rejects(pending, { message: `Gmail approval ${reason}` });
    await f.sending;
    if (reason === 'aborted') abort.abort('private SDK reason');
    if (reason === 'expired') {
      t.mock.timers.tick(179_999);
      assert.deepEqual(f.events.map(event => event.type), ['telegram.delivery.start']);
      t.mock.timers.tick(1);
    }
    if (reason === 'closed') {
      f.close();
      f.close();
      await assert.rejects(f.askInTurn(), /closed/);
      assert.equal(f.sent.length, 1);
    }
    await rejected;
    const key = f.keyboard()[0].callback_data;
    assert.deepEqual(f.edits, []);
    receipt.resolve(card);
    await flush();
    await f.tap(key);
    assert.deepEqual(f.acks, [key]);
    assert.deepEqual(f.edits, [removal]);
    assert.deepEqual(decisions(f), []);
    assert.ok(f.events.some(event => event.status === 'delivered' && event.deliveredMessageId === card.message_id));
    assert.doesNotMatch(JSON.stringify(f.events), /private SDK reason/);
  });
}

test('sanitizes send failures, never retries, and does not let ack/edit failures block a journaled approval', async t => {
  function sdkError() { throw new Error('private SDK exception'); }
  const failed = fixture(t, { send: sdkError });
  await assert.rejects(failed.askInTurn(), { message: 'Gmail approval prompt failed' });
  assert.equal(failed.sent.length, 1);
  assert.equal(failed.events.find(event => event.type === 'telegram.delivery.outcome').status, 'uncertain');
  assert.doesNotMatch(JSON.stringify(failed.events), /private SDK exception/);
  assert.deepEqual(failed.edits, []);

  const f = fixture(t, { ack: sdkError, edit: sdkError });
  const pending = f.askInTurn();
  await flush();
  await f.tap(f.keyboard()[0].callback_data);
  assert.equal(await pending, 'ALLOW_ONCE');
  assert.equal(f.acks.length, 1);
  assert.deepEqual(f.edits, [removal]);
});

test('an allow tap is single-use during journaling and an unsuccessful write never grants it', async t => {
  const write = Promise.withResolvers();
  const events = [];
  const f = fixture(t, { record(event) {
    events.push(event);
    if (event.type === 'gmail.permission.decision') return write.promise;
  } });
  let settled = false;
  const pending = f.askInTurn().finally(() => { settled = true; });
  const rejected = assert.rejects(pending, { message: 'Gmail approval decision could not be recorded' });
  await flush();
  const key = f.keyboard()[0].callback_data;
  await f.tap(key);
  await f.tap(key);
  await f.tap(f.keyboard()[2].callback_data);
  await flush();
  assert.equal(settled, false);
  assert.equal(events.filter(event => event.type === 'gmail.permission.decision').length, 1);
  assert.equal(f.acks.length, 3);
  write.reject(new Error('private journal error'));
  await rejected;
  await f.tap(key);
  assert.deepEqual(f.edits, [removal]);
  assert.doesNotMatch(JSON.stringify(events), /private journal error/);
});

for (const reason of ['aborted', 'expired', 'closed']) {
  test(`${reason} while journaling revokes the claimed approval even if the write succeeds`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const write = Promise.withResolvers();
    const attrs = [];
    const f = fixture(t, { record(event) {
      if (event.type === 'gmail.permission.decision') {
        attrs.push(event);
        return write.promise;
      }
    } });
    const abort = new AbortController();
    const pending = f.askInTurn({ signal: abort.signal });
    const rejected = assert.rejects(pending, { message: `Gmail approval ${reason}` });
    await flush();
    const key = f.keyboard()[1].callback_data;
    await f.tap(key);
    assert.equal(attrs.length, 1);
    if (reason === 'aborted') abort.abort();
    if (reason === 'expired') t.mock.timers.tick(180_000);
    if (reason === 'closed') f.close();
    await rejected;
    write.resolve();
    await f.tap(key);
    assert.equal(attrs.length, 1);
    assert.deepEqual(f.edits, [removal]);
  });
}
