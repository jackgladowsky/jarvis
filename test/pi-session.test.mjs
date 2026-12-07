import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime, SessionManager } from '@earendil-works/pi-coding-agent';
import { selectNativeTools } from '../src/native-tools.mjs';
import { openRunSession } from '../src/pi-session.mjs';
import { createOwnerNotes } from '../src/memory/owner-notes.mjs';

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'jarvis-pi-test-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(join(cwd, 'AGENTS.md'), 'project-instruction-canary');
  await writeFile(join(cwd, 'SOUL.md'), 'workspace-voice-canary');
  const modelRuntime = await ModelRuntime.create({
    authPath: join(cwd, 'auth.json'), modelsPath: null, modelsStorePath: join(cwd, 'catalog.json'),
    refreshOnCreate: false, allowModelNetwork: false,
  });
  const [model] = modelRuntime.getModels('openai'); // Static metadata only; no inference or login.
  return { cwd, agentDir: cwd, modelRuntime, model };
}

test('empty run inherits neither coding tools nor project instructions', async t => {
  const session = await openRunSession(await fixture(t));
  try {
    assert.deepEqual(session.getActiveToolNames(), []);
    assert.match(session.systemPrompt, /<role>[\s\S]*?<\/role>\s*<authority>[\s\S]*?<\/authority>/);
    assert.doesNotMatch(session.systemPrompt, /<(?:skills|memory|examples|tool_discovery|private_mail|private_calendar|public_search)>/);
    assert.doesNotMatch(session.systemPrompt, /project-instruction-canary|workspace-voice-canary/);
  } finally { session.dispose(); }
});

test('only the main chat’s trusted recall definition adds search_memory and recall guidance', async t => {
  const config = await fixture(t);
  const definition = { name: 'search_memory', label: 'Memory', description: 'Look up an exchange.',
    parameters: { type: 'object', properties: {} }, execute: async () => ({ content: [] }) };
  await assert.rejects(openRunSession({ ...config, tools: [definition] }), /exact JARVIS/);
  const session = await openRunSession({ ...config, tools: [{ ...definition, jarvisCapability: 'memory' }] });
  try {
    assert.deepEqual(session.getActiveToolNames(), ['search_memory']);
    assert.match(session.systemPrompt, /use search_memory before guessing/);
    assert.match(session.systemPrompt, /check the working notes supplied with the current conversation first[\s\S]*Use conversation search, when available, for what’s missing/);
  } finally { session.dispose(); }
});

test('only the trusted working-note editor enables proactive note maintenance', async t => {
  const config = await fixture(t);
  const ownerNotes = createOwnerNotes({ dir: config.cwd, ownerId: 41, record: async () => {} });
  await assert.rejects(openRunSession({ ...config, tools: [{ ...ownerNotes.tool, jarvisCapability: 'other' }] }), /exact JARVIS/);
  const session = await openRunSession({ ...config, ownerNotes, tools: [ownerNotes.tool] });
  try {
    assert.deepEqual(session.getActiveToolNames(), ['update_memory']);
    assert.match(session.systemPrompt, /<memory>\s*Start with the supplied MEMORY\.md[\s\S]*Use update_memory proactively[\s\S]*?<\/memory>/);
    assert.match(session.systemPrompt, /<examples>[\s\S]*short deploy summaries[\s\S]*?<\/examples>/);
    assert.doesNotMatch(session.systemPrompt, /create_skill|search_memory/);
    assert.doesNotMatch(session.systemPrompt, /feature is read-only/);
  } finally { session.dispose(); }
});

test('reload can rebuild the approved tool registry on the same conversation and include freshly scanned skill names', async t => {
  const config = await fixture(t), sessionManager = SessionManager.inMemory(config.cwd);
  const tool = name => ({ name, label: name, description: 'fixture', parameters: { type:'object',properties:{} }, execute: async () => ({content:[]}) });
  const before = await openRunSession({ ...config, sessionManager, tools:[tool('jarvis_old')] });
  await before.sendCustomMessage({customType:'fixture',display:false,content:'kept context'}, {triggerTurn:false});
  const after = await openRunSession({ ...config, sessionManager, tools:[{...tool('create_skill'),jarvisCapability:'skills'},tool('jarvis_new')], skillNames:['api-recipe'] });
  try {
    assert.equal(after.sessionId,before.sessionId); before.dispose();
    assert.ok(after.messages.some(m => m.content === 'kept context'));
    assert.deepEqual(after.getActiveToolNames().sort(),['create_skill','jarvis_new']);
    assert.match(after.systemPrompt,/api-recipe/); assert.match(after.systemPrompt,/repeatable workflows and API recipes/);
  } finally { after.dispose(); }
});

test('Pi skill inventory guidance follows the host tool, not the JARVIS registry', async t => {
  const config = await fixture(t);
  // Exercise the real host-tool definition when the host mode permits it.
  const host = selectNativeTools({ mode: 'host', workspace: config.cwd, record: async () => {} });
  const lookup = { name:'search_skills', jarvisCapability:'skills', label:'Search', description:'fixture', parameters:{type:'object',properties:{}}, execute: async () => ({content:[]}) };
  for (const tools of [[lookup], host, [lookup, ...host]]) {
    const session = await openRunSession({ ...config, tools });
    try {
      assert.equal(session.systemPrompt.includes('<pi_skill_inventory>'), tools.some(t => t.name === 'jarvis_bash'));
      assert.equal(session.systemPrompt.includes('move an existing Pi skill directory'),tools.some(t => t.name === 'jarvis_bash'));
      if (tools.includes(lookup)) assert.match(session.systemPrompt, /JARVIS’s own registry/);
      if (host.length && tools.includes(host[0])) assert.match(session.systemPrompt, /inspect the host read-only with jarvis_bash[\s\S]*~\/.agents\/skills[\s\S]*what a particular Pi session actually loaded/);
    } finally { session.dispose(); }
  }
});

test('the requested Codex model and high reasoning reach the Pi session', async t => {
  const config = await fixture(t);
  const model = config.modelRuntime.getModel('openai-codex', 'gpt-6.2-sol');
  const session = await openRunSession({ ...config, model, thinkingLevel: 'high' });
  try { assert.equal(session.model.id, 'gpt-6.2-sol'); assert.equal(session.thinkingLevel, 'high'); }
  finally { session.dispose(); }
  await assert.rejects(openRunSession({ ...config, thinkingLevel: 'typo' }), /Invalid JARVIS_THINKING_LEVEL/);
});

test('only the supplied fixture tool is active; selector patterns are rejected', async t => {
  const config = await fixture(t);
  const tool = { name: 'jarvis_read_thread', label: 'Read thread', description: 'Read a synthetic thread.',
    parameters: { type: 'object', properties: {} },
    execute: async () => ({ content: [{ type: 'text', text: 'Fixture thread' }], details: {} }),
  };
  const session = await openRunSession({ ...config, tools: [tool] });
  try { assert.deepEqual(session.getActiveToolNames(), [tool.name]); } finally { session.dispose(); }
  await assert.rejects(openRunSession({ ...config, tools: [{ ...tool, name: '*' }] }), /exact JARVIS/);
});
