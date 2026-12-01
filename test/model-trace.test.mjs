import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { currentModelAttempt, instrumentModelRuntime, subscribeSessionTrace } from '../src/trace/model-trace.mjs';
import { withOwnerTurn } from '../src/owner-turn.mjs';
import { openRunSession } from '../src/pi-session.mjs';

const owner = 123;
const run = (id, fn) => withOwnerTurn({ message_id: id, text: 'fixture',
  chat: { id: owner, type: 'private' }, from: { id: owner, is_bot: false } }, owner, fn);
const model = { provider: 'fixture', id: 'test', api: 'anthropic-messages', maxTokens: 1000 };
const assistant = (content, extra = {}) => ({ role: 'assistant', provider: model.provider, model: model.id, api: model.api,
  timestamp: Date.now(), content, stopReason: 'stop', usage: { input: 8, output: 2, cacheRead: 1, cacheWrite: 0, totalTokens: 11 }, ...extra });
const plainText = text => ({ type: 'text', text });
const types = (records, type) => records.filter(record => record.type === type);

function fakeSession() {
  let listener;
  return { sessionId: 'fake-session', emit(event) { listener?.(event); }, subscribe(fn) {
    listener = fn;
    return () => { listener = undefined; };
  } };
}

function fakeStream(final, started = Promise.resolve()) {
  return {
    result: () => started.then(() => final),
    async *[Symbol.asyncIterator]() {
      await started;
      yield { type: 'start', partial: final };
      yield { type: 'thinking_delta', delta: 'private-stream-delta', partial: final };
      yield { type: 'text_delta', delta: 'ok', partial: final };
      yield { type: 'done', message: final };
    },
  };
}

function assertAbsent(records, ...canaries) {
  const serialized = JSON.stringify(records);
  for (const canary of canaries) assert.equal(serialized.includes(canary), false, `leaked ${canary}`);
}

