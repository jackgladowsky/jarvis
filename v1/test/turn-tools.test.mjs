import assert from 'node:assert/strict';
import test from 'node:test';
import { currentOwnerTurn, withOwnerTurn } from '../src/owner-turn.mjs';
import { attachOwnerChat } from '../src/telegram-chat.mjs';
import { guardTool } from '../src/turn-tools.mjs';

const ownerId = 41;
const dm = {
  message_id: 12, chat: { type: 'private', id: ownerId }, from: { id: ownerId, is_bot: false }, text: '  hello  ',
};

function attach(session, record) {
  let handle;
  const bot = { on(event, handler) { assert.equal(event, 'message:text'); handle = handler; } };
  attachOwnerChat(bot, ownerId, session, { record });
  return handle;
}

function assistant(text) {
  return { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text }] };
}

function context(reply) {
  return {
    message: dm,
    async replyWithChatAction() { assert.equal(currentOwnerTurn(), undefined); },
    async reply(text) {
      assert.equal(currentOwnerTurn(), undefined);
      return reply(text);
    },
  };
}

test('guard denies a direct call without running the tool or tracing it as an owner call', async () => {
  let calls = 0;
  const events = [];
  const tool = guardTool({ name: 'read', execute() { calls++; } }, async event => { events.push(event); });
  const previousTurn = withOwnerTurn(dm, ownerId, () => currentOwnerTurn());
  await assert.rejects(tool.execute('direct', { path: 'fixture.txt', ...previousTurn }), /active owner turn/);
  assert.equal(calls, 0);
  assert.deepEqual(events, []);
});

test('guard waits for start tracing, passes Pi arguments through, and previews only text', async () => {
  const events = [];
  const params = { path: 'fixture.png', other: 'private-extra-field' };
  const signal = new AbortController().signal;
  const onUpdate = () => {};
  const sdkContext = {};
  const result = {
    content: [
      { type: 'image', data: 'image-content-bytes', mimeType: 'image/png' },
      { type: 'text', text: 'x'.repeat(1023) + '😀 omitted text' },
    ],
    details: { truncation: { truncated: true, content: 'details-payload' } },
    structuredContent: { type: 'image', data: 'structured-image-bytes' },
  };
  const definition = {
    name: 'read', parameters: {},
    async execute(...args) {
      assert.strictEqual(this, definition);
      assert.deepEqual(args, ['call-1', params, signal, onUpdate, sdkContext]);
      assert.strictEqual(args[1], params);
      assert.equal(events[0].type, 'tool.start');
      assert.equal(currentOwnerTurn().runId, events[0].runId);
      return result;
    },
  };
  const tool = guardTool(definition, async event => { await Promise.resolve(); events.push(event); });
  assert.strictEqual(tool.parameters, definition.parameters);
  assert.strictEqual(await withOwnerTurn(dm, ownerId, () => tool.execute('call-1', params, signal, onUpdate, sdkContext)), result);
  const [start, outcome] = events;
  assert.equal(events.length, 2);
  assert.ok(start.runId);
  for (const event of events) {
    assert.equal(event.runId, start.runId);
    assert.equal(event.telegramMessageId, dm.message_id);
    assert.equal(event.toolCallId, 'call-1');
    assert.equal(event.toolName, 'read');
  }
  assert.equal(start.path, params.path);
  assert.equal(outcome.type, 'tool.outcome');
  assert.equal(outcome.status, 'ok');
  assert.equal(outcome.textPreview, 'x'.repeat(1023));
  assert.equal(outcome.previewTruncated, true);
  assert.equal(outcome.toolTruncated, true);
  assert.doesNotMatch(JSON.stringify(events), /image-content-bytes|structured-image-bytes|details-payload|private-extra-field|omitted text/);
});

test('guard traces thrown errors and Pi error results without changing either', async () => {
  const events = [];
  const error = new Error('Command timed out');
  const failure = { isError: true, structuredContent: { exit_code: 1 }, content: [{ type: 'text', text: 'Command exited with code 1' }] };
  const tool = guardTool({ name: 'bash', execute(id) { if (id === 'timeout') throw error; return failure; } },
    async event => { events.push(event); });
  await withOwnerTurn(dm, ownerId, async () => {
    await assert.rejects(tool.execute('timeout', { command: 'fixture' }), cause => cause === error);
    assert.strictEqual(await tool.execute('nonzero', { command: 'fixture' }), failure);
  });
  assert.equal(events[0].command, 'fixture');
  assert.deepEqual(events.map(event => [event.type, event.toolCallId, event.status]), [
    ['tool.start', 'timeout', undefined], ['tool.outcome', 'timeout', 'error'],
    ['tool.start', 'nonzero', undefined], ['tool.outcome', 'nonzero', 'error'],
  ]);
  assert.equal(events[1].error, error.message);
  assert.equal(events[3].textPreview, failure.content[0].text);
  assert.equal(events[3].exitCode, 1);
});

test('guard rechecks authority after a detached call finishes recording its start', async () => {
  let release;
  const pendingStart = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const events = [];
  const tool = guardTool({ name: 'read', execute() { calls++; } }, async event => {
    if (event.type === 'tool.start') await pendingStart;
    events.push(event);
  });
  let detached;
  withOwnerTurn(dm, ownerId, () => { detached = tool.execute('detached', {}); });
  release();
  await assert.rejects(detached, /Owner turn expired/);
  assert.equal(calls, 0);
  assert.deepEqual(events.map(event => event.type), ['tool.start', 'tool.outcome']);
});

