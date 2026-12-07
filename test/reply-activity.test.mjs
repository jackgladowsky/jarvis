import assert from 'node:assert/strict';
import test from 'node:test';
import { answer } from '../src/chat-answer.mjs';
import { openSharedChat } from '../src/memory/shared-chat.mjs';

function fixture(events) {
  let observe;
  return { messages: [], getAllTools: () => [{ name: 'jarvis_read' }],
    subscribe(fn) { observe = fn; return () => { observe = null; }; },
    async prompt() { for (const e of events) observe(e); this.messages.push({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Reply.' }] }); },
    get observing() { return Boolean(observe); } };
}

test('publish only tool names, outcomes and elapsed time for this answer', async () => {
  const event = { toolCallId: 'private-id', toolName: 'jarvis_read', args: { token: 'private' }, result: { text: 'private file' } };
  const session = fixture([{ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'private' } },
    { ...event, type: 'tool_execution_start' }, { ...event, type: 'tool_execution_end', isError: false },
    { ...event, type: 'tool_execution_start', toolCallId: 'other', toolName: 'private_external_label' },
    { ...event, type: 'tool_execution_end', toolCallId: 'other', isError: true },
    { ...event, type: 'tool_execution_start', toolCallId: 'unfinished' }]);
  let activity;
  assert.equal(await answer(session, 'Question', value => { activity = value; }), 'Reply.');
  assert.equal(session.observing, false);
  assert.ok(Number.isInteger(activity.durationMs) && activity.durationMs >= 0);
  assert.deepEqual(activity, { durationMs: activity.durationMs, count: 3, tools: [
    { name: 'jarvis_read', status: 'done' }, { name: 'Tool', status: 'error' }, { name: 'jarvis_read', status: 'unconfirmed' }] });
  const history = openSharedChat(':memory:');
  try {
    const messages = []; history.subscribe(m => messages.push(m));
    history.append({ surface: 'telegram', role: 'user', text: 'Question', runId: 'first' });
    history.append({ surface: 'telegram', role: 'assistant', text: 'Reply.', runId: 'first', activity });
    const direct = fixture([]); await answer(direct, 'Second question', value => {
      history.append({ surface: 'web', role: 'assistant', text: 'Direct.', runId: 'second', activity: value });
    });
    const snapshot = history.recent();
    assert.equal(snapshot[0].activity, undefined); assert.deepEqual(snapshot[1].activity, activity);
    assert.equal(snapshot[2].activity.count, 0); assert.deepEqual(snapshot[2].activity.tools, []);
    assert.deepEqual(snapshot.map(m => m.activity), messages.map(m => m.activity));
    let context;
    await history.sync('web', { async sendCustomMessage(m) { context = m.content; } }, 40, async () => {})();
    assert.doesNotMatch(context, /jarvis_read|durationMs/);
  } finally { history.close(); }
});