test('decorates only the runtime instance and snapshots the effective, transformed request without mutating it', async () => {
  const records = [];
  const final = assistant([plainText('ok'), { type: 'thinking', thinking: 'private-thinking', thinkingSignature: 'private-signature' },
    { type: 'text', text: 'public', textSignature: 'private-text-signature' }]);
  const tool = { name: 'lookup', description: 'look up a fixture', parameters: { type: 'object' }, execute() {} };
  const context = { systemPrompt: 'base prompt', tools: [tool], messages: [
    { role: 'system', content: 'extra instructions', sections: { note: 'new section' }, toolsAdded: [{ ...tool, name: 'added' }] },
    { role: 'user', content: [plainText('question')], timestamp: 1 },
  ] };
  const body = Object.freeze({ model: 'test', messages: [
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'payload-raw-thinking', signature: 'payload-signature' },
      { type: 'redacted_thinking', data: 'payload-encrypted' }, { thought: true, text: 'google-thought' }, plainText('wire-visible')] },
  ], headers: { authorization: 'header-canary' }, providerData: { value: 'opaque-canary' },
  thinking: { type: 'enabled', budget_tokens: 2048 }, temperature: 0.5 });
  let wire, opts, actualContext;
  class Runtime {
    streamSimple(receivedModel, receivedContext, options) {
      assert.equal(this, runtime);
      actualContext = receivedContext;
      opts = options;
      return fakeStream(final, Promise.resolve(options.onPayload(body, receivedModel)).then(next => { wire = next ?? body; }));
    }
  }
  const runtime = new Runtime();
  const untouched = new Runtime();
  const original = runtime.streamSimple;
  const record = r => records.push(r);
  instrumentModelRuntime(runtime, record);
  instrumentModelRuntime(runtime, () => assert.fail('instrumented twice'));
  assert.equal(untouched.streamSimple, original);
  const outside = runtime.streamSimple(model, context, { onPayload: () => body });
  await outside.result();
  assert.equal(records.length, 0);

  const options = { apiKey: 'option-key-canary', headers: { Authorization: 'option-header-canary' },
    env: { SECRET: 'option-env-canary' }, metadata: { unknown: 'option-metadata-canary' },
    temperature: 0.5, maxTokens: 300, reasoning: 'high', thinkingBudgets: { high: 500 },
    async onPayload(value, requestModel) {
      assert.equal(value, body);
      assert.equal(requestModel, model);
      return { ...value, temperature: 0.75 };
    },
  };
  await run(71, async () => {
    const stream = runtime.streamSimple(model, context, options);
    const streamed = [];
    for await (const event of stream) streamed.push(event);
    assert.equal(streamed.at(-1).message, final);
    assert.equal(await stream.result(), final);
    assert.equal(wire.temperature, 0.75);
    assert.equal(wire.headers.authorization, 'header-canary');
    assert.equal(wire.messages[0].content[0].signature, 'payload-signature');
    assert.equal(actualContext, context);
    assert.equal(opts.apiKey, options.apiKey);
    assert.notEqual(opts.onPayload, options.onPayload);
  });
  const [start, request, end] = records;
  assert.deepEqual(records.map(r => r.type), ['model.attempt.start', 'model.attempt.payload', 'model.attempt.end']);
  assert.match(start.attemptId, /^[a-f0-9-]{36}$/);
  assert.equal(start.telegramMessageId, 71);
  assert.ok(records.every(r => r.runId === start.runId && r.attemptId === start.attemptId));
  assert.equal(start.settings.thinkingLevel, 'high');
  assert.equal(start.settings.thinkingBudgets.high, 500);
  assert.equal(start.settings.maxTokens, 300);
  assert.equal(start.context.systemPrompt, 'base prompt\n\nextra instructions\n\nnew section');
  assert.deepEqual(start.context.tools.map(t => t.name), ['lookup', 'added']);
  assert.deepEqual(start.context.messages.at(-1).content, [plainText('question')]);
  assert.equal(request.payload.temperature, 0.75);
  assert.deepEqual(request.payload.thinking, { type: 'enabled', budget_tokens: 2048 });
  assert.equal(request.payload.messages[0].content.at(-1).text, 'wire-visible');
  assert.ok(end.durationMs >= end.firstTextMs && end.firstTextMs >= end.firstDeltaMs && end.firstDeltaMs >= end.firstEventMs);
  assert.equal(end.message.usage.totalTokens, 11);
  assertAbsent(records, 'private-thinking', 'private-signature', 'private-text-signature', 'private-stream-delta',
    'payload-raw-thinking', 'payload-signature', 'payload-encrypted', 'google-thought', 'header-canary', 'opaque-canary',
    'option-key-canary', 'option-header-canary', 'option-env-canary', 'option-metadata-canary');
  assert.equal(currentModelAttempt(), undefined);
});