test('guard fails closed on missing tool intent but preserves execution on a failed outcome write', async () => {
  let calls = 0;
  const definition = { name: 'read', execute() { calls++; return { content: [] }; } };
  const traceError = new Error('Trace unavailable');
  const deny = guardTool(definition, async () => { throw traceError; });
  const allow = guardTool(definition, async event => { if (event.type === 'tool.outcome') throw traceError; });
  await withOwnerTurn(dm, ownerId, async () => {
    await assert.rejects(deny.execute('denied', {}), cause => cause === traceError);
    assert.equal(calls, 0);
    assert.deepEqual(await allow.execute('allowed', {}), { content: [] });
    assert.equal(calls, 1);
  });
});

test('owner DM links its guarded tool, exact model answer, and each Telegram receipt', async () => {
  const events = [];
  const scopes = [];
  const record = async event => { await Promise.resolve(); events.push(event); scopes.push(currentOwnerTurn()); };
  const response = 'x'.repeat(4095) + '😀 end';
  const tool = guardTool({ name: 'read', async execute() { return { content: [{ type: 'text', text: 'fixture' }] }; } }, record);
  const replies = [];
  let promptTurn;
  const handle = attach({
    messages: [],
    async prompt(text) {
      assert.equal(text, 'hello');
      promptTurn = currentOwnerTurn();
      await tool.execute('from-model', { path: 'fixture.txt' });
      this.messages.push(assistant(response));
    },
  }, record);
  const ctx = context(text => { replies.push(text); return { message_id: 100 + replies.length }; });
  await handle({ ...ctx, message: { ...dm, forward_origin: { type: 'hidden_user' } } });
  assert.deepEqual(events, []);
  await handle(ctx);

  assert.deepEqual(replies, ['x'.repeat(4095), '😀 end']);
  assert.deepEqual(events.map(event => event.type), [
    'telegram.inbound', 'tool.start', 'tool.outcome', 'model.answer',
    'telegram.delivery.start', 'telegram.delivery.outcome', 'telegram.delivery.start', 'telegram.delivery.outcome',
  ]);
  for (const event of events) {
    assert.equal(event.runId, promptTurn.runId);
    assert.equal(event.telegramMessageId, dm.message_id);
  }
  assert.ok(promptTurn.runId);
  assert.ok(scopes.slice(3).every(scope => scope === undefined));
  assert.equal(events[0].text, dm.text);
  assert.equal(events[3].text, response);
  assert.deepEqual([events[5], events[7]].map(event => [event.status, event.chunkIndex, event.deliveredMessageId]), [
    ['delivered', 0, 101], ['delivered', 1, 102],
  ]);
});

test('Telegram failure is uncertain and is not retried or followed by a fallback', async () => {
  const events = [];
  const transportError = new Error('private-request-data');
  const handle = attach({ messages: [], async prompt() { this.messages.push(assistant('answer')); } },
    async event => { events.push(event); });
  const replies = [];
  await assert.rejects(handle(context(text => { replies.push(text); throw transportError; })), cause => cause === transportError);
  assert.deepEqual(replies, ['answer']);
  const outcome = events.at(-1);
  assert.equal(outcome.type, 'telegram.delivery.outcome');
  assert.equal(outcome.status, 'uncertain');
  assert.equal(outcome.deliveredMessageId, undefined);
  assert.equal(outcome.runId, events[0].runId);
  assert.doesNotMatch(JSON.stringify(events), /private-request-data/);
});

test('an incomplete model turn traces only the fallback, with no delivery claim without a receipt', async () => {
  const events = [];
  const handle = attach({ messages: [assistant('stale answer')], async prompt() {} },
    async event => { events.push(event); });
  const replies = [];
  await handle(context(text => { replies.push(text); }));
  assert.equal(replies.length, 1);
  assert.match(replies[0], /couldn’t complete that turn/);
  assert.doesNotMatch(JSON.stringify(events), /stale answer/);
  assert.deepEqual(events.map(event => [event.type, event.status]), [
    ['telegram.inbound', undefined], ['model.answer', 'error'],
    ['telegram.delivery.start', undefined], ['telegram.delivery.outcome', 'uncertain'],
  ]);
  assert.equal(events[2].kind, 'fallback');
  assert.equal(events[2].text, replies[0]);
  assert.equal(events[3].reason, 'missing_message_id');
});

test('failed trace writes do not cause a blind resend or model-error fallback', async () => {
  const attemptedEvents = [];
  const handle = attach({ messages: [], async prompt() { this.messages.push(assistant('answer')); } }, async event => {
    attemptedEvents.push(event);
    if (event.type === 'model.answer' || event.type === 'telegram.delivery.outcome') throw new Error('Trace unavailable');
  });
  const replies = [];
  await handle(context(text => { replies.push(text); return { message_id: 101 }; }));
  assert.deepEqual(replies, ['answer']);
  assert.deepEqual(attemptedEvents.map(event => event.type), [
    'telegram.inbound', 'model.answer', 'telegram.delivery.start', 'telegram.delivery.outcome',
  ]);
  assert.equal(attemptedEvents.at(-1).deliveredMessageId, 101);
});
