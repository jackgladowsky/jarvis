import assert from 'node:assert/strict';
import test from 'node:test';
import { tmpdir } from 'node:os';
import { selectNativeTools } from '../src/native-tools.mjs';
import { withOwnerTurn } from '../src/owner-turn.mjs';

test('only an explicit host setting opts into current-user tools', () => {
  for (const mode of [undefined, '1', '', 'typo']) assert.deepEqual(selectNativeTools({ mode }), []);
});

test('an owner DM can inspect the same host PID as the coordinator, but a direct call cannot', { skip: process.getuid?.() === 0 }, async () => {
  const [bash, read] = selectNativeTools({ mode: 'host', workspace: tmpdir(), record: async () => {} });
  for (const tool of [bash, read]) await assert.rejects(tool.execute('outside', {}), /owner turn/i);
  const message = { message_id: 1, chat: { id: 7, type: 'private' }, from: { id: 7, is_bot: false }, text: 'inspect' };
  await withOwnerTurn(message, 7, async () => {
    const result = await bash.execute('inside', { command: `test -r /proc/${process.pid}/status && id -u`, timeout: 3 });
    assert.equal(result.structuredContent.exit_code, 0);
    assert.equal(result.structuredContent.output.trim(), String(process.getuid()));
    const status = await read.execute('read', { path: '/etc/os-release' });
    assert.match(status.content[0].text, /NAME=/);
  });
});