test('explicit compaction linkage, result-only completion, lifecycle, and unsubscribe', async () => {
  const records = [];
  const final = assistant([plainText('checkpoint')]);
  const runtime = { streamSimple() {
    const { promise, resolve } = Promise.withResolvers();
    const source = { result: () => promise, push(event) { if (event.type === 'done') resolve(event.message); },
      [Symbol.asyncIterator]() { assert.fail('must not drain a result-only stream'); } };
    queueMicrotask(() => {
      source.push({ type: 'start' });
      source.push({ type: 'text_delta', delta: 'checkpoint' });
      source.push({ type: 'done', message: final });
    });
    return source;
  } };
  const session = fakeSession();
  const record = r => records.push(r);
  instrumentModelRuntime(runtime, record);
  const unsubscribe = subscribeSessionTrace(session, record);
  session.emit({ type: 'message_end', message: final }); // no owner scope
  await run(72, async () => {
    session.emit({ type: 'compaction_start', reason: 'manual' });
    assert.equal(await runtime.streamSimple(model, { systemPrompt: 'summarize', messages: [] }).result(), final);
    session.emit({ type: 'summarization_retry_scheduled', attempt: 1, maxAttempts: 2, delayMs: 4, errorMessage: 'connection closed' });
    session.emit({ type: 'summarization_retry_attempt_start', source: 'compaction', reason: 'manual' });
    session.emit({ type: 'summarization_retry_finished' });
    session.emit({ type: 'compaction_end', reason: 'manual', result: { summary: 'checkpoint', firstKeptEntryId: 'keep',
      tokensBefore: 40, estimatedTokensAfter: 5, usage: final.usage, details: { arbitrary: 'opaque-compaction-details' } }, aborted: false, willRetry: false });
    session.emit({ type: 'message_end', message: { role: 'custom', customType: 'info', content: 'safe custom', display: false } });
    const count = records.length;
    unsubscribe();
    session.emit({ type: 'agent_end', messages: [final] });
    assert.equal(records.length, count);
  });
  const [compactionStart] = types(records, 'pi.compaction_start');
  const [attempt] = types(records, 'model.attempt.start');
  const [end] = types(records, 'model.attempt.end');
  const [compactionEnd] = types(records, 'pi.compaction_end');
  assert.equal(compactionStart.compactionId, attempt.compactionId);
  assert.equal(end.message.content[0].text, 'checkpoint');
  assert.ok(end.firstTextMs >= 0 && end.durationMs >= end.firstTextMs);
  assert.equal(compactionEnd.compactionId, attempt.compactionId);
  assert.deepEqual(compactionEnd.attemptIds, [attempt.attemptId]);
  assert.equal(compactionEnd.result.usage.totalTokens, 11);
  assert.equal(compactionEnd.result.firstKeptEntryId, 'keep');
  assert.equal(types(records, 'pi.summarization_retry_scheduled')[0].errorMessage, 'connection closed');
  assert.equal(types(records, 'pi.summarization_retry_attempt_start')[0].source, 'compaction');
  assert.equal(types(records, 'pi.summarization_retry_finished').length, 1);
  assert.equal(types(records, 'pi.message_end')[0].message.content, 'safe custom');
  assertAbsent(records, 'opaque-compaction-details');
});

test('trace errors do not escape; original hook and stream failures retain their behavior', async () => {
  const rec = () => Promise.reject(new Error('async sink failure'));
  const session = fakeSession();
  const unsub = subscribeSessionTrace(session, () => { throw new Error('sync sink failure'); });
  const boom = new Error('setup failed');
  const resultError = new Error('result failed');
  const hookError = new Error('caller hook failed');
  let mode;
  const runtime = { streamSimple(_model, _context, options) {
    if (mode === 'setup') throw boom;
    if (mode === 'async setup') return Promise.reject(boom);
    if (mode === 'hook') return { result: () => options.onPayload({}, model) };
    return { result: () => Promise.reject(resultError), async *[Symbol.asyncIterator]() { throw resultError; } };
  } };
  instrumentModelRuntime(runtime, rec);
  await run(73, async () => {
    session.emit({ type: 'message_end', message: assistant([plainText('still works')]) });
    mode = 'setup';
    assert.throws(() => runtime.streamSimple(model, { messages: [] }), e => e === boom);
    mode = 'async setup';
    await assert.rejects(runtime.streamSimple(model, { messages: [] }), e => e === boom);
    mode = 'hook';
    await assert.rejects(runtime.streamSimple(model, { messages: [] }, { onPayload: async () => { throw hookError; } }).result(), e => e === hookError);
    mode = 'result';
    const stream = runtime.streamSimple(model, { messages: [] });
    await assert.rejects(async () => { for await (const _ of stream) assert.fail('unexpected stream event'); }, e => e === resultError);
    // The ignored result and rejecting recorder must not cause unhandled rejection.
    await setImmediate();
    await assert.rejects(stream.result(), e => e === resultError);
  });
  unsub();
});

