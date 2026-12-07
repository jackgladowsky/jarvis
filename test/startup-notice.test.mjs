import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bot } from 'grammy';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { openRunSession } from '../src/pi-session.mjs';
import { currentOwnerTurn } from '../src/owner-turn.mjs';
import { instrumentModelRuntime, subscribeSessionTrace } from '../src/trace/model-trace.mjs';
import { attachStartupNotice } from '../src/telegram/startup-notice.mjs';
import { openSharedChat } from '../src/memory/shared-chat.mjs';

const owner = 41, line = 'Fixture-generated line, not a preset.';
const botInfo = { id: 55, is_bot: true, first_name: 'FixtureBot', username: 'fixture_bot' };

for (const mode of ['generated', 'generation-error', 'ambiguous-send']) {
  test(`first successful poll opens a tool-free chat: ${mode}`, { timeout: 10_000 }, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'jarvis-startup-test-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const rt = await ModelRuntime.create({ authPath: join(dir, 'auth.json'), modelsPath: null,
      modelsStorePath: join(dir, 'catalog.json'), refreshOnCreate: false, allowModelNetwork: false });
    await rt.setRuntimeApiKey('openai', 'offline-fixture-only');
    const model = rt.getModel('openai', 'gpt-6.2-sol');
    const events = [], sends = [], polls = [], authority = [], record = async e => events.push(e);
    rt.streamSimple = m => {
      authority.push(currentOwnerTurn());
      const msg = { role: 'assistant', provider: m.provider, model: m.id, api: m.api, timestamp: Date.now(),
        content: [{ type: 'text', text: line }], stopReason: mode === 'generation-error' ? 'error' : 'stop',
        usage: { input: 3, output: 3, totalTokens: 6, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } } };
      return { async *[Symbol.asyncIterator]() { yield { type: 'done', message: msg }; }, result: async () => msg };
    };
    instrumentModelRuntime(rt, record);
    const session = await openRunSession({ cwd: dir, agentDir: dir, modelRuntime: rt, model,
      tools: [{ name: 'jarvis_fixture', label: 'fixture', description: 'Synthetic owner-only tool.',
        parameters: { type: 'object', properties: {} }, execute() { assert.fail('startup tool call'); } }] });
    session.settingsManager.getRetrySettings = () => ({ enabled: false });
    const unsubscribe = subscribeSessionTrace(session, record);
    t.after(() => { unsubscribe(); session.dispose(); });

    const bot = new Bot('fixture', { botInfo });
    const incoming = { update_id: 7, message: { message_id: 11, date: 1, chat: { id: owner, type: 'private' }, text: 'hello' } };
    let received = false;
    bot.api.config.use(async (_prev, method, payload) => {
      if (method === 'deleteWebhook') return { ok: true, result: true };
      if (method === 'sendMessage') {
        sends.push(payload);
        if (mode === 'ambiguous-send') throw Error('private transport failure');
        return { ok: true, result: { message_id: 101, chat: { id: owner, type: 'private' }, text: payload.text } };
      }
      assert.equal(method, 'getUpdates');
      if (payload.timeout === undefined) return { ok: true, result: [] }; // stop/confirm offset
      polls.push(payload.timeout);
      return { ok: true, result: polls.length === 1 ? [] : [incoming] };
    });
    const history = openSharedChat(':memory:'), pushed = [];
    t.after(() => history.close());
    history.subscribe(row => pushed.push(row));
    attachStartupNotice(bot, owner, session, record, { append: history.append });
    bot.on('message:text', async ctx => { received = ctx.message.message_id === 11; await bot.stop(); });
    await bot.start({ allowed_updates: ['message'] });

    assert.equal(received, true);
    assert.deepEqual(polls, [0, 30]);
    assert.deepEqual(authority, [undefined]);
    assert.deepEqual(session.getActiveToolNames(), ['jarvis_fixture']);
    const attempt = events.find(e => e.type === 'model.attempt.start');
    const voice = (await readFile(new URL('../SOUL.md', import.meta.url), 'utf8')).trim();
    assert.ok(voice && attempt.context.systemPrompt.includes(voice));
    assert.deepEqual(attempt.context.tools, []);
    assert.ok(attempt.context.messages.some(m => JSON.stringify(m.content).includes('One-time service event')));
    assert.equal(attempt.telegramMessageId, undefined);
    assert.equal(sends.length, 1);
    assert.equal(sends[0].chat_id, owner);
    const delivery = events.find(e => e.type === 'telegram.delivery.outcome');
    assert.equal(delivery.runId, attempt.runId);
    assert.deepEqual(history.recent(), pushed); // reconnect snapshot matches the rows pushed live
    assert.deepEqual(pushed.map(({ surface, role, runId, text }) => ({ surface, role, runId, text })),
      mode === 'ambiguous-send' ? [] : [{ surface: 'telegram', role: 'assistant', runId: attempt.runId, text: sends[0].text }]);
    const finalContext = session.messages.at(-1);
    assert.equal(finalContext.customType, 'startup-delivery');
    if (mode === 'generation-error') {
      assert.match(sends[0].text, /restarted successfully.*couldn’t generate/);
      assert.equal(delivery.source, 'fallback');
      assert.notEqual(sends[0].text, line); // never send partial text from an errored response
    } else {
      assert.equal(sends[0].text, line);
      assert.equal(delivery.source, 'model');
      assert.equal(delivery.attemptId, attempt.attemptId);
    }
    if (mode === 'ambiguous-send') {
      assert.equal(delivery.status, 'uncertain');
      assert.equal(delivery.deliveredMessageId, undefined);
      assert.match(finalContext.content, /not confirmed/);
    } else {
      assert.equal(delivery.status, 'delivered');
      assert.equal(delivery.deliveredMessageId, 101);
      assert.ok(finalContext.content.includes(sends[0].text));
    }
  });
}
