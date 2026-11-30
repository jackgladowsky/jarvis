import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { selectNativeTools } from '../src/native-tools.mjs';

test('disabled or unavailable diagnostics leave a tool-free session, never Jack’s shell', async () => {
  const warn = () => {}; const missing = '/nonexistent/jarvis-test-workspace';
  assert.deepEqual(await selectNativeTools({ enabled: false, probe: assert.fail }), []);
  assert.deepEqual(await selectNativeTools({ enabled: true, warn, probe: async () => { throw Error('offline'); } }), []);
  assert.deepEqual(await selectNativeTools({ enabled: true, workspace: missing, warn, probe: async () => {} }), []);
});

test('only wrapped Pi tools are selectable; direct calls outside an owner DM fail', async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'jarvis-tools-test-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const tools = await selectNativeTools({ enabled: true, workspace, record: async () => {}, probe: async () => {} });
  assert.deepEqual(tools.map(t => t.name), ['jarvis_bash','jarvis_read']);
  for (const tool of tools) await assert.rejects(tool.execute('not-an-owner-turn', {}), /owner turn/i);
});