test('concurrent owner scopes and detached descendants do not cross-link attempts', async () => {
  const records = [];
  const { promise, resolve } = Promise.withResolvers();
  const runtime = { streamSimple: () => fakeStream(assistant([plainText('ok')])) };
  instrumentModelRuntime(runtime, record => records.push(record));
  const links = [];
  const first = run(81, async () => {
    await runtime.streamSimple(model, { messages: [] }).result();
    await promise;
    links.push(currentModelAttempt());
  });
  await run(82, async () => {
    await runtime.streamSimple(model, { messages: [] }).result();
    links.push(currentModelAttempt());
  });
  let detached;
  run(83, () => {
    detached = promise.then(async () => {
      assert.equal(currentModelAttempt(), undefined);
      await runtime.streamSimple(model, { messages: [] }).result();
    });
  });
  resolve();
  await Promise.all([first, detached]);
  const starts = types(records, 'model.attempt.start');
  assert.deepEqual(starts.map(r => r.telegramMessageId), [81, 82]);
  assert.notEqual(starts[0].runId, starts[1].runId);
  assert.deepEqual(links, [{ attemptId: starts[1].attemptId }, { attemptId: starts[0].attemptId }]);
});

function sse(events) {
  return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
    { headers: { 'content-type': 'text/event-stream', 'set-cookie': 'response-header-canary' } });
}

const itemEvent = (suffix, item, output_index = 0) => ({ type: `response.output_item.${suffix}`, item, output_index });
const done = (id, ...output) => ({ type: 'response.completed', response: { id, output, status: 'completed',
  usage: { input_tokens: 12, output_tokens: 4, total_tokens: 16, input_tokens_details: { cached_tokens: 2 }, output_tokens_details: { reasoning_tokens: 1 } } } });

test('pinned SDK + real Responses adapter: a failed attempt, retry, tool, and subsequent inference join correctly', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'jarvis-model-trace-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const modelRuntime = await ModelRuntime.create({ modelsPath: null, authPath: join(cwd, 'auth.json'),
    refreshOnCreate: false, allowModelNetwork: false });
  const selected = modelRuntime.getModels('openai').find(m => m.api === 'openai-responses' && m.reasoning);
  assert.ok(selected);
  const key = 'sk-fixture-transport-key';
  await modelRuntime.setRuntimeApiKey('openai', key);
  const wire = [];
  const records = [];
  const record = event => records.push(event);
  const toolItem = { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'jarvis_lookup', arguments: '{"name":"apricot"}' };
  const reasonItem = { type: 'reasoning', id: 'rs_1', encrypted_content: 'fixture-encrypted-reasoning',
    content: [{ type: 'reasoning_text', text: 'fixture-raw-reasoning' }], summary: [{ type: 'summary_text', text: 'public summary' }] };
  const answerItem = { type: 'message', role: 'assistant', id: 'msg_1', phase: 'final_answer',
    content: [{ type: 'output_text', text: 'The answer is apricot.', annotations: [] }] };
  const replies = [
    () => sse([{ type: 'response.failed', response: { status: 'failed',
      error: { code: 'server_error', message: '503 overloaded; Authorization: Bearer error-header-canary' } } }]),
    () => sse([itemEvent('added', reasonItem), { type: 'response.reasoning_text.delta', output_index: 0, delta: 'fixture-raw-delta' },
      itemEvent('done', reasonItem), itemEvent('added', toolItem, 1), itemEvent('done', toolItem, 1), done('resp_tool', reasonItem, toolItem)]),
    () => sse([itemEvent('added', answerItem), { type: 'response.output_text.delta', output_index: 0, delta: 'The answer is apricot.' },
      itemEvent('done', answerItem), done('resp_final', answerItem)]),
  ];
  const upstream = modelRuntime.streamSimple;
  modelRuntime.streamSimple = function (m, ctx, options) {
    return upstream.call(this, m, ctx, { ...options, maxRetries: 0, fetch: async (url, init) => {
      const request = new Request(url, init);
      wire.push({ body: await request.json(), auth: request.headers.get('authorization') });
      const reply = replies.shift();
      if (!reply) throw new Error('unexpected fixture request');
      return reply();
    } });
  };
  instrumentModelRuntime(modelRuntime, record);
  let toolLink;
  const session = await openRunSession({ cwd, agentDir: cwd, modelRuntime, model: selected, thinkingLevel: 'high', tools: [{
    name: 'jarvis_lookup', label: 'Look up', description: 'Read a synthetic entry.',
    parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    async execute(id, { name }) {
      toolLink = currentModelAttempt(id);
      return { content: [plainText(`${name} is ripe`)], details: { source: 'fixture' },
        structuredContent: { fruit: name }, usage: { input: 0, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 2 } };
    },
  }] });
  t.after(() => session.dispose());
  session.setAutoCompactionEnabled(false);
  session.settingsManager.getRetrySettings = () => ({ enabled: true, maxRetries: 1, baseDelayMs: 1, maxAgentDelayMs: 1 });
  const unsubscribe = subscribeSessionTrace(session, record);
  try { await run(91, () => session.prompt('Find the sample fruit', { expandPromptTemplates: false })); }
  finally { unsubscribe(); }

  assert.equal(wire.length, 3);
  assert.ok(wire.every(request => request.auth === `Bearer ${key}`));
  assert.match(JSON.stringify(wire[2].body), /fixture-encrypted-reasoning/); // Pi itself still gets its replay data.
  const attempts = types(records, 'model.attempt.start');
  const outputs = types(records, 'model.attempt.end');
  const payloads = types(records, 'model.attempt.payload');
  assert.equal(attempts.length, 3);
  assert.equal(payloads.length, 3);
  assert.deepEqual(outputs.map(r => r.stopReason), ['error', 'toolUse', 'stop']);
  assert.equal(new Set(attempts.map(r => r.attemptId)).size, 3);
  assert.equal(attempts[1].retryOfAttemptId, attempts[0].attemptId);
  assert.match(attempts[0].context.systemPrompt, /You are JARVIS/);
  assert.equal(attempts[0].context.tools[0].name, 'jarvis_lookup');
  assert.match(JSON.stringify(payloads[0].payload.input), /Find the sample fruit/);
  assert.match(JSON.stringify(payloads[2].payload.input), /apricot is ripe/);
  assert.match(outputs[0].message.errorMessage, /503 overloaded/);
  assert.equal(types(records, 'pi.auto_retry_start')[0].attemptId, attempts[0].attemptId);
  assert.equal(types(records, 'pi.auto_retry_end')[0].attemptId, attempts[1].attemptId);
  assert.equal(types(records, 'pi.agent_settled').length, 1);
  const finalized = types(records, 'pi.message_end');
  const assistantRecords = finalized.filter(r => r.message.role === 'assistant');
  assert.deepEqual(assistantRecords.map(r => r.attemptId), attempts.map(r => r.attemptId));
  assert.equal(assistantRecords[1].message.content[0].text, 'public summary');
  assert.deepEqual(assistantRecords[1].message.content[1].arguments, { name: 'apricot' });
  assert.equal(assistantRecords[2].message.usage.totalTokens, 16);
  assert.equal(assistantRecords[2].message.usage.cacheRead, 2);
  assert.equal(assistantRecords[2].message.content[0].text, 'The answer is apricot.');
  assert.ok(outputs[2].firstTextMs >= 0);
  const toolResult = finalized.find(r => r.message.role === 'toolResult');
  const toolEnd = types(records, 'pi.tool_execution_end')[0];
  assert.deepEqual(toolLink, { attemptId: attempts[1].attemptId });
  assert.equal(toolResult.attemptId, toolLink.attemptId);
  assert.equal(toolResult.message.toolCallId, 'call_1|fc_1');
  assert.equal(toolResult.message.usage.totalTokens, 2);
  assert.equal(toolEnd.result.structuredContent.fruit, 'apricot');
  assert.equal(toolEnd.attemptId, toolLink.attemptId);
  assert.ok(records.every(r => r.runId === attempts[0].runId && r.telegramMessageId === 91));
  assert.ok(records.every((r, i) => r.seq === i + 1));
  assert.ok(!records.some(r => r.type === 'pi.message_update' || 'messages' in r));
  assertAbsent(records, key, 'fixture-raw-delta', 'fixture-raw-reasoning', 'fixture-encrypted-reasoning',
    'error-header-canary', 'response-header-canary');
});
